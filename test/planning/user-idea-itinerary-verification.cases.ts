// 验证指定景点和二选一候选的核验顺序与入选条件。
import assert from "node:assert/strict";
import test from "node:test";
import { expandVerifiedItinerary } from "../../src/main/planning/planning-v2-pois.js";
import { parsePlanningUserIntent } from "../../src/main/planning/user-intent.js";
import { buildVerifiedPool } from "../../src/main/planning/three-stage-itinerary-flow.js";
import { createPlanningPlanV2 } from "../../src/main/planning/three-stage-orchestrator.js";
import type { PlanningPlanV2 } from "../../src/shared/contracts-planning.js";
import type { PoiSuggestDetailResult } from "../../src/shared/contracts.js";

function outsidePool(): never {
  throw new Error("核验用户指定景点时不应调用其他规划阶段或读写产品");
}

const runtime = {
  loadExistingResearchTasks: outsidePool, writeModule: outsidePool, addResearchTask: outsidePool,
  loadHistory: outsidePool, loadCurrentProduct: outsidePool, loadAcceptedModules: outsidePool,
};
const otherStages = {
  structureLocation: outsidePool, structureUserIntent: outsidePool,
  composeVerifiedItinerary: outsidePool, estimateVehicleTotalCost: outsidePool,
};

function poiResult(poiName: string, poiId?: number): PoiSuggestDetailResult {
  const best = poiId === undefined ? null : { poiId, poiName };
  return {
    httpStatus: 200, businessStatus: "Success", poiListCount: best ? 1 : 0, best,
    candidates: best ? [{ ...best, province: "西藏", city: "拉萨", index: 0, selectable: true, textFields: [] }] : [],
  };
}

test("完整用户逐日行程只核验指定 POI，不调用 AI 推荐景点", async () => {
  let plan: PlanningPlanV2 = {
    ...createPlanningPlanV2(),
    userIntent: parsePlanningUserIntent("第一天布达拉宫，第二天大昭寺", {
      preferences: [],
      activities: [
        { day: 1, title: "布达拉宫", kind: "poi" },
        { day: 2, title: "大昭寺", kind: "poi" },
      ],
    }),
  };
  let recommendationCalls = 0;
  const result = await buildVerifiedPool({
    localProductId: "product-1",
    skeleton: {
      destination: "拉萨",
      province: "西藏",
      city: "拉萨",
      days: 2,
      nights: 1,
      productForm: "privateTour",
      productType: "domesticShort",
      supplierProductCode: "TEST",
    },
    ai: {
      ...otherStages,
      async recommendSpotNames() {
        recommendationCalls += 1;
        return ["不应推荐的景点"];
      },
    },
    runtime,
    assertVbkLogin: async () => undefined,
    queryPoi: async (name) => poiResult(name, name === "布达拉宫" ? 1 : 2),
  }, plan, async (id, patch) => {
    plan = { ...plan, nodes: plan.nodes.map((node) => node.id === id ? { ...node, ...patch } : node) };
  }, () => plan, (next) => { plan = next; });
  assert.equal(result.ok, true);
  assert.equal(recommendationCalls, 0);
  assert.equal(plan.nodes.find((node) => node.id === "spotCandidates")?.status, "skipped");
  assert.deepEqual(plan.poiCandidates.map((candidate) => candidate.requestedName), ["布达拉宫", "大昭寺"]);
});

test("二选一首项未命中时按顺序核验后项，不把默认项当成唯一项", async () => {
  let plan: PlanningPlanV2 = {
    ...createPlanningPlanV2(),
    userIntent: parsePlanningUserIntent("第一天甲景点或者乙景点二选一", {
      preferences: [],
      activities: [{ day: 1, title: "甲景点或者乙景点二选一", kind: "poi" }],
    }),
  };
  const queries: string[] = [];
  const result = await buildVerifiedPool({
    localProductId: "product-2",
    skeleton: {
      destination: "拉萨", province: "西藏", city: "拉萨", days: 1, nights: 0,
      productForm: "privateTour", productType: "domesticShort", supplierProductCode: "TEST",
    },
    ai: {
      ...otherStages,
      async recommendSpotNames() { throw new Error("完整用户行程不应调用景点推荐"); },
      async correctPoiName() { return { terms: ["甲景点别名"], confidence: 0.95, reason: "名称疑似有误" }; },
    },
    runtime,
    assertVbkLogin: async () => undefined,
    queryPoi: async (name) => {
      queries.push(name);
      return poiResult(name, name === "乙景点" ? 2 : undefined);
    },
  }, plan, async (id, patch) => {
    plan = { ...plan, nodes: plan.nodes.map((node) => node.id === id ? { ...node, ...patch } : node) };
  }, () => plan, (next) => { plan = next; });
  assert.equal(result.ok, true);
  assert.deepEqual(queries, ["甲景点", "拉萨甲景点", "甲景点别名", "乙景点"]);
  const selected = plan.poiCandidates[0];
  assert.equal(selected?.status, "resolved");
  assert.equal(selected?.poiId, 2);
  assert.equal(selected?.poiName, "乙景点");
  assert.equal(selected?.selectedAlternativeIndex, 1);
  assert.deepEqual(selected?.alternativeNames, ["甲景点", "乙景点"]);
});

