// 从产品里取出需要向 VBK 核验的城市输入，并按这些输入生成指纹，输入不变就不重复探测。
import { createHash } from "node:crypto";
import { needsItineraryHotelCandidates } from "../../../shared/itinerary-hotel.js";
import { toPlatformShortLocationName } from "../../../shared/location-short-name.js";
import type { InputProbeSubject } from "./types.js";

type Json = Record<string, unknown>;

const PROBE_RULES_VERSION = 5;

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
  const subjects = probeSubjects(product).map((subject) => [subject.id, toPlatformShortLocationName(subject.value)]);
  const payload = JSON.stringify([PROBE_RULES_VERSION, text(record(product.basicInfo).province), text(record(product.operations).pickupCity), subjects]);
  return createHash("sha256").update(payload).digest("hex");
}
