// 为核验不过的城市输入生成修改建议：从用户原文里出现的地名向 VBK 查询，只保留产品所在国家内的城市。
import { constraintUserIdea } from "../../../shared/product-idea-optimization.js";
import { isChinaMainlandProvinceName, isOverseasPlaceName, provinceIncludesCountry, provinceIsCountryNames } from "../../../shared/destination-region.js";
import { toPlatformShortLocationName } from "../../../shared/location-short-name.js";
import { mergedDailyRouteSources } from "../../agent/daily-route-source.js";
import type { InputProbeCity, InputProbeRemote, InputProbeSubject, InputProbeSuggestion } from "./types.js";

type Json = Record<string, unknown>;

const MAX_KEYWORDS = 12;
const MAX_SUGGESTIONS = 4;
const MIN_PREFIX = 2;
const TRANSFER_SUFFIX = /(?:接机|送机|接站|送站|接团|送团|市区|城区)$/u;
const STAY_PREFIX = /^(?:入住|住宿于|住在|住宿|抵达|到达|前往|住|宿)/u;
const HAN_NAME = /^[\p{Script=Han}]{2,8}$/u;

export function stripTransferSuffix(name: string): string {
  return name.replace(TRANSFER_SUFFIX, "");
}

export function routeKeywords(product: Json): string[] {
  const basic = (product.basicInfo && typeof product.basicInfo === "object" ? product.basicInfo : {}) as Json;
  const counts = new Map<string, number>();
  for (const source of mergedDailyRouteSources(constraintUserIdea(basic))) {
    for (const part of source.text.split(/[-—–→、，,；;：:\s]+/u)) {
      const keyword = part.trim().replace(STAY_PREFIX, "").replace(TRANSFER_SUFFIX, "");
      if (HAN_NAME.test(keyword)) counts.set(keyword, (counts.get(keyword) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1]).map(([keyword]) => keyword).slice(0, MAX_KEYWORDS);
}

function sameCountry(city: InputProbeCity, province: string): boolean {
  return !province || provinceIncludesCountry(city.countryName, province);
}

function namesOf(city: InputProbeCity): string {
  return toPlatformShortLocationName(city.cityName);
}

function leadingNames(keyword: string): string[] {
  const names: string[] = [];
  for (let length = keyword.length - 1; length >= MIN_PREFIX; length -= 1) names.push(keyword.slice(0, length));
  return names;
}

export async function candidateCities(
  remote: InputProbeRemote, product: Json, province: string, exclude: string,
): Promise<InputProbeCity[]> {
  const excluded = toPlatformShortLocationName(exclude);
  const exact = new Map<number, InputProbeCity>();
  const prefixed = new Map<number, InputProbeCity>();
  const leading = new Map<number, InputProbeCity>();
  const search = async (keyword: string) => (await remote.search(keyword)).filter((item) => sameCountry(item, province));
  for (const keyword of routeKeywords(product)) {
    const target = toPlatformShortLocationName(keyword);
    const results = await search(keyword);
    const literal = results.filter((city) => city.cityName === keyword);
    const matched = literal.length ? literal : results.filter((item) => namesOf(item) === target);
    for (const city of matched) exact.set(city.cityId, city);
    for (const city of results) {
      if (target.length >= 3 && namesOf(city) !== target && namesOf(city).startsWith(target)) prefixed.set(city.cityId, city);
    }
    if (matched.length || keyword.length <= MIN_PREFIX) continue;
    for (const name of leadingNames(keyword)) {
      if (toPlatformShortLocationName(name) === excluded) continue;
      const hit = (await search(name)).find((city) => city.cityName === name);
      if (hit) { leading.set(hit.cityId, hit); break; }
    }
  }
  const pool = exact.size || leading.size ? new Map([...exact, ...leading]) : prefixed;
  return [...pool.values()].slice(0, MAX_SUGGESTIONS);
}

function describe(city: InputProbeCity): string {
  const area = [city.countryName, city.provinceName].filter(Boolean).join("/");
  return `「${city.cityName}」（${area}，ID ${city.cityId}）`;
}

export function anchorSuggestions(cities: readonly InputProbeCity[]): InputProbeSuggestion[] {
  return cities.map((city) => ({
    label: `接团城市和目的地城市改为${describe(city)}`,
    patch: { kind: "anchorCity" as const, city: city.cityName },
  }));
}

export function staySuggestions(day: number, cities: readonly InputProbeCity[]): InputProbeSuggestion[] {
  return cities.map((city) => ({
    label: `第 ${day} 天住宿城市改为${describe(city)}`,
    patch: { kind: "stayCity" as const, day, city: city.cityName },
  }));
}

/**
 * 跨国行程建议：住宿/接团城市在 VBK 里唯一真实存在、但国家不在产品省份集合内时，
 * 把那个国家加进产品省份（境外产品可多国）。只有候选唯一落在单一境外国家时才给，
 * 多国歧义或该名字根本不在 VBK 时不给——避免把误解析的地名（如「上岛」）引到别国。
 */
export async function crossCountrySuggestion(
  remote: InputProbeRemote, subject: InputProbeSubject, province: string,
): Promise<InputProbeSuggestion | undefined> {
  if (!provinceIsCountryNames(province)) return undefined;
  const target = toPlatformShortLocationName(subject.value);
  const results = await remote.search(subject.value);
  const foreign = results.filter((city) =>
    namesOf(city) === target && isOverseasPlaceName(city.countryName)
    && !provinceIncludesCountry(city.countryName, province));
  const countries = [...new Set(foreign.map((city) => city.countryName.trim()))];
  if (countries.length !== 1) return undefined;
  const country = countries[0]!;
  const where = subject.day === undefined ? "接团城市" : `第 ${subject.day} 天住宿城市`;
  return {
    label: `产品省份加上「${country}」（${where}「${subject.value}」在${country}，按跨国行程处理）`,
    patch: { kind: "addProvinceCountry", country },
  };
}

/** 省份字段要写成的值：境内填城市实际所在的省份，境外只填国家。 */
function regionNameOf(city: InputProbeCity, province: string): string {
  return isChinaMainlandProvinceName(province) ? city.provinceName.trim() : city.countryName.trim();
}

/**
 * 核验不过时的修改建议：城市名本身要改的给城市建议；名字其实是同一座城市、只是省份/国家对不上的，
 * 给改省份的建议（否则选中同名城市是空操作），并且不给改不出变化的建议。
 */
export function inputProbeSuggestions(
  subject: InputProbeSubject, cities: readonly InputProbeCity[], province: string,
): InputProbeSuggestion[] {
  const expected = toPlatformShortLocationName(province);
  const sameCity = (city: InputProbeCity) => namesOf(city) === toPlatformShortLocationName(subject.value);
  const renames = cities.filter((city) => city.cityName !== subject.value);
  const city = subject.day === undefined ? anchorSuggestions(renames) : staySuggestions(subject.day, renames);
  // 省份是产品级约束，只在接团城市上改；省份本身为空时不知道该属于哪个国家，不给改省份的建议。
  if (subject.day !== undefined || !province) return city;
  const regions = [...new Set(cities.filter(sameCity).map((candidate) => regionNameOf(candidate, province))
    .filter((region) => Boolean(region) && toPlatformShortLocationName(region) !== expected))];
  return [...city, ...regions.map((region) => ({
    label: `省份改为「${region}」（城市本身已是 VBK 里的「${subject.value}」）`,
    patch: { kind: "province" as const, province: region },
  }))];
}
