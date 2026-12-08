/**
 * agent/integration-setup 入口（barrel + installProductAgent）：
 *   - restore.ts：restoreExplicitOperatorDeletion + mentionsDay +
 *     restoreContextIdentifiesReceipt + restoreExplicitAlternativeSlots；
 *   - prepare-user-instruction.ts：用户明确指令（含数据风险 POI 剔除后重录）落库；
 *
 * installProductAgent 是 AgentCore 的胶水代码：
 *   - 注入 OpenAI model + tools + 各种 gate（approval precondition / finish
 *     verified / workflow replay / uncertain write reconciliation）；
 *   - 启动后返回的 cleanup 函数把 runVbkPageExclusive / productMutations /
 *     agentWriteGuard 装回 automation runner；
 *   - 不在此处做具体业务执行，只做依赖注入。
 */
import { productCoverGenerator } from "../operations/generated-cover.js";
import type { ResourceQueryOverrides } from "../planning/resource-query-overrides.js";
import type { MainIpcContext } from "../ipc/context.js";
import { aiProviderConfig, aiProviderLabel as resolveAiProviderLabel } from "../../shared/ai-provider-config.js";
import { OpenAICompatiblePlannerAdapter, planningTransportOptions } from "../planning/adapters/openai-compatible-adapter.js";
import { DbOrchestratorRuntime } from "../planning/runtime.js";
import { productNotFound } from "../infrastructure/db-errors.js";
import { AgentCore } from "./core.js";
import { SAFE_STARTUP_EXTERNAL_ACTION_BLOCK_REASON } from "./safe-startup-agent-guard.js";
import { createAgentModel } from "./agent-model-factory.js";
import { proposePoiAlternativeNames } from "../minimax/poi-alternative-names.js";
import { gatewayAttributionFields, productAttribution } from "../ai/product-attribution.js";
import { createAgentBusinessTools, agentProductVersion } from "./integration.js";
import { agentPlannerContextForRun, agentTaskContext } from "./integration-context.js";
import { agentCompletionGate, approvalForRun, buildAgentApproval, recoverEquivalentApproval } from "./integration-gates.js";
import { requestsFreshAutomationRun, requestsLegacyShellReplacement } from "./core-workflow-replay.js";
import { preparationApprovalBlockReason } from "../planning/preparation-completion.js";
import { inspectManualCoverAsset } from "../automation/manual-cover-asset.js";
import { agentApprovalScopeError, assertAgentWriteAuthorized, normalizeAgentApprovalScope } from "./integration-guard.js";
import { withDurationReplacementNotice } from "../../shared/duration-replacement.js";
import { backfillEnteredItineraryDays } from "./integration-setup/entered-days-backfill.js";
import { recordAgentUsage } from "./integration-usage.js";
import { estimateAiUsageCostCny } from "../../shared/ai-usage-cost.js";
import { refreshSatisfiedResearchTasks } from "../operations/research-refresh.js";
import { resolvedProductQuestions } from "./pending-question-reconciliation.js";
import { needsTrafficLineBackfill } from "../automation/traffic-line-backfill.js";
import { isPreparationRun } from "./preparation-run.js";
import { runQueuedApprovedWorkflow } from "./queued-approved-workflow.js";
import { prepareUserInstruction } from "./integration-setup/prepare-user-instruction.js";
import { probeInputsForProduct } from "./integration-setup/input-probe.js";
import { reconcileUncertainAgentWrite } from "./integration-setup/reconcile-uncertain-write.js";
import { handoffWizardStageRetry, prepareWizardStageRetry } from "./integration-setup/wizard-stage-retry.js";
import { countryNameCityFields } from "../../shared/destination-region.js";

export {
  restoreExplicitOperatorDeletion,
  restoreExplicitAlternativeSlots,
  mentionsDay,
} from "./integration-setup/restore.js";

