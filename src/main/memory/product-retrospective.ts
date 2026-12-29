// 从已完成母产品的保存结构、运营选择和执行收据提取可共享的复盘枚举。
import { latestApprovedDecision } from "../../shared/agent-approval.js";
import { failedAgentToolResult } from "../../shared/agent-tool-outcomes.js";
import type { AgentEvent, AgentSnapshot, ProductDetail } from "../../shared/contracts.js";
import { REVIEW_FINDINGS, type ReviewFinding } from "../../shared/contracts-cloud-memory.js";
import { hasCompletePoi, requiresItineraryPoi } from "../../shared/itinerary-activity-kind.js";
import { toPlatformShortLocationName as city } from "../../shared/location-short-name.js";
import { isProductForm, readProductForm, type ProductForm } from "../../shared/product-form.js";
import {
  clearReappearedTrustedOperatorItineraryRemovals, trustedOperatorItineraryRemovals,
} from "../../shared/trusted-operator-itinerary-removals.js";
import { probeSubjects } from "../planning/input-probe/inputs.js";

type Fields = Record<string, unknown>;
type Stage = "itinerary" | "presentation" | "commercial";

function record(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}

function text(value: unknown): string { return typeof value === "string" ? value.trim() : ""; }
function rows(value: unknown): Fields[] { return Array.isArray(value) ? value.map(record) : []; }

function hasAlternative(day: Fields): boolean {
  const spots = rows(day.spots);
  const verified = (spot: Fields) =>
    spot.relation === "or" && requiresItineraryPoi(spot) && hasCompletePoi(spot);
  return spots.some((spot, i) => {
    const other = spots[i + 1];
    return other && verified(spot) && verified(other)
      && spot.timeOfDay === other.timeOfDay && spot.poiId !== other.poiId;
  });
}

function routeFindings(product: Fields, findings: Set<ReviewFinding>) {
  const itinerary = rows(product.itinerary).filter(item => Number.isInteger(item.day) && Number(item.day) > 0);
  const projection = { manualReview: { ...record(product.manualReview) }, itinerary };
  clearReappearedTrustedOperatorItineraryRemovals(projection);
  if (trustedOperatorItineraryRemovals(projection).some(receipt =>
    Number.isFinite(Date.parse(receipt.removedAt)) && itinerary.some(day => day.day === receipt.day))) {
    findings.add("poi_removed");
  }
  if (itinerary.some(hasAlternative)) findings.add("poi_choice");
  const operations = record(product.operations);
  if (itinerary.length && operations.transport === "shared") findings.add("shared_vehicle");
  if (itinerary.length && operations.transport === "none") findings.add("no_vehicle");
  const traffic = record(operations.trafficLine);
  const plan = record(record(traffic.availability).endpointPlan);
  const arrival = city(plan.arrivalCity);
  const departure = city(plan.departureCity);
  const pickup = city(operations.pickupCity);
  const dropoff = city(operations.dropoffCity);
  const separate = arrival && departure ? arrival !== departure : pickup && dropoff && pickup !== dropoff;
  if (separate) findings.add("separate_return");
  if (traffic.enabled === true && Array.isArray(traffic.variants)
    && traffic.variants.length === 1 && traffic.variants[0] === "trainRoundTrip") findings.add("train_only");
  const cover = record(record(product.presentation).cover);
  if (cover.source === "manualUpload" && !cover.generation && text(cover.fileId)) findings.add("manual_cover");
}

function operatorChangedStay(events: AgentEvent[], stays: Map<string, string>): boolean {
  const probes = new Set<string>();
  const requests = new Map<string, Fields[]>();
  for (const { type, data, runId } of events) {
    if (!data || !runId) continue;
    const call = JSON.stringify([runId, data.toolCallId]);
    if (type === "tool_call" && data.name === "ask_user" && data.inputProbeInput === true && text(data.toolCallId)) {
      probes.add(call);
    }
    if (type === "input_request" && probes.has(call)) {
      const request = record(data.request);
      if (text(request.id)) requests.set(JSON.stringify([runId, request.id]), rows(request.questions));
    }
    if (type !== "user" || !text(data.requestId)) continue;
    const questions = requests.get(JSON.stringify([runId, data.requestId]));
    for (const question of questions ?? []) {
      const key = text(question.id);
      const saved = stays.get(key);
      if (!saved || question.kind !== "single") continue;
      const answer = record(data.answers)[key];
      if (!/^suggestion-\d+$/u.test(text(answer))) continue;
      const option = rows(question.options).find(item => item.id === answer);
      const label = text(option?.label);
      if (!label || record(data.resolvedAnswers)[key] !== label) continue;
      // 同一个住宿问题也可能建议只补国家，不能凭选项编号推断改过城市。
      const match = /^第 (\d+) 天住宿城市改为「([^」]+)」/u.exec(label);
      if (match && key === `inputProbe:stay-${match[1]}` && city(match[2]) === saved) return true;
    }
  }
  return false;
}

