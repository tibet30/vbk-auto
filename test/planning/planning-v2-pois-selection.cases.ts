// 验证 AI 景点消歧、候选置信度与营业状态校验。
import assert from "node:assert/strict";
import test from "node:test";
import { resolvePlanningPoiCandidates } from "../../src/main/planning/planning-v2-pois.js";
import type { PoiSuggestDetailResult } from "../../src/shared/contracts.js";
import { detail } from "./planning-v2-pois-fixture.js";

test("用户简称未精确命中时，AI 只从同城真实候选中选择大众常游主景点", async () => {
  const queries: string[] = [];
  const ambiguous: PoiSuggestDetailResult = {
    httpStatus: 200,
    businessStatus: "Success",
    poiListCount: 3,
    best: null,
    candidates: [
      { index: 0, poiName: "天安门广场", poiId: 75594, selectable: true, province: "北京", city: "北京", district: "东城区", address: "东长安街", textFields: [] },
      { index: 1, poiName: "天安门城楼", poiId: 84616, selectable: true, province: "北京", city: "北京", district: "东城区", address: "西长安街", textFields: [] },
      { index: 2, poiName: "同安影视城-天安门", poiId: 143751554, selectable: true, province: "福建", city: "厦门", textFields: [] },
    ],
  };
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["天安门"], province: "北京", city: "北京", destination: "北京",
    userIdea: "第一天天安门、故宫", beforeEach: async () => undefined,
    query: async (name) => { queries.push(name); return ambiguous; },
    shouldDisambiguate: () => true,
    preferredDay: () => 1,
    disambiguate: async (request) => {
      assert.deepEqual(request.candidates.map((item) => item.poiName), ["天安门广场", "天安门城楼"]);
      assert.equal("poiId" in request.candidates[0], false, "AI 请求不能包含真实 POI ID");
      assert.equal(request.preferredDay, 1);
      return { decision: "selected", candidateId: "candidate-1", confidence: 0.93, reason: "大众常游主景点" };
    },
  });
  assert.deepEqual(queries, ["天安门", "北京天安门"]);
  assert.equal(candidate.status, "resolved");
  assert.equal(candidate.poiName, "天安门广场");
  assert.equal(candidate.poiId, 75594);
  assert.match(candidate.reason ?? "", /AI 消歧/);
});

test("程序未命中时，AI 取得平台排序前 12 条，并在营业校验后才按 80% 门槛采用", async () => {
  const events: string[] = [];
  const candidates = Array.from({ length: 13 }, (_, index) => ({
    index,
    poiName: index === 2 ? "非物质文化遗产展示中心" : `日喀则文化候选${index + 1}`,
    poiId: 150237360 + index,
    selectable: true,
    province: "西藏",
    city: "日喀则",
    textFields: [],
  }));
  const unresolved: PoiSuggestDetailResult = {
    httpStatus: 200,
    businessStatus: "Success",
    poiListCount: candidates.length,
    best: null,
    candidates,
  };
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["日喀则非物质遗产中心"],
    province: "西藏",
    city: "日喀则",
    beforeEach: async () => undefined,
    query: async () => unresolved,
    shouldDisambiguate: () => true,
    disambiguate: async (request) => {
      events.push("ai");
      assert.equal(request.candidates.length, 12);
      assert.deepEqual(request.candidates.map((item) => item.poiName), candidates.slice(0, 12).map((item) => item.poiName));
      return { decision: "selected", candidateId: "candidate-3", confidence: 0.81, reason: "名称和日喀则文化场馆语义最接近" };
    },
    checkAvailability: async (poiId) => {
      events.push(`availability:${poiId}`);
      return { status: "available" };
    },
  });
  assert.deepEqual(events, ["ai", "availability:150237362"]);
  assert.equal(candidate.status, "resolved");
  assert.equal(candidate.poiName, "非物质文化遗产展示中心");
});

test("AI 选择后即使营业正常，置信度未高于 80% 也不采用", async () => {
  const events: string[] = [];
  const unresolved: PoiSuggestDetailResult = {
    httpStatus: 200,
    businessStatus: "Success",
    poiListCount: 1,
    best: null,
    candidates: [{ index: 0, poiName: "非物质文化遗产展示中心", poiId: 150237367, selectable: true, province: "西藏", city: "日喀则", textFields: [] }],
  };
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["日喀则非物质遗产中心"], province: "西藏", city: "日喀则",
    beforeEach: async () => undefined,
    query: async () => unresolved,
    shouldDisambiguate: () => true,
    disambiguate: async () => {
      events.push("ai");
      return { decision: "selected", candidateId: "candidate-1", confidence: 0.8, reason: "语义可能接近" };
    },
    checkAvailability: async (poiId) => {
      events.push(`availability:${poiId}`);
      return { status: "available" };
    },
  });
  assert.deepEqual(events, ["ai", "availability:150237367"]);
  assert.equal(candidate.status, "rejected");
  assert.match(candidate.reason ?? "", /未高于 80%/);
});

