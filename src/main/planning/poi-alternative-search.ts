// 在境外原名未命中时查询同一地点的不同译名，仍由统一选择器核验。
import { originalOvernightRoute } from "../../shared/original-itinerary-route.js";
import { routeDayNumber } from "./poi-day-text.js";
import { isReplayDataMissing } from "../infrastructure/replay-data-error.js";
import { poiSearchAliases } from "../../shared/poi-name-aliases.js";
import type { PoiSuggestDetailResult } from "../../shared/contracts-types.js";
import { logInfo, logWarn } from "../../shared/log-timestamp.js";
import { isProvinceLevelName } from "./runtime/province-scope.js";

export function landmarkCity(product: Record<string, unknown>, keyword: string, day?: number): string | undefined {
  if (!/^(?:钟楼|钟塔|大教堂|市政厅)$/u.test(keyword) || !isOverseasProduct(product)) return undefined;
  const source = originalOvernightRoute(product, { day: routeDayNumber(product, keyword, day) }) ?? "";
  const groups = [...source.matchAll(/(?:^|】|→|[-—])\s*([\p{Script=Han}]{2,8}?)(?:老城|古城|旧城)\s*[→—-]\s*((?:钟楼|钟塔|大教堂|市政厅)(?:[与和→](?:钟楼|钟塔|大教堂|市政厅))*)\s*(?=$|[；;。，→—-])/gu)]
    .filter(match => match[2]!.includes(keyword));
  return groups.length === 1 ? groups[0]![1] : undefined;
}

const MAX_ALTERNATIVE_NAMES = 3;

export interface PoiNameProposalRequest {
  localProductId?: string;
  desired: string;
  product: Record<string, unknown>;
  context: Record<string, unknown>;
  tried: string[];
}

export type PoiNameProposer = (request: PoiNameProposalRequest) => Promise<string[]>;

export function isOverseasProduct(product: Record<string, unknown>): boolean {
  const basic = product.basicInfo && typeof product.basicInfo === "object" ? product.basicInfo as Record<string, unknown> : {};
  const province = typeof basic.province === "string" ? basic.province.trim() : "";
  return Boolean(province) && !isProvinceLevelName(province);
}

const key = (value: string) => value.replace(/\s+/gu, "").toLowerCase();

export async function widenPoiSearch(args: {
  localProductId?: string;
  keyword: string;
  product: Record<string, unknown>;
  context: Record<string, unknown>;
  detail: PoiSuggestDetailResult;
  propose?: PoiNameProposer;
  search(name: string): Promise<PoiSuggestDetailResult>;
}): Promise<PoiSuggestDetailResult | undefined> {
  if (!isOverseasProduct(args.product)) return undefined;
  const aliases = poiSearchAliases(args.keyword);
  if (!aliases.length && !args.propose) return undefined;
  let names: string[];
  try {
    names = aliases.length ? aliases : await args.propose!({ ...(args.localProductId ? { localProductId: args.localProductId } : {}), desired: args.keyword, product: args.product, context: args.context, tried: [args.keyword] });
  } catch (error) {
    if (isReplayDataMissing(error)) throw error;
    logWarn("[POI] alternative-names failed", { keyword: args.keyword, error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
  const seen = new Set([key(args.keyword)]);
  const unique = names.map((name) => name.trim()).filter((name) => name && !seen.has(key(name)) && Boolean(seen.add(key(name))))
    .slice(0, Math.max(aliases.length, MAX_ALTERNATIVE_NAMES));
  const known = new Set(args.detail.candidates.map((item) => item.poiId));
  const added = [];
  for (const name of unique) {
    try {
      const found = await args.search(name);
      for (const candidate of found.candidates) {
        if (candidate.poiId && known.has(candidate.poiId)) continue;
        if (candidate.poiId) known.add(candidate.poiId);
        added.push(candidate);
      }
    } catch (error) {
      if (isReplayDataMissing(error)) throw error;
      logWarn("[POI] alternative-name search failed", { keyword: args.keyword, name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  logInfo("[POI] alternative-names", { keyword: args.keyword, proposed: unique, added: added.length });
  if (!added.length) return undefined;
  return { ...args.detail, candidates: [...args.detail.candidates, ...added], poiListCount: args.detail.poiListCount + added.length, best: null };
}
