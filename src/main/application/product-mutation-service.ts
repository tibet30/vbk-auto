// 协调规划和人工命令的产品写入并保护已核验数据。
import { fitSavedDayTitle } from "../planning/itinerary-day-titles.js";
import { preserveOperatorSmallGroup } from "../operations/operator-small-group-edit.js";

import type { AiResponse, ProductDetail, ProductSummary } from "../../shared/contracts.js";
import type { VbkDatabase } from "../infrastructure/database/database.js";
import { productNotFound } from "../infrastructure/db-errors.js";
import { applyProductPatchSafe } from "../operations/product-patch.js";
import { isCountryNameAsCity } from "../../shared/destination-region.js";
import { normaliseProductLocationFields, toPlatformShortLocationName } from "../../shared/location-short-name.js";
import { requiresItineraryPoi } from "../../shared/itinerary-activity-kind.js";
import { preserveItineraryRemovals } from "../../shared/preserve-itinerary-removals.js";
import { preserveOperatorActivityKinds } from "../../shared/preserve-operator-itinerary-kinds.js";
import { inheritItinerarySpotIds, isItinerarySpotId, itinerarySpotExactName, itinerarySpotKey } from "../../shared/itinerary-spot-identity.js";
import { normaliseItinerarySupport } from "../../shared/itinerary-support-arrangements.js";
import { normaliseItineraryArrivalTitle } from "../../shared/itinerary-arrival-title.js";
import { normalisePlatformHotelProduct } from "../../shared/platform-hotel-rules.js";
import { ProductCommandService } from './product-command-service.js';
import { enforceReceiptedPoiBindings } from './itinerary-poi-binding-guard.js';

type ProductMutationStore = {
  runProductTransaction?: <T>(task: () => T) => T;
  markResearchTasksSatisfiedByProduct?: VbkDatabase['markResearchTasksSatisfiedByProduct'];
  reopenKindSupersededPoiResearchTasks?: VbkDatabase['reopenKindSupersededPoiResearchTasks'];
  confirmVerifiedPoiResearchTasks?: VbkDatabase['confirmVerifiedPoiResearchTasks'];
  getProduct: VbkDatabase["getProduct"];
  updateProduct: (
    id: string,
    product: Record<string, unknown>,
    status?: ProductSummary["status"],
    expectedVersion?: number,
    source?: string,
  ) => void;
};

export interface ProductMutationOptions {
  status?: ProductSummary["status"];
  operatorSmallGroupEdit?: boolean;
  notify?: boolean;
  expectedVersion?: number;
  allowMeetingCityCorrection?: boolean;
  operatorCitySelection?: boolean;
  preserveVerifiedItineraryPois?: boolean;
  allowItineraryRemovalRestore?: boolean;
  stripUnreceiptedPoi?: boolean;
  rejectUnreceiptedPoi?: boolean;
  source?: string;
}

export class ProductMutationService {
  readonly commands: ProductCommandService;
  constructor(
    private readonly store: ProductMutationStore,
    private readonly onUpdated?: (product: ProductDetail) => void,
  ) {
    this.commands = new ProductCommandService({
      getProduct: id => store.getProduct(id),
      replace: (id, product, options) => this.replace(id, product, options),
      transaction: task => store.runProductTransaction ? store.runProductTransaction(task) : task(),
      notify: product => onUpdated?.(product),
      satisfyResearch: store.markResearchTasksSatisfiedByProduct
        ? (id, product) => store.markResearchTasksSatisfiedByProduct!(id, product) : undefined,
      reopenResearch: store.reopenKindSupersededPoiResearchTasks
        ? (id, product) => { store.reopenKindSupersededPoiResearchTasks!(id, product); } : undefined,
      confirmPoiResearch: store.confirmVerifiedPoiResearchTasks
        ? (id, mappings) => store.confirmVerifiedPoiResearchTasks!(id, mappings) : undefined,
    });
  }