test("二选一多个可用时全部查出并作为同日同段备选入行程", async () => {
  let plan: PlanningPlanV2 = {
    ...createPlanningPlanV2(),
    userIntent: parsePlanningUserIntent("第一天甲景点或者乙景点二选一", {
      preferences: [], activities: [{ day: 1, title: "甲景点或者乙景点二选一", kind: "poi" }],
    }),
  };
  const queries: string[] = [];
  const result = await buildVerifiedPool({
    localProductId: "product-3",
    skeleton: { destination: "拉萨", province: "西藏", city: "拉萨", days: 1, nights: 0, productForm: "privateTour", productType: "domesticShort", supplierProductCode: "TEST" },
    ai: { ...otherStages, async recommendSpotNames() { throw new Error("完整用户行程不应调用景点推荐"); } },
    runtime, assertVbkLogin: async () => undefined,
    queryPoi: async (name) => {
      queries.push(name);
      const poiId = name === "甲景点" ? 1 : 2;
      return poiResult(name, poiId);
    },
  }, plan, async (id, patch) => {
    plan = { ...plan, nodes: plan.nodes.map((node) => node.id === id ? { ...node, ...patch } : node) };
  }, () => plan, (next) => { plan = next; });
  assert.equal(result.ok, true);
  assert.deepEqual(queries, ["甲景点", "乙景点"]);
  assert.deepEqual(plan.poiCandidates.map((candidate) => ({
    requestedName: candidate.requestedName,
    status: candidate.status,
    poiName: candidate.poiName,
    poiId: candidate.poiId,
    userActivityId: candidate.userActivityId,
    selectedAlternativeIndex: candidate.selectedAlternativeIndex,
  })), [
    {
      requestedName: "甲景点",
      status: "resolved",
      poiName: "甲景点",
      poiId: 1,
      userActivityId: "user-1",
      selectedAlternativeIndex: 0,
    },
    {
      requestedName: "乙景点",
      status: "resolved",
      poiName: "乙景点",
      poiId: 2,
      userActivityId: "user-1",
      selectedAlternativeIndex: 1,
    },
  ]);
  const expanded = expandVerifiedItinerary({
    days: 1,
    userIntent: plan.userIntent,
    pool: plan.poiCandidates,
    drafts: [{ day: 1, title: "备选游览", description: "游览备选点", poiIds: [1, 2], meals: "午餐自理", mealDescriptions: ["", "午餐自理", ""] }],
  });
  assert.equal(expanded.ok, true);
  if (!expanded.ok) return;
  assert.match(String(expanded.itinerary[0].description), /甲景点或乙景点/);
  assert.deepEqual((expanded.itinerary[0].spots as Array<{ timeOfDay: string; relation: string }>).map((spot) => spot.timeOfDay), ["morning", "morning"]);
  assert.deepEqual((expanded.itinerary[0].spots as Array<{ relation: string }>).map((spot) => spot.relation), ["or", "or"]);
  const split = expandVerifiedItinerary({
    days: 1,
    userIntent: plan.userIntent,
    pool: [
      ...plan.poiCandidates,
      { requestedName: "丙景点", status: "resolved", source: "user", userActivityId: "user-2", preferredDay: 1, poiId: 3, poiName: "丙景点", province: "西藏", city: "拉萨" },
    ],
    drafts: [{ day: 1, title: "备选游览", description: "游览备选点", poiIds: [1, 3, 2], meals: "午餐自理", mealDescriptions: ["", "午餐自理", ""] }],
  });
  assert.equal(split.ok, false);
  if (!split.ok) assert.match(split.reason, /必须连续放在同一段行程/);
});
