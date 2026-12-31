// 境外同国重名城市须由运营选定州和平台 ID，应用范围是本产品的同名接团与住宿城市。
import { isOverseasPlaceName, provinceIncludesCountry } from "../../../shared/destination-region.js";
import type { InputProbeCity, InputProbeRemote, InputProbeSuggestion } from "./types.js";

type Product = Record<string, unknown>;

export function selectedCity(product: Product, name: string): InputProbeCity | undefined {
  const basic = product.basicInfo as { province?: string; selectedCities?: InputProbeCity[] } | undefined;
  const choices = basic?.selectedCities;
  if (!Array.isArray(choices)) return undefined;
  return choices.find(city => city.cityName === name && provinceIncludesCountry(city.countryName, basic?.province));
}

export async function regionSuggestions(remote: InputProbeRemote, name: string, province: string, reselect = false): Promise<InputProbeSuggestion[]> {
  const named = (await remote.search(name)).filter(city => city.cityName === name);
  if (!province && new Set(named.map(city => city.countryName)).size > 1) return [];
  const cities = named.filter(city => city.cityName === name
    && isOverseasPlaceName(city.countryName) && (!province || provinceIncludesCountry(city.countryName, province)));
  return cities.flatMap(city => {
    if (!city.provinceName.trim() || !Number.isSafeInteger(city.cityId) || city.cityId <= 0) return [];
    const peers = cities.filter(other => other.countryName === city.countryName);
    if ((!reselect && peers.length < 2) || peers.filter(other => other.provinceName === city.provinceName).length !== 1) return [];
    return [{ label: `本产品的「${name}」选用${city.countryName}/${city.provinceName}/${name}`,
      patch: { kind: "selectCity", city } }];
  });
}
