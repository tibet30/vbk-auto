import { toPlatformShortLocationName } from "../../../../shared/location-short-name.js";
import {
  countryNameFromProvince,
  countryNamesMatch,
  isChinaMainlandProvinceName,
  isCountryNameAsCity,
} from "../../../../shared/destination-region.js";

type City = Record<string, any>;
export interface AdministrativeCityContext { province?: string; countryName?: string }

/**
 * Same-name cities must be narrowed by the product's existing geography.
 *
 * 境外城市在平台里没有省级节点（圣彼得堡的 provinceName 为空、countryName 为
 * 「俄罗斯」），所以国家名要由省份字段推导（「俄罗斯联邦」→「俄罗斯」），
 * 且只有中国内地省份才按 province 过滤；否则会把境外候选全部筛掉。
 */
export function selectAdministrativeCity(cities: unknown, cityName: string, context: AdministrativeCityContext = {}): City {
  const target = toPlatformShortLocationName(cityName);
  const province = toPlatformShortLocationName(context.province);
  const country = context.countryName?.trim() || countryNameFromProvince(context.province);
  const useProvince = Boolean(province) && isChinaMainlandProvinceName(context.province);
  const named = (Array.isArray(cities) ? cities : []).filter((city): city is City =>
    Boolean(city) && typeof city === "object" && !Array.isArray(city)
    && toPlatformShortLocationName(String(city.cityName ?? "")) === target);
  const regional = named.filter(city =>
    (!country || countryNamesMatch(city.countryName, country))
    && (!useProvince || toPlatformShortLocationName(String(city.provinceName ?? "")) === province));
  // 短名会把「长沙县」折叠成「长沙」；多个候选时，平台原名与请求名完全一致的那个才是目标。
  const sameRawName = regional.length > 1
    ? regional.filter(city => String(city.cityName ?? "").trim() === cityName.trim())
    : [];
  const exact = sameRawName.length === 1 ? sameRawName : regional;
  if (exact.length !== 1) {
    const actual = named.map(city => `${city.countryName || "国家缺失"}/${city.provinceName || "省份缺失"}/${city.cityName}(ID=${city.cityId ?? "缺失"})`).join("、") || "无同名候选";
    const countryHint = isCountryNameAsCity(cityName) ? "「" + cityName + "」是国家名，请改成具体城市（如行程所在城市）后重试。" : "";
    throw new Error(`城市「${cityName}」无法唯一匹配：${exact.length} 个规范候选；要求${[country, useProvince ? province : "", target].filter(Boolean).join("/")}唯一城市（1个）；实际同名${named.length}个，地域筛选后${exact.length}个；差异${exact.length}≠1；候选：${actual}。${countryHint}`);
  }
  return exact[0]!;
}
