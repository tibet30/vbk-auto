// 编排产品规划、分阶段生成和持久化。
import {
  PLANNING_STAGES,
  PLANNING_STAGE_RETRY_LIMIT,
  type PlanningStage,
  type Planner,
  type ResearchTaskProposal,
  type PlanningSkeleton,
} from "../../shared/contracts-planning.js";
import { validateCompleteness } from "./validation.js";
import { runSingleStage, type SingleStageResult } from "./timed-stage-runner.js";
import { applyDeferredPresentationFailure, createInitialState, finalizeRun } from "./plan-orchestrator/result.js";
import { enrichItineraryPois } from "./poi-enrichment.js";
import { syncInitialTrafficLineAvailability } from "./traffic-line-availability.js";
import { revalidateCompletedState } from "./validation-rewind.js";
import { logRunEnd, logRunStart, logStageEnd, logStageStart } from "./log.js";
import type {
  OrchestratorRunResult,
  OrchestratorOptions,
  GenerationStateStore,
  OrchestratorRuntime,
} from "./types.js";

export type {
  OrchestratorRunResult,
  OrchestratorOptions,
  GenerationStateStore,
  OrchestratorRuntime,
};

export interface RunPlanArgs {
  localProductId: string;
  skeleton: PlanningSkeleton;
  store: GenerationStateStore;
  runtime: OrchestratorRuntime;
  planner: Planner;
  providerLabel?: string;
  options?: OrchestratorOptions;
}

