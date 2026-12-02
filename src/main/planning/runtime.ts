import { platformResourceGateway } from "../infrastructure/platform-resource-gateway.js";
import type { ResourceQueryOverrides } from './resource-query-overrides.js';
/**
 * 把规划子系统接到现有 VbkDatabase 的胶水代码（barrel）：
 *   - DbGenerationStateStore：把 PlanningGenerationState 存到 planning_generation 表；
 *   - DbOrchestratorRuntime：写产品模块、添加 research tasks、读历史 / 产品快照、
 *     从持久化产品反推「哪个模块已落地」；
 *   - province-scope.ts：省级地名归一 + 省级目的地接受度 + 跨区 POI 主城市解析；
 *   - basic-merges.ts：basicInfo / presentation / skeleton（operations）写入前
 *     对象级 merge；alignProvinceLevelBasicCities：skeleton 写入后把省级
 *     destinationCity 同步到 pickupCity。
 *
 * 这里不包含 provider / model 判断；调用方在 main.ts 里根据 settings 决定
 * 使用哪个 adapter。
 */

import type { VbkDatabase } from "../infrastructure/database/database.js";
import type { VbkBrowser } from "../infrastructure/vbk-browser.js";
import { ProductMutationService } from "../application/product-mutation-service.js";
import { getCtripSightAvailability, getCtripSightAvailabilities } from "../infrastructure/ctrip-sight-availability.js";
import { suggestPoi, suggestPoiDetail } from "../infrastructure/poi-suggest.js";
import { getVbkRequestPage } from "../infrastructure/vbk-request-page.js";
import { queryRecommendationCategoryPolicy } from "../infrastructure/vbk-recommendation-category-policy.js";
import { applyProductPatchSafe } from "../operations/product-patch.js";
import { injectAccountButler } from "../operations/account-butler-inject.js";
import { applyManualReviewField } from "../operations/manual-review-field.js";
import { resolvePlanningPoiAutoSelection, type PoiAutoDisambiguator } from "./poi-auto-selection.js";
import { historicalConfirmedPoiId } from "./historical-poi-selection.js";
import { widenPoiSearch, type PoiNameProposer } from "./poi-alternative-search.js";
import { originalOvernightRoute } from "../../shared/original-itinerary-route.js";
import { mergePoiAdjudications } from "../../shared/poi-adjudication-receipt.js";
import { planningWriteContractError } from "./itinerary-input-contract.js";
import { extractLockedConstraints } from "../agent/prompt-helpers.js";
import type { TrafficLineConfig, TrafficLineEndpointAvailability } from "../../shared/contracts-traffic-line.js";
import type {
  GenerationStateStore,
  OrchestratorRuntime,
  VerifiedPoiMapping,
} from "./types.js";
import type {
  PlanningGenerationState,
  PlanningModule,
  ResearchTaskProposal,
} from "../../shared/contracts-planning.js";
import { isProductForm } from "../../shared/product-form.js";
import { PRODUCT_FORM_PATTERN_IDS } from "../../shared/recommendation-category-policy.js";
import { unavailableRecommendationCategories } from "../../shared/recommendation-category-policy.js";
import { detectAcceptedModulesFromProduct, itineraryPoisAreComplete } from "./runtime-accepted-modules.js";
import { isAcceptablePlanningRegionName, isProvinceLevelName, normaliseProvinceName, resolveTravelScope } from "./runtime/province-scope.js";
import {
  alignProvinceLevelBasicCities,
  mergeBasicInfo,
  mergePresentation,
  mergeSkeletonOperationsLocal,
  readValidProductButler,
} from "./runtime/basic-merges.js";

// Keep the historical runtime barrel imports stable while the implementation
// lives in runtime-accepted-modules.ts.
export { detectAcceptedModulesFromProduct, itineraryPoisAreComplete } from "./runtime-accepted-modules.js";

export {
  isAcceptablePlanningRegionName,
  isProvinceLevelName,
  normaliseProvinceName,
  resolveTravelScope,
} from "./runtime/province-scope.js";

