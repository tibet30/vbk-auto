// 仅在原文二选一和生成的相邻同时间景点逐项对应时补齐 or，不代选也不调整顺序。
import type { ProductDetail } from "../../shared/contracts.js";
import { constraintUserIdea } from "../../shared/product-idea-optimization.js";
import { requiresItineraryPoi } from "../../shared/itinerary-activity-kind.js";
import { explicitAlternativeGroups, rawAlternativeGroups } from "./itinerary-input-contract/alternative.js";

type Json = Record<string, unknown>;

export function restoreGeneratedAlternatives(product: ProductDetail, days: Json[]): Json[] {
  const raw = rawAlternativeGroups(constraintUserIdea(product.product.basicInfo));
  if (!raw.length) return days;
  const groups = explicitAlternativeGroups(product);
  return days.map(day => {
    if (!Array.isArray(day?.spots)) return day;
    const spots = day.spots as Json[];
    const corrected = [...spots];
    for (const { day: number, names } of groups) {
      if (day.day !== number || names.length !== 2 || !raw.some(group => group.day === number
        && group.names.length === 2 && group.names.every((name, i) => names[i] === name))) continue;
      if (names.some(name => spots.filter(spot => spot?.name === name).length !== 1)) continue;
      const index = spots.findIndex(spot => spot?.name === names[0]);
      const first = spots[index];
      const second = spots[index + 1];
      if (!first || !second || second.name !== names[1] || !requiresItineraryPoi(first) || !requiresItineraryPoi(second)
        || !first.timeOfDay || first.timeOfDay !== second.timeOfDay
        || corrected[index - 1]?.relation === "or" || corrected[index + 2]?.relation === "or") continue;
      corrected[index] = { ...first, relation: "or" };
      corrected[index + 1] = { ...second, relation: "or" };
    }
    return { ...day, spots: corrected };
  });
}