export async function runPlan(args: RunPlanArgs): Promise<OrchestratorRunResult> {
  const opts = args.options ?? {};
  const stageRetryLimit = opts.stageRetryLimit ?? PLANNING_STAGE_RETRY_LIMIT;
  const enforceValidation = opts.enforceValidation !== false;

  let state = (await args.store.load(args.localProductId)) ?? createInitialState(args.localProductId, opts.providerLabel);

  logRunStart("runPlan 进入", {
    localProductId: args.localProductId,
    providerLabel: args.providerLabel,
    currentStage: state.currentStage,
    completedStages: state.completedStages.join(","),
    status: state.status,
  });

  if (state.status === "completed") {
    state = await revalidateCompletedState({ state, skeleton: args.skeleton, runtime: args.runtime });
    if (state.status === "needs_user") state.status = "pending";
    await args.store.save(state);
  }

  let startIndex = PLANNING_STAGES.indexOf(state.currentStage);
  if (startIndex < 0) startIndex = 0;
  let skippedFromCurrent = 0;
  while (startIndex < PLANNING_STAGES.length && state.completedStages.includes(PLANNING_STAGES[startIndex])) {
    skippedFromCurrent += 1;
    startIndex += 1;
  }
  if (skippedFromCurrent > 0) {
    logRunStart(`续跑跳过 ${skippedFromCurrent} 个已完成阶段`, {
      localProductId: args.localProductId,
      providerLabel: args.providerLabel,
      skippedStages: PLANNING_STAGES.slice(0, skippedFromCurrent).join(","),
      resumeStage: PLANNING_STAGES[startIndex] ?? "<none>",
    });
  }
  if (startIndex >= PLANNING_STAGES.length) {
    state = await revalidateCompletedState({ state, skeleton: args.skeleton, runtime: args.runtime });
    await args.store.save(state);
    if (state.status === "needs_user") {
      logRunEnd("续跑走到末尾但 deep validation 发现 invalid，回退 needs_user", { localProductId: args.localProductId, providerLabel: args.providerLabel, status: state.status });
      return finalizeRun(state, await args.runtime.loadAcceptedModules(args.localProductId));
    }
    const existingTasks = await args.runtime.loadExistingResearchTasks(args.localProductId);
    const persistedTaskKeys = new Set(existingTasks.map((task) => `${task.type}::${task.label}`));
    const poiResearchTasks = await enrichItineraryPois({
      localProductId: args.localProductId,
      destination: args.skeleton.destination,
      runtime: args.runtime,
      persistedTaskKeys,
      reviewCompletePois: true,
    });
    await syncInitialTrafficLineAvailability(args.localProductId, args.runtime);
    state.status = "completed";
    await args.store.save(state);
    logRunEnd("续跑走到末尾确认 completed", { localProductId: args.localProductId, providerLabel: args.providerLabel, status: state.status });
    return finalizeRun(state, await args.runtime.loadAcceptedModules(args.localProductId), poiResearchTasks);
  }

  state.status = "running";
  state.currentStage = PLANNING_STAGES[startIndex];
  logStageStart("续跑起点", { localProductId: args.localProductId, stage: state.currentStage, completedStages: state.completedStages.join(","), providerLabel: args.providerLabel });
  await args.store.save(state);

  const existingTasks = await args.runtime.loadExistingResearchTasks(args.localProductId);
  const history = await args.runtime.loadHistory(args.localProductId);
  const accumulatedResearchTasks: ResearchTaskProposal[] = [];
  let deferredPresentationFailure: SingleStageResult | undefined;

  if (state.completedStages.includes("itinerary")) {
    const persistedTaskKeys = new Set(existingTasks.map((task) => `${task.type}::${task.label}`));
    accumulatedResearchTasks.push(...await enrichItineraryPois({
      localProductId: args.localProductId,
      destination: args.skeleton.destination,
      runtime: args.runtime,
      persistedTaskKeys,
      reviewCompletePois: true,
    }));
    await syncInitialTrafficLineAvailability(args.localProductId, args.runtime);
  }

  for (let i = startIndex; i < PLANNING_STAGES.length; i += 1) {
    const stage = PLANNING_STAGES[i];
    if (state.completedStages.includes(stage)) continue;
    if (stage === "validation" && deferredPresentationFailure) {
      state = applyDeferredPresentationFailure(state, deferredPresentationFailure, deferredPresentationFailure.status);
      await args.store.save(state);
      logRunEnd("runPlan 跳过 validation，回到 presentation 待处理", { localProductId: args.localProductId, providerLabel: args.providerLabel, status: state.status });
      return finalizeRun(state, await args.runtime.loadAcceptedModules(args.localProductId), accumulatedResearchTasks);
    }
    if (stage === "presentation" && !state.completedStages.includes("commercial")) {
      const parallelStages = (["presentation", "commercial"] as const).filter((s) => !state.completedStages.includes(s));
      let writeTail = Promise.resolve();
      const parallelRuntime = Object.create(args.runtime) as OrchestratorRuntime;
      Object.assign(parallelRuntime, {
        writeModule: async (...writeArgs: Parameters<OrchestratorRuntime["writeModule"]>) => {
          let resolveResult!: (value: Awaited<ReturnType<OrchestratorRuntime["writeModule"]>>) => void;
          const resultPromise = new Promise<Awaited<ReturnType<OrchestratorRuntime["writeModule"]>>>(resolve => { resolveResult = resolve; });
          writeTail = writeTail.then(async () => resolveResult(await args.runtime.writeModule(...writeArgs)));
          return resultPromise;
        },
      });
      const parallelResults = await Promise.all(parallelStages.map((s) => runSingleStage({
        stage: s, state, skeleton: args.skeleton, planner: args.planner, runtime: parallelRuntime,
        retryLimit: stageRetryLimit, history, existingTasks, providerLabel: args.providerLabel,
      })));
      let failed: { stage: PlanningStage; result: SingleStageResult } | undefined;
      for (let n = 0; n < parallelResults.length; n += 1) {
        const result = parallelResults[n];
        const parallelStage = parallelStages[n];
        state = { ...state, stages: [
          ...state.stages.filter(entry => entry.stage !== parallelStage),
          ...result.state.stages.filter(entry => entry.stage === parallelStage),
        ] };
        for (const t of result.researchTasks) accumulatedResearchTasks.push(t);
        if (result.status === "needs_user" || result.status === "failed") failed = { stage: parallelStage, result };
        else state.completedStages = Array.from(new Set([...state.completedStages, parallelStage]));
        state.lastAssistantReply = result.assistantReply;
        state.lastModuleSummary = [...result.accepted, ...result.rejected];
        state.lastMissingSummary = result.rejected.filter((m) => m.status === "missing").map((m) => m.module);
      }
      if (failed?.stage === "presentation" && state.completedStages.includes("commercial")) {
        deferredPresentationFailure = failed.result;
        state = applyDeferredPresentationFailure(state, deferredPresentationFailure, "running");
      } else {
        state.currentStage = failed ? failed.stage : "research";
        state.status = failed ? failed.result.status : "running";
      }
      await args.store.save(state);
      if (failed && !deferredPresentationFailure) return finalizeRun(state, await args.runtime.loadAcceptedModules(args.localProductId), accumulatedResearchTasks);
      i += 1;
      continue;
    }
    const result = await runSingleStage({
      stage,
      state,
      skeleton: args.skeleton,
      planner: args.planner,
      runtime: args.runtime,
      retryLimit: stageRetryLimit,
      history,
      existingTasks,
      providerLabel: args.providerLabel,
    });
    state = result.state;
    for (const t of result.researchTasks) accumulatedResearchTasks.push(t);
    if (result.status === "needs_user" || result.status === "failed") {
      if (stage === "presentation" && state.completedStages.includes("commercial")) {
        deferredPresentationFailure = result;
        state = applyDeferredPresentationFailure(state, deferredPresentationFailure, "running");
        await args.store.save(state);
        continue;
      }
      await args.store.save(state);
      logRunEnd("runPlan 提前结束于 mid-stage", { localProductId: args.localProductId, providerLabel: args.providerLabel, stage, status: result.status, acceptedCount: result.accepted.length, rejectedCount: result.rejected.length });
      return finalizeRun(state, await args.runtime.loadAcceptedModules(args.localProductId), accumulatedResearchTasks);
    }
    state.completedStages = Array.from(new Set([...state.completedStages, stage]));
    state.currentStage = PLANNING_STAGES[Math.min(i + 1, PLANNING_STAGES.length - 1)];
    state.status = "running";
    state.lastAssistantReply = result.assistantReply;
    state.lastModuleSummary = [...result.accepted, ...result.rejected];
    state.lastMissingSummary = result.rejected.filter((m) => m.status === "missing").map((m) => m.module);
    if (stage === "itinerary" || stage === "commercial") {
      await syncInitialTrafficLineAvailability(args.localProductId, args.runtime);
    }
    await args.store.save(state);
    logStageEnd("阶段已接受，写入 completedStages", { localProductId: args.localProductId, stage, acceptedCount: result.accepted.length, rejectedCount: result.rejected.length });
    if (stage === "research" && deferredPresentationFailure) {
      state = applyDeferredPresentationFailure(state, deferredPresentationFailure, deferredPresentationFailure.status);
      await args.store.save(state);
      logRunEnd("runPlan 完成 research 后回到 presentation 待处理", { localProductId: args.localProductId, providerLabel: args.providerLabel, status: state.status, researchTasks: accumulatedResearchTasks.length });
      return finalizeRun(state, await args.runtime.loadAcceptedModules(args.localProductId), accumulatedResearchTasks);
    }
  }

  const accepted = await args.runtime.loadAcceptedModules(args.localProductId);
  const validation = validateCompleteness({ acceptedModules: accepted });
  if (enforceValidation && !validation.complete) {
    state.status = "needs_user";
  } else {
    state.status = "completed";
  }
  await args.store.save(state);
  logRunEnd("runPlan 全流程完成", { localProductId: args.localProductId, providerLabel: args.providerLabel, status: state.status, complete: validation.complete });
  return finalizeRun(state, accepted, accumulatedResearchTasks);
}