  replace(
    localProductId: string,
    product: Record<string, unknown>,
    options: ProductMutationOptions = {},
  ): ProductDetail {
    const current = this.store.getProduct(localProductId);
    if (!current) throw productNotFound(localProductId);
    if (options.expectedVersion !== undefined && (current.productJsonVersion ?? 0) !== options.expectedVersion) {
      throw new Error("产品内容已变更，请刷新后重试。");
    }
    const currentBasic = current.product.basicInfo && typeof current.product.basicInfo === "object"
      && !Array.isArray(current.product.basicInfo)
      ? current.product.basicInfo as Record<string, unknown>
      : {};
    const currentAnchorCity = toPlatformShortLocationName(
      typeof currentBasic.meetingCity === "string" && currentBasic.meetingCity.trim()
        ? currentBasic.meetingCity
        : currentBasic.destinationCity,
    );
    if (product.basicInfo && typeof product.basicInfo === "object" && !(options.source === "user" && options.operatorCitySelection)) {
      const basic = { ...product.basicInfo } as Record<string, unknown>;
      if (currentBasic.selectedCities) basic.selectedCities = currentBasic.selectedCities;
      else delete basic.selectedCities;
      product = { ...product, basicInfo: basic };
    }
    const lockedMeetingCity = options.allowMeetingCityCorrection || isCountryNameAsCity(currentAnchorCity)
      ? "" : currentAnchorCity;
    const withIds = inheritItinerarySpotIds(current.product, product);
    const withKinds = options.source === "user"
      ? withIds
      : preserveOperatorActivityKinds(current.product, withIds, current.researchTasks ?? []);
    const incoming = options.preserveVerifiedItineraryPois === false
      ? withKinds
      : preserveVerifiedItineraryPois(current.product, withKinds);
    const protectedIncoming = options.allowItineraryRemovalRestore ? incoming : preserveItineraryRemovals(current.product, incoming);
    const guarded = enforceReceiptedPoiBindings(current.product, protectedIncoming, {
      source: options.source ?? "user",
      strip: options.stripUnreceiptedPoi === true,
      localProductId,
    });
    if (options.rejectUnreceiptedPoi && guarded.recorded.length) {
      throw new Error(`行程 POI 绑定必须通过景点选择器保存：${guarded.recorded
        .map(binding => `第${binding.day}天「${binding.spotName}」→ ${binding.poiId}`)
        .join("；")}。请回到每日行程重新选择 POI，系统会自动写入受控凭证。`);
    }
    const normalised = normaliseItineraryArrivalTitle(normaliseProductLocationFields(guarded.product, lockedMeetingCity || undefined));
    if (Array.isArray(normalised.itinerary)) normalised.itinerary = normalised.itinerary.map((day) => {
      if (!day || typeof day !== "object" || Array.isArray(day)) return day;
      const supported = normaliseItinerarySupport(day);
      return current.status === "planning" ? fitSavedDayTitle(normalised, supported) : supported;
    });
    const durable = options.operatorSmallGroupEdit ? normalised : preserveOperatorSmallGroup(current.product, normalised);
    this.store.updateProduct(localProductId, normalisePlatformHotelProduct(durable), options.status, current.productJsonVersion ?? 0, options.source);
    const saved = this.store.getProduct(localProductId);
    if (!saved) throw productNotFound(localProductId);
    if (options.notify !== false) this.onUpdated?.(saved);
    return saved;
  }

  applyAiPatch(
    localProductId: string,
    patch: NonNullable<AiResponse["patch"]>,
    options: ProductMutationOptions = {},
  ): { product: ProductDetail; applied: boolean } {
    const current = this.store.getProduct(localProductId);
    if (!current) throw productNotFound(localProductId);
    const result = applyProductPatchSafe(current.product, patch);
    if (!result.applied) return { product: current, applied: false };
    return {
      product: this.commands.mergeChanges(localProductId, current, result.product, 'ai',
        { ...options, stripUnreceiptedPoi: true }),
      applied: true,
    };
  }
}

