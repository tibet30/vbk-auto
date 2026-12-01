import { getVbkRequestPage } from "../infrastructure/vbk-request-page.js";
import { productJsonSaveStatus } from "../operations/product-json-save-policy.js";
import { logInfo, logWarn } from "../../shared/log-timestamp.js";
import type { AiUsageEvent, ManualReviewFieldInput } from "../../shared/contracts.js";
import { parseProduct } from "../automation/schema/schema.js";
import { resolveVehicleResource } from "../operations/vehicle-resource.js";
import { resolveHotelResource } from "../operations/hotel-resource.js";
import { applyManualReviewField } from "../operations/manual-review-field.js";
import { manualReviewSavePolicy } from "../operations/manual-review-save-policy.js";
import { refreshSatisfiedResearchTasks, shouldSyncConfirmedResearchTasks } from "../operations/research-refresh.js";
import { syncConfirmedResearchTasksToRemote } from "../operations/research-task-remote-sync.js";
import { productNotFound } from "../infrastructure/db-errors.js";
import { secureIpcMain as ipcMain } from "../infrastructure/ipc-sender.js";
import { assertTrustedSender } from "../infrastructure/ipc-sender.js";
import { flushProductAiUsage } from "../ai/flush-product-ai-usage.js";
import { recordAgentUsage } from "../agent/integration-usage.js";
import { getCtripSightAvailability } from "../infrastructure/ctrip-sight-availability.js";
import { clearReappearedTrustedOperatorItineraryRemovals, sameTrustedOperatorItineraryRemovals } from "../../shared/trusted-operator-itinerary-removals.js";
import { reconcileOperatorItineraryKindsFromProduct } from "../../shared/operator-itinerary-kinds.js";
import type { MainIpcContext } from "./context.js";
import { canonicalJson } from '../../shared/product-storage-projection.js';
import { platformResourceGateway } from '../infrastructure/platform-resource-gateway.js';
import { suggestPoiDetail } from "../infrastructure/poi-suggest.js";
import { verifyManualPoiSelection } from "../operations/manual-review-poi-selection.js";
import { sanitizeAgentSnapshot } from "../../shared/agent-snapshot-sanitize.js";
import { extractProductDocument, discussProductDocument } from "../planning/product-document.js";
import { optimizeProductIdea } from "../planning/product-idea-optimizer.js";
import { hasUnverifiedPoiSpot, removePoiIssueSpots } from "../operations/poi-issue-removal.js";
import type { PoiIssueDeleteTarget } from "../../shared/poi-issue-delete.js";

async function reconcileSavedProductQuestion(context: MainIpcContext, id: string): Promise<void> {
  try {
    await context.agentCore?.reconcilePendingInput(id);
  } catch (error) {
    // The product was already committed. Keep its save response truthful; the
    // next Agent read will retry reconciliation against the persisted value.
    logWarn("[products] pending Agent question reconciliation failed", { localProductId: id, error });
  }
}

