// 验证景点地域与身份匹配、并发查询、纠错和日志。
import assert from "node:assert/strict";
import test from "node:test";
import { resolvePlanningPoiCandidates, toPlanningCandidate } from "../../src/main/planning/planning-v2-pois.js";
import type { PoiSuggestDetailResult } from "../../src/shared/contracts.js";
import { installLogSink } from "../../src/shared/log-timestamp.js";
import { detail } from "./planning-v2-pois-fixture.js";

test("真实 district parents 英文行政区字段可解析同城 POI，异地和未知地域仍拒绝", () => {
  const xiAn = toPlanningCandidate("西安城墙", detail({
    requested: "西安城墙",
    textFields: [
      { path: "district.districtName", value: "Yanta District" },
      { path: "district.districtType", value: "District" },
      { path: "district.parents[0].districtName", value: "Xi'an" },
      { path: "district.parents[0].districtType", value: "City" },
      { path: "district.parents[1].districtName", value: "Shaanxi" },
      { path: "district.parents[1].districtType", value: "Province" },
      { path: "address", value: "South Gate" },
    ],
  }), "陕西", "西安");
  assert.equal(xiAn.status, "resolved");
  assert.equal(xiAn.city, "Xi'an");
  assert.equal(xiAn.province, "Shaanxi");
  assert.equal(xiAn.district, "Yanta District");

  const otherCity = toPlanningCandidate("成都景点", detail({
    requested: "成都景点",
    textFields: [
      { path: "district.districtName", value: "Wuhou District" },
      { path: "district.districtType", value: "District" },
      { path: "district.parents[0].districtName", value: "Chengdu" },
      { path: "district.parents[0].districtType", value: "City" },
      { path: "district.parents[1].districtName", value: "Sichuan" },
      { path: "district.parents[1].districtType", value: "Province" },
    ],
  }), "陕西", "西安");
  assert.equal(otherCity.status, "rejected");
  assert.match(otherCity.reason ?? "", /地域不匹配/);

  const unknown = toPlanningCandidate("未知景点", detail({
    requested: "未知景点",
    textFields: [{ path: "address", value: "Somewhere" }],
  }), "陕西", "西安");
  assert.equal(unknown.status, "rejected");
  assert.match(unknown.reason ?? "", /地域未知/);
});

test("Gyantse(City)+Shigatse(City)+Tibet 结构化字段可匹配日喀则产品", () => {
  // 真实白居寺 district：当前节点 City=Gyantse，上级 City=Shigatse，Province=Tibet。
  const detailResult: PoiSuggestDetailResult = {
    httpStatus: 200,
    businessStatus: "Success",
    poiListCount: 1,
    best: { poiName: "白居寺", poiId: 76349 },
    candidates: [{
      index: 0,
      poiName: "白居寺",
      poiId: 76349,
      selectable: true,
      province: "Tibet",
      city: "Shigatse",
      district: "Gyantse",
      address: "Gyantse",
      textFields: [
        { path: "district.districtName", value: "Gyantse" },
        { path: "district.districtType", value: "City" },
        { path: "district.parents[0].districtName", value: "Shigatse" },
        { path: "district.parents[0].districtType", value: "City" },
        { path: "district.parents[1].districtName", value: "Tibet" },
        { path: "district.parents[1].districtType", value: "Province" },
      ],
    }],
  };
  const resolved = toPlanningCandidate("白居寺", detailResult, "西藏", "日喀则");
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.city, "Shigatse");
  assert.equal(resolved.province, "Tibet");
  assert.equal(resolved.district, "Gyantse");
});

test("POI candidate keeps official identity and rejects foreign/facility matches", () => {
  const valid = toPlanningCandidate("布达拉宫", detail({ requested: "布达拉宫" }), "西藏", "拉萨");
  assert.equal(valid.status, "resolved");
  assert.equal(valid.poiId, 101);
  assert.equal(valid.city, "拉萨");
  assert.equal(valid.address, "北京中路");

  const foreign = toPlanningCandidate("南山", detail({ requested: "南山", province: "广东", city: "深圳" }), "西藏", "拉萨");
  assert.equal(foreign.status, "rejected");
  assert.match(foreign.reason ?? "", /地域不匹配/);

  const facility = toPlanningCandidate("布达拉宫入口", detail({ requested: "布达拉宫入口" }), "西藏", "拉萨");
  assert.equal(facility.status, "rejected");
  assert.match(facility.reason ?? "", /入口/);
});