export class DbGenerationStateStore implements GenerationStateStore {
  constructor(
    private readonly db: VbkDatabase,
    private readonly onSaved?: (state: PlanningGenerationState) => void,
  ) {}
  async load(localProductId: string): Promise<PlanningGenerationState | undefined> {
    return this.db.loadPlanningState(localProductId);
  }
  async save(state: PlanningGenerationState): Promise<void> {
    this.db.savePlanningState(state);
    this.onSaved?.(state);
  }
}

export class DbOrchestratorRuntime implements OrchestratorRuntime {
  private readonly productMutations: ProductMutationService;

  constructor(
    private readonly db: VbkDatabase,
    private readonly browser?: VbkBrowser,
    productMutations?: ProductMutationService,
    private readonly runVbkPageExclusive?: <T>(task: () => Promise<T>) => Promise<T>,
    private readonly trafficLineAvailabilityResolver?: (localProductId: string) => Promise<TrafficLineEndpointAvailability | null>,
    private readonly poiDisambiguate?: PoiAutoDisambiguator,
    private readonly resourceQueries?: ResourceQueryOverrides,
    /** 境外景点原名查不到时，让 AI 给出同一地点的其他名称；未配置时保持只按原名搜索。 */
    private readonly poiNameProposer?: PoiNameProposer,
  ) {
    this.productMutations = productMutations ?? new ProductMutationService(db);
  }

  async resolveRecommendationCategoryPolicy(localProductId: string) {
    const product = this.db.getProduct(localProductId);
    if (!product) throw new Error("产品不存在，无法读取推荐理由类别策略。");
    const form = (product.product.sales as { productForm?: unknown } | undefined)?.productForm;
    if (!isProductForm(form)) throw new Error("产品形态未确定，无法读取推荐理由类别策略。");
    return platformResourceGateway(this.db, localProductId).query(
      "recommendation_category_policy",
      { productForm: form, productPatternId: PRODUCT_FORM_PATTERN_IDS[form], inputLocale: "zh-CN" },
      async () => {
        if (this.resourceQueries?.recommendationCategoryPolicy) {
          return this.resourceQueries.recommendationCategoryPolicy(form);
        }
        if (!this.browser) throw new Error("VBK 会话不可用，无法读取推荐理由类别策略。");
        const run = async () => queryRecommendationCategoryPolicy(
          await getVbkRequestPage(this.browser!),
          { productPatternId: PRODUCT_FORM_PATTERN_IDS[form], inputLocale: "zh-CN" },
        );
        return this.runVbkPageExclusive ? this.runVbkPageExclusive(run) : run();
      },
      (value) => value.categories.length < 3,
    );
  }
  async suggestPoi(keyword: string, context?: { destinationCity?: string; province?: string }) {
    if (!this.browser) return null;
    const query = async () => suggestPoi(await getVbkRequestPage(this.browser!), keyword, context);
    return this.runVbkPageExclusive ? this.runVbkPageExclusive(query) : query();
  }

  async resolvePoiSelection(localProductId: string, keyword: string, context?: { destinationCity?: string; province?: string },
    itinerary?: unknown[]) {
    if (!this.browser) return { status: "uncertain" as const };
    const product = this.db.getProduct(localProductId);
    if (!product) return { status: "uncertain" as const };
    const effective = itinerary ? { ...product.product, itinerary } : product.product;
    const search = async (name: string) => platformResourceGateway(this.db, localProductId).query('poi', { keyword: name, context },
      async () => this.resourceQueries?.poi ? this.resourceQueries.poi(name, context) : suggestPoiDetail(await getVbkRequestPage(this.browser!), name, context),
      value => !value.candidates.length);
    const select = (detail: Awaited<ReturnType<typeof search>>) => resolvePlanningPoiAutoSelection({
      localProductId,
      keyword,
      product: effective,
      context,
      detail,
      confirmedPoiId: historicalConfirmedPoiId(this.db, product, keyword),
      checkAvailability: (poiId) => this.getPoiAvailability(poiId),
      disambiguate: this.poiDisambiguate,
    });
    const query = async () => {
      const detail = await search(keyword);
      const first = await select(detail);
      const reason = first.status === "uncertain" ? first.reason : undefined;
      if (!this.poiNameProposer || (reason !== "no_candidate" && reason !== "identity_mismatch")) return first;
      const spotContext = context as { itineraryDay?: number } | undefined;
      const day = (Array.isArray(effective.itinerary) ? effective.itinerary as Array<Record<string, unknown>> : [])
        .find((item) => Number(item.day) === spotContext?.itineraryDay);
      const wider = await widenPoiSearch({ localProductId, keyword, product: effective, detail, search,
        context: { day: spotContext?.itineraryDay ?? null, ...(day ? { dayTitle: day.title ?? null, originalRoute: originalOvernightRoute(effective, day) ?? null } : {}) },
        propose: this.poiNameProposer });
      return wider ? select(wider) : first;
    };
    return this.runVbkPageExclusive ? this.runVbkPageExclusive(query) : query();
  }

