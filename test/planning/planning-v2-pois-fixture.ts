// 构造用于规划测试的携程景点详情响应。
import type { PoiSuggestDetailResult } from "../../src/shared/contracts.js";

export function detail(args: { requested: string; poiName?: string; poiId?: number; province?: string; city?: string; district?: string; address?: string; textFields?: Array<{ path: string; value: string }> }): PoiSuggestDetailResult {
  const poiName = args.poiName ?? args.requested;
  const poiId = args.poiId ?? 101;
  return {
    httpStatus: 200,
    businessStatus: "Success",
    poiListCount: 1,
    best: { poiName, poiId },
    candidates: [{
      index: 0,
      poiName,
      poiId,
      selectable: true,
      textFields: args.textFields ?? [
        { path: "districtInfo.provinceName", value: args.province ?? "西藏" },
        { path: "districtInfo.cityName", value: args.city ?? "拉萨" },
        { path: "districtInfo.districtName", value: args.district ?? "城关区" },
        { path: "address", value: args.address ?? "北京中路" },
      ],
    }],
  };
}