test("POI queries are bounded at five concurrent requests", async () => {
  let active = 0;
  let peak = 0;
  const names = Array.from({ length: 16 }, (_, index) => `景点${index}`);
  const resolved = await resolvePlanningPoiCandidates({
    names,
    province: "西藏",
    city: "拉萨",
    concurrency: 5,
    beforeEach: async () => undefined,
    query: async (name) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
      return detail({ requested: name, poiId: Number(name.replace("景点", "")) + 1 });
    },
  });
  assert.equal(resolved.length, names.length);
  assert.equal(peak, 5);
});

test("异地同名 POI 会以产品城市重查，命中同城结果后继续一键规划", async () => {
  const queries: string[] = [];
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["长城"],
    province: "北京",
    city: "北京",
    beforeEach: async () => undefined,
    query: async (name) => {
      queries.push(name);
      return name === "北京长城"
        ? detail({ requested: name, poiName: "八达岭长城", poiId: 88001, province: "北京", city: "北京" })
        : detail({ requested: name, poiName: "长城", poiId: 88000, province: "河北", city: "张家口" });
    },
  });

  assert.deepEqual(queries, ["长城", "北京长城"]);
  assert.deepEqual(candidate, {
    requestedName: "长城",
    status: "resolved",
    poiId: 88001,
    poiName: "八达岭长城",
    province: "北京",
    city: "北京",
    district: "城关区",
    address: "北京中路",
  });
});

test("用户错别字仅在高置信纠正词命中唯一同城真实 POI 后自动采用", async () => {
  const queries: string[] = [];
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["扎实伦布寺"], province: "西藏", city: "日喀则", beforeEach: async () => undefined,
    query: async (name) => {
      queries.push(name);
      return name === "扎什伦布寺"
        ? detail({ requested: name, poiName: "扎什伦布寺", poiId: 76329, province: "西藏", city: "日喀则" })
        : { ...detail({ requested: name }), best: null, candidates: [] };
    },
    shouldDisambiguate: () => true,
    correctName: async (request) => {
      assert.equal(request.requestedName, "扎实伦布寺");
      assert.equal(request.preferredDay, undefined);
      return { terms: ["扎什伦布寺"], confidence: 0.98, reason: "仅一字形近错别字" };
    },
  });
  assert.deepEqual(queries, ["扎实伦布寺", "日喀则扎实伦布寺", "扎什伦布寺"]);
  assert.equal(candidate.status, "resolved");
  assert.equal(candidate.poiId, 76329);
  assert.match(candidate.reason ?? "", /名称纠正：用户输入「扎实伦布寺」按「扎什伦布寺」/);
});

test("低置信名称纠正不触发携程二次查询", async () => {
  const queries: string[] = [];
  const [candidate] = await resolvePlanningPoiCandidates({
    names: ["扎实伦布寺"], province: "西藏", city: "日喀则", beforeEach: async () => undefined,
    query: async (name) => { queries.push(name); return { ...detail({ requested: name }), best: null, candidates: [] }; },
    shouldDisambiguate: () => true,
    correctName: async () => ({ terms: [], confidence: 0.72, reason: "仅猜测，置信度不足" }),
  });
  assert.deepEqual(queries, ["扎实伦布寺", "日喀则扎实伦布寺"]);
  assert.equal(candidate.status, "rejected");
});

test("POI 未命中会写入带产品标识的可检索诊断日志", async () => {
  const events: Array<{ level: string; args: ReadonlyArray<unknown> }> = [];
  installLogSink((level, args) => events.push({ level, args }));
  try {
    const [candidate] = await resolvePlanningPoiCandidates({
      names: ["不存在的景点"], province: "西藏", city: "日喀则", beforeEach: async () => undefined,
      query: async (name) => ({ ...detail({ requested: name }), best: null, candidates: [] }),
      logContext: { localProductId: "4396a956-ea4b-46ae-81ac-f14e5d881ae1" },
    });
    assert.equal(candidate.status, "rejected");
    const messages = events.map((event) => String(event.args[0]));
    assert.ok(messages.some((message) => message.includes("[planning:poi] 查询结果")));
    assert.ok(messages.some((message) => message.includes("[planning:poi] 核验结论")));
    const conclusion = events.find((event) => String(event.args[0]).includes("核验结论"));
    assert.equal(conclusion?.level, "warn");
    const context = conclusion?.args[1] as Record<string, unknown>;
    assert.equal(context.localProductId, "4396a956-ea4b-46ae-81ac-f14e5d881ae1");
    assert.equal(context.stage, "planning");
    assert.equal(context.phase, "poiResolution");
    assert.equal(context.target, "不存在的景点");
    assert.equal(context.resultStatus, "rejected");
    assert.equal(context.reason, "未命中可确认的真实 POI");
    assert.equal(typeof context.durationMs, "number");
  } finally {
    installLogSink();
  }
});
