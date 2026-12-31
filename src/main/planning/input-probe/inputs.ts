// 从产品里取出需要向 VBK 核验的城市输入，并按这些输入生成指纹，输入不变就不重复探测。
import { routeStayCity } from "../route-stay-city.js";
import { createHash } from "node:crypto";
import { isChinaMainlandProvinceName, provinceIsCountryNames } from "../../../shared/destination-region.js";
import { explicitOvernightName } from "../../../shared/explicit-overnight-name.js";
import { needsItineraryHotelCandidates } from "../../../shared/itinerary-hotel.js";
import { toPlatformShortLocationName } from "../../../shared/location-short-name.js";
import { originalOvernightRoute } from "../../../shared/original-itinerary-route.js";
import { anchorRouteEvidence } from "./anchor-region.js";
import type { InputProbeSubject } from "./types.js";

type Json = Record<string, unknown>;

const PROBE_RULES_VERSION = 10;

const record = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export function probeSubjects(product: Json): InputProbeSubject[] {
  const basic = record(product.basicInfo);
  const subjects: InputProbeSubject[] = [];
  const anchor = text(basic.meetingCity);
  if (anchor) subjects.push({ id: "anchor", field: "接团城市与目的地城市", value: anchor, stage: "foundation" });
  const nights = Number(basic.nights);
  const itinerary = Array.isArray(product.itinerary) ? product.itinerary : [];
  itinerary.forEach((value, index) => {
    const day = record(value);
    const city = text(day.hotelCity);
    if (!city || !needsItineraryHotelCandidates(day, index, nights)) return;
    const number = Number(day.day) || index + 1;
    subjects.push({ id: `stay-${number}`, field: `第 ${number} 天住宿城市`, value: city, stage: "completion", day: number });
  });
  return subjects;
}

export function probeFingerprint(product: Json): string {
  const province = text(record(product.basicInfo).province);
  const canAddCountry = provinceIsCountryNames(province);
  const subjects = probeSubjects(product).map((subject) =>
    [subject.id, toPlatformShortLocationName(subject.value), canAddCountry ? crossCountryCityEvidence(product, subject) : explicitDomesticStay(product, subject, province)]);
  const payload = JSON.stringify([PROBE_RULES_VERSION, province, record(product.basicInfo).selectedCities, province ? null : anchorRouteEvidence(product), text(record(product.operations).pickupCity), subjects]);
  return createHash("sha256").update(payload).digest("hex");
}

export function crossCountryCityEvidence(product: Json, subject: InputProbeSubject): string {
  const source = originalOvernightRoute(product, { day: subject.day ?? 1 });
  if (subject.day !== undefined) return toPlatformShortLocationName(explicitOvernightName(source));
  const start = source?.replace(/^\s*[:：]\s*/u, "").split(/[-—–→，,。；;|｜\n]/u)[0]?.trim();
  const arrival = start?.match(/^(.+?)\s*(?:接机|接团|接站|集合)$/u)?.[1]
    ?? start?.match(/^(?:抵达|到达|飞抵)\s*(.+)$/u)?.[1];
  return toPlatformShortLocationName(arrival);
}

export function explicitDomesticStay(product: Json, subject: InputProbeSubject, province: string): boolean {
  if (!subject.day || !isChinaMainlandProvinceName(province)) return false;
  const city = toPlatformShortLocationName(subject.value);
  const anchor = toPlatformShortLocationName(record(product.basicInfo).meetingCity);
  return Boolean(city && city !== anchor && routeStayCity(product, subject.day) === city);
}
