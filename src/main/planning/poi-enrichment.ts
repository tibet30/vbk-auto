// 按原路线补全并复核景点，保存核验结果和未解决任务。
import { lakeViewpointName, viewpointNote } from "../../shared/lake-viewpoint.js";
import { poiResearchTaskLabel } from "../../shared/poi-research-tasks.js";
import { AI_WRITABLE_PATHS } from "./schemas.js";
import type { ResearchTaskProposal } from "../../shared/contracts-planning.js";
import type { OrchestratorRuntime } from "./types.js";
import { logInfo, logWarn } from "../../shared/log-timestamp.js";
import { hasCompletePoi, requiresItineraryPoi } from "../../shared/itinerary-activity-kind.js";
import { buildPoiContextForItineraryDay } from "./poi-context.js";
import { queryPoi, applyPoiMatch, queryPoiAvailability, queryItineraryPoiAvailabilities, isTravelNodeName, backfillItineraryPoiCoordinates } from "./poi-enrichment/query.js";
import { hasDefinitePoiLocationConflict } from "./poi-location-conflict.js";
import { isCompatiblePoiIdentity } from "../../shared/poi-candidate-identity.js";
import { poiResearchFailure } from "../../shared/poi-research-outcome.js";
import type { PoiResearchGate } from "../../shared/poi-research-outcome.js";
import type { VerifiedPoiMapping } from "./types.js";
import { bracketAliases, recordVerifiedMapping } from "./poi-enrichment/mappings.js";

interface PoiEnrichmentArgs {
  localProductId: string;
  destination: string;
  runtime: OrchestratorRuntime;
  persistedTaskKeys: Set<string>;
  queryTimeoutMs?: number;
  reviewCompletePois?: boolean;
  requireQueryReceipt?: boolean;
}

export const POI_ENRICHMENT_QUERY_TIMEOUT_MS = 16_000;

export function hasIncompleteItineraryPois(product: Record<string, unknown>): boolean {
  if (!Array.isArray(product.itinerary)) return false;
  return product.itinerary.some((day) => Array.isArray((day as { spots?: unknown }).spots)
    && (day as { spots: unknown[] }).spots.some((spot) => requiresItineraryPoi(spot as Record<string, unknown>) && !hasCompletePoi(spot as Record<string, unknown>)));
}