  async getPoiAvailability(poiId: number) {
    if (this.resourceQueries?.poiAvailability) return this.resourceQueries.poiAvailability(poiId);
    return getCtripSightAvailability(undefined, poiId, this.db);
  }

  async getPoiCoordinates(poiName: string, poiId: number) {
    if (!this.browser && !this.resourceQueries?.poi) return undefined;
    const query = async () => this.resourceQueries?.poi
      ? this.resourceQueries.poi(poiName)
      : suggestPoiDetail(await getVbkRequestPage(this.browser!), poiName);
    const detail = await (this.runVbkPageExclusive && !this.resourceQueries?.poi ? this.runVbkPageExclusive(query) : query());
    const row = detail.candidates.find(candidate => candidate.poiId === poiId);
    return typeof row?.latitude === "number" && typeof row.longitude === "number"
      ? { latitude: row.latitude, longitude: row.longitude, ...(row.country ? { country: row.country } : {}) } : undefined;
  }

  async getPoiAvailabilities(poiIds: readonly number[]) {
    if (this.resourceQueries?.poiAvailability) return new Map(await Promise.all(poiIds.map(async id => [id, await this.getPoiAvailability(id)] as const)));
    return getCtripSightAvailabilities(undefined, poiIds, this.db);
  }

  async loadExistingResearchTasks(localProductId: string): Promise<Array<Pick<ResearchTaskProposal, "label" | "type">>> {
    const product = this.db.getProduct(localProductId);
    if (!product) return [];
    // 规划子系统使用「全状态」dedupe：confirmed / resolved 的运营 / VBK
    // 标记过的 research tasks 同样应当被视为已存在，避免下次 planning:start
    // 或 resume 时再次生成同 label+type 的重复任务。手动按钮调用走同一接口，
    // 与现有「重复添加视为同一任务」语义保持一致。
    return product.researchTasks.map((task) => ({ label: task.label, type: task.type }));
  }

  async writeModule(localProductId: string, module: PlanningModule, writePath: string, value: unknown): Promise<{ ok: boolean; reason?: string }> {
    const product = this.db.getProduct(localProductId);
    if (!product) return { ok: false, reason: "产品不存在" };
    const existingButler = readValidProductButler(product.product);
    // basicInfo is a shared object; replacing its root must preserve days/cities
    // and other existing fields needed by itinerary and automation.
    if (module === "basicInfo") {
      const merged = mergeBasicInfo(product, value);
      value = merged.mergedValue;
    }
    if (module === "presentation") {
      const policy = await this.resolveRecommendationCategoryPolicy(localProductId);
      const unavailable = unavailableRecommendationCategories(value, policy);
      if (unavailable.length) {
        return { ok: false, reason: `推荐理由类别当前不可用：${unavailable.join("、")}。请按最新平台策略重新规划。` };
      }
      const merged = mergePresentation(product, value);
      if (merged.rejectReason) return { ok: false, reason: merged.rejectReason };
      value = merged.mergedValue;
    }
    if (module === "skeleton") {
      value = mergeSkeletonOperationsLocal(product, value);
    }
    const contractError = planningWriteContractError(product, module, value);
    if (contractError) return { ok: false, reason: contractError };
    const result = applyProductPatchSafe(product.product, [
      { op: "replace", path: writePath, value },
    ]);
    if (!result.applied) return { ok: false, reason: "本地写入被拒（路径 / 值不合法）" };
    const productData = existingButler
      ? applyManualReviewField(result.product, { field: "butlerContact", selection: existingButler })
      : result.product;
    alignProvinceLevelBasicCities(productData, module, product.product);
    // Notify so workspace readiness refreshes after agent/planning module writes.
    this.productMutations.commands.mergeChanges(localProductId, product, productData, 'ai', {
      // 同日同名同类型的既有 POI 由统一写入口保留。规划模型重写文案时常会
      // 回传空 poiName/poiId；它不是显式取消已核验绑定的指令。
      // 改名、移除、类型转换或新的完整 POI 映射仍按传入值生效。
      preserveVerifiedItineraryPois: true,
    });
    const accountName = this.db.getSetting("vbkAccountName")?.value || null;
    injectAccountButler(this.db, localProductId, accountName);
    return { ok: true };
  }

