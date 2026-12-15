// 核验湖泊定位点的原文、同名关系、国家和当日路线坐标。
import { countryNamesFromProvince } from "./destination-region.js";
import { originalOvernightRoute } from "./original-itinerary-route.js";
import { isKnownPoiNameAlias } from "./poi-name-aliases.js";
import { corridorDistanceKm, geoPoint, ROUTE_CORRIDOR_RADIUS_KM } from "./route-corridor.js";

type Json = Record<string, any>;

export function lakeViewpointName(name: string, poiName: string): boolean {
  if (!name.endsWith("湖") || name.length < 3 || !poiName.endsWith("湖观景台")) return false;
  const lake = poiName.slice(0, -3);
  return lake === name || isKnownPoiNameAlias(name, lake);
}

export function viewpointNote(poiName: string): string {
  return "湖泊定位点为" + poiName + "。";
}

export function onLakeRoute(product: Json, day: Json, spot: Json): boolean {
  const { name, poiName, country } = spot;
  if (!name || !poiName || !lakeViewpointName(name, poiName) || !country
    || !countryNamesFromProvince(product.basicInfo?.province).includes(country)) return false;
  const route = originalOvernightRoute(product, day) ?? "";
  if (!route.includes(name) || !Array.isArray(day.spots)) return false;
  const point = geoPoint(spot);
  if (!point) return false;
  const references = day.spots.flatMap((other: Json) => {
    if (!other?.poiId || other.poiId === spot.poiId || other.country !== country || !other.name
      || other.name === name || !route.includes(other.name) || !other.poiName || other.poiName.endsWith("观景台")) return [];
    const coordinate = geoPoint(other);
    return coordinate ? [coordinate] : [];
  });
  return (corridorDistanceKm(point, references) ?? Infinity) <= ROUTE_CORRIDOR_RADIUS_KM;
}

export function verifiedViewpointBinding(product: Json, day: Json, spot: Json): boolean {
  return onLakeRoute(product, day, spot) && String(spot.description ?? "").includes(viewpointNote(spot.poiName));
}
