// 根据当前行程计算规划预览与携程交通卡共用的当日行车数据。

import { isFreeActivityDayTitle } from "./day-title-grammar.js";
import { hasCompletePoi, itineraryAttractions } from "./itinerary-activity-kind.js";
import { originalOvernightRoute } from "./original-itinerary-route.js";
import { corridorDistanceKm, geoPoint, type GeoPoint } from "./route-corridor.js";
import { trustedOperatorItineraryRemovals } from "./trusted-operator-itinerary-removals.js";

export type DailyDrivingEstimate = {
  distanceKm: number;
  durationMinutes: number;
  source: "operator" | "coordinates";
};

export type DailyDrivingProduct = {
  basicInfo?: unknown;
  diagnostics?: unknown;
  manualReview?: unknown;
  operations?: { transport?: unknown };
};

type DrivingDay = {
  day?: number;
  title?: string;
  spots?: ReadonlyArray<{
    name: string;
    kind?: string;
    poiId?: number | null;
    poiName?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    relation?: string;
  }>;
};

const ROAD_DISTANCE_FACTOR = 1.35;
const AVERAGE_SPEED_KMH = 45;

export function estimateDailyDrive(product: DailyDrivingProduct, day: DrivingDay): DailyDrivingEstimate | undefined {
  const transport = product.operations?.transport;
  if ((transport !== "charter" && transport !== "shared") || isFreeActivityDayTitle(day.title ?? "")) return;

  const source = originalOvernightRoute(product, day) ?? "";
  const hasRemoval = source && trustedOperatorItineraryRemovals(product).some((entry) => entry.day === day.day);
  const provided = hasRemoval ? undefined : operatorEstimate(source);
  if (provided) return provided;

  if (/(乘坐?|搭乘|换乘|转乘)(?:高铁|动车|火车|飞机|航班|轮渡|游轮)/u.test((day.title ?? "") + "\n" + source)) return;
  const spots = itineraryAttractions(day.spots);
  if (spots.length < 2 || spots.some((spot) => spot.relation === "or")) return;

  const points: GeoPoint[] = [];
  for (const spot of spots) {
    if (!hasCompletePoi(spot) || typeof spot.latitude !== "number" || typeof spot.longitude !== "number") return;
    const point = geoPoint(spot);
    if (!point) return;
    points.push(point);
  }
  const directKm = points.slice(1).reduce((sum, point, index) => sum + corridorDistanceKm(point, [points[index]!])!, 0);
  const distanceKm = Math.round(directKm * ROAD_DISTANCE_FACTOR);
  if (!distanceKm) return;
  const minutes = distanceKm / AVERAGE_SPEED_KMH * 60;
  const durationMinutes = Math.max(5, Math.round(minutes / 5) * 5);
  return { distanceKm, durationMinutes, source: "coordinates" };
}

function operatorEstimate(source: string): DailyDrivingEstimate | undefined {
  const distances = [...source.matchAll(/(?:行车里程|行驶距离|驾车里程)\s*[:：]?\s*(?:约\s*)?(\d+(?:\.\d+)?)\s*(?:公里|km)/giu)];
  const durations = [...source.matchAll(/(?:行车时间|行驶时间|驾车时间|车程)\s*[:：]?\s*(?:约\s*)?(?:(\d+(?:\.\d+)?)\s*(?:小时|时)\s*(?:(\d+)\s*分(?:钟)?)?|(\d+)\s*分(?:钟)?)(?!\s*[-~～至到]\s*\d)/gu)];
  if (distances.length !== 1 || durations.length !== 1) return;
  const [distance] = distances;
  const [duration] = durations;
  const distanceKm = Math.round(Number(distance![1]) * 10) / 10;
  const durationMinutes = Math.round(Number(duration![1] ?? 0) * 60 + Number(duration![2] ?? duration![3] ?? 0));
  if (Number.isFinite(distanceKm) && distanceKm > 0 && Number.isFinite(durationMinutes) && durationMinutes > 0) {
    return { distanceKm, durationMinutes, source: "operator" };
  }
}