function generationOutcome(stage: Stage, result: AgentEvent): boolean | undefined {
  if (failedAgentToolResult(result)) {
    const data = result.data!;
    if (text(data.error) && !data.executionRejected && !data.preparationDenied
      && !data.cancelled && !data.uncertainWrite && !data.noProgressBlocker) return false;
    return;
  }
  // generate_product_module 只在工具回执的 JSON 中提供各模块的落盘结果，截断回执不作证明。
  let receipt: Fields;
  try { receipt = record(JSON.parse(result.content)); }
  catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  if (receipt.stage !== stage || !Array.isArray(receipt.accepted) || !Array.isArray(receipt.rejected)) return;
  const modules = stage === "commercial" ? ["packageName", "pricing", "inventory", "release", "terms"] : [stage];
  if (receipt.rejected.length) {
    return rows(receipt.rejected).some(item => modules.includes(text(item.module)) && item.status === "rejected")
      ? false : undefined;
  }
  if (rows(receipt.accepted).some(item => modules.includes(text(item.module)) && item.status === "accepted")) return true;
}

function generationFindings(events: AgentEvent[], findings: Set<ReviewFinding>) {
  const calls = new Map<string, Fields | null>();
  const attempts = new Set<Stage>();
  for (const event of events) {
    const { type, data, runId } = event;
    if (!data || !runId || !text(data.toolCallId)) continue;
    const key = JSON.stringify([runId, data.toolCallId]);
    if (type === "tool_call" && !calls.has(key)) calls.set(key, data);
    if (type !== "tool_result") continue;
    const call = calls.get(key);
    if (!call?.name || call.argumentError) continue;
    calls.set(key, null);
    let stage: Stage;
    let accepted: boolean | undefined;
    if (call.name === "generate_product_module") {
      const name = record(call.arguments).stage;
      if (name !== "itinerary" && name !== "presentation" && name !== "commercial") continue;
      stage = name;
      accepted = generationOutcome(stage, event);
    } else if (call.name === "ensure_presentation_recommendations" && !failedAgentToolResult(event)
      && data.recommendationsVerified === true && !data.alreadySatisfied
      && Array.isArray(data.accepted) && data.accepted.includes("presentation")) {
      stage = "presentation";
      accepted = true;
    } else continue;
    if (accepted === undefined) continue;
    if (!accepted) findings.delete(`${stage}_reworked`);
    else if (attempts.has(stage)) findings.add(`${stage}_reworked`);
    attempts.add(stage);
  }
}

function returnedToPlanning(events: AgentEvent[]): boolean {
  let invalidated = false;
  for (const { type, data } of events) {
    if (type === "status" && data?.returnedToPlanning === true) return true;
    if (type === "approval") invalidated = record(data?.approval).status === "invalidated";
    if (invalidated && type === "user" && data?.preparationResume === true
      && (data.changedApprovalRecovery === true || data.countryNameCityRecovery === true
        || data.decisionDrivenRecheck === true)) return true;
  }
  return false;
}

function recoveredEntry(product: ProductDetail): boolean {
  const run = product.automation;
  if (run?.status !== "succeeded" || !Array.isArray(run.phases)) return false;
  const recovery = run.recovery ?? product.recovery;
  return run.phases.some(step => {
    if (step?.status !== "completed" || !step.phase || step.phase === "trafficLine") return false;
    const { phase } = step;
    const result = recovery?.phases?.[phase];
    if (result?.phase !== phase || result.state !== "completed" || result.finalError) return false;
    return [result.attempts, result.attemptsHistory].some(attempts => Array.isArray(attempts) && attempts.some(attempt =>
      Number.isInteger(attempt?.attempt) && attempt.attempt > 0 && text(attempt.error) && Number.isFinite(Date.parse(text(attempt.at)))));
  });
}

export function reviewCompletedProduct(
  product: ProductDetail, snapshot: AgentSnapshot,
): { productForm: ProductForm; findings: ReviewFinding[] } | undefined {
  const productForm = readProductForm(product.product);
  if (!isProductForm(productForm) || !product.id || snapshot.localProductId !== product.id
    || product.status !== "draft_saved" || snapshot.run?.status !== "completed") return;
  const findings = new Set<ReviewFinding>();
  routeFindings(product.product, findings);
  const stays = new Map<string, string>();
  for (const subject of probeSubjects(product.product)) {
    if (subject.day) stays.set(`inputProbe:${subject.id}`, city(subject.value));
  }
  if (new Set(stays.values()).size > 1) findings.add("multi_city_stay");
  const approval = latestApprovedDecision(snapshot);
  if (approval) {
    const planning = snapshot.events.slice(0, approval.index);
    if (stays.size && operatorChangedStay(planning, stays)) findings.add("stay_city_corrected");
    if (returnedToPlanning(planning)) findings.add("approval_replanned");
    generationFindings(planning, findings);
  }
  if (recoveredEntry(product)) findings.add("entry_recovered");
  return { productForm, findings: REVIEW_FINDINGS.filter(item => findings.has(item)) };
}
