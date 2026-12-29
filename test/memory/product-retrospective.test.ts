// 只读核对五个固定产品，并用隔离的 Agent 收据验证复盘的证据边界与隐私。
import assert from "node:assert/strict";
import test from "node:test";
import { CASE_KEYS, loadCase, productDetail } from "../../scripts/product-regression/corpus.js";
import { reviewCompletedProduct } from "../../src/main/memory/product-retrospective.js";
import { inputProbeQuestions } from "../../src/main/planning/input-probe/gaps.js";
import { staySuggestions } from "../../src/main/planning/input-probe/suggest.js";
import { normalisePlatformHotelProduct } from "../../src/shared/platform-hotel-rules.js";
import { REVIEW_FINDINGS } from "../../src/shared/contracts-cloud-memory.js";
import type { AgentEvent, AgentSnapshot, ProductDetail } from "../../src/shared/contracts.js";

const at = "2026-10-20T00:00:00.000Z";
const secret = "测试姓名及联系方式 13900001234";
let eventNumber = 0;
function event(type: AgentEvent["type"], data: Record<string, unknown>, runId = "old", content = secret): AgentEvent {
  return { id: String(++eventNumber), type, runId, data, content, createdAt: at };
}

function detail(): ProductDetail {
  return {
    id: "local", productId: "123", name: secret, status: "draft_saved", messages: [], researchTasks: [], updatedAt: at,
    product: { sales: { productForm: "privateTour" }, basicInfo: { userIdea: secret } },
  };
}

function completed(product: ProductDetail, events: AgentEvent[] = []): AgentSnapshot {
  return {
    localProductId: product.id,
    run: { id: "final", status: "completed", createdAt: at, updatedAt: at },
    events: [
      ...events,
      event("approval", { approval: { id: "new", status: "approved", accountKey: secret } }, "final"),
      event("status", { deterministicWorkflow: true }, "final"),
      event("status", { status: "completed" }, "final"),
    ],
  };
}

function review(product: ProductDetail, events?: AgentEvent[]) {
  const snapshot = completed(product, events);
  const original = structuredClone({ product, snapshot });
  const result = reviewCompletedProduct(product, snapshot);
  assert.deepEqual({ product, snapshot }, original);
  assert.ok(result);
  assert.ok(result.findings.every(code => REVIEW_FINDINGS.includes(code)));
  assert.ok(!JSON.stringify(result).includes(secret));
  return result;
}

const expected = {
  xian: ["multi_city_stay", "separate_return", "manual_cover"],
  chaoshan: ["multi_city_stay", "poi_removed"],
  luzhou: ["shared_vehicle"],
  chengdu: ["no_vehicle"],
  rikaze: ["poi_choice", "train_only"],
};
for (const key of CASE_KEYS) test(`只读复盘固定产品 ${key} 的当前平台住宿结构`, () => {
  const product = productDetail(loadCase(key));
  product.product = normalisePlatformHotelProduct(product.product);
  product.status = "draft_saved";
  product.productId = "123";
  assert.deepEqual(review(product), { productForm: product.product.sales.productForm, findings: expected[key] });
});

test("拒绝产品错配、未完成、失败和无效形态，空证据不补全经验", () => {
  const product = detail();
  assert.deepEqual(review(product), { productForm: "privateTour", findings: [] });
  assert.equal(reviewCompletedProduct(product, { ...completed(product), localProductId: "other" }), undefined);
  assert.equal(reviewCompletedProduct({ ...product, status: "blocked" }, completed(product)), undefined);
  const snapshot = completed(product);
  snapshot.run!.status = "failed";
  assert.equal(reviewCompletedProduct(product, snapshot), undefined);
  product.product.sales = { productForm: secret };
  assert.equal(reviewCompletedProduct(product, completed(product)), undefined);
});

