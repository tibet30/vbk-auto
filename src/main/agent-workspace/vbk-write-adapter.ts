// 在产品锁和页面锁内复核当前方案、账号和授权，再执行或只读核对 VBK 基本信息。
import { createHash } from "node:crypto";
import { canonicalJson } from "../../shared/product-storage-projection.js";
import { approvalForRun } from "../../shared/agent-approval.js";
import { approvedPlanVersion } from "../application/product-approval-projection.js";
import { SAFE_STARTUP_EXTERNAL_ACTION_BLOCK_REASON } from "../agent/safe-startup-agent-guard.js";
import { canReuseVerifiedItineraryReview } from "../automation/automation.main/runtime/itinerary-review-unlock.js";
import { resolveProductButlerSelection, resolveServicePhone } from "../automation/automation.main/automation.main.class.helpers.js";
import { prepareBasicInfoApi } from "../automation/ctrip/basic-info/api.js";
import { verifyBasicInfoReadback } from "../automation/ctrip/preflight-readback.js";
import { getVbkRequestPage } from "../infrastructure/vbk-request-page.js";
import type { MainIpcContext } from "../ipc/context.js";
import type { VbkWritePort } from "../agent-runtime/index.js";

type Target = Parameters<VbkWritePort["writeBasicInfo"]>[1];

function denied(reason: string) {
  return { allowed: false as const, reason };
}

function inspect(context: MainIpcContext, id: string) {
  if (context.externalAgentActionsEnabled === false) return denied(SAFE_STARTUP_EXTERNAL_ACTION_BLOCK_REASON);
  const owner = context.getExtensionUserId();
  const product = context.db.getProduct(id);
  if (!product || !owner || context.db.readLocalProductState(id)?.ownerUserId !== owner) {
    return denied(`本地产品不存在或不属于当前应用账号：${id}`);
  }
  const vbkProductId = product.productId?.trim();
  if (!vbkProductId) return denied("产品还没有回填 VBK 产品 id（尚未在 VBK 创建）。");
  const readiness = context.readiness(id);
  if (!readiness.ready) {
    const blockers = readiness.issues.slice(0, 3).map(issue => `${issue.label}：${issue.detail}`).join("；");
    return denied(`程序检查未通过（${blockers || "存在阻塞项"}）`);
  }

  const snapshot = context.db.getAgentSnapshot(id);
  const review = context.db.getItineraryReviewUnlockState(id);
  const approval = approvalForRun(snapshot);
  const accountKey = product.vbkAccount?.trim();
  if (!accountKey || !snapshot?.run || snapshot.run.status !== "completed" || snapshot.localProductId !== id
    || snapshot.pendingInput || snapshot.uncertainWrite || !approval?.id || approval.accountKey !== accountKey
    || approval.trafficChildrenOnly || approval.wizardStageRetry || !approval.scope.includes("vbk.write_phase:basic")
    || approval.productVersion !== approvedPlanVersion(product)
    || review?.localProductId !== id || review.receipt?.tourInfoId !== review.tourInfoId
    || !canReuseVerifiedItineraryReview({ snapshot, state: review, productId: vbkProductId })) {
    return denied(`当前方案尚未完成运营确认（审核解锁状态：${review?.status ?? "无记录"}），请核对账号和本轮录入授权。`);
  }

  const butler = resolveProductButlerSelection(product.product);
  const servicePhone = resolveServicePhone(context.db, accountKey);
  if (!butler || !servicePhone) return denied("缺少产品管家联系人或当前账号的 400 电话，无法写入基本信息。");
  const basic = product.product.basicInfo as Record<string, unknown>;
  const info = {
    supplierProductName: String(basic.supplierProductName ?? "").trim(),
    meetingCity: String(basic.meetingCity), days: Number(basic.days), nights: Number(basic.nights),
    servicePhone, butlerName: butler.displayName,
  };
  const fingerprint = createHash("sha256").update(canonicalJson({
    owner, id, accountKey, run: snapshot.run.id, approval: approval.id, version: approval.productVersion,
    supplierProductCode: basic.supplierProductCode, butler, info, tourInfoId: review.tourInfoId,
  })).digest("hex");
  const gate = { allowed: true as const, accountKey, vbkProductId, confirmationId: approval.id,
    targetKey: `vbk:product:${vbkProductId}:${fingerprint}`, info };
  return { allowed: true as const, gate, product, butler, servicePhone };
}

export function buildVbkWritePortFromContext(context: MainIpcContext): VbkWritePort {
  const current = (id: string, target: Target) => {
    const checked = inspect(context, id);
    if (!checked.allowed) throw new Error(checked.reason);
    if (checked.gate.accountKey !== target.accountKey || checked.gate.targetKey !== target.targetKey) {
      throw new Error("产品、账号或确认内容已变化，请重新确认。");
    }
    return checked;
  };

  const perform = async (id: string, target: Target, mode: "write" | "verify") => {
    let dispatched = false;
    try {
      return await context.productWorkflows.runExclusive(id, "automation", () =>
        context.productWorkflows.runVbkPageExclusive(async () => {
          current(id, target);
          const assertAccount = async () => {
            const status = await context.browser.status(true);
            const account = status.loginAccount?.trim() || status.accountName?.trim();
            if (!status.loggedIn || account !== target.accountKey) throw new Error("当前登录账号与 VBK 写入许可不一致。");
            if (mode === "write") {
              await context.desktopAccess.assertAllowed("写入 VBK 产品基本信息");
              if (context.desktopAccess.currentAccountKey() !== account) throw new Error("当前桌面授权账号已变化。");
            }
            return current(id, target);
          };
          const { product, gate, butler, servicePhone } = await assertAccount();
          const page = await getVbkRequestPage(context.browser);
          const prepared = await prepareBasicInfoApi(page, product.product, gate.vbkProductId, butler, servicePhone);
          const source = prepared.remote.baseInfo;
          if (String(source.productId) !== gate.vbkProductId) throw new Error("VBK 产品编号与审批目标不一致。");
          const title = String(source.mainName || source.name || "").trim();
          const city = String(source.masterDepartureCityName || "").trim();
          const before = title ? `写入前 VBK 标题：${title}${city ? `（${city}）` : ""}` : "写入前 VBK 未设置标题";
          await assertAccount();
          dispatched = mode === "write";
          const readback = dispatched ? await prepared.save() : prepared.remote;
          if (!dispatched) prepared.verify(readback);
          verifyBasicInfoReadback(readback.baseInfo, product.product, gate.vbkProductId);
          if (readback.baseInfo.mainName !== prepared.mainName || readback.baseInfo.subName !== prepared.subtitle) {
            throw new Error("VBK 基本信息回读标题与方案不一致。");
          }
          if (readback.baseInfo.providerProductName !== gate.info.supplierProductName) {
            throw new Error("VBK 基本信息回读缺少供应商产品名或与方案不一致。");
          }
          current(id, target);
          return { result: `VBK 产品 ${gate.vbkProductId} 基本信息已回读核实（标题 ${prepared.mainName}）`, before };
        }));
    } catch (error) {
      if (!dispatched && mode === "write") {
        throw Object.assign(new Error(error instanceof Error ? error.message : String(error), { cause: error }),
          { writeDispatched: false });
      }
      throw error;
    }
  };

  return {
    async gate(id) {
      const checked = inspect(context, id);
      return checked.allowed ? checked.gate : checked;
    },
    writeBasicInfo: (id, target) => perform(id, target, "write"),
    verifyBasicInfo: async (id, target) => (await perform(id, target, "verify")).result,
  };
}
