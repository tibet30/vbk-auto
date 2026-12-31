// 为各录入阶段计算输入指纹并与持久化检查点比对。
import { productSchema } from "../automation/schema/schema.js";
import { createHash } from "node:crypto";
import type { AutomationRun, ProductDetail } from "../../shared/contracts.js";
import { stripItinerarySpotIds } from "../../shared/itinerary-spot-identity.js";
import { canonicalJson, record } from "../../shared/product-storage-projection.js";

type Json = Record<string, unknown>;

function hash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function basicInfo(product: Json): Json {
  const basic = structuredClone(record(product.basicInfo));
  // Generated for one remote shell; it is output evidence, not planning input.
  delete basic.supplierProductCode;
  return basic;
}

function sales(product: Json): Json {
  return structuredClone(record(product.sales));
}

function itinerary(product: Json): unknown[] {
  // spotId 是系统补的稳定身份，不参与阶段指纹，补 ID 不得使已完成阶段失效。
  return stripItinerarySpotIds(Array.isArray(product.itinerary) ? product.itinerary : []);
}

function presentation(product: Json): Json {
  return structuredClone(record(product.presentation));
}

function commercial(product: Json): Json {
  return structuredClone(record(product.commercial));
}

function operations(product: Json): Json {
  const value = structuredClone(record(product.operations));
  const hotel = record(value.hotelResource);
  // IDs and candidate mirrors are produced by VBK resource resolution. Keep
  // operator-entered query/room choices and the platform matching policy.
  delete hotel.resourceId;
  delete hotel.supplierCode;
  delete hotel.candidates;
  delete hotel.dailyCandidates;
  if (Object.keys(hotel).length) value.hotelResource = hotel;
  else delete value.hotelResource;
  const traffic = record(value.trafficLine);
  delete traffic.availability;
  if (Object.keys(traffic).length) value.trafficLine = traffic;
  else delete value.trafficLine;
  return value;
}

function itineraryOperations(product: Json) {
  const ops = record(product.operations);
  const availability = record(record(ops.trafficLine).availability);
  const plan = record(availability.endpointPlan);
  const station = (value: unknown) => {
    const { code, name } = record(value);
    return { code, name };
  };
  const pair = (value: unknown) => {
    const { arrival, departure } = record(value);
    return arrival && departure ? { arrival: station(arrival), departure: station(departure) } : undefined;
  };
  return {
    transport: ops.transport, mealsIncluded: ops.mealsIncluded === true, pickupCity: ops.pickupCity,
    arrivalCity: plan.arrivalCity, departureCity: plan.departureCity, flight: pair(plan.flight), train: pair(plan.train),
  };
}

function itinerarySpotIdentity(product: Json): unknown[] {
  return itinerary(product).map((value) => {
    const day = record(value);
    return {
      day: day.day,
      spots: (Array.isArray(day.spots) ? day.spots : []).map((spot) => {
        const item = record(spot);
        return { name: item.name, kind: item.kind, poiId: item.poiId, poiName: item.poiName };
      }),
    };
  });
}

function hotelPlan(product: Json): unknown {
  return {
    basicInfo: basicInfo(product),
    itinerary: itinerary(product).map((value) => {
      const day = record(value);
      return {
        day: day.day,
        hotel: day.hotel,
        hotelCity: day.hotelCity,
        hotelRequirement: day.hotelRequirement,
        hotelCandidates: day.hotelCandidates,
      };
    }),
    operations: operations(product),
  };
}

/** Stable planning input consumed by one VBK entry phase. */
export function entryPhaseInput(product: Json, phase: string): unknown {
  const basic = basicInfo(product);
  const sale = sales(product);
  const trip = itinerary(product);
  const copy = presentation(product);
  const money = commercial(product);
  const ops = operations(product);
  switch (phase) {
    case "basic":
      return { basicInfo: basic, sales: sale, keySpots: itinerarySpotIdentity(product),
        pickupCity: ops.pickupCity, butler: ops.butler };
    case "presentation":
      return { presentation: copy, productForm: sale.productForm, keySpots: itinerarySpotIdentity(product) };
    case "itinerary":
      return { basicInfo: basic, sales: sale, itinerary: trip, operations: itineraryOperations(product) };
    case "package":
      return { basicInfo: basic, sales: sale, itineraryDays: trip.length,
        presentation: { recommendation: copy.recommendation }, commercial: { packageName: money.packageName } };
    case "pricingInventory":
      return { sales: sale, pricing: money.pricing, inventory: money.inventory,
        packageName: money.packageName, basicInfo: basic };
    case "hotelResource":
      return hotelPlan(product);
    case "vehicleResource":
      return { basicInfo: basic, sales: sale, itinerary: trip, operations: ops };
    case "terms":
      return { sales: sale, itinerary: trip, operations: ops, commercial: money };
    case "trafficLine":
      return { basicInfo: basic, itinerary: trip, trafficLine: record(ops.trafficLine) };
    case "preflight":
      return { basicInfo: basic, sales: sale, itinerary: trip, presentation: copy,
        commercial: money, operations: ops };
    default:
      throw new Error(`未知的 VBK 录入阶段：${phase}`);
  }
}

export function entryPhaseInputFingerprint(product: Json, phase: string): string {
  return hash(entryPhaseInput(product, phase));
}

export function stampCompletedEntryPhase(run: AutomationRun, product: Json, phase: string): void {
  const row = run.phases.find((item) => item.phase === phase);
  if (row?.status !== "completed") return;
  row.inputFingerprint = entryPhaseInputFingerprint(product, phase);
  // 每日行程已按此天数写入并通过远端回读：记录为当前远端草稿的已录入天数。
  const days = Number(record(product.basicInfo).days);
  if (phase === "itinerary" && Number.isInteger(days) && days > 0) run.enteredItineraryDays = days;
}

// 1.1.52 的行程检查点只证明当时的录入结果，不能用于续跑或授权。
export function matchesHistoricalItinerary(product: Json, fingerprint: string): boolean {
  return fingerprint === hash({ basicInfo: basicInfo(product), sales: sales(product), itinerary: itinerary(product) });
}

export function completedEntryPhaseCheck(product: ProductDetail) {
  const completed = new Map(product.automation?.phases
    .filter(row => row.status === "completed").map(row => [row.phase, row.inputFingerprint]));
  let parsed: Json | null | undefined;
  return (phase: string): boolean | undefined => {
    if (!completed.has(phase)) return false;
    const fingerprint = completed.get(phase);
    if (!fingerprint) return undefined;
    if (fingerprint === entryPhaseInputFingerprint(product.product, phase)) return true;
    // 录入使用 schema 解析结果，独立回读使用持久化原文，两条路径均可产生检查点。
    if (parsed === undefined) {
      const result = productSchema.safeParse(product.product);
      parsed = result.success ? result.data : null;
    }
    return parsed !== null && fingerprint === entryPhaseInputFingerprint(parsed, phase);
  };
}

export function completedEntryPhaseIsCurrent(product: ProductDetail, phase: string): boolean | undefined {
  return completedEntryPhaseCheck(product)(phase);
}
