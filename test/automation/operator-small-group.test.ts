// 回归人工拼小团选择从创建校验到携程销售控制提交和回读的契约。
import assert from "node:assert/strict";
import test from "node:test";
import { createRemoteProduct } from "../../src/main/application/remote-product-workflows.js";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import { applyOperatorSmallGroupEdit, preserveOperatorSmallGroup } from "../../src/main/operations/operator-small-group-edit.js";
import { configureProductShellApi, verifyExistingProductShellApi } from "../../src/main/automation/ctrip/sale-control/api.js";
import { smallGroupSettingsValid } from "../../src/shared/operator-small-group.js";
import { approvedPlanVersion } from "../../src/main/application/product-approval-projection.js";
import { evaluateAutomationContract } from "../../src/main/automation/automation-contract.js";
import { record } from "../../src/shared/product-storage-projection.js";
import { validateProductBrief } from "../../src/renderer/app/helpers/product-brief-validation.js";

const markets = [
  { name: "国内", accountKey: "vbk_671205", vendorId: 1279416, contractId: 5097849,
    categoryName: "境内短途旅游", categoryId: 9, destination: "成都", province: "四川", travelType: 1 },
  { name: "国际", accountKey: "vbk_2405770", vendorId: 2806511, contractId: 4925635,
    categoryName: "出境短途旅游", categoryId: 26, destination: "雷克雅未克", province: "冰岛", travelType: 2 },
];
type Market = (typeof markets)[number];
const input = { destination: "成都", days: 2, productForm: "groupTour" } as const;

test("新建跟团游必须明确选择拼小团，AI 优化和其他团型可以继续", () => {
  assert.match(validateProductBrief(input).operatorSplitGroup ?? "", /请选择是否拼小团/);
  assert.deepEqual(validateProductBrief(input, { forIdeaOptimization: true }), {});
  assert.deepEqual(validateProductBrief({ ...input, operatorSplitGroup: false }), {});
  assert.deepEqual(validateProductBrief({ ...input, operatorSplitGroup: true }), {});
  assert.deepEqual(validateProductBrief({ ...input, productForm: "semiSelfGuided" }), {});
  assert.equal(record(buildProductSnapshot(input).product.sales).splitGroup, true);
});

for (const market of markets) {
  test(`${market.name}跟团游在保存前要求明确选择，并保留是或否`, async () => {
    const db = { buildProductSnapshot } as Parameters<typeof createRemoteProduct>[0];
    const remote = { storage: "local", upsert: async () => { throw new Error("不应写入"); } } as unknown as Parameters<typeof createRemoteProduct>[1];
    const request = { ...input, destination: market.destination };
    await assert.rejects(createRemoteProduct(db, remote, request, null, market.accountKey), /请选择是否拼小团/);
    const local = { ...remote, upsert: async (product: ReturnType<typeof buildProductSnapshot>) => structuredClone(product) };
    for (const operatorSplitGroup of [true, false]) {
      const { product } = await createRemoteProduct(db, local, { ...request, operatorSplitGroup }, null, market.accountKey);
      assert.equal(product.vbkAccount, market.accountKey);
      assert.equal(record(product.product.sales).operatorSplitGroup, operatorSplitGroup);
      assert.equal(record(product.product.sales).splitGroup, operatorSplitGroup);
    }
  });
}

test("草稿和运营修订保存互斥配置，模型覆盖不能改变运营选择", () => {
  const initial = buildProductSnapshot({ ...input, operatorSplitGroup: false }).product;
  const before = record(initial.sales);
  assert.equal(before.splitGroup, false);
  assert.equal(before.squareGroup, false);
  assert.equal(before.maxGroupSize, undefined);
  assert.equal(smallGroupSettingsValid(before), true);
  const rewritten = preserveOperatorSmallGroup(initial, { ...initial, sales: { ...before, operatorSplitGroup: true, splitGroup: true, squareGroup: true, maxGroupSize: 8 } });
  assert.deepEqual(rewritten.sales, before);
  const bad = { ...initial, sales: { ...before, squareGroup: true, maxGroupSize: 8 } };
  const blocked = evaluateAutomationContract(bad);
  assert.equal(blocked.ready, false);
  assert.ok(blocked.failures.some(({ field }) => field.path === "sales.operatorSplitGroup"));
  assert.ok(!evaluateAutomationContract(initial).failures.some(({ field }) => field.path === "sales.operatorSplitGroup"));
  const enabled = applyOperatorSmallGroupEdit(initial, true);
  const on = record(enabled.sales);
  assert.notEqual(approvedPlanVersion({ product: initial }), approvedPlanVersion({ product: enabled }));
  assert.equal(on.operatorSplitGroup, true);
  assert.equal(on.splitGroup, true);
  assert.equal(on.squareGroup, true);
  assert.equal(on.maxGroupSize, 8);
  assert.equal(smallGroupSettingsValid(on), true);
  assert.deepEqual(applyOperatorSmallGroupEdit(enabled, false).sales, before);
});

