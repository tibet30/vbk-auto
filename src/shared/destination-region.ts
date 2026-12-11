/**
 * 目的地地域与行政名称判定（境内 / 港澳台 / 境外）。
 *
 * 两处使用：
 *   - sale-control 的合同匹配：账号合同按「境内 / 出境」切分产品类别；
 *   - basic-info 的城市匹配：境外城市没有省级节点，国家名要由省份字段推导，
 *     否则会默认按「中国」过滤，把「圣彼得堡」这类候选全部筛掉。
 */

type Text = unknown;

const text = (value: Text): string => (typeof value === "string" ? value.replace(/\s+/gu, "").trim() : "");

/** 中国内地省级行政区短名。 */
export const CHINA_MAINLAND_PROVINCES: ReadonlySet<string> = new Set([
  "北京", "天津", "河北", "山西", "内蒙古", "辽宁", "吉林", "黑龙江",
  "上海", "江苏", "浙江", "安徽", "福建", "江西", "山东", "河南",
  "湖北", "湖南", "广东", "广西", "海南", "重庆", "四川", "贵州",
  "云南", "西藏", "陕西", "甘肃", "青海", "宁夏", "新疆",
]);

/** 港澳台：携程合同归「出境」，平台国家节点也不是「中国」。 */
export const HK_MO_TW: ReadonlySet<string> = new Set(["香港", "澳门", "台湾"]);

/** 常见境外目的地短名，用于省份缺失时确认目的地确实在境外。 */
export const OVERSEAS_PLACES: ReadonlySet<string> = new Set([
  "日本", "韩国", "朝鲜", "蒙古", "越南", "泰国", "新加坡", "马来西亚", "印度尼西亚",
  "菲律宾", "文莱", "柬埔寨", "老挝", "缅甸", "东帝汶", "尼泊尔", "不丹", "斯里兰卡",
  "马尔代夫", "印度", "巴基斯坦", "孟加拉国", "哈萨克斯坦", "吉尔吉斯斯坦", "乌兹别克斯坦",
  "俄罗斯", "白俄罗斯", "乌克兰", "格鲁吉亚", "亚美尼亚", "阿塞拜疆", "土耳其", "英国",
  "爱尔兰", "法国", "德国", "意大利", "西班牙", "葡萄牙", "荷兰", "比利时", "瑞士",
  "奥地利", "希腊", "捷克", "匈牙利", "波兰", "克罗地亚", "塞尔维亚", "冰岛", "挪威",
  "瑞典", "芬兰", "丹麦", "美国", "加拿大", "墨西哥", "巴西", "阿根廷", "智利", "秘鲁",
  "澳大利亚", "新西兰", "埃及", "南非", "摩洛哥", "肯尼亚", "阿联酋", "沙特阿拉伯",
  "以色列", "卡塔尔", "约旦", "伊朗",
]);

/** 中国省级行政后缀；「四川省 / 成都市 / 广西壮族自治区」都按境内处理。 */
const CHINA_ADMIN_SUFFIX = /(?:省|自治区|特别行政区|自治州|地区|盟|市)$/u;

/** 国家名后缀：用于把「俄罗斯联邦」还原成平台国家节点「俄罗斯」。 */
const COUNTRY_SUFFIX = /(?:联邦|共和国|王国|合众国)$/u;

const shortName = (value: string): string => value
  .replace(/维吾尔自治区$/u, "")
  .replace(/壮族自治区$/u, "")
  .replace(/回族自治区$/u, "")
  .replace(/自治区$/u, "")
  .replace(/特别行政区$/u, "")
  .replace(/自治州$/u, "")
  .replace(/省$/u, "")
  .replace(/市$/u, "")
  .trim();

/** 中国内地省级行政区（含全称写法）。 */
export function isChinaMainlandProvinceName(value: Text): boolean {
  const raw = text(value);
  if (!raw) return false;
  if (raw === "中国") return false;
  const short = shortName(raw);
  if (CHINA_MAINLAND_PROVINCES.has(short)) return true;
  return CHINA_ADMIN_SUFFIX.test(raw);
}

export function isHongKongMacaoTaiwanName(value: Text): boolean {
  return HK_MO_TW.has(shortName(text(value)));
}

