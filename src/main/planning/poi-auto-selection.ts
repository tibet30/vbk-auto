// 在身份、地域与营业状态门禁内核验规划景点，必要时请求模型裁决。
import type { PoiSuggestCandidate, PoiSuggestDetailResult } from "../../shared/contracts-types.js";
import { toPlatformShortLocationName } from "../../shared/location-short-name.js";
import { hasCompletePoi } from "../../shared/itinerary-activity-kind.js";
import { isKnownPoiNameAlias } from "../../shared/poi-name-aliases.js";
import { landmarkCity } from "./poi-alternative-search.js";
import { inferExplicitPoiDayCity } from "./poi-context.js";
import { corridorProvesLocation, routeLocationsForKeyword, routeLocationMatches } from "../../shared/route-location-evidence.js";
import type { PoiSuggestContext } from "./types.js";
import { poiRouteIdentityCore } from "../../shared/poi-original-route-identity.js";
import { isCompatiblePoiIdentity, samePoiIdentityName } from "../../shared/poi-candidate-identity.js";
import { explicitOriginalRouteDecision } from "./poi-route-location.js";
import { isSelectableCandidate, uncertainReason } from "./poi-uncertain-reason.js";
import { dayContainsKeyword, dayRouteText, routeDayNumber } from "./poi-day-text.js";
import type { PoiSelectionReason } from "../../shared/poi-research-outcome.js";
import { poiAdjudicationFor } from "../../shared/poi-adjudication-receipt.js";
import { adjudicatePoiWithAi } from "./poi-ai-adjudication.js";
import { isOverseasCandidate, overseasCandidateMatchesContext } from "./overseas-poi-scope.js";

export interface PoiAutoSelectionMatch {
  poiName: string;
  poiId: number;
  province?: string;
  city?: string;
  district?: string;
  country?: string;
  latitude?: number;
  longitude?: number;
  adjudication?: { confidence: number; reasoning?: string };
}

export interface PoiAutoSelectionResult {
  status: "available" | "suspended" | "uncertain";
  reason?: PoiSelectionReason;
  match?: PoiAutoSelectionMatch;
}

export interface PoiAutoDisambiguator {
  (args: {
    localProductId: string;
    desired: string;
    product: Record<string, unknown>;
    candidates: Array<{ id: string; text: string }>;
    context?: Record<string, unknown>;
  }): Promise<{ pickedText: string | null; confidence: number; reasoning?: string }>;
}

