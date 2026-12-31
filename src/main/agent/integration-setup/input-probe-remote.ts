// 输入探测的 VBK 只读适配：城市核验复用录入阶段的城市解析，候选搜索走同一个 suggestDepartureCity 接口。
import { toVbkCityName } from "../../../shared/region-overrides.js";
import { selectedCity } from "../../planning/input-probe/city-selection.js";
import { explicitDomesticStay } from "../../planning/input-probe/inputs.js";
import { toPlatformShortLocationName } from "../../../shared/location-short-name.js";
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
      const region = override ?? province;
      const domesticStay = city === subject.value && explicitDomesticStay(product, subject, region);
      const context = domesticStay ? { countryName: "中国", provinceHint: region } : { province: region, selection: selectedCity(product, name) };
      return resolveResourceSegmentCityApi(page, name, context).then(result => {
        const resolved = toCity(result);
        if (domesticStay && (!resolved.provinceName.trim()
          || (toPlatformShortLocationName(resolved.cityName) !== toPlatformShortLocationName(city)
            && toPlatformShortLocationName(resolved.provinceName) !== toPlatformShortLocationName(region)))) {
          throw new InputProbeMismatch("明确住宿城市缺少唯一的同名行政归属");
        }
        if (toPlatformShortLocationName(resolved.cityName) !== toPlatformShortLocationName(toVbkCityName(name))) {
          resolved.requiresParentConfirmation = true;
        }
        return resolved;
      }, (error: unknown) => {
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