  async writeResolvedItineraryPois(localProductId: string, itinerary: unknown[], previousItinerary: unknown[], verifiedMappings: readonly VerifiedPoiMapping[] = []) {
    const current = this.db.getProduct(localProductId);
    if (!current) return { ok: false, reason: "产品不存在" };
    if (JSON.stringify(current.product.itinerary) !== JSON.stringify(previousItinerary)) {
      return { ok: false, reason: "核验期间行程已变更，请按最新行程重试。" };
    }
    const reason = planningWriteContractError(current, "itinerary", itinerary);
    if (reason) return { ok: false, reason };
    const next: Record<string, unknown> = { ...current.product, itinerary };
    // AI 裁决凭证与绑定同一次写入：本轮裁决替换同槽旧凭证，失效凭证随之清理。
    const diagnostics = (current.product.diagnostics ?? {}) as Record<string, unknown>;
    const adjudications = mergePoiAdjudications(next, verifiedMappings, new Date().toISOString());
    if (adjudications.length || Array.isArray(diagnostics.poiAdjudications)) {
      next.diagnostics = { ...diagnostics, poiAdjudications: adjudications };
    }
    this.productMutations.commands.mergeChanges(localProductId, current, next, 'resource', {
      preserveVerifiedItineraryPois: false, expectedVersion: current.productJsonVersion ?? 0,
    });
    if (verifiedMappings.length) this.db.confirmVerifiedPoiResearchTasks(localProductId, verifiedMappings);
    return { ok: true };
  }

  async writeResolvedHotelResources(localProductId: string, operations: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }> {
    const product = this.db.getProduct(localProductId);
    if (!product) return { ok: false, reason: "产品不存在" };
    const next = structuredClone(product.product);
    next.operations = operations;
    this.productMutations.commands.mergeChanges(localProductId, product, next, 'resource', { notify: false });
    return { ok: true };
  }

  async resolveTrafficLineAvailability(localProductId: string) {
    return this.trafficLineAvailabilityResolver?.(localProductId) ?? null;
  }

  async writeResolvedTrafficLineConfig(localProductId: string, config: TrafficLineConfig): Promise<{ ok: boolean; reason?: string }> {
    const product = this.db.getProduct(localProductId);
    if (!product) return { ok: false, reason: "产品不存在" };
    const next = structuredClone(product.product);
    const operations = next.operations && typeof next.operations === "object" && !Array.isArray(next.operations)
      ? next.operations as Record<string, unknown>
      : {};
    next.operations = { ...operations, trafficLine: structuredClone(config) };
    this.productMutations.commands.mergeChanges(localProductId, product, next, 'resource', { notify: false });
    return { ok: true };
  }

  async addResearchTask(localProductId: string, task: ResearchTaskProposal): Promise<string> {
    return this.db.addResearchTask(localProductId, task);
  }

  async loadHistory(localProductId: string): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
    const product = this.db.getProduct(localProductId);
    if (!product) return [];
    return product.messages
      .filter((message) => message.role === "user" || message.role === "assistant")
      .filter((message) => message.taskStatus !== "failed" && message.taskStatus !== "running")
      .slice(-12)
      .map((message) => ({ role: message.role as "user" | "assistant", content: message.content }));
  }

  async loadCurrentProduct(localProductId: string): Promise<Record<string, unknown>> {
    const product = this.db.getProduct(localProductId);
    return product?.product ?? {};
  }

  async loadAcceptedModules(localProductId: string): Promise<PlanningModule[]> {
    const product = this.db.getProduct(localProductId);
    if (!product) return [];
    return detectAcceptedModulesFromProduct(product.product);
  }
}