test("旧酒店字段、不住宿日、图片生成、已恢复景点、孤立候选与禁用交通不产生结论", () => {
  const product = detail();
  product.product.operations = { trafficLine: { enabled: false, variants: ["trainRoundTrip"] } };
  product.product.presentation = { cover: { source: "manualUpload", fileId: "file", generation: { prompt: secret } } };
  product.product.manualReview = { itinerarySpotRemovals: [{ day: 1, name: "甲", removedAt: at }] };
  const spot = { name: "甲", poiName: "甲", poiId: 1, relation: "or", timeOfDay: "morning" };
  product.product.itinerary = [
    { day: 1, hotel: "有住宿", hotelCity: "西安市", spots: [spot, { ...spot, poiId: 2, timeOfDay: "afternoon" }] },
    { day: 2, hotel: "有住宿", hotelCity: "西安", hotelRequirement: { cityName: "成都" } },
    { day: 3, hotel: "无当日住宿安排", hotelCity: "汉中" },
  ];
  assert.deepEqual(review(product).findings, []);
});

function generate(stage: string, runId: string, toolCallId: string, error = false): AgentEvent[] {
  const module = stage === "commercial" ? "pricing" : stage;
  const receipt = JSON.stringify({ stage, accepted: [{ module, status: "accepted" }], rejected: [], researchTasks: [secret] });
  return [
    event("tool_call", { name: "generate_product_module", arguments: { stage }, toolCallId }, runId),
    event("tool_result", error ? { toolCallId, error: secret } : { toolCallId, write: true, remoteWrite: false },
      runId, error ? secret : receipt),
  ];
}

test("按运行和工具编号关联历史生成，失败后成功与多次重做只归纳一次", () => {
  const events = ["itinerary", "presentation", "commercial"].flatMap(stage => [
    ...generate(stage, "a", stage, true),
    ...generate(stage, "b", stage),
    ...generate(stage, "c", stage),
  ]);
  assert.deepEqual(review(detail(), events).findings,
    ["itinerary_reworked", "presentation_reworked", "commercial_reworked"]);
});

test("重复收据、跨轮错配、错误、被拒、截断和纯对话不构成成功重做", () => {
  const first = generate("itinerary", "a", "1");
  const [call, result] = generate("itinerary", "a", "2");
  const events = [
    ...first, ...first, call!, { ...result!, runId: "other" },
    event("user", { name: "generate_product_module" }, "a", first[1]!.content),
    ...generate("commercial", "b", "3"),
    ...generate("commercial", "b", "4", true),
    ...generate("presentation", "c", "5"),
    event("tool_call", { name: "ensure_presentation_recommendations", toolCallId: "6" }, "c"),
    event("tool_result", { toolCallId: "6", recommendationsVerified: true, alreadySatisfied: true }, "c"),
  ];
  assert.deepEqual(review(detail(), events).findings, []);
  for (const blocked of ["executionRejected", "cancelled", "uncertainWrite", "preparationDenied"]) {
    const denied = { ...result!, data: { ...result!.data, [blocked]: true } };
    assert.deepEqual(review(detail(), [call!, denied, ...first]).findings, []);
  }
  for (const invalid of ["{", secret, JSON.stringify({ stage: "itinerary", accepted: [], rejected: [{}] })]) {
    assert.deepEqual(review(detail(), [...first, call!, { ...result!, content: invalid }]).findings, []);
  }
});

test("单独核验推荐理由不算重做，实际重新生成图文且接受才算", () => {
  const events = [
    ...generate("presentation", "a", "1"),
    event("tool_call", { name: "ensure_presentation_recommendations", toolCallId: "2" }),
    event("tool_result", { toolCallId: "2", recommendationsVerified: true, accepted: ["presentation"] }),
  ];
  assert.deepEqual(review(detail(), events).findings, ["presentation_reworked"]);
});

test("最后一次生成失败时，旧成功与另一模块的重做不能证明当前模块重做成功", () => {
  const events = [
    ...generate("presentation", "a", "1"), ...generate("presentation", "a", "2"),
    ...generate("presentation", "a", "3", true),
    ...generate("itinerary", "b", "1", true), ...generate("itinerary", "b", "2"),
  ];
  assert.deepEqual(review(detail(), events).findings, ["itinerary_reworked"]);
});