/** Wire the loop now; install browser guards when Electron creates its services. */
export function installProductAgent(context: MainIpcContext, resourceQueries?: ResourceQueryOverrides,
  inspectCover: typeof inspectManualCoverAsset = inspectManualCoverAsset): () => void {
  const { db, getSettings, apiKey, productWorkflows, remoteProducts, readiness, emitProduct } = context;
  const emitAgentSnapshot = (snapshot: Parameters<NonNullable<MainIpcContext["emitAgentSnapshot"]>>[0]) => context.emitAgentSnapshot?.(snapshot);
  context.agentCore = new AgentCore({
    externalAgentActionsEnabled: context.externalAgentActionsEnabled,
    safeStartupLocalPreparationReady: (localProductId) => readiness(localProductId).ready,
    preparationProduct: (localProductId) => db.getProduct(localProductId),
    probeInputs: (localProductId) => probeInputsForProduct(context, localProductId),
    requiresCompletionVerification: (id, snapshot) => isPreparationRun(snapshot)
      && (!(db.getProduct(id)?.status === "draft_saved" && db.getProduct(id)?.productId)
        || snapshot.events.some(event => event.runId === snapshot.run?.id && event.data?.changedApprovalRecovery === true)),
    // Resolve credentials and model settings for each Agent turn. Startup remains
    // available without a key, and settings changes apply to the next request.
    modelFor: async (localProductId) => {
      const startedAt = new Date().toISOString();
      const settings = getSettings();
      const profile = aiProviderConfig(settings, settings.aiProvider);
      const key = await apiKey(settings.aiProvider);
      if (!key) throw new Error("请先在设置中配置当前 AI 服务的密钥。");
      const transport = planningTransportOptions(settings.aiProvider);
      return createAgentModel({ apiKey: key, baseUrl: profile.baseUrl, model: profile.model,
        extraParams: {
          ...(transport.extraParams ?? {}),
          ...gatewayAttributionFields(settings.aiProvider, productAttribution(db, localProductId, "chat")),
        },
        onUsage: (usage) => recordAgentUsage(db, localProductId, {
          id: crypto.randomUUID(), source: "chat.reply", stage: "agent", model: profile.model, provider: settings.aiProvider,
          status: "ok", startedAt, endedAt: new Date().toISOString(), durationMs: Date.now() - Date.parse(startedAt),
          inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null,
          totalTokens: usage.inputTokens !== undefined && usage.outputTokens !== undefined ? usage.inputTokens + usage.outputTokens : null,
          cachedTokens: usage.cachedTokens ?? null,
          estimatedCostCny: estimateAiUsageCostCny({
            model: profile.model,
            inputTokens: usage.inputTokens ?? null,
            outputTokens: usage.outputTokens ?? null,
            cachedTokens: usage.cachedTokens ?? null,
          }),
        }),
      });
    },
    tools: createAgentBusinessTools({
      resourceQueries,
      generateCover: productCoverGenerator(context, resourceQueries?.coverGenerationFetch, inspectCover),
      inspectCover,
      db,
      get browser() { return context.browser; },
      get automation() { return context.automation; },
      productWorkflows,
      productMutations: context.productMutations,
      generateStage: async (localProductId, stage, previousError) => {
        const settings = getSettings();
        const profile = aiProviderConfig(settings, settings.aiProvider);
        const key = await apiKey(settings.aiProvider);
        if (!key) throw new Error("请先配置 AI 密钥。");
        const product = db.getProduct(localProductId);
        if (!product) throw productNotFound(localProductId);
        const transport = planningTransportOptions(settings.aiProvider);
        const adapter = new OpenAICompatiblePlannerAdapter({ apiKey: key, baseUrl: profile.baseUrl, model: profile.model, ...transport,
          extraParams: { ...(transport.extraParams ?? {}), ...gatewayAttributionFields(settings.aiProvider, productAttribution(db, localProductId, "planning")) },
          presentationRejectedWords: db.listRejectedPresentationWords(), itineraryRejectedWords: db.listRejectedItineraryWords(), basicInfoRejectedWords: db.listRejectedBasicInfoWords(), provider: settings.aiProvider, recordUsage: (event) => recordAgentUsage(db, localProductId, event) });
        // The adapter owns the stage-specific function schema. Its context is
        // intentionally a single current-product snapshot for this one-shot run.
        let memoryContext;
        try {
          memoryContext = context.memoryService?.loadContextMemories({ localProductId });
        } catch {
          memoryContext = undefined;
        }
        const plannerContext = agentPlannerContextForRun(
          db, localProductId, resolveAiProviderLabel(settings), profile.model, memoryContext,
        );
        if (stage === "presentation") {
          const policyRuntime = new DbOrchestratorRuntime(
            db, context.browser, context.productMutations,
            (task) => productWorkflows.runVbkPageExclusive(task),
            undefined, undefined, resourceQueries,
          );
          plannerContext.recommendationCategoryPolicy = await policyRuntime.resolveRecommendationCategoryPolicy(localProductId);
        }
        return adapter.generateStage({ stage, context: plannerContext, previousError });
      },
      generateItineraryDayTitles: async (localProductId, requests) => (await context.aiService())
        .generateItineraryDayTitles(requests, {
          localProductId,
          productName: db.getProduct(localProductId)?.name,
          onEvent: (event) => recordAgentUsage(db, localProductId, event),
        }),
      structureDailyRoute: async (localProductId, request) => (await context.aiService())
        .generateDailyRouteStructure(request, {
          localProductId,
          productName: db.getProduct(localProductId)?.name,
          onEvent: (event) => recordAgentUsage(db, localProductId, event),
        }),
      proposePoiNames: async ({ localProductId, desired, product, context: nameContext, tried }) => {
        const settings = getSettings();
        const profile = aiProviderConfig(settings, settings.aiProvider);
        return proposePoiAlternativeNames({ apiKey: await apiKey(settings.aiProvider), baseUrl: profile.baseUrl, model: profile.model, provider: settings.aiProvider },
          { desired, product, context: nameContext, tried,
            ...(localProductId ? { usage: { localProductId, productName: db.getProduct(localProductId)?.name, stage: "planningPoiNames", onEvent: (event) => recordAgentUsage(db, localProductId, event) } } : {}) });
      },
      disambiguatePoiOption: async ({ localProductId, desired, product, candidates, context: poiContext }) => {
        const outcome = await (await context.aiService()).disambiguateOption({
          kind: "spot", desired, product, candidates, ...(poiContext ? { context: poiContext } : {}),
          usage: { localProductId, productName: db.getProduct(localProductId)?.name, stage: "planningPoiSelection" },
        });
        return { pickedText: outcome.pickedText, confidence: outcome.confidence, reasoning: outcome.reasoning };
      },
      disambiguateStationOption: async ({ localProductId, stationSubtype, desired, product, candidates }) => {
        const outcome = await (await context.aiService()).disambiguateOption({
          kind: "station", stationSubtype, desired, product, candidates,
          usage: { localProductId, productName: db.getProduct(localProductId)?.name, stage: "trafficLineStationSelection" },
        });
        return { pickedText: outcome.pickedText, reasoning: outcome.reasoning };
      },
      emitProduct,
      readiness,
    }),
    accountFor: async (localProductId) => {
      if (context.externalAgentActionsEnabled === false) throw new Error(SAFE_STARTUP_EXTERNAL_ACTION_BLOCK_REASON);
      const product = db.getProduct(localProductId);
      if (!product) throw productNotFound(localProductId);
      const remote = await remoteProducts.get(localProductId);
      const login = await productWorkflows.runVbkPageExclusive(() => context.browser.status(true));
      const accountKey = login.loginAccount?.trim() || login.accountName?.trim();
      if (!login.loggedIn || !accountKey) throw new Error("未验证当前 VBK 登录账号，不能授权或写入。");
      if (remote.vbkAccount && remote.vbkAccount !== accountKey) throw new Error("当前 VBK 账号与产品绑定账号不一致，不能授权或写入。");
      return { accountKey, productVersion: agentProductVersion(product) };
    },
    productFingerprint: async (localProductId) => agentProductVersion(db.getProduct(localProductId)!),
    countryNameCityFields: (localProductId) => countryNameCityFields(db.getProduct(localProductId)?.product),
    resolvedPendingQuestions: (localProductId, questions) => {
      const data = db.getProduct(localProductId)?.product;
      if (!data) return [];
      const inspected = inspectCover(data);
      return resolvedProductQuestions(data, questions, { manualCoverAssetReady: Boolean(inspected.asset && !inspected.issue) });
    },
    prepareUserInstruction: (localProductId, content, selection) =>
      prepareUserInstruction(context, localProductId, content, selection),
    recoverApproval: async (localProductId, snapshot) => {
      const product = db.getProduct(localProductId);
      if (!product) return undefined;
      return recoverEquivalentApproval(product, snapshot);
    },
    prepareWorkflowReplay: async (localProductId, content) => {
      productWorkflows.assertIdle(localProductId, "automation");
      await backfillEnteredItineraryDays(context, localProductId);
      const current = db.getProduct(localProductId);
      if (!current?.automation || !["succeeded", "failed"].includes(current.automation.status)) return undefined;
      const replaceUnknownShell = requestsLegacyShellReplacement(current, content);
      if (!current.productId && !replaceUnknownShell) return undefined;
      const confirmation = buildAgentApproval(current);
      return { ...confirmation, automationRunId: current.automation.id,
        automationRunStatus: current.automation.status as "failed" | "succeeded",
        summary: replaceUnknownShell
          ? `旧创建失败记录未保存携程编号，远端结果无法确认；本次明确重新创建一个草稿，保留旧失败记录，立即保存新编号，再录入全部阶段。仅保存未提审草稿，不发布。${confirmation.summary}`
          : `重新录入全部阶段，保留当前方案和 VBK 产品 ${current.productId}，最终回读后保存未提审草稿。${confirmation.summary}` };
    },
    prepareWizardStageRetry: (localProductId, phase) => prepareWizardStageRetry(context, localProductId, phase),
    /**
     * 授权交接的隐式语义（这张表决定调用方该期待什么）：
     *
     *   | 入参特征                                                                | 实际行为                                                  |
     *   | ------------------------------------------------------------------------ | --------------------------------------------------------- |
     *   | `approval.wizardStageRetry` 已设置                                       | 转交给 stage retry 路径，不进完整 worklflow              |
     *   | 远端已 succeeded 且无交通待补录 且非显式 fresh 重录                       | 仅 `completeApprovedWorkflow`（本地终态过渡，不重放 VBK）|
     *   | 其它一切（包括失败 / 续跑 / 显式 fresh 重录 / 交通待补录）                | `runQueuedApprovedWorkflow`：异步列出阶段，准备续跑     |
     *
     * 「隐式成功 dispatch」是关键设计点：远端成功可能早于 AgentCore 收到完成回调
     * 落地（用户在网页上保存草稿、桌面进程被中途打断）；启动恢复路径应补齐本地
     * 终态过渡，但**永远不要重放已经写过的阶段**，否则会重复写入 VBK。
     */
    handoffApprovedWorkflow: (localProductId, approval) => {
      if (approval.wizardStageRetry) return handoffWizardStageRetry(context, localProductId, approval);
      // A remote-successful automation can outlive an interrupted desktop
      // process before AgentCore receives its completion callback. Resume the
      // local terminal transition only; never replay completed VBK phases.
      const current = db.getProduct(localProductId);
      if (current?.automation?.status === "succeeded" && !needsTrafficLineBackfill(current)
        && !requestsFreshAutomationRun(approval, current.automation.id)) {
        void context.agentCore?.completeApprovedWorkflow(localProductId, approval.id);
        return true;
      }
      // This is intentionally detached from the Agent turn. From this point on
      // the automation runner owns phase ordering, retries and remote readback;
      // no model completion is scheduled between phase writes.
      void runQueuedApprovedWorkflow({
        id: localProductId, approval, coordinator: productWorkflows,
        snapshot: () => db.getAgentSnapshot(localProductId) ?? undefined,
        execute: () => context.automation.executeApprovedWorkflow(localProductId),
        complete: () => context.agentCore?.completeApprovedWorkflow(localProductId, approval.id),
        pause: message => context.agentCore?.pauseApprovedWorkflow(localProductId, approval.id, message),
      });
      return true;
    },
    contextFor: async (localProductId) => {
      let memoryContext;
      try {
        memoryContext = context.memoryService?.loadContextMemories({ localProductId });
      } catch {
        memoryContext = undefined;
      }
      return agentTaskContext(db, localProductId, memoryContext, readiness(localProductId));
    },
    normalizeApprovalScope: async (localProductId, scope) => {
      await backfillEnteredItineraryDays(context, localProductId);
      return normalizeAgentApprovalScope(db.getProduct(localProductId)!, scope);
    },
    completeApprovalSummary: (localProductId, scope, summary) =>
      withDurationReplacementNotice(summary, scope, db.getProduct(localProductId)),
    approvalPrecondition: async (localProductId, scope, options) => {
      const product = db.getProduct(localProductId);
      if (!product) return "产品不存在";
      const scopeError = agentApprovalScopeError(product, scope, { wizardStageRetry: options?.wizardStageRetry });
      if (scopeError) return scopeError;
      // Phase A must leave no stale research noise before the confirmation card
      // or VBK handoff. Satisfied-but-unconfirmed POI tasks would otherwise look
      // like open work while readiness already reports 100%.
      const refreshed = refreshSatisfiedResearchTasks(db, localProductId);
      const current = db.getProduct(localProductId) ?? product;
      if (refreshed.updated > 0) emitProduct(current);
      const preparationBlock = preparationApprovalBlockReason(current);
      if (preparationBlock) return preparationBlock;
      const result = readiness(localProductId);
      if (!result.ready) {
        return `本地方案尚未准备完成，不能进入 VBK 录入：${result.issues.slice(0, 3).map((item) => item.label).join("、")}`;
      }
      // Force the confirmation card to drop stale readiness issues after the
      // local plan became ready (e.g. features rewritten from object to HTML).
      const readyProduct = db.getProduct(localProductId);
      if (readyProduct) emitProduct(readyProduct);
      return undefined;
    },
    reconcileUncertainWrite: reconcileUncertainAgentWrite(context),
    // A model cannot declare the run complete after a single write. Completion
    // is accepted only from the durable automation snapshot produced after the
    // platform-side phase readbacks have converged.
    finishVerified: async (localProductId, finishContext) => {
      if (finishContext?.hadRemoteWrites) {
        const login = await productWorkflows.runVbkPageExclusive(() => context.browser.status(true));
        const remote = await remoteProducts.get(localProductId);
        const approval = approvalForRun(db.getAgentSnapshot(localProductId));
        const accountKey = login.loginAccount?.trim() || login.accountName?.trim();
        if (!login.loggedIn || !accountKey || approval?.accountKey !== accountKey || (remote.vbkAccount && remote.vbkAccount !== accountKey)) return { verified: false, message: "当前账号与本轮确认不一致，请恢复对应账号后继续核对。" };
      } else {
        await backfillEnteredItineraryDays(context, localProductId);
        // Creating a final confirmation card is still phase A: clear satisfied
        // research noise before readiness decides the plan is complete.
        const refreshed = refreshSatisfiedResearchTasks(db, localProductId);
        if (refreshed.updated > 0) {
          const next = db.getProduct(localProductId);
          if (next) emitProduct(next);
        }
      }
      const product = db.getProduct(localProductId);
      if (!product) return { verified: false, message: "产品不存在" };
      const result = agentCompletionGate(product, db.getAgentSnapshot(localProductId), readiness(localProductId), finishContext);
      if (result.verified && finishContext?.hadRemoteWrites) {
        db.setProductLifecycle(localProductId, { status: "draft_saved" });
        emitProduct(db.getProduct(localProductId)!);
      }
      return result;
    },
  }, {
    getAgentSnapshot: (localProductId) => db.getAgentSnapshot(localProductId),
    saveAgentSnapshot: (snapshot) => { db.saveAgentSnapshot(snapshot); emitAgentSnapshot(snapshot); },
  });
  return () => {
    context.automation.setRunVbkPageExclusive((task) => productWorkflows.runVbkPageExclusive(task));
    context.automation.setProductMutations(context.productMutations);
    context.automation.setAgentWriteGuard(async (localProductId, phase) => {
      const login = await context.browser.status(true);
      const product = db.getProduct(localProductId);
      if (!product || !login.loggedIn) throw new Error("请登录产品对应的 VBK 账号。");
      const remote = await remoteProducts.get(localProductId);
      assertAgentWriteAuthorized({ ...product, vbkAccount: remote.vbkAccount }, db.getAgentSnapshot(localProductId), phase,
        login.loginAccount?.trim() || login.accountName?.trim() || "");
    });
  };
}