export async function resolvePlanningPoiAutoSelection(args: {
  localProductId: string;
  keyword: string;
  product: Record<string, unknown>;
  context?: { destinationCity?: string; province?: string };
  detail: PoiSuggestDetailResult;
  confirmedPoiId?: number;
  checkAvailability(poiId: number): Promise<{ status: "available" | "suspended" }>;
  disambiguate?: PoiAutoDisambiguator;
}): Promise<PoiAutoSelectionResult> {
  const scoped = args.context as PoiSuggestContext | undefined;
  args = { ...args, keyword: scoped?.spotName || args.keyword };
  const inRule = (candidate: PoiSuggestCandidate): candidate is PoiSuggestCandidate & { poiName: string; poiId: number } =>
    isPlanningPoiCandidateInContext(candidate, args.context, args.product, args.keyword, args.detail.candidates);
  const dayNumber = routeDayNumber(args.product, args.keyword, scoped?.itineraryDay);
  const province = normaliseAdministrativeName(args.context?.province);
  const receipt = args.confirmedPoiId ? undefined : poiAdjudicationFor(args.product, dayNumber, args.keyword);
  const reused = receipt ? args.detail.candidates.find((candidate): candidate is PoiSuggestCandidate & { poiName: string; poiId: number } =>
    candidate.poiId === receipt.poiId && isSelectableCandidate(candidate) && isCompatiblePoiIdentity(args.keyword, candidate.poiName)
    && Boolean(province) && normaliseAdministrativeName(candidate.province) === province) : undefined;
  let duplicateFirst: (PoiSuggestCandidate & { poiName: string; poiId: number }) | undefined;
  let ambiguous = false;
  if (!args.confirmedPoiId) {
    const named = args.detail.candidates.filter((candidate): candidate is PoiSuggestCandidate & { poiName: string; poiId: number } => inRule(candidate)
      && samePoiIdentityName(args.keyword, candidate.poiName));
    const multipleIds = new Set(named.map(candidate => candidate.poiId)).size > 1;
    duplicateFirst = multipleIds && !reused && new Set(named.map(candidateDisplayKey)).size === 1 ? named[0] : undefined;
    ambiguous = multipleIds && !duplicateFirst;
    if (ambiguous && !reused && !args.disambiguate) return { status: "uncertain", reason: "ambiguous" };
  }
  const confirmed = args.confirmedPoiId ? args.detail.candidates.find(candidate => candidate.poiId === args.confirmedPoiId
    && isPlanningPoiCandidateInContext(candidate, args.context, args.product, args.keyword, args.detail.candidates)) : undefined;
  if (args.confirmedPoiId && !confirmed) {
    return { status: "uncertain", reason: uncertainReason(args.keyword, args.detail.candidates) };
  }
  const exact = confirmed ?? duplicateFirst ?? (args.detail.best && !ambiguous
    ? args.detail.candidates.find((candidate): candidate is PoiSuggestCandidate & { poiName: string; poiId: number } =>
      isPlanningPoiCandidateInContext(candidate, args.context, args.product, args.keyword, args.detail.candidates) && candidate.poiId === args.detail.best!.poiId)
    : undefined);
  const uniqueNamed = exact || ambiguous ? undefined : args.detail.candidates.find((candidate): candidate is PoiSuggestCandidate & { poiName: string; poiId: number } =>
    isPlanningPoiCandidateInContext(candidate, args.context, args.product, args.keyword, args.detail.candidates)
    && explicitlyNamedUniquePoi(args.product, args.keyword, candidate, args.detail.candidates,
      normaliseAdministrativeName(args.context?.province)));
  let candidate = exact ?? uniqueNamed ?? reused;
  let confidence = candidate === reused && receipt ? receipt.confidence : 1;
  let adjudication: PoiAutoSelectionMatch["adjudication"] = candidate === reused && receipt
    ? { confidence: receipt.confidence, ...(receipt.reasoning ? { reasoning: receipt.reasoning } : {}) } : undefined;
  const fallbackReason = (): PoiSelectionReason => ambiguous ? "ambiguous" : uncertainReason(args.keyword, args.detail.candidates);

  if (!candidate && args.disambiguate) {
    const outcome = await adjudicatePoiWithAi({ localProductId: args.localProductId, keyword: args.keyword,
      product: args.product, province, dayNumber, detail: args.detail, ambiguous, inRule, disambiguate: args.disambiguate });
    if (outcome.rejectedBy === "confidence") return { status: "uncertain", reason: "ambiguous" };
    if (!outcome.candidate) return { status: "uncertain", reason: fallbackReason() };
    candidate = outcome.candidate;
    confidence = outcome.confidence ?? 0;
    if (!outcome.inRule || ambiguous) {
      adjudication = { confidence, ...(outcome.reasoning ? { reasoning: outcome.reasoning } : {}) };
    }
  }

  if (!candidate || !isSelectableCandidate(candidate)
    || (!adjudication && !candidateMatchesContext(candidate, args.context, args.product, args.keyword, args.detail.candidates))) {
    return { status: "uncertain", reason: fallbackReason() };
  }
  const availability = await args.checkAvailability(candidate.poiId);
  if (availability.status === "suspended") return { status: "suspended" };
  if (!exact && confidence <= 0.8) return { status: "uncertain", reason: "ambiguous" };
  return {
    status: "available",
    match: {
      poiName: candidate.poiName.trim(),
      poiId: candidate.poiId,
      ...(candidate.province?.trim() ? { province: candidate.province.trim() } : {}),
      ...(candidate.city?.trim() ? { city: candidate.city.trim() } : {}),
      ...(candidate.district?.trim() ? { district: candidate.district.trim() } : {}),
      ...(candidate.country?.trim() ? { country: candidate.country.trim() } : {}),
      ...(typeof candidate.latitude === "number" && typeof candidate.longitude === "number"
        ? { latitude: candidate.latitude, longitude: candidate.longitude } : {}),
      ...(adjudication ? { adjudication } : {}),
    },
  };
}

function candidateDisplayKey(candidate: PoiSuggestCandidate & { poiName: string }): string {
  const location = [candidate.province, candidate.city, candidate.district]
    .map(value => normaliseAdministrativeName(value));
  return [candidate.poiName.trim(), ...location].join("\u0000");
}

export function isPlanningPoiCandidateInContext(
  candidate: PoiSuggestCandidate,
  context: { destinationCity?: string; province?: string } | undefined,
  product: Record<string, unknown>,
  keyword: string,
  candidates?: PoiSuggestCandidate[],
): candidate is PoiSuggestCandidate & { poiName: string; poiId: number } {
  const scoped = context as PoiSuggestContext | undefined;
  return isSelectableCandidate(candidate) && isCompatiblePoiIdentity(scoped?.spotName || keyword, candidate.poiName)
    && candidateMatchesContext(candidate, context, product, keyword, candidates);
}