type JsonRecord = Record<string, unknown>;

function preserveVerifiedItineraryPois(current: JsonRecord, incoming: JsonRecord): JsonRecord {
  if (!Array.isArray(current.itinerary) || !Array.isArray(incoming.itinerary)) return incoming;
  const next = structuredClone(incoming) as JsonRecord;
  const currentDays = new Map<number, JsonRecord>();
  for (const day of current.itinerary) {
    if (!isRecord(day)) continue;
    const dayNumber = positiveDay(day.day);
    if (dayNumber !== null) currentDays.set(dayNumber, day);
  }

  for (const incomingDay of next.itinerary as unknown[]) {
    if (!isRecord(incomingDay)) continue;
    const currentDay = currentDays.get(positiveDay(incomingDay.day) ?? -1);
    if (!currentDay || !Array.isArray(currentDay.spots) || !Array.isArray(incomingDay.spots)) continue;
    const verified = currentDay.spots.filter((spot): spot is JsonRecord => isRecord(spot) && hasVerifiedPoi(spot));
    if (!verified.length) continue;
    const consumed = new Set<JsonRecord>();
    const incomingSpots = incomingDay.spots.filter(isRecord);
    for (const spot of incomingSpots) {
      if (!isItinerarySpotId(spot.spotId)) continue;
      const match = verified.find(old => !consumed.has(old) && old.spotId === spot.spotId);
      if (match && sharesSpotKeyWithPeer(match, currentDay.spots, spot, incomingSpots)
        && itinerarySpotExactName(match.name) !== itinerarySpotExactName(spot.name)) continue;
      if (match && applyVerifiedPoi(spot, match)) consumed.add(match);
    }
    for (const spot of incomingSpots) {
      const hasId = isItinerarySpotId(spot.spotId);
      if (hasId && verified.some(old => old.spotId === spot.spotId)) continue;
      const match = verified.find(old => !consumed.has(old)
        && (!hasId || !isItinerarySpotId(old.spotId))
        && itinerarySpotKey(old.name) === itinerarySpotKey(spot.name));
      if (match && applyVerifiedPoi(spot, match)) consumed.add(match);
    }
  }
  return next;
}

function sharesSpotKeyWithPeer(old: JsonRecord, currentSpots: unknown[], spot: JsonRecord, incomingSpots: JsonRecord[]): boolean {
  const keys = new Set([itinerarySpotKey(old.name), itinerarySpotKey(spot.name)]);
  return currentSpots.some(peer => isRecord(peer) && peer !== old && keys.has(itinerarySpotKey(peer.name)))
    || incomingSpots.some(peer => peer !== spot && keys.has(itinerarySpotKey(peer.name)));
}

function applyVerifiedPoi(spot: JsonRecord, verified: JsonRecord): boolean {
  if (itinerarySpotKey(spot.name) !== itinerarySpotKey(verified.name)
    || !requiresItineraryPoi(spot)
    || !requiresItineraryPoi(verified)
    || activityKind(spot) !== activityKind(verified)) return false;
  if (hasVerifiedPoi(spot) && (spot.poiId !== verified.poiId || spot.poiName !== verified.poiName)) return false;
  spot.poiName = verified.poiName;
  spot.poiId = verified.poiId;
  for (const field of ["province", "city", "district", "country"] as const) {
    if (spot[field] === undefined && verified[field] !== undefined) spot[field] = verified[field];
  }
  return true;
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function positiveDay(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function hasVerifiedPoi(spot: JsonRecord): boolean {
  return Boolean(text(spot.poiName))
    && typeof spot.poiId === "number"
    && Number.isInteger(spot.poiId)
    && spot.poiId > 0;
}

function activityKind(spot: JsonRecord): string {
  return text(spot.kind) || "attraction";
}
