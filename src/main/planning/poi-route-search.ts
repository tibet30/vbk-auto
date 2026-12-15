// 根据当日老城限定通用地标，湖泊仅在本体缺失时尝试唯一同名观景台。
import type { PoiSuggestDetailResult } from "../../shared/contracts-types.js";
import { isKnownPoiNameAlias, poiSearchAliases } from "../../shared/poi-name-aliases.js";
import { lakeViewpointName, onLakeRoute } from "../../shared/lake-viewpoint.js";
import { isSelectableCandidate } from "./poi-uncertain-reason.js";
import { isOverseasProduct, landmarkCity } from "./poi-alternative-search.js";
import { routeDayNumber } from "./poi-day-text.js";
import type { PoiAutoSelectionResult } from "./poi-auto-selection.js";
import { overseasCandidateMatchesContext } from "./overseas-poi-scope.js";

type Detail = PoiSuggestDetailResult;
type Json = Record<string, any>;
type Search = (name: string) => Promise<Detail>;

async function searchAll(names: string[], search: Search): Promise<Detail> {
  const results: Detail[] = [];
  for (const name of new Set(names)) results.push(await search(name));
  const candidates = [...new Map(results.flatMap(result => result.candidates).map(item => [item.poiId, item])).values()];
  return { ...results[0]!, best: null, candidates, poiListCount: candidates.length };
}

export async function routePoiSelection(args: {
  product: Json;
  keyword: string;
  day?: number;
  search: Search;
  select(detail: Detail): Promise<PoiAutoSelectionResult>;
  availability(id: number): Promise<{ status: "available" | "suspended" }>;
}): Promise<PoiAutoSelectionResult | undefined> {
  const { product, keyword, search, select } = args;
  const city = landmarkCity(product, keyword, args.day);
  if (city) {
    const names = [city + keyword, ...poiSearchAliases(city + keyword)];
    const detail = await searchAll(names.filter(name => !name.includes("(")), search);
    const candidates = detail.candidates.filter(item => (item.city === city || item.district === city)
      && [item.poiName, item.localName].some(name => name && (names.includes(name) || name === keyword)));
    return select({ ...detail, candidates, best: null });
  }
  if (!isOverseasProduct(product)) return undefined;
  if (keyword.endsWith("铁路") && poiSearchAliases(keyword).length) {
    const detail = await searchAll([keyword, ...poiSearchAliases(keyword)], search);
    const exact = detail.candidates.filter(item => [item.poiName, item.localName].some(name =>
      name && (keyword === name || isKnownPoiNameAlias(keyword, name))));
    return select({ ...detail, candidates: exact.length ? exact : detail.candidates, best: null });
  }
  if (!keyword.endsWith("湖") || keyword.length < 3) return undefined;
  const dayNumber = routeDayNumber(product, keyword, args.day);
  const day = product.itinerary?.find((item: Json) => item.day === dayNumber);
  if (!day) return undefined;
  const pending = { status: "uncertain", reason: "identity_mismatch" } as const;
  const names = [keyword, ...poiSearchAliases(keyword)];
  const bodies = (detail: Detail) => detail.candidates.filter(item =>
    [item.poiName, item.localName].some(name => name && (name === keyword || isKnownPoiNameAlias(keyword, name))));
  const primary = await search(keyword);
  if (bodies(primary).length) return select({ ...primary, candidates: bodies(primary) });
  const extra = await searchAll([...names.slice(1), keyword + "观景台"], search);
  if (bodies(extra).length) return select({ ...extra, candidates: bodies(extra) });
  const views = [...primary.candidates, ...extra.candidates].filter(item => item.poiName && lakeViewpointName(keyword, item.poiName));
  const distinct = new Map(views.map(item => [item.poiId, item]));
  const candidate = distinct.size === 1 ? [...distinct.values()][0] : undefined;
  if (!candidate || !isSelectableCandidate(candidate)) return pending;
  if (!overseasCandidateMatchesContext({ candidate, product, context: { itineraryDay: dayNumber } })
    || !onLakeRoute(product, day, { ...candidate, name: keyword })) return { status: "uncertain", reason: "location_mismatch" };
  const available = await args.availability(candidate.poiId);
  if (available.status !== "available") return { status: "suspended" };
  const { poiId, poiName, latitude, longitude, province, city: locality, district, country } = candidate;
  return { status: "available", match: { poiId, poiName, latitude: latitude!, longitude: longitude!, country: country!,
    ...(province ? { province } : {}), ...(locality ? { city: locality } : {}), ...(district ? { district } : {}) } };
}
