// 解析平台酒店规则对应的住宿城市与回读别名。
import { selectedCity } from "../../planning/input-probe/city-selection.js";
import { routeStayCity } from '../../planning/route-stay-city.js';
import { toPlatformShortLocationName } from '../../../shared/location-short-name.js';
import { platformHotelStayGroups } from '../../../shared/platform-hotel-rules.js';
import { resolveResourceSegmentCityApi, segmentsFromPayload } from './vehicle-resource-api.js';
import { toVbkCityName } from '../../../shared/region-overrides.js';
import { countryNamesFromProvince } from '../../../shared/destination-region.js';

type Json = Record<string, any>;

export async function resolveHotelRuleRouteCities(page: any, product: Json): Promise<Map<string, Json>> {
  const cities = new Map<string, Json>();
  const anchor = toPlatformShortLocationName(product.basicInfo?.meetingCity || product.basicInfo?.destinationCity);
  const context = lodgingCityContext(product);
  const domestic = context.countryName === '中国';
  const multiCountry = countryNamesFromProvince(context.countryName).length > 1;
  for (const group of platformHotelStayGroups(product)) {
    const selection = selectedCity(product, group.cityName);
    if (cities.has(group.cityName) || group.cityName === anchor && !multiCountry && !selection) continue;
    if (domestic) {
      const days = product.itinerary.filter((day: Json) => group.dayNumbers.includes(Number(day.day)));
      if (!days.length || !days.every((day: Json) => routeStayCity(product, Number(day.day)) === group.cityName)) continue;
    }
    const city = await resolveResourceSegmentCityApi(page, group.cityName, { ...context, provinceHint: product.basicInfo?.province, selection });
    if (domestic && !toPlatformShortLocationName(city.provinceName)) throw new Error(`住宿城市「${group.cityName}」的平台查询缺少省份，不能确认跨省住宿`);
    cities.set(group.cityName, city);
  }
  return cities;
}

export async function resolveStayCityAliases(page: any, product: Json, payload: Json, cities: Map<string, Json>, formalOnly = false) {
  const lodging = segmentsFromPayload(payload, { formalOnly }).slice(1).filter((s: Json) => Number(s.segmentBase?.stayNights) > 0);
  for (const [index, group] of platformHotelStayGroups(product).entries()) {
    const saved = toPlatformShortLocationName(lodging[index]?.segmentBase?.destinationCity?.cityName);
    if (cities.has(group.cityName) || !saved || saved === toPlatformShortLocationName(toVbkCityName(group.cityName))) continue;
    cities.set(group.cityName, await resolveResourceSegmentCityApi(page, group.cityName, { ...lodgingCityContext(product), selection: selectedCity(product, group.cityName) }));
  }
  return cities;
}

function lodgingCityContext(product: Json): { countryName: string } {
  return { countryName: countryNamesFromProvince(product.basicInfo?.province).join('、') || '中国' };
}
