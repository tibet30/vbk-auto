// 仅在最终录入核验通过的本轮完成事务中登记复盘，普通快照保存不触发学习。
import Database from "better-sqlite3";
import { approvalForRun } from "../../../shared/agent-approval.js";
import type { AgentSnapshot } from "../../../shared/contracts.js";
import { logWarn } from "../../../shared/log-timestamp.js";
import { approvedPlanVersion } from "../../application/product-approval-projection.js";
import type { MainIpcContext } from "../../ipc/context.js";
import { CloudMemoryError } from "../../memory/cloud-error.js";
import { reviewCompletedProduct } from "../../memory/product-retrospective.js";
import { queueReview } from "../../memory/review-outbox.js";

type Persistence = Pick<MainIpcContext, "db" | "getExtensionUserId" | "memoryService" | "externalAgentActionsEnabled">;

function recordReview({ db, getExtensionUserId }: Persistence, localId: string, runId: string): boolean {
  const saved = db.getAgentSnapshot(localId);
  if (saved?.run?.id !== runId || saved.run.status !== "completed" || saved.uncertainWrite
    || saved.pendingInput || saved.pendingApproval) return false;
  const approval = approvalForRun(saved);
  if (!approval || approval.wizardStageRetry || approval.trafficChildrenOnly || !approval.scope.some(scope => scope.startsWith("vbk.write_phase:"))) return false;
  const task = db.latestWorkflowTaskForProduct(localId);
  if (task?.status !== "succeeded" || task.stage !== "completed") return false;
  const product = db.getProduct(localId);
  const owner = db.readLocalProductState(localId)?.ownerUserId;
  if (!owner || getExtensionUserId() !== owner || !product?.productId || product.status !== "draft_saved" || !approval.accountKey
    || (product.vbkAccount && product.vbkAccount !== approval.accountKey)
    || approvedPlanVersion(product) !== approval.productVersion) return false;
  const result = reviewCompletedProduct(product, saved);
  if (!result) return false;
  return queueReview(db, owner, approval.accountKey, product.productId, result);
}

export function persistAgentProgress(context: Persistence, snapshot: AgentSnapshot, verifiedEntryRunId?: string) {
  const { db, memoryService } = context;
  if (!verifiedEntryRunId || snapshot.run?.status !== "completed" || verifiedEntryRunId !== snapshot.run.id
    || context.externalAgentActionsEnabled === false || !memoryService) {
    db.saveAgentSnapshot(snapshot);
    return;
  }
  const queued = db.runProductTransaction(() => {
    db.saveAgentSnapshot(snapshot);
    try {
      return db.runProductTransaction(() => recordReview(context, snapshot.localProductId, verifiedEntryRunId));
    } catch (error) {
      if (!(error instanceof Database.SqliteError || error instanceof CloudMemoryError)) throw error;
      logWarn("[memory] review queue unavailable", { reason: error.name });
      return false;
    }
  });
  if (queued) memoryService.flushProductReviews();
}