export function isManualPoiCandidateInVerifiedRouteContext(
  candidate: PoiSuggestCandidate,
  context: { destinationCity?: string; province?: string } | undefined,
  product: Record<string, unknown>,
  keyword: string,
  candidates?: PoiSuggestCandidate[],
): candidate is PoiSuggestCandidate & { poiName: string; poiId: number } {
  if (!candidate.poiName || !isCompatiblePoiIdentity((context as PoiSuggestContext | undefined)?.spotName || keyword, candidate.poiName)) return false;
  if (isPlanningPoiCandidateInContext(candidate, context, product, keyword, candidates)) return true;
  const scoped = context as PoiSuggestContext | undefined;
  if (routeLocationsForKeyword(product, scoped?.spotName || keyword, scoped?.itineraryDay).length) return false;
  return hasVerifiedRouteNeighbourEvidence(candidate, context, product, keyword);
}

function hasVerifiedRouteNeighbourEvidence(
  candidate: PoiSuggestCandidate,
  context: { destinationCity?: string; province?: string } | undefined,
  product: Record<string, unknown>,
  keyword: string,
): boolean {
  if (!isSelectableCandidate(candidate)) return false;
  const province = normaliseAdministrativeName(context?.province);
  if (!province || normaliseAdministrativeName(candidate.province) !== province) return false;
  if (!normaliseAdministrativeName(candidate.city)) return false;
  const basic = isRecord(product.basicInfo) ? product.basicInfo : {};
  if (!Array.isArray(product.itinerary)) return false;
  return product.itinerary.some(day => isRecord(day)
    && dayContainsKeyword(day, keyword)
    && hasVerifiedOriginalRouteNeighbour(day, basic, candidate, province));
}

function candidateMatchesContext(
  candidate: PoiSuggestCandidate,
  context: { destinationCity?: string; province?: string } | undefined,
  product: Record<string, unknown>,
  keyword: string,
  candidates?: PoiSuggestCandidate[],
): boolean {
  const scoped = context as PoiSuggestContext | undefined;
  if (isOverseasCandidate(candidate)) return overseasCandidateMatchesContext({ candidate, context: scoped, product });
  const locations = routeLocationsForKeyword(product, scoped?.spotName || keyword, scoped?.itineraryDay);
  if (!locations.length) {
    const explicit = explicitOriginalRouteDecision(product, scoped?.spotName || keyword, candidate, candidates);
    if (explicit === "allow") return true;
    if (explicit === "deny") return false;
  }
  if (locations.length) {
    if (locations.some(location => routeLocationMatches(candidate, location))) return true;
    const basic = isRecord(product.basicInfo) ? product.basicInfo : {};
    const province = normaliseAdministrativeName(basic.province);
    return locations.length > 0 && !(locations.length === 1 && locations[0]!.bounded)
      && locations.every(location => location.province === province)
      && normaliseAdministrativeName(candidate.province) === province
      && explicitlyNamedUniquePoi(product, keyword, candidate, candidates, province)
      && corridorProvesLocation(product, routeDayNumber(product, scoped?.spotName || keyword, scoped?.itineraryDay), candidate);
  }
  const destinationCity = normaliseAdministrativeName(context?.destinationCity);
  const province = normaliseAdministrativeName(context?.province);
  const candidateCity = normaliseAdministrativeName(candidate.city);
  const candidateProvince = normaliseAdministrativeName(candidate.province);
  if (province && (!candidateProvince || candidateProvince !== province)) return false;
  if (destinationCity && !candidateCity) return false;
  const days = Array.isArray(product.itinerary)
    ? product.itinerary.filter(day => isRecord(day) && dayContainsKeyword(day, keyword)) : [];
  const dayCities = new Set(days.map(day => normaliseAdministrativeName(inferExplicitPoiDayCity(day))).filter(Boolean));
  if (dayCities.size === 1 && !dayCities.has(candidateCity)
    && !itineraryExplicitlyAllowsLocation(product, keyword, candidateCity, candidate.district, candidate.poiName)) return false;
  if (destinationCity && candidateCity !== destinationCity
    && !itineraryExplicitlyAllowsLocation(product, keyword, candidateCity, candidate.district, candidate.poiName)
    && !(province && explicitlyNamedUniquePoi(product, keyword, candidate, candidates, province))) return false;
  return true;
}

