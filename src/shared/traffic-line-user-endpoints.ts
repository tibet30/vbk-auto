// 从明确的接送说明与末日同城路线提取交通端点，检查已核验班次的适用范围。
import { originalOvernightRoute } from "./original-itinerary-route.js";
import { explicitOvernightName } from "./explicit-overnight-name.js";
import { toPlatformShortLocationName } from "./location-short-name.js";

type Cities = { arrivalCity?: string; departureCity?: string };

export function explicitTrafficLineCities(product: Record<string, unknown>): Cities {
  const basic = record(product.basicInfo);
  const configured = record(record(product.operations).trafficLine);
  const clauses = text(basic.userIdea).split(/[\n;；，,。、]/u)
    .map((line) => line.trim().replace(/^(?:第\s*)?\d+\s*(?:天)?\s*[-、.:：]\s*/, ""));
  const hasTrafficScope = /大交通/u.test(text(basic.userIdea));
  const unique = (...patterns: RegExp[]): string | undefined => {
    const cities = [...new Set(clauses.flatMap((clause) => {
      const match = patterns.filter((_pattern, index) => index === 0 || hasTrafficScope)
        .map(pattern => clause.match(pattern)).find(Boolean);
      return match ? [toPlatformShortLocationName(match[1])] : [];
    }))];
    const administrative = cities.filter(city => !/^(?:火车站|高铁站|车站|机场|酒店|集合点|接送点)$/u.test(city));
    return administrative.length === 1 ? administrative[0] : undefined;
  };
  const last = Number(basic.days);
  const final = originalOvernightRoute(product, { day: last })?.match(/^\s*[:：]?\s*【([^】—–-]+)[—–-]([^】]+)】/u);
  const previous = final && explicitOvernightName(originalOvernightRoute(product, { day: last - 1 }));
  const end = previous && final && previous === final[1] && previous === final[2] ? toPlatformShortLocationName(previous) : undefined;
  return {
    arrivalCity: toPlatformShortLocationName(configured.arrivalCity)
      || unique(/^([\p{Script=Han}]{2,10}?)\s*接(?:团|机|站|高铁|飞机|\s|[-—]|$)/u,
        /^(?:大交通\s*)?(?:抵达|到达)\s*([\p{Script=Han}]{2,10})$/u),
    departureCity: toPlatformShortLocationName(configured.departureCity)
      || unique(/^([\p{Script=Han}]{2,10}?)\s*(?:散团|送(?:飞机|高铁|机|站|团))/u,
        /^(?:大交通\s*)?离开\s*([\p{Script=Han}]{2,10})$/u) || end,
  };
}

export function trafficLinePlanMatchesEndpoints(product: Record<string, unknown>, plan: Cities | undefined): boolean {
  const cities = explicitTrafficLineCities(product);
  const destination = toPlatformShortLocationName(text(record(product.basicInfo).destinationCity));
  const arrival = cities.arrivalCity || destination;
  const departure = cities.departureCity || destination;
  return (!arrival || arrival === toPlatformShortLocationName(plan?.arrivalCity))
    && (!departure || departure === toPlatformShortLocationName(plan?.departureCity));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string { return typeof value === "string" ? value : ""; }