export function registerProductAiIpc(context: MainIpcContext): void {
  const { db, emitProduct, readiness, getSettings, aiService, productMutations, remoteProducts, broadcastProduct } = context;

  ipcMain.handle("document:extract", (_event, name: string, bytes: Uint8Array) => extractProductDocument(name, bytes));
  ipcMain.handle("document:discuss", async (_event, input) => {
    await context.desktopAccess.assertAllowed("使用 AI 文档对话");
    return discussProductDocument(context, input);
  });

  ipcMain.handle("ai:optimizeProductIdea", async (event, input) => {
    // 会用本机 API Key 把用户输入发给第三方 AI，只允许受信任的应用窗口调用。
    assertTrustedSender(event, "ai:optimizeProductIdea");
    await context.desktopAccess.assertAllowed("使用 AI 优化产品想法");
    return optimizeProductIdea(context, input);
  });

  ipcMain.handle("products:readiness", (_event, id: string) => readiness(id));
  ipcMain.handle("products:updateProductJson", async (_event, id: string, json: string) => {
    await context.desktopAccess.assertAllowed("修改产品 JSON");
    context.productWorkflows.assertIdle(id, "manual");
    const product = db.getProduct(id);
    if (!product) throw productNotFound(id);
    let next: Record<string, unknown>;
    try { next = JSON.parse(json); } catch { throw new Error("产品 JSON 无法解析，请检查格式。"); }
    if (!sameTrustedOperatorItineraryRemovals(product.product, next)) {
      throw new Error("运营删除凭证只能通过每日行程的手动删除操作生成或保留。");
    }
    // A visible, exact slot re-add is an operator change of mind. Revoke only
    // that receipt before validation; raw JSON can never create or alter one.
    clearReappearedTrustedOperatorItineraryRemovals(next);
    // 同理：原始 JSON 里把条目类型改回「景点」也是一次显式决定，凭证跟随它，
    // 否则下一次生成会按旧凭证把类型又还原成自由活动/其他。
    reconcileOperatorItineraryKindsFromProduct(next);
    parseProduct(next);
    const saved = productMutations.commands.replaceFull({ localProductId: id, source: 'user',
      expectedVersion: product.productJsonVersion ?? 0 }, next, {
      status: productJsonSaveStatus(product.product, next, product.status),
      allowMeetingCityCorrection: true,
      preserveVerifiedItineraryPois: false,
      allowItineraryRemovalRestore: true,
      // 原始 JSON 不能创建受控凭证：新增的 POI 绑定必须走景点选择器，否则会留下
      // 「已绑定、任务不结清」；这里显式拒绝并提示，而不是静默保留或静默剥离。
      rejectUnreceiptedPoi: true,
    });
    await reconcileSavedProductQuestion(context, id);
    return saved;
  });

  // Manual review fields are validated against their whitelist and committed
  // together with any research tasks they satisfy.
  ipcMain.handle("products:updateReviewField", async (event, id: string, input: ManualReviewFieldInput) => {
    assertTrustedSender(event, "products:updateReviewField");
    await context.desktopAccess.assertAllowed("修改产品字段");
    context.productWorkflows.assertIdle(id, "manual");
    const product = db.getProduct(id);
    if (!product) throw productNotFound(id);
    let verifiedInput = input;
    if (input.field === "itinerarySpotPoi") {
      const detail = await context.productWorkflows.runVbkPageExclusive(async () =>
        suggestPoiDetail(await getVbkRequestPage(context.browser), input.poiName, {
          destinationCity: String((product.product.basicInfo as Record<string, unknown> | undefined)?.destinationCity ?? ""),
          province: String((product.product.basicInfo as Record<string, unknown> | undefined)?.province ?? ""),
        }));
      const verifiedPoiInput = verifyManualPoiSelection(product.product, input, detail);
      verifiedInput = verifiedPoiInput;
      const availability = await context.productWorkflows.runVbkPageExclusive(() =>
        getCtripSightAvailability(context.browser, verifiedPoiInput.poiId, db));
      if (availability.status === "suspended") {
        throw new Error(`“${verifiedPoiInput.poiName}”在携程景点详情中标记为${availability.openStatus}，不能加入行程。`);
      }
    }
    const next = applyManualReviewField(product.product, verifiedInput);
    const policy = manualReviewSavePolicy(product.status);
    if (policy.requireCompleteProduct) parseProduct(next);
    const beforeConfirmed = new Set(product.researchTasks.filter(task => task.state === 'confirmed').map(task => task.id));
    const saved = productMutations.commands.manualField({ localProductId: id, source: 'user',
      expectedVersion: product.productJsonVersion ?? 0 }, verifiedInput, { status: policy.nextStatus });
    // 人工选点的凭证与决策门 task 结清已收进 manualField 命令（同一事务），这里
    // 只负责把本次结果同步到远端。不要再在 IPC 层补一遍取证/结清：那正是过去
    // 「绑定写了、任务没结」在各入口反复复发的来源。
    const confirmedTaskIds = saved.researchTasks.filter(task => task.state === 'confirmed' && !beforeConfirmed.has(task.id)).map(task => task.id);
    let resultProduct = saved;
    try {
      resultProduct = await syncConfirmedResearchTasksToRemote({
        db,
        remote: remoteProducts,
        localProductId: id,
        broadcast: broadcastProduct,
      });
    } catch (error) {
      logWarn("[products:updateReviewField] remote sync failed after local commit", { localProductId: id, error });
      resultProduct = db.getProduct(id) ?? saved;
    }
    await reconcileSavedProductQuestion(context, id);
    if (confirmedTaskIds.length > 0) {
      logInfo("[products:updateReviewField] sync-confirmed research task", {
        localProductId: id,
        field: verifiedInput.field,
        confirmedTaskIds,
      });
    }
    broadcastProduct(resultProduct);
    emitProduct(resultProduct);
    return resultProduct;
  });

  // Released renderers may still call these channels. They now delegate to the
  // same durable Agent state machine used by the current conversation UI.
  ipcMain.handle("ai:send", async (_event, localProductId: string, content: string) => {
    if (!context.agentCore) throw new Error("Agent 服务尚未就绪，请重启应用后重试。");
    await context.desktopAccess.assertAllowed("与 AI 继续对话");
    context.memoryService?.captureExplicitFromUserMessage(content, {
      localProductId,
      sourceKind: "ai:user",
    });
    const snapshot = await context.agentCore.send(localProductId, content);
    const safe = sanitizeAgentSnapshot(snapshot);
    context.emitAgentSnapshot?.(safe);
    return safe;
  });
  ipcMain.handle("ai:cancel", async (_event, localProductId: string) => {
    if (!context.agentCore) throw new Error("Agent 服务尚未就绪，请重启应用后重试。");
    const snapshot = await context.agentCore.pause(localProductId);
    context.emitAgentSnapshot?.(snapshot);
    return { cancelled: snapshot.run?.status === "paused" };
  });

  ipcMain.handle("ai:regenerate", async (_event, localProductId: string, field: string) => {
    if (field !== "subtitle") {
      throw new Error("AI 字段级重新生成目前仅支持副标题，请回到对话面板继续沟通。");
    }
    await context.desktopAccess.assertAllowed("使用 AI 重新生成字段");
    const product = db.getProduct(localProductId);
    if (!product) throw productNotFound(localProductId);
    return context.productWorkflows.runExclusive(localProductId, "ai", async () => {
      const turnSettings = getSettings();
      const service = await aiService(turnSettings);
      const usageEvents: AiUsageEvent[] = [];
      const subtitle = await service.regenerateSubtitle({
        product: product.product,
        usage: { localProductId, productName: product.name, onEvent: (event) => usageEvents.push(event) },
      });
      if (usageEvents.length > 0) {
        usageEvents.forEach((event) => recordAgentUsage(db, localProductId, event));
        await flushProductAiUsage({
          remote: remoteProducts,
          localProductId,
          events: usageEvents,
          importSnapshot: (snapshot) => db.importProductSnapshot(snapshot),
          broadcast: broadcastProduct,
        });
        const snapshot = db.getAgentSnapshot(localProductId);
        if (snapshot) context.emitAgentSnapshot?.(snapshot);
      }
      logInfo("[ai:regenerate] subtitle candidate generated", { localProductId, provider: turnSettings.aiProvider });
      return subtitle;
    });
  });

  ipcMain.handle("research:accept", async (_event, localProductId: string, taskId: string, note?: string) => {
    db.markResearchAccepted(localProductId, taskId, note);
    const product = await syncConfirmedResearchTasksToRemote({
      db,
      remote: remoteProducts,
      localProductId,
      broadcast: broadcastProduct,
    });
    return { accepted: true, product };
  });
  ipcMain.handle("research:removePoiIssue", async (event, localProductId: string, target: PoiIssueDeleteTarget) => {
    assertTrustedSender(event, "research:removePoiIssue");
    context.productWorkflows.assertIdle(localProductId, "manual");
    const product = db.getProduct(localProductId);
    if (!product) throw productNotFound(localProductId);
    const taskId = target && "taskId" in target ? target.taskId : undefined;
    const task = taskId ? product.researchTasks.find((item) => item.id === taskId) : undefined;
    if (taskId && !task) throw new Error("待处理事项不存在或已处理。");
    const removal = removePoiIssueSpots(product.product, task, target ?? {});
    if (task && hasUnverifiedPoiSpot(removal.product, removal.names)) {
      throw new Error("同名景点仍有未核验项，已保留该待处理事项。");
    }
    let saved = product;
    if (removal.removed.length > 0) {
      saved = db.replaceProductAndSatisfyResearchTasks(localProductId, removal.product, {
        expectedVersion: product.productJsonVersion ?? 0,
        note: "运营已删除 POI 待处理项，并同步移除对应行程景点。",
        researchEvidenceTitle: "[itinerary-operator:removed] 运营已删除 POI 待处理项并移除对应行程景点",
        source: "user",
      }).product;
    }
    if (task && !saved.researchTasks.some((item) => item.id === task.id && (item.state === "confirmed" || item.state === "resolved"))) {
      db.markResearchTasksSatisfied(localProductId, [task.id], removal.removed.length > 0
        ? "[itinerary-operator:removed] 运营已删除 POI 待处理项并移除对应行程景点"
        : "[poi-issue:deleted] 运营已删除待处理项；当前行程不含该景点");
    }
    const finalProduct = await syncConfirmedResearchTasksToRemote({
      db, remote: remoteProducts, localProductId, broadcast: broadcastProduct,
    });
    broadcastProduct(finalProduct);
    emitProduct(finalProduct);
    return {
      product: finalProduct,
      readiness: readiness(localProductId),
      removedNames: removal.removed.map((item) => item.name),
      resolvedTaskIds: task ? [task.id] : [],
    };
  });
  ipcMain.handle("research:refreshIssues", async (_event, localProductId: string) => {
    const product = db.getProduct(localProductId);
    if (!product) throw productNotFound(localProductId);
    const result = refreshSatisfiedResearchTasks(db, localProductId);
    const next = shouldSyncConfirmedResearchTasks(result)
      ? await syncConfirmedResearchTasksToRemote({
        db,
        remote: remoteProducts,
        localProductId,
        broadcast: broadcastProduct,
      })
      : db.getProduct(localProductId)!;
    return { ...result, product: next, readiness: readiness(localProductId) };
  });
  ipcMain.handle("research:vehicleResource", (_event, localProductId: string, taskId?: string) =>
    context.productWorkflows.runExclusive(localProductId, "resource", () =>
      context.productWorkflows.runVbkPageExclusive(async () => {
        const product = db.getProduct(localProductId);
        if (!product) throw productNotFound(localProductId);
        const result = await platformResourceGateway(db, localProductId).query('vehicle_groups', product.product.operations,
          async () => resolveVehicleResource(await getVbkRequestPage(context.browser), product));
        productMutations.commands.mergeChanges(localProductId, product, result.product, 'resource', { status: "review", notify: false }, {
          queryPath: ['operations'], queryFingerprint: canonicalJson(product.product.operations),
          targetPath: ['operations', 'vehicleResource'], targetFingerprint: canonicalJson((product.product.operations as Record<string, unknown>)?.vehicleResource),
        });
        if (result.resolved && taskId) {
          await syncConfirmedResearchTasksToRemote({ db, remote: remoteProducts, localProductId, broadcast: broadcastProduct });
        }
        const message = result.resolved
          ? `已完成用车估算和 VBK 资源组匹配：${result.note}`
          : `用车建议价已保留，但 VBK 资源组暂未匹配成功：${result.note}`;
        db.addMessage(localProductId, "assistant", message, result.resolved ? "succeeded" : "failed");
        emitProduct(db.getProduct(localProductId)!);
        return result.resolved;
      })));
  ipcMain.handle("research:hotelResource", (_event, localProductId: string, taskId?: string) =>
    context.productWorkflows.runExclusive(localProductId, "resource", () =>
      context.productWorkflows.runVbkPageExclusive(async () => {
        const product = db.getProduct(localProductId);
        if (!product) throw productNotFound(localProductId);
        const result = await resolveHotelResource(undefined, product);
        productMutations.commands.mergeChanges(localProductId, product, result.product, 'resource', { status: "review", notify: false }, {
          queryPath: ['operations'], queryFingerprint: canonicalJson(product.product.operations),
          targetPath: ['operations', 'hotelResource'], targetFingerprint: canonicalJson((product.product.operations as Record<string, unknown>)?.hotelResource),
        });
        if (taskId) {
          await syncConfirmedResearchTasksToRemote({ db, remote: remoteProducts, localProductId, broadcast: broadcastProduct });
        }
        db.addMessage(localProductId, "assistant", `已配置酒店规则：${result.note}`, "succeeded");
        emitProduct(db.getProduct(localProductId)!);
        return result.resolved;
      })));
}
