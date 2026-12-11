// 境外景点的地域硬门：境外候选没有省级节点，核对平台给的国家是否就是产品目的地，再用平台坐标核对离当天已绑定景点的距离；译名取舍交给 AI 裁决。
import type { PoiSuggestCandidate } from "../../shared/contracts.js";
import { countryNamesFromProvince } from "../../shared/destination-region.js";
import { isChinaCountryName } from "../../shared/location-short-name.js";
import { ROUTE_CORRIDOR_RADIUS_KM, corridorDistanceKm, geoPoint } from "../../shared/route-corridor.js";

type Scope = { destinationCity?: string; province?: string };

const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/gu, "").trim() : "");
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** 只有平台明确给出非中国国家节点的候选才走境外判定，国内候选一律不进入这里。 */
export function isOverseasCandidate(candidate: PoiSuggestCandidate): boolean {
  const country = text(candidate.country);
  return Boolean(country) && !isChinaCountryName(country);
}

function productPlaceNames(product: Record<string, unknown>, context?: Scope): string[] {
  const basic = isRecord(product.basicInfo) ? product.basicInfo : {};
  return [context?.destinationCity, context?.province, basic.destination, basic.destinationCity, basic.meetingCity, basic.province,
    ...countryNamesFromProvince(text(basic.province)), ...countryNamesFromProvince(text(context?.province))]
    .map(text).filter((value) => value.length >= 2);
}

/** 候选的国家、省或城市必须整名等于产品目的地写法之一；不做子串判断，白俄罗斯不算俄罗斯。 */
export function overseasCountryAllowed(candidate: PoiSuggestCandidate, product: Record<string, unknown>, context?: Scope): boolean {
  const places = productPlaceNames(product, context);
  return [candidate.country, candidate.province, candidate.city].map(text).some((name) => name.length >= 2 && places.includes(name));
}

/** 同国也可能相隔数百公里（圣彼得堡与莫斯科）；超过走廊半径两倍就不是当天路线上的景点。 */
export const OVERSEAS_MAX_DISTANCE_KM = ROUTE_CORRIDOR_RADIUS_KM * 2;

/** 当天及前后一天里已绑定且带平台坐标的景点；没有参考点或候选缺坐标时返回 undefined，不据此排除。 */
function distanceToBoundSpotsKm(candidate: PoiSuggestCandidate, product: Record<string, unknown>, day: number | undefined): number | undefined {
  const point = geoPoint(candidate);
  if (!point || !Number.isInteger(day)) return undefined;
  const references = (Array.isArray(product.itinerary) ? product.itinerary.filter(isRecord) : [])
    .filter((item) => Math.abs(Number(item.day) - day!) <= 1)
    .sort((left, right) => Number(left.day) - Number(right.day))
    .flatMap((item) => (Array.isArray(item.spots) ? item.spots.filter(isRecord) : []))
    .filter((spot) => Number(spot.poiId) > 0 && Number(spot.poiId) !== candidate.poiId)
    .map((spot) => geoPoint(spot as { latitude?: unknown; longitude?: unknown }))
    .filter((value): value is NonNullable<typeof value> => Boolean(value));
  return corridorDistanceKm(point, references);
}

export function overseasCandidateMatchesContext(args: {
  candidate: PoiSuggestCandidate;
  context: (Scope & { itineraryDay?: number }) | undefined;
  product: Record<string, unknown>;
}): boolean {
  if (!overseasCountryAllowed(args.candidate, args.product, args.context)) return false;
  const distance = distanceToBoundSpotsKm(args.candidate, args.product, args.context?.itineraryDay);
  return distance === undefined || distance <= OVERSEAS_MAX_DISTANCE_KM;
}
