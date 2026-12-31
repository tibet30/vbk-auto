// 规划与住宿录入共用原路线证据，明确的住宿地优先于途经地。
import { originalOvernightRoute } from "../../shared/original-itinerary-route.js";
import { explicitOvernightName } from "../../shared/explicit-overnight-name.js";
import { toPlatformShortLocationName as short } from "../../shared/location-short-name.js";
import { structuredOvernightName } from "./daily-route-structure.js";

export function routeStayCity(product: Record<string, unknown>, day: number): string {
  const source = originalOvernightRoute(product, { day });
  const explicit = short(explicitOvernightName(source));
  const structured = short(structuredOvernightName(product, day));
  if (explicit && structured && explicit !== structured) return "";
  if (explicit || structured) return explicit || structured;
  const end = source?.split(/[-—–→>＞，,；;\/／|｜\n]+/u).map(token => token.trim()).filter(Boolean).at(-1);
  return short(end?.replace(/^[*：:、\s]+|[*。\s]+$/gu, "").replace(/^(?:抵达|到达|前往)/u, "").replace(/住宿$/u, ""));
}