export async function enrichItineraryPois(args: PoiEnrichmentArgs): Promise<ResearchTaskProposal[]> {
  const { localProductId, runtime, persistedTaskKeys } = args;
  const queryTimeoutMs = timeoutOrDefault(args.queryTimeoutMs, POI_ENRICHMENT_QUERY_TIMEOUT_MS);
  const product = await runtime.loadCurrentProduct(localProductId);
  const shouldReviewCompletePois = args.reviewCompletePois === true && hasProductPoiContext(product);
  const failedQueries = new Set<string>();
  const addedTasks: ResearchTaskProposal[] = [];
  const verifiedMappings: VerifiedPoiMapping[] = [];

  if ((runtime.suggestPoi || runtime.resolvePoiSelection) && Array.isArray(product.itinerary)
    && (hasIncompleteItineraryPois(product) || (shouldReviewCompletePois && hasCompleteItineraryPois(product)))) {
    const updated = structuredClone(product.itinerary) as any[];
    const availabilityByPoiId = await queryItineraryPoiAvailabilities(runtime, localProductId, updated, shouldReviewCompletePois, queryTimeoutMs);
    const deferred: Array<{ day: any; spot: any; keyword: string; poiContext: ReturnType<typeof buildPoiContextForItineraryDay>;
      reviewingComplete: boolean; attempt: Awaited<ReturnType<typeof selectSpotPoi>> }> = [];
    let deferredBaseline = 0;
    const pendingTasks: Array<{ keyword: string; detail: string; gate?: PoiResearchGate | null }> = [];
    let poiUpdated = shouldReviewCompletePois
      && await backfillItineraryPoiCoordinates(runtime, localProductId, updated, queryTimeoutMs);

    for (const day of updated) {
      for (const spot of Array.isArray(day?.spots) ? day.spots : []) {
        const keyword = typeof spot === "string" ? spot : spot?.name ?? spot?.poiName;
        if (!keyword) continue;
        if (!requiresItineraryPoi(spot as Record<string, unknown>)) continue;
        const poiContext = buildPoiContextForItineraryDay(product, args.destination, day, String(keyword));
        let invalidLocation = false;
        let invalidIdentity = false;
        let reviewingComplete = false;
        if (hasCompletePoi(spot as Record<string, unknown>)) {
          if (!shouldReviewCompletePois) continue;
          reviewingComplete = true;
          invalidIdentity = !isCompatiblePoiIdentity(String(keyword), String(spot.poiName));
          const availability = availabilityByPoiId.get(spot.poiId) ?? await queryPoiAvailability(runtime, localProductId, spot.poiId, queryTimeoutMs);
          if (availability === "suspended") {
            const retainedName = String(spot.name || keyword);
            clearPoiBinding(spot);
            poiUpdated = true;
            pendingTasks.push({
              keyword: retainedName,
              detail: "携程景点详情标记为暂停营业，已清除旧 POI 绑定并保留原行程位置；请待恢复营业后重新查询或替换景点",
            });
            logInfo("[planning.poi]", { event: "suspended-poi-cleared", localProductId, keyword: retainedName });
            continue;
          }
          invalidLocation = hasDefinitePoiLocationConflict({
            ...spot,
            index: 0, selectable: true, textFields: [],
          }, poiContext, { ...product, itinerary: updated }, String(keyword));
          if (invalidLocation || invalidIdentity) {
            clearPoiBinding(spot);
            poiUpdated = true;
          }
        }
        const originalKeyword = String(keyword);
        const attempt = await selectSpotPoi({ runtime, localProductId, queryTimeoutMs, itinerary: updated,
          spot, keyword: originalKeyword, poiContext, reviewingComplete, deferLocation: true });
        if (!attempt.match && !attempt.queryFailed && !attempt.suspended && attempt.selectionReason === "location_mismatch"
          && !invalidLocation && !invalidIdentity) {
          if (!deferred.length) deferredBaseline = boundPointCount(updated);
          deferred.push({ day, spot, keyword: originalKeyword, poiContext, reviewingComplete, attempt });
          continue;
        }
        const { match, queryFailed, suspended, selectionReason } = attempt;
        if (queryFailed) failedQueries.add(`第${day.day}天「${originalKeyword}」`);
        if (match && spot && typeof spot === "object" && !Array.isArray(spot)) {
          applyPoiMatch(spot, match);
          poiUpdated = true;
          recordVerifiedMapping(verifiedMappings, runtime, day, spot, originalKeyword, match);
          logInfo("[planning.poi]", { event: "query-success", localProductId, keyword, poiName: match.poiName, poiId: match.poiId });
        } else if (match && typeof spot === "string") {
          const index = day.spots.indexOf(spot);
          day.spots[index] = { name: spot };
          applyPoiMatch(day.spots[index], match);
          poiUpdated = true;
          recordVerifiedMapping(verifiedMappings, runtime, day, day.spots[index], originalKeyword, match);
          logInfo("[planning.poi]", { event: "query-success", localProductId, keyword, poiName: match.poiName, poiId: match.poiId });
        } else if (!queryFailed || invalidLocation || reviewingComplete) {
          if (suspended && spot && typeof spot === "object" && !Array.isArray(spot)) {
            clearPoiBinding(spot);
            poiUpdated = true;
          }
          logInfo("[planning.poi]", { event: "query-no-match", localProductId, keyword, reason: selectionReason ?? null });
          const failure = poiResearchFailure({
            reason: selectionReason,
            reviewingComplete,
            queryFailed,
            invalidLocation,
            invalidIdentity,
            suspended,
            travelNode: isTravelNodeName(originalKeyword),
          });
          pendingTasks.push({
            keyword: String(keyword), detail: failure.detail, gate: failure.gate,
          });
        }
      }
    }
    const referencesAdded = deferred.length > 0 && boundPointCount(updated) > deferredBaseline;
    for (const item of deferred) {
      const { day, spot, keyword, poiContext, reviewingComplete } = item;
      const { match, queryFailed, suspended, selectionReason } = await selectSpotPoi({ runtime, localProductId, queryTimeoutMs,
        itinerary: updated, spot, keyword, poiContext, reviewingComplete, firstAttempt: referencesAdded ? undefined : item.attempt });
      if (match) {
        if (typeof spot === "string") {
          const index = day.spots.indexOf(spot);
          day.spots[index] = { name: spot };
          applyPoiMatch(day.spots[index], match);
        } else applyPoiMatch(spot, match);
        poiUpdated = true;
        recordVerifiedMapping(verifiedMappings, runtime, day, spot, keyword, match);
        logInfo("[planning.poi]", { event: "query-success-after-references", localProductId, keyword, poiName: match.poiName, poiId: match.poiId });
        continue;
      }
      if (queryFailed) failedQueries.add(`第${day.day}天「${keyword}」`);
      if (queryFailed && !reviewingComplete) continue;
      logInfo("[planning.poi]", { event: "query-no-match", localProductId, keyword, reason: selectionReason ?? null });
      const failure = poiResearchFailure({ reason: selectionReason, reviewingComplete, queryFailed, invalidLocation: false,
        invalidIdentity: false, suspended, travelNode: isTravelNodeName(keyword) });
      pendingTasks.push({ keyword, detail: failure.detail, gate: failure.gate });
    }
    if (poiUpdated) {
      const writeResult = runtime.writeResolvedItineraryPois
        ? await runtime.writeResolvedItineraryPois(localProductId, updated, product.itinerary as unknown[], verifiedMappings)
        : await runtime.writeModule(localProductId, "itinerary", AI_WRITABLE_PATHS.itinerary, updated);
      if (!writeResult.ok) {
        const reason = writeResult.reason || "本地写入被拒";
        logWarn("[planning.poi]", { event: "write-back-failed", localProductId, reason });
        throw new Error(`POI 映射未保存：${reason}`);
      }
      logInfo("[planning.poi]", { event: "write-back", localProductId });
    }
    for (const task of pendingTasks) {
      await addPoiResearchTask({ runtime, localProductId, persistedTaskKeys, addedTasks, ...task });
    }
  }

  if (args.requireQueryReceipt && failedQueries.size) {
    throw Object.assign(new Error(`${[...failedQueries].join("、")} POI 查询失败或超时，已保留其余核验结果，请检查平台连接。`),
      { poiQueryIncomplete: true });
  }
  return addedTasks;
}

