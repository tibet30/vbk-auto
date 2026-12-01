// 境外景点的地域硬门：境外候选没有省级节点，只核对平台给的国家是否就是产品目的地；同国多城与译名取舍交给 AI 裁决。
import type { PoiSuggestCandidate } from "../../shared/contracts.js";
import { isChinaCountryName } from "../../shared/location-short-name.js";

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
  return [context?.destinationCity, context?.province, basic.destination, basic.destinationCity, basic.meetingCity, basic.province]
    .map(text).filter((value) => value.length >= 2);
}

/** 候选的国家、省或城市必须整名等于产品目的地写法之一；不做子串判断，白俄罗斯不算俄罗斯。 */
export function overseasCountryAllowed(candidate: PoiSuggestCandidate, product: Record<string, unknown>, context?: Scope): boolean {
  const places = productPlaceNames(product, context);
  return [candidate.country, candidate.province, candidate.city].map(text).some((name) => name.length >= 2 && places.includes(name));
}

export function overseasCandidateMatchesContext(args: {
  candidate: PoiSuggestCandidate;
  context: Scope | undefined;
  product: Record<string, unknown>;
}): boolean {
  return overseasCountryAllowed(args.candidate, args.product, args.context);
}
