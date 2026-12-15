// 将行政地点别名和平台缺失城市映射为对应的可写名称。
const NON_WRITABLE_CITY_NAMES: ReadonlyMap<string, string> = new Map([
  ["采尔玛特", "采尔马特"],
  ["琉森", "卢塞恩"],
  ["龙疆", "隆格恩"],
  ["潮汕", "汕头"],
  ["南澳岛", "汕头"],
  ["珠峰小镇", "定日"],
  ["巴松村", "定日"],
  ["塔尔钦", "普兰"],
  ["塔钦", "普兰"],
]);

const HOTEL_LOCATION_PRIORITY_ORDER: readonly string[] = ["南澳岛", "汕头", "潮州"];

export function toWritableAdministrativeCityName(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return trimmed;
  return NON_WRITABLE_CITY_NAMES.get(trimmed) ?? trimmed;
}

export function isNonWritableCityAlias(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && NON_WRITABLE_CITY_NAMES.has(trimmed);
}

const VBK_MISSING_CITY_NAMES: ReadonlyMap<string, string> = new Map([
  ["万州", "重庆"],
]);

export function toVbkCityName(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return trimmed;
  return VBK_MISSING_CITY_NAMES.get(trimmed) ?? trimmed;
}

export function hotelLocationFromHotelText(value: string): string {
  const administrative = value.trim().replace(/^(?:安排)?(?:入住|住在|住宿于)\s*/, "")
    .match(/^([\p{Script=Han}]{1,12}?(?:自治县|县级市|市|县|旗))/u)?.[1];
  if (administrative) return administrative;
  const shortLocality = value.trim().match(/^([\p{Script=Han}]{2,12}?)(?:当地|市区)(?:[1-5一二三四五]\s*(?:钻|星))?(?:酒店|住宿|民宿|客栈)/u)?.[1];
  if (shortLocality && !/(?:镇|村|景区|片区|园区|街区)$/u.test(shortLocality)) return shortLocality;
  for (const candidate of HOTEL_LOCATION_PRIORITY_ORDER) {
    if (value.includes(candidate)) return candidate;
  }
  return "";
}

const FINAL_SENDOFF_ALLOWED_ALIASES: ReadonlySet<string> = new Set([
  "南澳岛",
]);

export function isFinalSendoffAllowedAlias(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && FINAL_SENDOFF_ALLOWED_ALIASES.has(trimmed);
}
