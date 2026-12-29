// 在通知观察者之前持久化录入检查点、失败和退回规划的状态。
import { approvalForRun } from "../../../../shared/agent-approval.js";
import { AgentSnapshotManager } from "../../../agent/core-snapshot.js";
import { ItineraryCopyReplanningError } from "../itinerary-copy-safety.js";
import type { AutomationRun } from "../../../../shared/contracts.js";
import type { AutomationRunContext } from "../automation.main.context.js";

export type AutomationLog = (message: string, level?: "info" | "warning" | "error") => void;

/** Every runner persists the same run before notifying its observers. */
export function automationSession(ctx: AutomationRunContext, localProductId: string, run: AutomationRun) {
  const approvalId = ctx.agentControlled ? approvalForRun(ctx.db.getAgentSnapshot(localProductId))?.id : undefined;
  const persist = () => {
    ctx.db.saveAutomation(localProductId, run);
    ctx.emit(localProductId);
  };
  const log: AutomationLog = (message, level = "info") => {
    run.logs.push({ at: new Date().toISOString(), message, level });
    persist();
  };
  const fail = (error: unknown, phase = run.currentPhase) => {
    run.status = "failed";
    run.currentPhase = phase;
    const row = run.phases.find(item => item.phase === phase);
    if (row && row.status !== "completed") row.status = "failed";
    const message = error instanceof Error ? error.message : String(error);
    if (phase) {
      run.recovery ??= { phases: {} };
      const previous = run.recovery.phases[phase];
      run.recovery.phases[phase] = {
        ...previous, phase, state: "needs_user", attempts: previous?.attempts ?? [],
        finalError: message,
      };
    }
    if (error instanceof ItineraryCopyReplanningError) {
      run.logs.push({ at: new Date().toISOString(), message, level: "error" });
      returnToPlanning(ctx, localProductId, run, message, approvalId);
      ctx.emit(localProductId);
      return;
    }
    ctx.db.setProductLifecycle(localProductId, { status: "blocked" });
    log(message, "error");
  };
  const cancel = () => {
    ctx.db.setProductLifecycle(localProductId, { status: "blocked" });
    ctx.markCancelled(localProductId, run, persist);
  };
  return { persist, log, fail, cancel };
}

function returnToPlanning(ctx: AutomationRunContext, id: string, run: AutomationRun, message: string, approvalId?: string) {
  if (!approvalId) {
    ctx.db.writeAutomationWithProductStatus(id, run, "planning");
    return;
  }
  const snapshots = new AgentSnapshotManager({
    getAgentSnapshot: key => ctx.db.getAgentSnapshot(key),
    saveAgentSnapshot: snapshot => ctx.db.returnAutomationToPlanning(snapshot, run),
  }, () => new Date(), () => crypto.randomUUID());
  const snapshot = snapshots.load(id);
  const approval = approvalForRun(snapshot);
  if (approval?.id !== approvalId) {
    ctx.db.saveAutomation(id, run);
    return;
  }
  snapshots.event(snapshot, "approval", "行程内容需要重新决策，旧确认已失效。", {
    approval: { ...approval, status: "invalidated" },
  });
  snapshots.pause(snapshot, message);
  snapshot.run = snapshots.newRun("paused");
  snapshot.run.intentVersion = snapshot.run.id;
  snapshots.pause(snapshot, message, { returnedToPlanning: true });
  snapshots.save(snapshot);
}
