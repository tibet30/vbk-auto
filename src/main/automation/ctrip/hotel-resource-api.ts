// 将酒店规则所需的住宿城市和晚数同步到携程资源行程段。
import { ensurePlatformHotelRulesApi } from "./hotel-rule-api.js";
export { normalizeHotelResourceLayout, hotelStayGroups, hotelResourceGroups, ctripResourceSegments } from "./hotel-resource-layout.js";

export async function ensureHotelResourceApi(
  page: any,
  product: any,
  productId: string,
  options: { draftRepairAttempted?: boolean } = {},
) {
  return ensurePlatformHotelRulesApi(page, product, productId);
}