function explicitlyNamedUniquePoi(product: Record<string, unknown>, keyword: string,
  candidate: PoiSuggestCandidate, candidates: PoiSuggestCandidate[] | undefined, province: string): boolean {
  const desired = normaliseText(keyword);
  if (!desired || !candidates) return false;
  const basic = isRecord(product.basicInfo) ? product.basicInfo : {};
  const rawIdea = normaliseText(String(basic.userIdea ?? ""));
  const orthographicDesired = /措$/u.test(desired) ? desired.replace(/措$/u, "错")
    : /错$/u.test(desired) ? desired.replace(/错$/u, "措") : desired;
  if (!rawIdea.includes(desired) && !rawIdea.includes(orthographicDesired)) return false;
  if (!Array.isArray(product.itinerary)) return false;
  const days = product.itinerary.filter(day => isRecord(day) && dayContainsKeyword(day, keyword));
  const city = landmarkCity(product, keyword);
  const matchesName = (name: string) => {
    const core = normaliseText(name).replace(/[（）()]/gu, "")
      .replace(/(?:旅游景区|地质公园|风景名胜区|风景区|景区)$/u, "");
    const desiredIdentity = poiRouteIdentityCore(desired);
    const candidateIdentity = poiRouteIdentityCore(core);
    return normaliseText(name) === desired || core === desired || Boolean(city && (core === city + desired || isKnownPoiNameAlias(city + desired, core)))
      || isKnownPoiNameAlias(desired, core)
      || (desiredIdentity.length >= 4 && desiredIdentity === candidateIdentity)
      || (desired.length >= 4 && core.endsWith(desired)
      && days.some(day => normaliseText(dayRouteText(day)).includes(core)
        || hasVerifiedOriginalRouteNeighbour(day, basic, candidate, province)));
  };
  const matches = (item: PoiSuggestCandidate) => matchesName(item.poiName ?? "")
    || Boolean(item.localName && isKnownPoiNameAlias((city ?? "") + desired, item.localName));
  if (!days.length || !matches(candidate)) return false;
  const ids = new Set(candidates.filter(item => isSelectableCandidate(item)
    && matches(item)
    && (isOverseasCandidate(candidate)
      ? isOverseasCandidate(item) && overseasCandidateMatchesContext({ candidate: item, product, context: { province } })
      : normaliseAdministrativeName(item.province) === province)).map(item => item.poiId));
  return ids.size === 1 && ids.has(candidate.poiId);
}

function hasVerifiedOriginalRouteNeighbour(day: Record<string, unknown>, basic: Record<string, unknown>,
  candidate: PoiSuggestCandidate, province: string): boolean {
  const raw = normaliseText(String(basic.userIdea ?? ""));
  const city = normaliseAdministrativeName(candidate.city);
  return Boolean(city) && (Array.isArray(day.spots) ? day.spots : []).some(spot => isRecord(spot)
    && hasCompletePoi(spot) && spot.poiId !== candidate.poiId
    && normaliseText(String(spot.name ?? "")).length >= 4 && raw.includes(normaliseText(String(spot.name)))
    && normaliseAdministrativeName(spot.province) === province && normaliseAdministrativeName(spot.city) === city);
}

function itineraryExplicitlyAllowsLocation(
  product: Record<string, unknown>,
  keyword: string,
  candidateCity: string,
  candidateDistrict: unknown,
  candidatePoiName?: string | null,
): boolean {
  const itinerary = product.itinerary;
  if (!Array.isArray(itinerary)) return false;
  const locations = [
    ...locationNameVariants(candidateCity),
    ...locationNameVariants(candidateDistrict),
  ]
    .filter((location) => location.length >= 2);
  if (locations.length === 0) return false;
  return itinerary.some((day) => {
    if (!isRecord(day) || !dayContainsKeyword(day, keyword)) return false;
    const text = normaliseText(dayRouteText(day));
    if (candidateCity === "山南" && isKnownPoiNameAlias(keyword, candidatePoiName ?? "")) return true;
    return locations.some((location) => text.includes(normaliseText(location)));
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normaliseText(value: string): string {
  return value.replace(/\s+/gu, "").trim();
}

function normaliseAdministrativeName(value: unknown): string {
  return toPlatformShortLocationName(value);
}

function locationNameVariants(value: unknown): string[] {
  const raw = typeof value === "string" ? normaliseText(value) : "";
  const short = normaliseText(normaliseAdministrativeName(value));
  return [...new Set([raw, short].filter(Boolean))];
}
