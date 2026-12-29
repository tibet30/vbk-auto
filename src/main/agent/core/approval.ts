// 处理审批、问题回复和平台敏感词修复请求。
import { pendingApprovalBlocker } from "./pending-approval.js";
import { resolveSelectedAnswers } from "../selected-input-answers.js";
import { validateAnswers } from "../core-validation.js";
import type {
  AgentApproval,
  AgentApprovalResponse,
  AgentIllegalKeywordRepairInput,
  AgentInputResponse,
  AgentSnapshot,
} from "../../../shared/contracts.js";
import type { NoProgressBlocker } from "../core-snapshot.js";
import type { AgentCommandContext } from "./context.js";
import { ITINERARY_REVIEW_UNLOCK_SCOPE } from "../../../shared/itinerary-review-approval.js";
import { externalAgentActionsBlocked, pauseSafeStartupExternalAction } from "../safe-startup-agent-guard.js";
import { extractSensitiveWords } from "../../../shared/sensitive-words.js";
import { domesticShortPoiRiskDecision } from "../../../shared/domestic-short-poi-risk.js";

function invalidateApprovalsForDecisionRecheck(snapshot: AgentSnapshot): AgentApproval | undefined {
  const runId = snapshot.run?.id;
  let latest: AgentApproval | undefined;
  for (const event of snapshot.events) {
    const approval = event.data?.approval as AgentApproval | undefined;
    if (event.runId !== runId || !approval || !["approved", "pending"].includes(approval.status)) continue;
    latest = { ...approval, status: "invalidated" };
    event.data = { ...event.data, approval: latest };
  }
  if (snapshot.pendingApproval && ["approved", "pending"].includes(snapshot.pendingApproval.status)) {
    latest = { ...snapshot.pendingApproval, status: "invalidated" };
  }
  snapshot.pendingApproval = undefined;
  return latest;
}

export async function approveCommand(c: AgentCommandContext, id: string, response: AgentApprovalResponse): Promise<AgentSnapshot> {
  return c.command(id, async () => {
    const initial = c.snapshots.load(id);
    const pending = initial.pendingApproval;
    if (initial.uncertainWrite || pending?.status !== "pending" || pending.id !== response.approvalId || pending.productVersion !== response.productVersion) return c.snapshots.load(id);
    if (externalAgentActionsBlocked(c.deps.externalAgentActionsEnabled)) {
      pauseSafeStartupExternalAction(initial, (snapshot, reason) => c.snapshots.pause(snapshot, reason));
      return c.snapshots.save(initial);
    }
    const precondition = await pendingApprovalBlocker(c.deps, initial, pending);
    const identity = precondition ? undefined : await c.deps.accountFor(id);
    const snapshot = c.snapshots.load(id);
    const approval = snapshot.pendingApproval;
    if (snapshot.uncertainWrite || approval?.status !== "pending" || !["waiting_approval", "paused"].includes(snapshot.run?.status ?? "")
      || approval.id !== response.approvalId || approval.productVersion !== response.productVersion) return snapshot;
    const toolCallId = c.snapshots.pendingCallId(snapshot, "approval_request", approval.id);
    let granted: AgentApproval | undefined;
    if (precondition || !identity || approval.accountKey !== identity.accountKey || approval.productVersion !== identity.productVersion
      || approval.intentVersion !== snapshot.run?.intentVersion) {
      approval.status = "invalidated";
      snapshot.pendingApproval = undefined;
      c.snapshots.event(snapshot, "approval", "授权已失效", { approval });
      const message = precondition ? `授权前置条件已变化：${precondition}` : "授权已失效，请重新申请。";
      const blocker: NoProgressBlocker = precondition ? "approval_precondition" : "authorization_denied";
      if (toolCallId) c.snapshots.blockedResult(snapshot, toolCallId, message, blocker, { approvalId: approval.id });
      else c.snapshots.completionBlocked(snapshot, message, blocker);
    } else {
      approval.status = "approved";
      approval.generateTrafficChildren = response.generateTrafficChildren === true;
      approval.trafficRouteReviewAuthorized = approval.generateTrafficChildren && response.trafficRouteReviewAuthorized === true;
      // A fresh full-scope confirmation includes automatic menu unlock; old draft scopes never do.
      approval.itineraryReviewUnlockAuthorized = approval.scope.includes(ITINERARY_REVIEW_UNLOCK_SCOPE)
        && response.itineraryReviewUnlockAuthorized !== false;
      granted = approval;
      snapshot.pendingApproval = undefined;
      c.snapshots.event(snapshot, "approval", "用户已授权", { approval });
      if (toolCallId) c.snapshots.result(snapshot, toolCallId, "授权已确认。", { approval });
    }
    if (snapshot.run?.status !== "paused") c.snapshots.running(snapshot);
    const saved = c.snapshots.save(snapshot);
    if (saved.run?.status === "running" && !(granted && c.handoffs.tryStart(id, granted))) c.loop.schedule(id);
    return saved;
  });
}

