import { saveStructuredProductClauses } from "./clauses-api.js";
import { countryNamesFromProvince } from "../../../shared/destination-region.js";
import { enrichItineraryPoiMetadata } from "./itinerary-api/poi-metadata.js";
import { isExteriorOnlyVisit } from "./itinerary-api/visit-semantics.js";
import type { VbkSessionRequestBrowser } from "../../infrastructure/vbk-session-request.js";

type ItinerarySpot = {
  name?: string | null;
  poiName?: string | null;
  ticketType?: { key?: number | null } | null;
  description?: string | null;
};

type ItineraryDay = { spots?: ItinerarySpot[] | null };

/**
 * 费用包含的成人首道门票，仅列入 VBK 明确标记为「收费」的行程景点。
 * 以 poiId 去重，避免同一景点跨天游览时重复出现在条款中；没有明确票型的
 * 景点不做推断，避免把未知信息写进对客条款。
 */
export function buildAdultTicketInclusionText(itinerary: ItineraryDay[]): string {
  const names = new Set<string>();
  for (const day of itinerary ?? []) {
    for (const spot of day?.spots ?? []) {
      if (spot?.ticketType?.key !== 1 || isExteriorOnlyVisit(spot?.description)) continue;
      const name = String(spot.poiName ?? spot.name ?? "").trim();
      if (name) names.add(name);
    }
  }
  return [...names].join("+");
}

/**
 * 条款阶段只允许走 API 写入和远端回读。
 *
 * 旧的页面 tab/textarea 保存路径已经废弃：自动化主链会在产品壳创建完成后
 * 调用本函数，因此缺少 productId 必须明确失败，不能降级为 DOM 点击。
 */
export async function fillAndSaveTerms(page: VbkSessionRequestBrowser, product: any, productId?: string) {
  if (!productId) throw new Error("条款 API 写入需要 VBK 产品 ID");
  const itinerary = Array.isArray(product.itinerary) ? product.itinerary : [];
  const enrichedItinerary = itinerary.length
    ? await enrichItineraryPoiMetadata(page as never, itinerary)
    : [];
  return saveStructuredProductClauses(page, productId, {
    productForm: product.sales?.productForm,
    childBookable: Number(product.commercial?.pricing?.child) !== 0,
    overseasCountry: overseasCountryOf(product),
    adultTicketInclusionText: buildAdultTicketInclusionText(enrichedItinerary),
  });
}

/**
 * 出境签证条款的兜底国家只取产品的主目的地国家（省份集合里的第一个国家），与 VBK
 * 产品基本信息里的单一 destinationCountryName 对齐。境外产品可跨多国（冰岛、挪威），
 * 但 VBK 产品的目的地国家只有一个；把整串「冰岛、挪威」写进费用包含-签证会因含产品国家
 * 范围外的国家被平台判为「途径国家签证未维护」而拒绝保存。
 * 平台回传的 visaInfos（申根多国归并成「申根国」）优先于这个兜底值。
 */
function overseasCountryOf(product: any): string {
  const [country] = countryNamesFromProvince(product.basicInfo?.province);
  return !country || country === "中国" ? "" : country;
}
