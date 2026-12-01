// 境外景点的地域范围判定：境外候选没有省级节点，按国家限定，同国多城时按当天行程写明的城市取舍。
import type { PoiSuggestCandidate } from "../../shared/contracts.js";
import { countryShortName, isChinaCountryName } from "../../shared/location-short-name.js";

type Scope = { destinationCity?: string; province?: string };

const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/gu, "").trim() : "");
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** 只有平台明确给出非中国国家节点的候选才走境外判定，国内候选一律不进入这里。 */
export function isOverseasCandidate(candidate: PoiSuggestCandidate): boolean {
  const country = text(candidate.country);
  return Boolean(country) && !isChinaCountryName(country);
}

function productPlaceNames(product: Record<string, unknown>, context: Scope | undefined): string[] {
  const basic = isRecord(product.basicInfo) ? product.basicInfo : {};
  return [context?.destinationCity, context?.province, basic.destination, basic.destinationCity, basic.meetingCity, basic.province]
    .map((value) => countryShortName(text(value))).filter((value) => value.length >= 2);
}

function placeMatches(candidatePlace: unknown, productPlace: string): boolean {
  const place = countryShortName(text(candidatePlace));
  // 必须整名相等：「白俄罗斯」包含「俄罗斯」，用子串判断会把邻国景点当成本国。
  return place.length >= 2 && place === productPlace;
}

function dayText(day: Record<string, unknown>): string {
  const spots = Array.isArray(day.spots) ? day.spots : [];
  return [day.title, day.description, ...spots.map((spot) => (isRecord(spot) ? spot.name : spot))]
    .filter((value): value is string => typeof value === "string").join("");
}

export function overseasCandidateMatchesContext(args: {
  candidate: PoiSuggestCandidate;
  context: (Scope & { itineraryDay?: number }) | undefined;
  product: Record<string, unknown>;
  candidates?: PoiSuggestCandidate[];
}): boolean {
  const { candidate, context, product } = args;
  const places = productPlaceNames(product, context);
  const inProductPlace = places.some((place) => [candidate.country, candidate.province, candidate.city].some((name) => placeMatches(name, place)));
  if (!inProductPlace) return false;
  const days = Array.isArray(product.itinerary) ? product.itinerary.filter(isRecord) : [];
  const day = days.find((item) => Number(item.day) === context?.itineraryDay);
  if (!day) return true;
  // 同国同名的景点分处不同城市（如圣彼得堡与莫斯科都有喀山大教堂）：当天行程写明了其中某些城市时，
  // 只保留写明的城市；当天没写任何候选城市时不据此排除。
  const route = text(dayText(day));
  const sameCountry = (args.candidates ?? []).filter((item) => isOverseasCandidate(item) && text(item.country) === text(candidate.country));
  const mentioned = new Set(sameCountry.map((item) => text(item.city)).filter((city) => city.length >= 2 && route.includes(city)));
  return mentioned.size === 0 || mentioned.has(text(candidate.city));
}
