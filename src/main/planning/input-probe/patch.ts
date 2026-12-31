// 把输入探测的修改建议写到产品副本上：接团城市同步目的地与接送城市，住宿城市只改对应天。
import { provinceIncludesCountry } from "../../../shared/destination-region.js";
import type { InputProbeAutoFix, InputProbePatch } from "./types.js";

type Json = Record<string, any>;

export function applyInputProbePatch(product: Json, patch: InputProbePatch): Json {
  const next = structuredClone(product);
  if (patch.kind === "selectCity") {
    const basic = next.basicInfo;
    const city = patch.city;
    if (!basic.province) basic.province = city.countryName;
    if (!provinceIncludesCountry(city.countryName, basic.province)) throw new Error("所选城市与当前产品国家不符，请重新核验");
    basic.selectedCities = [...(basic.selectedCities ?? []).filter((item: Json) => item.cityName !== city.cityName), city];
    if (city.cityName === basic.meetingCity && next.operations?.trafficLine) delete next.operations.trafficLine.availability;
    return next;
  }
  if (patch.kind === "anchorCity") {
    next.basicInfo = { ...next.basicInfo, meetingCity: patch.city, destinationCity: patch.city };
    next.operations = { ...next.operations, pickupCity: patch.city };
    if (next.operations.trafficLine) delete next.operations.trafficLine.availability;
    return next;
  }
  if (patch.kind === "province") {
    next.basicInfo = { ...next.basicInfo, province: patch.province };
    return next;
  }
  if (patch.kind === "addProvinceCountry") {
    const current = String(next.basicInfo?.province ?? "").trim();
    if (!provinceIncludesCountry(patch.country, current)) {
      next.basicInfo = { ...next.basicInfo, province: current ? `${current}、${patch.country}` : patch.country };
    }
    return next;
  }
  next.itinerary = (next.itinerary ?? []).map((day: Json) => (Number(day.day) === patch.day ? { ...day, hotelCity: patch.city } : day));
  return next;
}

export function autoFixNotice(fix: InputProbeAutoFix): string {
  if (fix.via === "route") return `已按首日行政地点和行程住宿地核对 VBK，产品国家已补为「${fix.to}」。`;
  const how = fix.via === "suffix" ? "去掉后缀" : "AI 在 VBK 候选内选定并已重新核验";
  if (fix.patch.kind === "province") return `${fix.field}「${fix.from}」不是国家名，已按 VBK 的国家改为「${fix.to}」（AI 拆分，国家与 VBK 一致）`;
  if (fix.patch.kind === "addProvinceCountry") return `${fix.field}「${fix.from}」在 VBK 属于${fix.to}，已把「${fix.to}」加进产品省份（跨国行程，已重新核验通过）`;
  return `${fix.field}「${fix.from}」在 VBK 里没有，已改为「${fix.to}」（城市 ID ${fix.cityId}，${how}）`;
}
