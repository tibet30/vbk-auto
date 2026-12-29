// 读取并校验子产品正式资源段与出发城市，排除并存的编辑草稿。
import type { TrafficLineEndpointPlan, TrafficLineVariant } from "../../../../../shared/contracts-traffic-line.js";
import { departureCityReadbackIsComplete, verifyValidatedDepartureCityReadback } from "../segment-departure-cities.js";
import type { JsonRecord, TrafficLinePage } from "../client.js";
import { list, record, postTrafficLineSoa } from "../client.js";
import { segmentsFromPayload, verifySegmentBoundaries } from "./boundaries.js";

type City = JsonRecord;

export async function getSegments(page: TrafficLinePage, productId: string): Promise<JsonRecord> {
  return postTrafficLineSoa(page, "15638", "getSegments", { productId }, "读取子产品资源段");
}

export async function readTrafficLineSegmentReadback(
  page: TrafficLinePage,
  productId: string,
  variant: TrafficLineVariant,
  endpoints: TrafficLineEndpointPlan,
): Promise<{ segmentCount: number; departureCityCount: number }> {
  const payload = await getSegments(page, productId);
  const segments = list(record(payload.productSegments)?.segments);
  if (!segments.length) throw new Error("子产品未返回可作为正式回读的资源段。");
  verifySegmentBoundaries(segments, variant, endpoints);
  return { segmentCount: segments.length, departureCityCount: verifyValidatedDepartureCityReadback(payload) };
}

export function publishedSegmentReadbackIsComplete(
  payload: JsonRecord,
  variant: TrafficLineVariant,
  endpoints: TrafficLineEndpointPlan,
  expectedCities: City[] = [],
): boolean {
  if (Array.isArray(record(payload.draftProductSegments)?.segments)) return false;
  try {
    verifySegmentBoundaries(segmentsFromPayload(payload), variant, endpoints);
    if (!departureCityReadbackIsComplete(payload, expectedCities)) return false;
    return true;
  } catch {
    return false;
  }
}
