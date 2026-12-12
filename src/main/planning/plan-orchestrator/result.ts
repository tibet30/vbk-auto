// 组装规划状态、校验结果和运营可见回复。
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
