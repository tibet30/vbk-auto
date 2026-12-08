/**
 * 自动化契约 / readiness gate 的纯函数帮助集。
 * 与 automation-contract.ts 分离，避免单文件超过 350 行 size budget。
 *
 * 主要导出：
 *   - textValue / asObject / asArray：通用取值器；
 *   - hasValidPresentationRecommendations / hasValidPresentationText / hasValidItinerary
 *     / hasValidBasicInfoText / hasValidSkeleton / hasValidReleaseCeiling
 *     / isPrivateTour / isRecommendationItemValid：单字段 / 复合字段校验；
 *   - normalizePresentationContract：把产品 presentation 规整成「
 *     唯一可消费形态」，仅在断言失败时丢弃违规子字段。
 *
 * normalizePresentationContract 是「缺字段但显示旧 draft」场景下的核心：
 * 历史 product 的 presentation.recommendations 可能是 4 条 / 重复 category，
 * 不在主路径落库前自动修正（避免「AI 编出假数据」），但 readiness 阶段必须
 * 识别为未就绪。
 */

import { HOTEL_TIER_VALUES } from "../../shared/hotel-tiers.js";
import { RECOMMENDATION_CATEGORIES, manualUploadCoverSchema } from "./schema/schema-definitions.js";
import { hasValidVbkRecommendationLength } from "../planning/vbk-recommendation-length.js";
import { readCover } from "../operations/cover-info.js";
import { isCtripLibraryCoverComplete } from "../operations/cover-auto-fill.js";
import { placeholderDraftOnly, readActiveCoverFallback } from "../../shared/cover-fallback.js";
import { dayMayHaveNoSpots } from "../../shared/itinerary-content.js";
import { readProductForm } from "../../shared/product-form.js";
import { normaliseItinerarySupport } from "../../shared/itinerary-support-arrangements.js";
import { hasCompletePoi, requiresItineraryPoi } from "../../shared/itinerary-activity-kind.js";

