/** 保存行程前按 poiId 回查 suggestPoi，补齐 VBK 校验依赖的类型字段。 */

import { buildPoiSuggestRequest } from "../../../infrastructure/poi-suggest.js";
import { vbkSessionRequest } from "../../../infrastructure/vbk-session-request.js";
import { canonicalPoiName } from "./poi-name.js";
import type { ApiPage } from "./transport.js";
import type { ProductItineraryDay } from "./itinerary-transform.js";
import { requiresItineraryPoi } from "../../../../shared/itinerary-activity-kind.js";

type PoiCandidate = {
  poiId?: unknown;
  poiType?: { key?: unknown; name?: unknown } | null;
  ticketType?: { key?: unknown; name?: unknown } | null;
};

function positiveInteger(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function candidatesFrom(payload: unknown): PoiCandidate[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const body = payload as Record<string, unknown>;
  if (Array.isArray(body.poiList)) return body.poiList as PoiCandidate[];
  const data = body.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const list = (data as Record<string, unknown>).poiList;
    if (Array.isArray(list)) return list as PoiCandidate[];
  }
  return [];
}

export async function enrichItineraryPoiMetadata(
  page: ApiPage,
  itinerary: ProductItineraryDay[],
): Promise<ProductItineraryDay[]> {
  const cache = new Map<number, {
    poiType: { key: number; name: string };
    ticketType: { key: number; name: string } | null;
    poiData: Record<string, unknown>;
    canonicalName: string;
  }>();
  const enriched: ProductItineraryDay[] = [];
  for (const day of itinerary) {
    const spots = [];
    for (const spot of day.spots ?? []) {
      if (!requiresItineraryPoi(spot)) {
        spots.push({ ...spot });
        continue;
      }
      const poiId = typeof spot.poiId === "number" ? spot.poiId : 0;
      const keyword = String(spot.poiName || spot.name || "").trim();
      if (!poiId || !keyword) throw new Error(`景点缺 poiId/poiName，无法回查类型：${JSON.stringify(spot)}`);
      let metadata = cache.get(poiId);
      if (!metadata) {
        const result = await vbkSessionRequest(page, {
          endpoint: "https://online.ctrip.com/restapi/soa2/20049/suggestPoi",
          body: buildPoiSuggestRequest(keyword),
          browserRequestTimeoutMs: 12_000,
          evaluateTimeoutMs: 15_000,
          errorLabel: "VBK 行程 POI 类型查询",
          includeCidQuery: false,
        });
        const match = candidatesFrom(result.payload).find((candidate) => String(candidate.poiId) === String(poiId));
        const poiTypeKey = positiveInteger(match?.poiType?.key);
        if (!match?.poiType || poiTypeKey === null) {
          throw new Error(`VBK suggestPoi 未返回 poiId=${poiId}（${keyword}）的有效 poiType`);
        }
        metadata = {
          // Electron 原生会话通道与页面 fetch 的 JSON 解码存在差异：平台偶发把
          // 枚举 key 返回成字符串。两种响应语义相同，统一为 number 后再写入。
          poiType: { key: poiTypeKey, name: String(match.poiType.name ?? "") },
          ticketType: positiveInteger(match.ticketType?.key) !== null
            ? { key: positiveInteger(match.ticketType?.key)!, name: String(match.ticketType?.name ?? "") }
            : null,
          poiData: { ...(match as Record<string, unknown>) },
          // poiName 以 poiId 命中的 suggestPoi 权威名为准（去 BOM/零宽）：规划期快照名
          // 可能已漂移（Stadion→Stadium），不归一则回读按精确名比对必然失败。
          canonicalName: canonicalPoiName((match as Record<string, unknown>).poiName),
        };
        cache.set(poiId, metadata);
      }
      const { canonicalName, ...fields } = metadata;
      spots.push({ ...spot, ...fields, ...(canonicalName ? { poiName: canonicalName } : {}) });
    }
    enriched.push({ ...day, spots });
  }
  return enriched;
}
