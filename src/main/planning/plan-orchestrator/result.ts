// 规划编排的结果组装：延后处理 presentation 失败、把持久化状态转成对外结果、生成初始状态。
import type { PlanningGenerationState, PlanningModule, ResearchTaskProposal } from "../../../shared/contracts-planning.js";
import { validateCompleteness } from "../validation.js";
import { composeAssistantReply } from "../replies.js";
import type { SingleStageResult } from "../timed-stage-runner.js";
import type { OrchestratorRunResult } from "../types.js";

export function applyDeferredPresentationFailure(
  state: PlanningGenerationState,
  failure: SingleStageResult,
  status: PlanningGenerationState["status"],
): PlanningGenerationState {
  return {
    ...state,
    currentStage: "presentation",
    status,
    lastAssistantReply: failure.assistantReply,
    lastModuleSummary: [...failure.accepted, ...failure.rejected],
    lastMissingSummary: failure.rejected.filter((m) => m.status === "missing").map((m) => m.module),
  };
}

/**
 * 把最终 state 转为对外 OrchestratorRunResult：
 *   - 用 validation 决定 accepted / rejected；
 *   - composeAssistantReply 生成中文 assistant 回复；
 *   - status 随 state.status 映射为 completed / failed / needs_user。
 */
export async function finalizeRun(state: PlanningGenerationState, acceptedModules: readonly PlanningModule[], researchTasks: ResearchTaskProposal[] = []): Promise<OrchestratorRunResult> {
  const validation = validateCompleteness({ acceptedModules });
  const nowIso = new Date().toISOString();
  const accepted: OrchestratorRunResult["accepted"] = validation.accepted.map((m) => ({
    module: m.module,
    status: "accepted",
    writePath: m.writePath,
    acceptedFields: m.acceptedFields,
    missingFields: m.missingFields,
    updatedAt: nowIso,
  }));
  const rejected: OrchestratorRunResult["rejected"] = validation.missing.map((m) => ({
    module: m.module,
    status: m.status === "missing" ? "missing" : "rejected",
    reason: m.reason,
    writePath: m.writePath,
  }));
  return {
    state,
    accepted,
    rejected,
    researchTasks,
    status: state.status === "completed" ? "completed" : state.status === "failed" ? "failed" : "needs_user",
    assistantReply: composeAssistantReply(state, validation.accepted, validation.missing),
  };
}

/**
 * 生成一份全新 PlanningGenerationState：起点是 skeleton，未完成任何阶段，状态 pending。
 * resumeAt 为当前 ISO 时间，providerLabel 透传供 UI 顶部展示。
 */
export function createInitialState(localProductId: string, providerLabel?: string): PlanningGenerationState {
  return {
    localProductId,
    currentStage: "skeleton",
    completedStages: [],
    stages: [],
    status: "pending",
    resumeAt: new Date().toISOString(),
    providerLabel,
  };
}
