// 用首日行政路径和多晚住宿的唯一国家交集核实同名城市。
import { isChinaCountryName, toPlatformShortLocationName } from "../../../shared/location-short-name.js";
import { isChinaMainlandProvinceName, isOverseasPlaceName } from "../../../shared/destination-region.js";
import { toWritableAdministrativeCityName } from "../../../shared/region-overrides.js";
import { explicitOvernightName } from "../../../shared/explicit-overnight-name.js";
import { originalOvernightRoute } from "../../../shared/original-itinerary-route.js";
import { InputProbeMismatch, type InputProbeRemote, type InputProbeSubject, type InputProbeSuggestion } from "./types.js";

type Json = Record<string, unknown>;

export function anchorRouteEvidence(product: Json) {
  const first = originalOvernightRoute(product, { day: 1 }) ?? "";
  const path = first.replace(/^\s*[:：]?\s*(?:【[^】]*】)?\s*/u, "").match(
    /^([\p{Script=Han}]+)\s*[/／]\s*(?:([\p{Script=Han}]+)\s*[/／]\s*)?([\p{Script=Han}]+)(?=$|[\s；;，,。→—–-])/u,
  );
  if (!path || !isOverseasPlaceName(path[1])) return undefined;
  const nights = Number((product.basicInfo as Json)?.nights);
  const stays = new Set<string>();
  for (let day = 1; day <= nights && day <= 90; day++) {
    const stay = explicitOvernightName(originalOvernightRoute(product, { day }));
    if (stay && stay !== path[3]) stays.add(toWritableAdministrativeCityName(stay));
  }
  return { country: path[1]!, region: path[2], city: path[3]!, stays: [...stays] };
}

export async function resolveAmbiguousAnchor(remote: InputProbeRemote, product: Json, subject: InputProbeSubject) {
  const evidence = anchorRouteEvidence(product);
  const name = subject.value;
  const named = (await remote.search(name)).filter(city => toPlatformShortLocationName(city.cityName) === name);
  const domestic = named.filter(city => isChinaCountryName(city.countryName));
  const matches = named.filter(city => city.cityName === name && isOverseasPlaceName(city.countryName));
  const choices = matches.filter(city => matches.filter(other => other.countryName === city.countryName).length === 1);
  const suggestions: InputProbeSuggestion[] = choices.map(city => ({
    label: `保留「${name}」，选择${[city.countryName, city.provinceName, name].filter(Boolean).join("/")}`,
    patch: { kind: "province", province: city.countryName },
  }));
  for (const city of domestic) {
    const province = toPlatformShortLocationName(city.provinceName);
    if (!isChinaMainlandProvinceName(province) || !Number.isInteger(city.cityId) || city.cityId <= 0) continue;
    if (domestic.filter(other => toPlatformShortLocationName(other.provinceName) === province).length !== 1) continue;
    suggestions.push({ label: `保留「${name}」，选择中国/${province}/${name}`, patch: { kind: "province", province } });
  }
  if (!evidence || evidence.city !== name) return { suggestions };
  const selected = choices.find(city => city.countryName === evidence.country
    && (!evidence.region || !city.provinceName || city.provinceName === evidence.region));
  if (!selected) return { suggestions: [] };
  const countries = new Set([selected.countryName]);
  const ambiguous: Set<string>[] = [];
  for (const stay of evidence.stays) {
    const cities = (await remote.search(stay)).filter(city => city.cityName === stay);
    const eligible = cities.filter(city => Number.isInteger(city.cityId) && city.cityId > 0 && isOverseasPlaceName(city.countryName));
    if (cities.length === 1 && eligible[0]) countries.add(eligible[0].countryName);
    else if (cities.length > 1 && !cities.some(city => city.countryName === selected.countryName)) {
      ambiguous.push(new Set(eligible.filter(city => cities.filter(other => other.countryName === city.countryName).length === 1)
        .map(city => city.countryName)));
    }
  }
  if (ambiguous.length >= 2) {
    const shared = [...ambiguous[0]!].filter(country => ambiguous.every(group => group.has(country)));
    if (shared.length === 1) countries.add(shared[0]!);
  }
  const province = [...countries].join("、");
  const verified = await remote.lookup(name, subject, province).catch((error: unknown) => {
    if (error instanceof InputProbeMismatch) return undefined;
    throw error;
  });
  if (!verified || verified.cityId !== selected.cityId || verified.countryName !== selected.countryName) return { suggestions: [] };
  return { suggestions: [], province };
}
