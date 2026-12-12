// 通过携程销售控制表单配置和核对产品壳。
import { operatorSmallGroupChoice } from "../../../../shared/operator-small-group.js";
import { logWarn } from "../../../../shared/log-timestamp.js";
import { URLS } from "../../constants.js";
import {
  PRODUCT_FORM_LABELS,
} from "../../constants.js";
import { saleControlCategoryLabels } from "./contract-match.js";
import { assertCount } from "../utils.js";
import {
  findRowByTitle,
  readSmallGroupState,
  waitForRowEnabledSelect,
  setEnabledSelectByLabel,
  setSmallGroupIfPresent,
  selectLineBrandFirstOption,
  smallGroupStateMatches,
  checkAllEnabledDistributionChannels,
} from "./sale-control.controls.js";
import {
  createProductShell,
  waitForPrimaryNextButton,
} from "./sale-control.workflow.js";
import { isProductForm, supportsSmallGroupSettings } from "../../../../shared/product-form.js";
import type { VbkPage } from "../locator-types.js";

type SaleControlProduct = Record<string, any>;
interface SaleControlError { Message?: unknown }

async function inspectProductList(page: VbkPage) {
  const addButton = page.locator("a.clego-order-btn").filter({
    hasText: "新增产品",
  });
  await assertCount(addButton, 1, "新增产品入口");

  const rows = page.locator("table tbody tr");
  return {
    url: page.url(),
    title: await page.title(),
    visibleRows: await rows.count(),
    addProductAvailable: await addButton.isVisible(),
  };
}

async function configureProductShell(page: VbkPage, product: SaleControlProduct): Promise<string> {
  const [categoryLabel] = saleControlCategoryLabels(product);
  const requestedForm = product?.sales?.productForm;
  const productForm = isProductForm(requestedForm) ? requestedForm : "privateTour";

  await page.goto(URLS.createSetup, { waitUntil: "domcontentloaded" });
  const nextButton = page.getByRole("button", { name: "下一步", exact: true });
  await waitForPrimaryNextButton(page, nextButton, 30_000);

  await findRowByTitle(page, "分销渠道").waitFor({ state: "visible", timeout: 15_000 });

  const productTypeRow = findRowByTitle(page, "产品类型");
  const productTypeResult = await setEnabledSelectByLabel(page, productTypeRow, categoryLabel, "产品类型");
  if (!productTypeResult?.selected) {
    throw new Error(`产品类型未确认选中「${categoryLabel}」，已停止选择产品形态。`);
  }

  const productFormRow = findRowByTitle(page, "产品形态");
  const productFormUnlocked = await waitForRowEnabledSelect(page, productFormRow, 5_000);
  if (productFormUnlocked) {
    const productFormResult = await setEnabledSelectByLabel(page, productFormRow, PRODUCT_FORM_LABELS[productForm], "产品形态");
    if (!productFormResult?.selected) {
      throw new Error(`产品形态未确认选中「${PRODUCT_FORM_LABELS[productForm]}」。`);
    }
  } else {
    logWarn("[configureProductShell] 产品形态下拉始终 disabled（合同锁定）");
  }

  const smallGroupChoice = operatorSmallGroupChoice(product.sales);
  if (supportsSmallGroupSettings(productForm)) {
    const smallGroupResult = await setSmallGroupIfPresent(page, {
      wantSplit: smallGroupChoice ?? true,
      joinSquareGroup: true,
      maxGroupSize: 8,
    });
    if (smallGroupResult?.skipped) {
      throw new Error(`拼小团配置未完成：${smallGroupResult.skipped}。`);
    }
  }

  await selectLineBrandFirstOption(page);

  await checkAllEnabledDistributionChannels(page);

  const productId = await createProductShell(page);
  if (supportsSmallGroupSettings(productForm) && smallGroupChoice !== false) {
    await persistSmallGroupAfterCreation(page, productId, product?.sales?.maxGroupSize ?? 8);
  }
  return productId;
}

async function persistSmallGroupAfterCreation(
  page: VbkPage,
  productId: string,
  maxGroupSize: unknown,
): Promise<void> {
  const requestedMaxGroupSize = Math.min(Math.max(Number(maxGroupSize) || 8, 1), 9);
  const saleControlUrl = `https://vbooking.ctrip.com/ivbk/vendor/saleControlMerge?productid=${encodeURIComponent(productId)}&from=vbk`;
  await page.goto(saleControlUrl, {
    waitUntil: "domcontentloaded",
  });
  await findRowByTitle(page, "分销渠道").waitFor({ state: "visible", timeout: 15_000 });
  const result = await setSmallGroupIfPresent(page, {
    wantSplit: true,
    joinSquareGroup: true,
    maxGroupSize: requestedMaxGroupSize,
  });
  if (result?.skipped) throw new Error(`产品创建后拼小团配置未确认：${result.skipped}。`);

  const responsePromise = page.waitForResponse(
    (response) => response.url().includes("/saveSaleControlInfo") && response.request().method() === "POST",
    { timeout: 15_000 },
  );
  page.once("dialog", (dialog) => dialog.accept().catch(() => {}));
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const response = await responsePromise;
  const payload = await response.json().catch(() => ({}));
  const errors = Array.isArray(payload?.ResponseStatus?.Errors) ? payload.ResponseStatus.Errors : [];
  const ack = String(payload?.ResponseStatus?.Ack ?? "");
  if (!response.ok() || (ack !== "Success" && !(ack === "Warning" && isOnlyNonStructuredPoiChannelWarning(errors)))) {
    throw new Error(`产品创建后拼小团配置保存失败：${JSON.stringify(errors || payload).slice(0, 500)}`);
  }
  const requestBody = response.request().postDataJSON?.() ?? {};
  const submitted = requestBody?.saleControlInfoDto ?? {};
  if (submitted.joinPurchasePlaza !== "T"
    || Number(submitted.maxSmallGroupSize) !== requestedMaxGroupSize) {
    throw new Error(`产品创建后拼小团保存请求不完整：${JSON.stringify({
      joinPurchasePlaza: submitted.joinPurchasePlaza,
      maxSmallGroupSize: submitted.maxSmallGroupSize,
    })}`);
  }

  await page.goto(saleControlUrl, { waitUntil: "domcontentloaded" });
  await findRowByTitle(page, "分销渠道").waitFor({ state: "visible", timeout: 15_000 });
  const savedState = await readSmallGroupState(page);
  if (!smallGroupStateMatches(savedState, requestedMaxGroupSize)) {
    throw new Error(`产品创建后拼小团配置回读不一致：${JSON.stringify(savedState)}`);
  }
  await page.goto(`https://vbooking.ctrip.com/ivbk/vendor/baseInfoMerge?productid=${encodeURIComponent(productId)}&from=vbk`, {
    waitUntil: "domcontentloaded",
  });
  await page.getByText("基本信息", { exact: true }).waitFor({ state: "visible", timeout: 30_000 });
}

function isOnlyNonStructuredPoiChannelWarning(errors: unknown): boolean {
  if (!Array.isArray(errors) || errors.length === 0) return false;
  return errors.every((error: SaleControlError) => /^产品id:\s*\d+\s+Ctrip售卖产品中景点、购物点、酒店不可有非结构化poi，请在行程中修改后再添加Ctrip渠道$/.test(
    String(error?.Message ?? "").trim(),
  ));
}

export {
  inspectProductList,
  configureProductShell,
  createProductShell,
  isOnlyNonStructuredPoiChannelWarning,
};