export function isOverseasPlaceName(value: Text): boolean {
  const raw = text(value);
  if (!raw) return false;
  return OVERSEAS_PLACES.has(shortName(raw));
}

/**
 * 由省份字段推导平台国家节点名：
 *   - 中国内地省份 → 「中国」；
 *   - 「俄罗斯联邦」→「俄罗斯」；「日本」→「日本」；
 *   - 港澳台 → 「中国香港 / 中国澳门 / 中国台湾」；
 *   - 无法判断 → 空串（调用方不做国家过滤）。
 */
export function countryNameFromProvince(value: Text): string {
  const raw = text(value);
  if (!raw) return "";
  if (raw === "中国" || raw === "中华人民共和国") return "中国";
  if (isHongKongMacaoTaiwanName(raw)) return `中国${shortName(raw)}`;
  if (isChinaMainlandProvinceName(raw)) return "中国";
  return raw.replace(COUNTRY_SUFFIX, "").trim() || raw;
}

/**
 * 境外产品可跨多国（冰岛、挪威）：省份字段按分隔符拆成国家集合，各段复用单国推导。
 * 入参已由 text() 去掉全部空白（含「俄罗斯 联邦」这类写法），分隔符里不再放空白，
 * 否则「俄罗斯 联邦」会被拆成两个国家。
 */
const PROVINCE_COUNTRY_SEPARATORS = /[、，,；;／/｜|＋+]/u;

export function countryNamesFromProvince(value: Text): string[] {
  const raw = text(value);
  if (!raw) return [];
  if (isChinaMainlandProvinceName(raw)) return ["中国"];
  const parts = raw.split(PROVINCE_COUNTRY_SEPARATORS).map((part) => part.trim()).filter(Boolean);
  const names = parts.map(countryNameFromProvince).filter(Boolean);
  return [...new Set(names)];
}

/** 城市国家是否落在产品的国家集合内（任一命中即算同国）。 */
export function provinceIncludesCountry(cityCountry: Text, province: Text): boolean {
  return countryNamesFromProvince(province).some((country) => countryNamesMatch(cityCountry, country));
}

/** 省份字段是否已是一个或多个公认国家名（而非写成州名、别称）：决定可否按「跨国追加国家」处理。 */
export function provinceIsCountryNames(value: Text): boolean {
  const countries = countryNamesFromProvince(value);
  return countries.length > 0 && countries.every((country) => isOverseasPlaceName(country));
}

/** 省份字段按分隔符拆成标签（不做国家归一）：境外多国时逐个录入，境内单省原样返回。 */
export function splitProvinceLabels(value: Text): string[] {
  const raw = text(value);
  if (!raw) return [];
  const parts = raw.split(PROVINCE_COUNTRY_SEPARATORS).map((part) => part.trim()).filter(Boolean);
  return parts.length ? [...new Set(parts)] : [raw];
}

/** 国家名宽松比对：允许「泰」与「泰国」这类简写差异，但「中国」必须完全相等。 */
export function countryNamesMatch(actual: Text, expected: Text): boolean {
  const left = text(actual);
  const right = text(expected);
  if (!left || !right) return false;
  if (left === right) return true;
  // 「中国香港」不能被「中国」当成内地城市。
  if (left === "中国" || right === "中国") return false;
  if (left.length >= 2 && right.startsWith(left)) return true;
  if (right.length >= 2 && left.startsWith(right)) return true;
  return false;
}

const CITY_STATE_NAMES: ReadonlySet<string> = new Set(["新加坡"]);

export function isCountryNameAsCity(value: Text): boolean {
  return isOverseasPlaceName(value) && !CITY_STATE_NAMES.has(shortName(text(value)));
}

const CITY_FIELD_PATHS: ReadonlyArray<readonly [string, string]> = [
  ["basicInfo", "meetingCity"], ["basicInfo", "destinationCity"], ["operations", "pickupCity"],
];

export function countryNameCityFields(product: unknown): string[] {
  const root = product && typeof product === "object" ? product as Record<string, unknown> : {};
  return CITY_FIELD_PATHS.flatMap(([section, key]) => {
    const group = root[section];
    const value = group && typeof group === "object" ? (group as Record<string, unknown>)[key] : undefined;
    return isCountryNameAsCity(value) ? [`${section}.${key}`] : [];
  });
}