async function selectSpotPoi(args: {
  runtime: OrchestratorRuntime; localProductId: string; queryTimeoutMs: number; itinerary: unknown[];
  spot: any; keyword: string; poiContext: ReturnType<typeof buildPoiContextForItineraryDay>; reviewingComplete: boolean;
  deferLocation?: boolean;
  firstAttempt?: { match: Awaited<ReturnType<typeof queryPoi>>["match"]; queryFailed: boolean; suspended: boolean;
    selectionReason: Awaited<ReturnType<typeof queryPoi>>["reason"] };
}) {
  const { runtime, localProductId, queryTimeoutMs, itinerary: updated, spot, reviewingComplete, poiContext } = args;
  const originalKeyword = args.keyword;
    const firstQuery = args.firstAttempt
      ? { match: args.firstAttempt.match, failed: args.firstAttempt.queryFailed, suspended: args.firstAttempt.suspended, reason: args.firstAttempt.selectionReason }
      : isTravelNodeName(originalKeyword)
      ? { match: null, failed: false, suspended: false, reason: undefined }
      : await queryPoi({ runtime, localProductId, keyword: originalKeyword, queryTimeoutMs, context: poiContext, itinerary: updated });
    let match = firstQuery.match;
    let queryFailed = firstQuery.failed;
    let suspended = firstQuery.suspended;
    let selectionReason = firstQuery.reason;
    if (!match && !queryFailed && !suspended && !(args.deferLocation && selectionReason === "location_mismatch")) {
      for (const alias of queryAliases(originalKeyword)) {
        if (isTravelNodeName(alias)) continue;
        const aliasQuery = await queryPoi({ runtime, localProductId, keyword: alias, queryTimeoutMs, context: poiContext, itinerary: updated });
        match = aliasQuery.match;
        queryFailed = aliasQuery.failed;
        suspended = aliasQuery.suspended;
        selectionReason = aliasQuery.reason;
        if (match || queryFailed || suspended) break;
      }
    }
    if (!match && !queryFailed && !suspended && reviewingComplete
      && !(args.deferLocation && selectionReason === "location_mismatch")
      && spot && typeof spot === "object" && !Array.isArray(spot)) {
      const officialName = textValue(spot.poiName);
      const boundPoiId = Number(spot.poiId);
      if (officialName && officialName !== originalKeyword && !isTravelNodeName(officialName)
        && Number.isInteger(boundPoiId) && boundPoiId > 0) {
        const officialContext = { ...poiContext, spotName: officialName };
        const officialQuery = await queryPoi({ runtime, localProductId, keyword: officialName, queryTimeoutMs, context: officialContext, itinerary: updated });
        if (officialQuery.failed) queryFailed = true;
        if (officialQuery.match?.poiId === boundPoiId) {
          match = officialQuery.match;
          selectionReason = officialQuery.reason;
          logInfo("[planning.poi]", { event: "review-official-name-confirmed", localProductId, keyword: originalKeyword, poiName: officialName, poiId: boundPoiId });
        }
      }
    }
  return { match, queryFailed, suspended, selectionReason };
}