export function textValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function asObject(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

export function isRecommendationItemValid(value: unknown): boolean {
  const record = asObject(value);
  if (!record) return false;
  const category = textValue(record.category);
  const text = textValue(record.text);
  if (!category || !text) return false;
  if (!hasValidVbkRecommendationLength(text)) return false;
  return (RECOMMENDATION_CATEGORIES as readonly string[]).includes(category);
}

/**
 * presentation.recommendations 完整性校验：
 *   - 数组长度 = 3；
 *   - 每条 category 命中白名单、text 非空；
 *   - 任意两条 category 相同 → false。
 * 用于 readiness + 防御深度闸门。
 */
export function hasValidPresentationRecommendations(product: Record<string, unknown>): boolean {
  const presentation = asObject(product.presentation);
  if (!presentation) return false;
  const recommendations = asArray(presentation.recommendations);
  if (!recommendations || recommendations.length !== 3) return false;
  const seen = new Set<string>();
  for (const entry of recommendations) {
    if (!isRecommendationItemValid(entry)) return false;
    const category = textValue((entry as Record<string, unknown>).category);
    if (seen.has(category)) return false;
    seen.add(category);
  }
  return true;
}

export function hasValidPresentationText(product: Record<string, unknown>): boolean {
  const presentation = asObject(product.presentation);
  if (!presentation) return false;
  return textValue(presentation.recommendation).length > 0
    && textValue(presentation.features).length > 0;
}

export function hasValidItinerary(product: Record<string, unknown>): boolean {
  const itinerary = asArray(product.itinerary);
  if (!itinerary || itinerary.length === 0) return false;
  // 自由行整天自由活动是合法行程，不要求每天都有景点。
  const productForm = readProductForm(product);
  for (const day of itinerary) {
    const source = asObject(day);
    if (!source || !Array.isArray(source.spots)) return false;
    const record = normaliseItinerarySupport(source);
    if (textValue(record.title).length === 0) return false;
    if (textValue(record.description).length === 0) return false;
    if (textValue(record.meals).length === 0) return false;
    const spots = asArray(record.spots);
    if (!spots) return false;
    if (spots.length === 0) {
      if (dayMayHaveNoSpots(record, productForm)) continue;
      return false;
    }
    for (const spot of spots) {
      const item = asObject(spot);
      if (!item || textValue(item.name).length === 0) return false;
      if (requiresItineraryPoi(item) && !hasCompletePoi(item)) return false;
    }
  }
  return true;
}

/** VBK 基本信息与主标题至少要有一个已绑定 POI 的景点；行程里还没有任何景点时不重复要求。 */
export function hasBoundItineraryPoi(product: Record<string, unknown>): boolean {
  const spots = (asArray(product.itinerary) ?? []).flatMap((day) => asArray(asObject(day)?.spots) ?? []);
  if (!spots.length) return true;
  return spots.some((spot) => Number(asObject(spot)?.poiId) > 0);
}

export function hasValidBasicInfoText(product: Record<string, unknown>): boolean {
  const basic = asObject(product.basicInfo);
  if (!basic) return false;
  return textValue(basic.subtitle).length > 0
    && textValue(basic.province).length > 0
    && textValue(basic.operationNotes).length > 0;
}

export function hasValidSkeleton(product: Record<string, unknown>): boolean {
  const operations = asObject(product.operations);
  if (!operations) return false;
  const tier = textValue(operations.hotelTier);
  if (!(HOTEL_TIER_VALUES as readonly string[]).includes(tier)) return false;
  if (textValue(operations.pickupCity).length === 0) return false;
  if (!["charter", "shared", "none"].includes(textValue(operations.transport))) return false;
  return true;
}

export function isPrivateTour(product: Record<string, unknown>): boolean {
  const sales = asObject(product.sales);
  return sales?.productForm === "privateTour";
}

export function hasValidReleaseCeiling(product: Record<string, unknown>): boolean {
  const commercial = asObject(product.commercial);
  if (!commercial) return true; // 缺 release 不阻断（自动草稿态默认安全）
  const release = asObject(commercial.release);
  if (!release) return true;
  return typeof release.publicPriceCeiling === "number" && release.publicPriceCeiling > 0;
}

/**
 * presentation 封面是否已经选定一张可写入的图。
 *
 * ctripLibrary 的 POI 只是检索锚点，不是封面本身；必须已有具体 imageId 和
 * imageUrl，且仍与已核验行程 POI 一致，才能进入最终确认。manualUpload
 * 仅校验已保存文件的元数据，不对照图库 imageId 或行程 POI；来源能否被
 * 自动录入由 automationBlockers 单独判断。
 */
export function hasValidCoverPoMeta(product: Record<string, unknown>): boolean {
  if (readActiveCoverFallback(product)) return placeholderDraftOnly(product);
  const cover = readCover(product);
  if (!cover) return false;
  if (cover.source === "manualUpload") {
    const raw = asObject(asObject(product.presentation)?.cover);
    return manualUploadCoverSchema.safeParse(raw).success;
  }
  const presentation = asObject(product.presentation);
  const rawCover = asObject(presentation?.cover);
  if (!isCtripLibraryCoverComplete(rawCover)) return false;
  const coverPoi = textValue(cover.poi);
  if (!coverPoi) return false;
  const itinerary = asArray(product.itinerary) ?? [];
  const spots = itinerary.flatMap((day) => asArray(asObject(day)?.spots) ?? [])
    .map(asObject)
    .filter((spot): spot is Record<string, unknown> => Boolean(spot));
  if (!spots.length) return false;
  // 图库地点与 VBK POI 属于不同 ID 命名空间；不能因数字不同否定同一景点。
  // 仍要求图库地点名称与当前行程吻合，删除景点后的旧封面不能借 ID 放行。
  return spots.some((spot) => {
    const names = [textValue(spot.poiName), textValue(spot.name)].filter(Boolean);
    return names.some((name) => name === coverPoi || name.includes(coverPoi) || coverPoi.includes(name));
  });
}