export async function respondCommand(c: AgentCommandContext, id: string, response: AgentInputResponse): Promise<AgentSnapshot> {
  return c.command(id, async () => {
    const snapshot = c.snapshots.load(id);
    const request = snapshot.pendingInput;
    if (!request || !["waiting_input", "paused"].includes(snapshot.run?.status ?? "")
      || request.id !== response.requestId || !validateAnswers(request, response.answers)) return snapshot;
    const riskDecision = domesticShortPoiRiskDecision(request, response.answers);
    const resolved = resolveSelectedAnswers(request, response.answers);
    const saveResponse = () => {
      const saved = c.snapshots.save(snapshot);
      for (const text of resolved.userTexts) c.deps.onUserTextSaved?.(id, text, request.id);
      return saved;
    };
    if (riskDecision?.action === "keep") {
      snapshot.pendingInput = undefined;
      const toolCallId = c.snapshots.pendingCallId(snapshot, "input_request", request.id);
      const answers = { ...(request.defaultAnswers ?? {}), ...response.answers };
      const resolvedAnswers = { ...answers, ...resolved.answers };
      if (toolCallId) c.snapshots.result(snapshot, toolCallId, JSON.stringify(resolvedAnswers), { requestId: request.id, answers, resolvedAnswers });
      c.snapshots.event(snapshot, "user", `用户回答：${JSON.stringify(resolvedAnswers)}`, { requestId: request.id, answers, resolvedAnswers });
      c.snapshots.pause(snapshot, `已按你的选择保留「${riskDecision.poiName}」，自动录入保持停止。`);
      return saveResponse();
    }
    const changed = await c.deps.prepareUserInstruction?.(id, resolved.instruction, {
      selectedLabels: resolved.selectedLabels,
      selectedQuestions: resolved.selectedQuestions,
    });
    const changedIntentVersion = changed && snapshot.run ? await c.intent(id) : undefined;
    if (changedIntentVersion && snapshot.run) snapshot.run.intentVersion = changedIntentVersion;
    snapshot.pendingInput = undefined;
    const toolCallId = c.snapshots.pendingCallId(snapshot, "input_request", request.id);
    const answers = { ...(request.defaultAnswers ?? {}), ...response.answers };
    const resolvedAnswers = { ...answers, ...resolved.answers };
    if (toolCallId) c.snapshots.result(snapshot, toolCallId, JSON.stringify(resolvedAnswers), { requestId: request.id, answers, resolvedAnswers });
    c.snapshots.event(snapshot, "user", `用户回答：${JSON.stringify(resolvedAnswers)}`, { requestId: request.id, answers, resolvedAnswers });
    if (riskDecision?.action === "remove" && !changed) {
      c.snapshots.pause(snapshot, `未在当前行程找到可剔除的「${riskDecision.poiName}」绑定，自动录入保持停止。`);
      return saveResponse();
    }
    if (riskDecision?.action === "remove") {
      const previousRunId = snapshot.run?.id;
      const invalidated = invalidateApprovalsForDecisionRecheck(snapshot);
      if (invalidated) c.snapshots.event(snapshot, "approval", "方案已调整，旧确认失效；自动重新核验当前方案。", {
        approval: invalidated,
        decisionDrivenRecheck: true,
      }, previousRunId);
      snapshot.run = c.snapshots.newRun("queued");
      snapshot.run.intentVersion = changedIntentVersion ?? await c.intent(id);
      c.snapshots.event(snapshot, "user", "继续当前本地规划与资源核验：读取已保存的调整后方案，重新执行程序检查；核验通过后请求新的录入确认，确认前禁止任何 VBK 写入。", {
        preparationResume: true,
        changedApprovalRecovery: true,
        decisionDrivenRecheck: true,
      });
      c.snapshots.event(snapshot, "status", `已按确认从行程剔除所有绑定为「${riskDecision.poiName}」的条目并保留人工删除记录；正在自动重新核对调整后的方案。`, {
        domesticShortPoiRiskResolved: true,
        decisionDrivenRecheck: true,
        poiName: riskDecision.poiName,
      });
      c.snapshots.running(snapshot);
      const saved = saveResponse();
      c.loop.schedule(id);
      return saved;
    }
    c.snapshots.running(snapshot);
    const saved = saveResponse();
    c.loop.schedule(id);
    return saved;
  });
}

