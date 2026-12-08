// 输入探测的 VBK 只读适配：城市核验复用录入阶段的城市解析，候选搜索走同一个 suggestDepartureCity 接口。
import { vbkSessionRequest } from "../../infrastructure/vbk-session-request.js";
import { assertVbkAckSuccess } from "../../infrastructure/vbk-response-error.js";
import { resolveResourceSegmentCityApi } from "../../automation/ctrip/vehicle-resource-api/segment-apis.js";
import { VBK_RESOURCE_HEAD } from "../../automation/ctrip/vehicle-resource-api/types.js";
import { resolveBasicInfoCityAnchor } from "../../automation/ctrip/basic-info/product-line.js";
import { InputProbeMismatch, type InputProbeCity, type InputProbeRemote } from "../../planning/input-probe/types.js";

const BUSINESS_MISMATCH = /无法唯一匹配|城市列表没有|不在 VBK 城市列表/u;

function toCity(value: Record<string, unknown>): InputProbeCity {
  return {
    cityId: Number(value.cityId),
    cityName: String(value.cityName ?? ""),
    provinceName: String(value.provinceName ?? ""),
    countryName: String(value.countryName ?? ""),
  };
}

export function vbkInputProbeRemote(page: unknown, product: Record<string, unknown>): InputProbeRemote {
  const province = String((product.basicInfo as Record<string, unknown> | undefined)?.province ?? "");
  return {
    async lookup(city, subject, override) {
      const name = subject.id === "anchor" ? resolveBasicInfoCityAnchor(product) : city;
      return resolveResourceSegmentCityApi(page, name, { province: override ?? province }).then(toCity, (error: unknown) => {
        if (error instanceof Error && BUSINESS_MISMATCH.test(error.message)) throw new InputProbeMismatch(error.message);
        throw error;
      });
    },
    async search(keyword) {
      const response = await vbkSessionRequest(page as never, {
        endpoint: "https://online.ctrip.com/restapi/soa2/15638/suggestDepartureCity",
        browserRequestTimeoutMs: 12_000,
        evaluateTimeoutMs: 15_000,
        errorLabel: "VBK 城市候选查询",
        headers: { cookieorigin: "https://vbooking.ctrip.com" },
        body: { contentType: "json", head: VBK_RESOURCE_HEAD, keyword },
      });
      const cities = (assertVbkAckSuccess(response.payload, "VBK 城市候选查询") as { cities?: unknown }).cities;
      return (Array.isArray(cities) ? cities : []).map((item) => toCity(item as Record<string, unknown>));
    },
  };
}