test("城市重查命中内部子景点时仍由 AI 选择大众常游主景点", async () => {
  const direct: PoiSuggestDetailResult = {
    httpStatus: 200,
    businessStatus: "Success",
    poiListCount: 3,
    best: { poiName: "长城", poiId: 99000 },
    candidates: [
      { index: 0, poiName: "长城", poiId: 99000, selectable: true, province: "河北", city: "张家口", textFields: [] },
      { index: 1, poiName: "八达岭长城", poiId: 75596, selectable: true, province: "北京", city: "北京", textFields: [] },
      { index: 2, poiName: "慕田峪长城", poiId: 75609, selectable: true, province: "北京", city: "北京", textFields: [] },
    ],
  };
  const cityQualified: PoiSuggestDetailResult = {
    httpStatus: 200,
    businessStatus: "Success",
    poiListCount: 3,
    best: { poiName: "北京青龙峡风景区-古长城", poiId: 149947398 },
    candidates: [
      { index: 0, poiName: "北京青龙峡风景区-古长城", poiId: 149947398, selectable: true, province: "北京", city: "北京", textFields: [] },
      { index: 1, poiName: "八达岭长城", poiId: 75596, selectable: true, province: "北京", city: "北京", textFields: [] },
      { index: 2, poiName: "慕田峪长城", poiId: 75609, selectable: true, province: "北京", city: "北京", textFields: [] },
    ],
  };
  let aiCalls = 0;
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["长城"], province: "北京", city: "北京", destination: "北京", beforeEach: async () => undefined,
    query: async (name) => name === "北京长城" ? cityQualified : direct,
    shouldDisambiguate: () => true,
    disambiguate: async (request) => {
      aiCalls += 1;
      assert.deepEqual(
        request.candidates.map((item) => item.poiName),
        ["八达岭长城", "慕田峪长城", "北京青龙峡风景区-古长城"],
      );
      return { decision: "selected", candidateId: "candidate-1", confidence: 0.95, reason: "普通游客最常前往的代表性主景点" };
    },
  });

  assert.equal(aiCalls, 1);
  assert.equal(candidate.status, "resolved");
  assert.equal(candidate.poiName, "八达岭长城");
  assert.equal(candidate.poiId, 75596);
  assert.notEqual(candidate.poiId, 149947398);
});

test("AI 无法确定简称时保留候选摘要并进入人工确认", async () => {
  const ambiguous: PoiSuggestDetailResult = {
    httpStatus: 200, businessStatus: "Success", poiListCount: 2, best: null,
    candidates: [
      { index: 0, poiName: "八达岭长城", poiId: 75596, selectable: true, province: "北京", city: "北京", textFields: [] },
      { index: 1, poiName: "慕田峪长城", poiId: 75609, selectable: true, province: "北京", city: "北京", textFields: [] },
    ],
  };
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["长城"], province: "北京", city: "北京", beforeEach: async () => undefined,
    query: async () => ambiguous, shouldDisambiguate: () => true,
    disambiguate: async () => ({ decision: "uncertain", confidence: 0.55, reason: "缺少具体偏好" }),
  });
  assert.equal(candidate.status, "rejected");
  assert.match(candidate.reason ?? "", /八达岭长城、慕田峪长城/);
  assert.match(candidate.reason ?? "", /缺少具体偏好/);
});

test("用户明确指定官方主景点时不调用 AI 消歧", async () => {
  let calls = 0;
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["慕田峪长城"], province: "北京", city: "北京", beforeEach: async () => undefined,
    query: async (name) => detail({ requested: name, poiId: 75609, province: "北京", city: "北京" }),
    shouldDisambiguate: () => true,
    disambiguate: async () => { calls += 1; return { decision: "uncertain", confidence: 0, reason: "不应调用" }; },
  });
  assert.equal(candidate.status, "resolved");
  assert.equal(candidate.poiId, 75609);
  assert.equal(calls, 0);
});

test("AI 选中的真实候选仍必须通过暂停营业检查", async () => {
  const ambiguous: PoiSuggestDetailResult = {
    httpStatus: 200, businessStatus: "Success", poiListCount: 1, best: null,
    candidates: [{ index: 0, poiName: "天安门广场", poiId: 75594, selectable: true, province: "北京", city: "北京", textFields: [] }],
  };
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["天安门"], province: "北京", city: "北京", beforeEach: async () => undefined,
    query: async () => ambiguous, shouldDisambiguate: () => true,
    disambiguate: async () => ({ decision: "selected", candidateId: "candidate-1", confidence: 0.96, reason: "代表性主景点" }),
    checkAvailability: async () => ({ status: "suspended" }),
  });
  assert.equal(candidate.status, "rejected");
  assert.match(candidate.reason ?? "", /暂停营业/);
});

test("three-stage POI pool rejects suspended sights immediately after resolving their ID", async () => {
  const events: string[] = [];
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["金沙遗址博物馆"],
    province: "四川",
    city: "成都",
    concurrency: 5,
    beforeEach: async () => undefined,
    query: async (name) => {
      events.push(`id:${name}`);
      return detail({ requested: name, poiId: 82723, province: "四川", city: "成都" });
    },
    checkAvailability: async (poiId) => {
      events.push(`availability:${poiId}`);
      return { status: "suspended" };
    },
  });

  assert.deepEqual(events, ["id:金沙遗址博物馆", "availability:82723"]);
  assert.deepEqual(candidate, {
    requestedName: "金沙遗址博物馆",
    status: "rejected",
    poiId: 82723,
    poiName: "金沙遗址博物馆",
    reason: "携程景点详情标记为暂停营业",
  });
});