test("只采纳运营在程序探测中实际选择且与最终同日住宿一致的修订", () => {
  const product = detail();
  product.product.itinerary = [{ day: 1, hotel: "有住宿", hotelCity: "成都" }];
  const suggestions = staySuggestions(1, [{ cityName: "成都", cityId: 2, provinceName: "四川", countryName: "中国" }]);
  const questions = inputProbeQuestions({
    version: 1, fingerprint: "f", probedAt: at, autoFixes: [],
    findings: [{ id: "stay-1", value: secret, field: secret, problem: secret, stage: "completion", suggestions }],
  });
  const q = questions[0]!;
  const prompt = [
    event("tool_call", { name: "ask_user", inputProbeInput: true, toolCallId: "ask", arguments: { questions } }),
    event("input_request", { toolCallId: "ask", request: { id: "r", questions, createdAt: at } }),
  ];
  const answer = { requestId: "r", answers: { [q.id]: "suggestion-0" }, resolvedAnswers: { [q.id]: suggestions[0]!.label } };
  assert.deepEqual(review(product, [...prompt, event("user", answer)]).findings, ["stay_city_corrected"]);
  for (const other of [event("user", answer, "different"), event("tool_result", answer),
    event("user", { ...answer, answers: { [q.id]: "keep" } }), event("user", { ...answer, requestId: "other" })]) {
    assert.deepEqual(review(product, [...prompt, other]).findings, []);
  }
  product.product.itinerary = [{ day: 1, hotel: "有住宿", hotelCity: "眉山" }];
  assert.deepEqual(review(product, [...prompt, event("user", answer)]).findings, []);
});

test("退回规划须有后续确认，录入恢复须有同一已完成阶段的真实失败记录", () => {
  const product = detail();
  const old = event("approval", { approval: { id: "old", status: "invalidated" } });
  const returned = event("status", { returnedToPlanning: true, status: "paused" }, "reopened");
  const attempt = { attempt: 1, error: secret, at };
  const phase = "itinerary";
  product.automation = {
    id: "run", status: "succeeded", logs: [], phases: [{ phase, status: "completed" }],
    recovery: { phases: { [phase]: { phase, state: "completed", attempts: [], attemptsHistory: [attempt] } } },
  };
  assert.deepEqual(review(product, [old, returned]).findings, ["approval_replanned", "entry_recovered"]);
  product.automation.phases[0]!.status = "failed";
  assert.deepEqual(review(product, [old]).findings, []);
  product.automation.phases[0]!.status = "completed";
  product.automation.recovery!.phases[phase]!.state = "needs_user";
  assert.deepEqual(review(product, [event("status", { deterministicWorkflow: true })]).findings, []);
  const snapshot = completed(product);
  snapshot.events.push(returned);
  assert.deepEqual(reviewCompletedProduct(product, snapshot)?.findings, []);
});

test("明确撤销旧审批并重启规划才归纳为重规划，单纯恢复或重放不推断原因", () => {
  const invalidated = event("approval", { approval: { id: "old", status: "invalidated" } });
  const resume = event("user", { preparationResume: true, changedApprovalRecovery: true }, "next");
  assert.deepEqual(review(detail(), [invalidated, resume]).findings, ["approval_replanned"]);
  assert.deepEqual(review(detail(), [resume]).findings, []);
  assert.deepEqual(review(detail(), [invalidated, event("user", { preparationResume: true })]).findings, []);
});

test("历史恢复记录缺损或仅有交通子产品故障时不影响母产品复盘", () => {
  const product = detail();
  const failed = { attempt: 1, error: secret, at };
  product.automation = {
    id: "auto", status: "succeeded", logs: [],
    phases: [{ phase: "basic", status: "completed" }, { phase: "trafficLine", status: "completed" }],
    recovery: { phases: {
      basic: { phase: "basic", state: "completed", attempts: JSON.parse('[null, {}]') },
      trafficLine: { phase: "trafficLine", state: "completed", attempts: [failed] },
    } },
  };
  assert.deepEqual(review(product).findings, []);
  product.automation.recovery!.phases.basic!.attempts = [failed];
  assert.deepEqual(review(product).findings, ["entry_recovered"]);
});
