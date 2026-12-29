// 处理运行暂停、恢复、放弃和已批准方案的续跑。
import { pendingApprovalBlocker } from "./pending-approval.js";
import { isPreparationRun } from "../preparation-run.js";
import { canResumeLocalPreparation } from "../core-preparation-resume.js";
import { reopenChangedApproval, reopenForCountryNameCity } from "./changed-approval.js";
import type { AgentApproval, AgentSnapshot } from "../../../shared/contracts.js";
import type { AgentCommandContext } from "./context.js";
import { externalAgentActionsBlocked, pauseSafeStartupExternalAction } from "../safe-startup-agent-guard.js";

export async function pauseCommand(c: AgentCommandContext, id: string): Promise<AgentSnapshot> {
  return c.command(id, async () => {
    const snapshot = c.snapshots.load(id);
    c.snapshots.interruptStreaming(snapshot, "已暂停，回复未完成。");
    if (snapshot.run && !c.snapshots.terminal(snapshot.run.status)) {
      c.snapshots.pause(snapshot, "运行已暂停", { reportIssue: false, operatorRequested: true });
    }
    return c.snapshots.save(snapshot);
  });
}

export async function resumeCommand(c: AgentCommandContext, id: string): Promise<AgentSnapshot> {
  return c.command(id, async () => {
    let snapshot = c.snapshots.load(id);
    if (snapshot.pendingApproval?.status === 'invalidated') {
      c.snapshots.cancelPendingInteraction(snapshot, '历史最终确认已失效，请按当前方案重新确认。');
    }
    if (!c.active.has(id) && !c.scheduled.has(id)) c.snapshots.recoverInterruptedCalls(snapshot);
    if (!snapshot.run || ["completed", "abandoned"].includes(snapshot.run.status)) return snapshot;
    const refresh = c.refreshPendingInput(id, snapshot);
    if (refresh.changed) {
      const saved = c.snapshots.save(snapshot);
      if (refresh.shouldSchedule) c.loop.schedule(id);
      return saved;
    }
    const openRetryWindow = snapshot.run.status === "paused" && !snapshot.pendingApproval;
    if (snapshot.pendingInput) { c.snapshots.waiting(snapshot, "waiting_input"); return c.snapshots.save(snapshot); }
    if (snapshot.pendingApproval) {
      const blocker = await pendingApprovalBlocker(c.deps, snapshot, snapshot.pendingApproval);
      snapshot = c.snapshots.load(id);
      if (!snapshot.pendingApproval) return snapshot;
      if (!blocker) {
        c.snapshots.waiting(snapshot, "waiting_approval");
        return c.snapshots.save(snapshot);
      }
      c.snapshots.cancelPendingInteraction(snapshot, `最终确认已失效：${blocker}`);
      c.snapshots.event(snapshot, "status", `最终确认已失效：${blocker}。继续从缺失项自动修复。`, {
        noProgressBlocker: "approval_precondition",
      });
    }
    if (snapshot.uncertainWrite) {
      const uncertain = structuredClone(snapshot.uncertainWrite);
      const reconciliation = await c.deps.reconcileUncertainWrite?.(id, uncertain);
      snapshot = c.snapshots.load(id);
      if (!snapshot.uncertainWrite || snapshot.uncertainWrite.toolCallId !== uncertain.toolCallId) return snapshot;
      if (!reconciliation?.reconciled && !reconciliation?.retryable) {
        c.snapshots.pause(snapshot, reconciliation?.message ?? "写入结果尚未权威核对，不能继续。");
        return c.snapshots.save(snapshot);
      }
      if (reconciliation.retryable) {
        snapshot.uncertainWrite = undefined;
        c.snapshots.event(snapshot, "status", reconciliation.message ?? "已确认上一轮未形成可验证写入，可定向重试。", { retryable: true });
      } else {
        const message = reconciliation.message ?? "不确定写入已核对。";
        c.snapshots.reconcileCall(snapshot, uncertain.toolCallId, message);
        snapshot.uncertainWrite = undefined;
        c.snapshots.event(snapshot, "status", message, { reconciled: true, toolCallId: uncertain.toolCallId });
      }
    }
    // The recovery button is an operational retry, so recover prior approval first.
    await c.handoffs.recover(id, snapshot);
    const preparationRetry = openRetryWindow && isPreparationRun(snapshot) && canResumeLocalPreparation(snapshot, Boolean(c.snapshots.validApproval(snapshot)));
    if (openRetryWindow) c.snapshots.openNoProgressRetryWindow(snapshot);
    if (preparationRetry) {
      c.snapshots.event(snapshot, "user", "继续当前本地规划与资源核验。", { preparationResume: true });
    }
    snapshot.run!.error = undefined;
    c.snapshots.running(snapshot);
    const saved = c.snapshots.save(snapshot);
    const approval = c.snapshots.validApproval(saved);
    if (approval && c.handoffs.isDeterministic(approval)) return resumeApprovedWorkflow(c, id, approval);
    c.loop.schedule(id);
    return c.snapshots.load(id);
  });
}

export async function abandonCommand(c: AgentCommandContext, id: string): Promise<AgentSnapshot> {
  return c.command(id, async () => {
    const snapshot = c.snapshots.load(id);
    if (snapshot.run && !c.snapshots.terminal(snapshot.run.status)) {
      c.snapshots.interruptStreaming(snapshot, "任务已废弃，回复未完成。");
      c.snapshots.cancelPendingInteraction(snapshot, "运行已放弃。");
      snapshot.run.status = "abandoned";
      c.snapshots.touch(snapshot.run);
      c.snapshots.event(snapshot, "status", "运行已放弃", { status: "abandoned" });
    }
    return c.snapshots.save(snapshot);
  });
}

export async function resumeApprovedWorkflow(c: AgentCommandContext, id: string, approval: AgentApproval): Promise<AgentSnapshot> {
  if (externalAgentActionsBlocked(c.deps.externalAgentActionsEnabled)) {
    const snapshot = c.snapshots.load(id);
    pauseSafeStartupExternalAction(snapshot, (current, reason) => c.snapshots.pause(current, reason));
    return c.snapshots.save(snapshot);
  }
  const fields = c.deps.countryNameCityFields?.(id) ?? [];
  if (fields.length) return reopenForCountryNameCity(c, id, approval, fields);
  if (!await c.handoffs.refreshFingerprint(id, approval)) return reopenChangedApproval(c, id, approval);
  const current = c.snapshots.load(id);
  const ready = c.snapshots.validApproval(current);
  if (current.run?.status !== "running" || current.uncertainWrite || ready?.id !== approval.id) return current;
  if (c.handoffs.tryStart(id, ready)) return c.snapshots.load(id);
  c.snapshots.pause(current, "已确认方案的自动录入未能重新启动；请再次点击继续执行，不会改回 AI 规划。");
  return c.snapshots.save(current);
}