function matchesRejectedPresentation(write: NonNullable<AgentSnapshot["uncertainWrite"]>, input: AgentIllegalKeywordRepairInput) {
  if (write.toolCallId !== "phase:presentation" && write.toolCallId !== "write-presentation") return false;
  if (!/^产品图文接口保存失败[：:]\s*Ack=(?:Warning|Failure)[：:]\s*非法(?:词|关键词)[：:]/u.test(write.message)) return false;
  const rejected = extractSensitiveWords(write.message);
  return rejected.length > 0 && rejected.length === input.keywords.length && rejected.every(word => input.keywords.includes(word))
    && input.affectedPaths.length > 0 && input.affectedPaths.every(path => /^(?:presentation\.|\/presentation\/)/u.test(path));
}

export async function repairIllegalKeywordsCommand(c: AgentCommandContext, id: string, input: AgentIllegalKeywordRepairInput): Promise<AgentSnapshot> {
  return c.command(id, async () => {
    const text = input.content.trim();
    if (!text) return c.snapshots.load(id);
    const intentVersion = await c.intent(id);
    let snapshot = c.snapshots.load(id);
    if (!c.active.has(id) && !c.scheduled.has(id)) c.snapshots.recoverInterruptedCalls(snapshot);
    if (snapshot.uncertainWrite && !matchesRejectedPresentation(snapshot.uncertainWrite, input)) {
      throw new Error("上次写入结果尚未核对，不能用文案修复清除写入记录。");
    }
    c.snapshots.interruptStreaming(snapshot, "已由非法关键词修复任务接管。");
    c.snapshots.cancelPendingInteraction(snapshot, "非法关键词修复任务已替代此前等待中的交互。");
    if (!snapshot.run || c.snapshots.terminal(snapshot.run.status)) {
      snapshot = { ...snapshot, run: c.snapshots.newRun("queued"), pendingInput: undefined, pendingApproval: undefined };
    }
    snapshot.run!.intentVersion = intentVersion;
    snapshot.run!.error = undefined;
    c.snapshots.event(snapshot, "user", text, {
      illegalKeywordRepair: true,
      keywords: input.keywords,
      affectedPaths: input.affectedPaths,
    });
    c.snapshots.event(snapshot, "status", `已记录 VBK 文案黑名单：${input.keywords.join("、") || "见错误详情"}，开始重写图文。`, {
      illegalKeywordRepair: true,
      keywords: input.keywords,
      affectedPaths: input.affectedPaths,
    });
    snapshot.uncertainWrite = undefined;
    c.snapshots.running(snapshot);
    const saved = c.snapshots.save(snapshot);
    c.loop.schedule(id);
    return saved;
  });
}
