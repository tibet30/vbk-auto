// 解析平台酒店规则对应的住宿城市与回读别名。
import { originalOvernightRoute } from '../../../shared/original-itinerary-route.js';
import { structuredOvernightName } from '../../planning/daily-route-structure.js';
import { explicitOvernightName } from '../../../shared/explicit-overnight-name.js';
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
    if (cities.has(group.cityName) || group.cityName === anchor && !multiCountry) continue;
    if (domestic) {
      const days = product.itinerary.filter((day: Json) => group.dayNumbers.includes(Number(day.day)));
      if (!days.length || !days.every((day: Json) => explicitRouteCity(product, day, group.cityName))) continue;
    }
    const city = await resolveResourceSegmentCityApi(page, group.cityName, context);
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
    cities.set(group.cityName, await resolveResourceSegmentCityApi(page, group.cityName, lodgingCityContext(product)));
  }
  return cities;
}

function lodgingCityContext(product: Json): { countryName: string } {
  return { countryName: countryNamesFromProvince(product.basicInfo?.province).join('、') || '中国' };
}

function explicitRouteCity(product: Json, day: Json, city: string): boolean {
  const structured = structuredOvernightName(product, Number(day.day));
  if (structured && toPlatformShortLocationName(structured) === city) return true;
  const source = originalOvernightRoute(product, day);
  if (!source) return false;
  const overnight = explicitOvernightName(source);
  if (overnight && toPlatformShortLocationName(overnight) === city) return true;
  return source.split(/[-—–→>＞，,；;\/／|｜\n]+/u).some(token => {
    const name = token.trim().replace(/^[*：:、\s]+|[*。\s]+$/gu, '')
      .replace(/^(?:抵达|到达|前往|入住|住宿于|住宿在|住在|住)/u, '')
      .replace(/(?:集合|接团|送团|接机|送机|接站|送站|住宿|接|送)$/u, '');
    return toPlatformShortLocationName(name) === city;
  });
}