function saleControlClient(market: Market, choice: boolean, remoteChoice = choice) {
  const { vendorId, categoryId, categoryName, contractId, travelType } = market;
  let creationCalls = 0;
  const remoteSales = {
    productCategoryId: categoryId, productPatternId: 1, brandId: 42,
    joinPurchasePlaza: remoteChoice ? "T" : "F",
    ...(remoteChoice ? { maxSmallGroupSize: 8 } : {}),
  };
  const page = {
    nativeOnly: true,
    vbkSessionFetch: async (request: { endpoint: string; body: Record<string, any> }) => {
      const endpoint = request.endpoint.split("/").at(-1);
      const replies: Record<string, unknown> = {
        getCurrentUserInfo: { user: { providerId: vendorId } },
        getSaleControlInfo: {
          vendorId,
          contractDtos: [{ contractId, categoryDtos: [{ productCategoryName: categoryName, productCategoryId: categoryId }],
            patternDtos: [{ productPatternName: "跟团游", productPatternId: 1 }] }],
          regionDistributionChannelDtos: [{ region: "CN", distributionChannels: [{ channelName: "ctrip" }] }],
        },
        getGlobalProductBrandList: { productBrandDtos: [{ brandId: 42 }] },
        getProviderBusinessLineList: { providerId: vendorId, providerBusinessLineList: [
          { cooperateBusinessLine: 2, businessLineName: "跟团游", statusEnum: "signed", travelType },
        ] },
        getProductBaseInfo: { saleControlInfo: remoteSales },
        saveSaleControlInfo: { productId: 12345 },
      };
      if (endpoint === "saveSaleControlInfo") {
        creationCalls++;
        const dto = request.body.saleControlInfoDto;
        assert.equal(dto.productCategoryId, categoryId);
        assert.equal(dto.joinPurchasePlaza, choice ? "T" : "F");
        assert.equal(dto.maxSmallGroupSize, choice ? 8 : undefined);
      }
      assert.ok(endpoint && Object.hasOwn(replies, endpoint));
      return { status: 200, payload: { ResponseStatus: { Ack: "Success" }, ...record(replies[endpoint]) }, durationMs: 1, ctx: {} };
    },
  } as Parameters<typeof configureProductShellApi>[0];
  return { page, creationCalls: () => creationCalls };
}

for (const market of markets) {
  for (const choice of [true, false]) {
    test(`${market.name}携程销售控制按人工选择 ${choice} 提交，并在新建和恢复时核对远端`, async () => {
      const draft = buildProductSnapshot({ ...input, destination: market.destination, operatorSplitGroup: choice }).product;
      const product = { ...draft, basicInfo: { ...record(draft.basicInfo), province: market.province } };
      const accepted = saleControlClient(market, choice);
      assert.equal(await configureProductShellApi(accepted.page, product), "12345");
      assert.equal(accepted.creationCalls(), 1);
      await verifyExistingProductShellApi(accepted.page, product, "12345");
      const conflicting = saleControlClient(market, choice, !choice);
      await assert.rejects(configureProductShellApi(conflicting.page, product), /回读不一致/);
      await assert.rejects(verifyExistingProductShellApi(conflicting.page, product, "12345"), /回读不一致/);
      const invalid = { ...product, sales: { ...record(product.sales), splitGroup: !choice } };
      const blocked = saleControlClient(market, choice);
      await assert.rejects(configureProductShellApi(blocked.page, invalid), /销售配置与运营确认/);
      assert.equal(blocked.creationCalls(), 0);
    });
  }
}
