// 读取、继续与确认共用同一份持久化方案检查。
import type { AgentApproval, AgentSnapshot } from "../../../shared/contracts.js";
import type { AgentCoreDependencies } from "../types.js";

export async function pendingApprovalBlocker(
  deps: AgentCoreDependencies, snapshot: AgentSnapshot, approval: AgentApproval,
): Promise<string | undefined> {
  if (snapshot.uncertainWrite) return "上次写入结果尚未核对";
  if (!snapshot.run || approval.status !== "pending" || approval.intentVersion !== snapshot.run.intentVersion) {
    return "本轮规划意图已变化";
  }
  const id = snapshot.localProductId;
  const blocker = await deps.approvalPrecondition?.(id, approval.scope, {
    wizardStageRetry: approval.wizardStageRetry?.phase,
  });
  if (blocker) return blocker;
  if (deps.productFingerprint && await deps.productFingerprint(id) !== approval.productVersion) {
    return "已保存的方案已变化，请重新核验并确认";
  }
}
