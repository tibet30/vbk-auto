/** Preparation checks retain their public path; each domain owns its invariants. */
import { ITINERARY_DAY_TITLE_MAX_LENGTH, itineraryDayTitleLength } from "../../shared/itinerary-day-title.js";
import type { ProductDetail } from "../../shared/contracts.js";
import type { PreparationGap, PostApprovalDeterministicItem } from "../../shared/contracts-preparation.js";
import { foundationGaps } from "./preparation-checks/foundation.js";
import { commercialGaps } from "./preparation-checks/commercial.js";
import { itineraryCopyGaps, recommendationQualityGaps } from "./preparation-checks/copy.js";
import { resourceGaps } from "./preparation-checks/resources.js";
import { trafficGaps } from "./preparation-checks/traffic.js";
import { inputProbeGaps } from "./input-probe/gaps.js";

export type { PreparationGap } from "../../shared/contracts-preparation.js";
export { classifyReadinessIssue } from "./preparation-checks/classification.js";

export const POST_APPROVAL_DETERMINISTIC: readonly PostApprovalDeterministicItem[] = [
  {
    id: "commercial.terms",
    label: "条款",
    reason: "条款仅在批准后由 VBK 条款页确定性生成，不能伪装成本地已完成",
  },
];

function dayTitleGaps(product: Record<string, unknown>): PreparationGap[] {
  if (!Array.isArray(product.itinerary)) return [];
  return product.itinerary.flatMap((day, index): PreparationGap[] => {
    if (typeof day?.title !== "string") return [];
    const length = itineraryDayTitleLength(day.title);
    if (length <= ITINERARY_DAY_TITLE_MAX_LENGTH) return [];
    return [{ code: "itinerary", stage: "itinerary", node: "itineraryDraft", label: `第 ${day.day ?? index + 1} 天标题`,
      detail: `标题含前缀共 ${length} 字，超过 VBK 上限 ${ITINERARY_DAY_TITLE_MAX_LENGTH} 字，请在规划中缩短并保留途经点。` }];
  });
}

export function extraPreparationGaps(product: Record<string, unknown>, detail?: ProductDetail): PreparationGap[] {
  return [
    ...foundationGaps(product),
    ...inputProbeGaps(product),
    ...commercialGaps(product),
    ...itineraryCopyGaps(detail),
    ...dayTitleGaps(product),
    ...recommendationQualityGaps(product),
    ...resourceGaps(product),
    ...trafficGaps(product),
  ];
}