function boundPointCount(itinerary: any[]): number {
  return itinerary.flatMap((day) => Array.isArray(day?.spots) ? day.spots : [])
    .filter((spot) => spot && typeof spot === "object" && hasCompletePoi(spot)
      && Number.isFinite(spot.latitude) && Number.isFinite(spot.longitude)).length;
}

function queryAliases(value: string): string[] {
  const aliases = bracketAliases(value);
  if (/措$/u.test(value)) aliases.push(value.replace(/措$/u, "错"));
  else if (/错$/u.test(value)) aliases.push(value.replace(/错$/u, "措"));
  if (/淞/u.test(value)) aliases.push(value.replace(/淞/gu, "凇"));
  else if (/凇/u.test(value)) aliases.push(value.replace(/凇/gu, "淞"));
  return [...new Set(aliases.filter((alias) => alias && alias !== value.trim()))];
}

function hasProductPoiContext(product: Record<string, unknown>): boolean {
  const basic = product.basicInfo && typeof product.basicInfo === "object" && !Array.isArray(product.basicInfo)
    ? product.basicInfo as Record<string, unknown>
    : {};
  return Boolean(textValue(basic.destinationCity) || textValue(basic.meetingCity) || textValue(basic.province));
}
function hasCompleteItineraryPois(product: Record<string, unknown>): boolean {
  if (!Array.isArray(product.itinerary)) return false;
  return product.itinerary.some((day) => Array.isArray((day as { spots?: unknown }).spots)
    && (day as { spots: unknown[] }).spots.some((spot) => requiresItineraryPoi(spot as Record<string, unknown>) && hasCompletePoi(spot as Record<string, unknown>)));
}

function buildPoiResearchTask(keyword: string, detail: string, gate: PoiResearchGate | null): ResearchTaskProposal {
  return {
    label: poiResearchTaskLabel(keyword),
    type: "vbk",
    detail,
    ...(gate ? { gate } : {}),
  };
}

async function addPoiResearchTask(args: {
  runtime: OrchestratorRuntime;
  localProductId: string;
  persistedTaskKeys: Set<string>;
  addedTasks: ResearchTaskProposal[];
  keyword: string;
  detail: string;
  gate?: PoiResearchGate | null;
}): Promise<void> {
  const task = buildPoiResearchTask(args.keyword, args.detail, args.gate ?? null);
  const key = `${task.type}::${task.label}`;
  await args.runtime.addResearchTask(args.localProductId, task);
  if (!args.persistedTaskKeys.has(key)) {
    args.persistedTaskKeys.add(key);
    args.addedTasks.push(task);
  }
}
function timeoutOrDefault(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && value! > 0 ? Math.floor(value!) : fallback;
}

function clearPoiBinding(spot: Record<string, unknown>): void {
  if (lakeViewpointName(String(spot.name ?? ""), String(spot.poiName ?? "")) && typeof spot.description === "string") {
    const description = spot.description.replace(viewpointNote(String(spot.poiName)), "");
    if (description) spot.description = description;
    else delete spot.description;
  }
  spot.poiName = null;
  spot.poiId = null;
  delete spot.province;
  delete spot.city;
  delete spot.district;
  delete spot.country;
  delete spot.latitude;
  delete spot.longitude;
}

function textValue(value: unknown): string { return typeof value === "string" ? value.trim() : ""; }
