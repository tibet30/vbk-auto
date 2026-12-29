// 根据用户意图启动新规划、查询状态或恢复原方案。
import { pendingApprovalBlocker } from "./pending-approval.js";
import { isPendingApprovalStatusFollowup, preservesApprovedIntent } from "../approval-intent.js";
import { requestWorkflowReplay } from "../core-workflow-replay.js";
import { isPreparationStatusQuery, preparationStatusReply } from "../preparation-status-query.js";
import { isPreparationRun } from "../preparation-run.js";
import { mustIsolateApprovedRun } from "../core-preparation-resume.js";
import { resumeApprovedWorkflow } from "./lifecycle.js";
import { requestWizardStageRetry } from "./wizard-stage-retry.js";
import type { AgentSnapshot } from "../../../shared/contracts.js";
import type { AgentCommandContext } from "./context.js";

export async function sendCommand(c: AgentCommandContext, id: string, content: string): Promise<AgentSnapshot> {
  return c.command(id, async () => {
    const text = content.trim();
    if (!text) return c.snapshots.load(id);
    const replay = await requestWorkflowReplay({ id, content: text, deps: c.deps, snapshots: c.snapshots });
    if (replay) return replay;
    const wizardStageRetry = await requestWizardStageRetry(c, id, text);
    if (wizardStageRetry) return wizardStageRetry;
    let snapshot = c.snapshots.load(id);
    if (!c.active.has(id) && !c.scheduled.has(id)) c.snapshots.recoverInterruptedCalls(snapshot);
    if (snapshot.pendingApproval && isPendingApprovalStatusFollowup(text)) {
      const precondition = await pendingApprovalBlocker(c.deps, snapshot, snapshot.pendingApproval);
      snapshot = c.snapshots.load(id);
      if (!precondition && snapshot.pendingApproval) {
        c.snapshots.interruptStreaming(snapshot, "已收到对待处理状态的追问。");
        c.snapshots.event(snapshot, "user", text, { pendingApprovalRetained: true });
        c.snapshots.event(snapshot, "assistant", "当前方案已通过本地校验，原最终确认仍有效；无需重新生成推荐理由或重新申请确认。", {
          pendingApprovalRetained: true,
        });
        c.snapshots.waiting(snapshot, "waiting_approval");
        return c.snapshots.save(snapshot);
      }
      // Plan is no longer phase-A ready: drop the stale card and continue as a
      // normal turn so the model can finish local prep before re-requesting.
    }
    if (!snapshot.pendingApproval && isPreparationRun(snapshot) && isPreparationStatusQuery(text)) {
      c.snapshots.event(snapshot, "user", text, { readOnlyStatusQuery: true });
      c.snapshots.event(snapshot, "assistant", preparationStatusReply(snapshot, c.deps.preparationProduct?.(id)), { readOnlyStatusQuery: true });
      return c.snapshots.save(snapshot);
    }
    const changed = await c.deps.prepareUserInstruction?.(id, text);
    const recoveryInstruction = !changed && preservesApprovedIntent(text);
    let approved = c.snapshots.validApproval(snapshot);
    if (recoveryInstruction) approved = await c.handoffs.recover(id, snapshot) ?? approved;
    const preserveIntent = recoveryInstruction && Boolean(approved);
    const intentVersion = preserveIntent ? snapshot.run!.intentVersion : await c.intent(id);
    const isolatesApprovedRun = !recoveryInstruction && mustIsolateApprovedRun(
      snapshot,
      approved ?? snapshot.pendingApproval,
      c.deps.preparationProduct?.(id),
      c.handoffs.has(id),
    );
    c.snapshots.interruptStreaming(snapshot, "已由新的要求中止。");
    c.snapshots.cancelPendingInteraction(snapshot, "新请求已替代此前等待中的交互。");
    const startsNewRun = !snapshot.run || c.snapshots.terminal(snapshot.run.status) || isolatesApprovedRun;
    if (startsNewRun) {
      snapshot = { ...snapshot, run: c.snapshots.newRun("queued"), pendingInput: undefined, pendingApproval: undefined };
    }
    snapshot.run!.intentVersion = intentVersion;
    snapshot.run!.error = undefined;
    if (startsNewRun && preserveIntent && approved) {
      c.snapshots.event(snapshot, "approval", "已复用既有授权", {
        approval: approved,
        recoveredApproval: true,
      });
    }
    c.snapshots.event(snapshot, "user", text, preserveIntent ? { approvalPreservingRecovery: true }
      : (isolatesApprovedRun ? { isolatedFromApprovedRun: true } : undefined));
    if (snapshot.uncertainWrite) c.snapshots.pause(snapshot, "写入结果尚未权威核对；已保存新要求，核对后才能继续。");
    else c.snapshots.running(snapshot);
    const saved = c.snapshots.save(snapshot);
    c.deps.onUserTextSaved?.(id, text);
    if (saved.run?.status !== "running") return saved;
    if (preserveIntent && approved && c.handoffs.isDeterministic(approved)) {
      return resumeApprovedWorkflow(c, id, approved);
    }
    c.loop.schedule(id);
    return c.snapshots.load(id);
  });
}
