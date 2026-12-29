// 已授权录入无法原样重放时，作废旧授权并把方案交回 Agent 重新核验与审批。
import type { AgentApproval, AgentSnapshot } from "../../../shared/contracts.js";
import type { AgentCommandContext } from "./context.js";

const CHANGED_PLAN_INSTRUCTION = "继续当前本地规划与资源核验：读取已保存方案，仅修复当前缺项，保留原路线和已完成录入检查点；手动封面尺寸不足时保留原图并查找合格图库替代。核验通过后重新请求审批，审批前禁止任何 VBK 写入。";

function restartPreparation(
  c: AgentCommandContext, id: string, approval: AgentApproval, version: string,
  notice: string, instruction: string, flags: Record<string, unknown>,
): AgentSnapshot {
  const snapshot = c.snapshots.load(id);
  c.snapshots.cancelPendingInteraction(snapshot, notice);
  for (const event of snapshot.events) {
    const previous = event.data?.approval as AgentApproval | undefined;
    if (previous?.id === approval.id) previous.status = "invalidated";
  }
  c.snapshots.event(snapshot, "approval", `${notice}；保留录入检查点，重新核验当前方案。`, {
    approval: { ...approval, status: "invalidated" },
  });
  c.snapshots.pause(snapshot, "旧确认已失效，转入当前方案核验。");
  snapshot.run = c.snapshots.newRun("queued");
  snapshot.run.intentVersion = `${version}:${snapshot.run.id}`;
  c.snapshots.event(snapshot, "user", instruction, { preparationResume: true, ...flags });
  c.snapshots.running(snapshot);
  const saved = c.snapshots.save(snapshot);
  c.loop.schedule(id);
  return saved;
}

export async function reopenChangedApproval(
  c: AgentCommandContext, id: string, approval: AgentApproval,
): Promise<AgentSnapshot> {
  const snapshot = c.snapshots.load(id);
  let identity;
  try {
    identity = await c.deps.accountFor(id);
  } catch {
    c.snapshots.pause(snapshot, "当前账号或方案尚未核验，请恢复登录后继续。");
    return c.snapshots.save(snapshot);
  }
  if (snapshot.uncertainWrite || c.handoffs.has(id)
    || (identity.accountKey === approval.accountKey && identity.productVersion === approval.productVersion)) {
    c.snapshots.pause(snapshot, "自动录入状态尚未核验，请稍后继续处理。");
    return c.snapshots.save(snapshot);
  }
  return restartPreparation(c, id, approval, identity.productVersion, "方案或账号已变化，旧确认失效",
    CHANGED_PLAN_INSTRUCTION, { changedApprovalRecovery: true });
}

export async function reopenForCountryNameCity(
  c: AgentCommandContext, id: string, approval: AgentApproval, fields: string[],
): Promise<AgentSnapshot> {
  const snapshot = c.snapshots.load(id);
  if (snapshot.uncertainWrite || c.handoffs.has(id)) {
    c.snapshots.pause(snapshot, "自动录入状态尚未核验，请稍后继续处理。");
    return c.snapshots.save(snapshot);
  }
  const version = await c.deps.productFingerprint?.(id) ?? "local";
  return restartPreparation(c, id, approval, version, `城市字段写成了国家名（${fields.join("、")}），重放录入不会改变结果`,
    `${fields.join("、")} 写的是国家名，VBK 城市接口无法唯一匹配。请按行程首日接团地改成具体城市（meetingCity、destinationCity、pickupCity 同步修改，province 保持国家名），改完核验并重新请求审批；审批前禁止任何 VBK 写入。`,
    { countryNameCityRecovery: true });
}
