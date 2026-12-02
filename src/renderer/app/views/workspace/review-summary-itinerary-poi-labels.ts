import type { PoiSuggestCandidate } from "../../../../shared/contracts";
import { isChinaCountryName } from "../../../../shared/location-short-name.js";
import { formatPoiRegion } from "./review-summary-itinerary-types";

/**
 * 人工选点下拉的文案：
 *   - 选项行要在一行里给出「是谁 + 在哪」，境外候选平台常只回当地语言名，
 *     所以补本地原名、国家层与短地址；
 *   - 选中后的详情行再给 POI ID / 完整地址 / 坐标，便于回平台与日志对账。
 */

const CANDIDATE_ADDRESS_MAX = 30;
const CANDIDATE_DETAIL_ADDRESS_MAX = 120;

export function formatCandidateOptionLabel(candidate: PoiSuggestCandidate): string {
  const name = candidate.poiName?.trim() || "未命名 POI";
  const localName = candidate.localName?.trim() ?? "";
  const nameWithLocal = localName && localName !== name ? `${name}（${localName}）` : name;
  return [nameWithLocal, formatCandidateLocation(candidate), shortenText(candidate.address, CANDIDATE_ADDRESS_MAX)]
    .filter(Boolean)
    .join(" · ");
}

export function formatCandidateDetail(candidate: PoiSuggestCandidate): string | null {
  const address = shortenText(candidate.address, CANDIDATE_DETAIL_ADDRESS_MAX);
  const coordinates = typeof candidate.latitude === "number" && typeof candidate.longitude === "number"
    ? `坐标 ${candidate.latitude.toFixed(4)}, ${candidate.longitude.toFixed(4)}`
    : "";
  const parts = [candidate.poiId ? `POI ${candidate.poiId}` : "", address ? `地址 ${address}` : "", coordinates]
    .filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function formatCandidateLocation(candidate: PoiSuggestCandidate): string {
  const region = formatPoiRegion(candidate) ?? "";
  const country = candidate.country?.trim() ?? "";
  // 境内候选的省市已能定位，只补境外缺的国家层。
  if (!country || isChinaCountryName(country)) return region || "地域未知";
  if (region.startsWith(country)) return region;
  return region ? `${country}/${region}` : country;
}

function shortenText(value: string | null | undefined, max: number): string {
  const text = value?.trim() ?? "";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
