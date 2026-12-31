// 用脱敏故障形态验证规划阶段的 POI 决策、接团城市和保存后标题限制。
import test from "node:test";
import assert from "node:assert/strict";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import { ProductMutationService } from "../../src/main/application/product-mutation-service.js";
import { nextPreparationLoopDecision } from "../../src/main/agent/core-preparation.js";
import { evaluatePreparationCompletion } from "../../src/main/planning/preparation-completion.js";
import { probeProductInputs } from "../../src/main/planning/input-probe/probe.js";
import { InputProbeMismatch } from "../../src/main/planning/input-probe/types.js";
import { poiResearchFailure, type PoiSelectionReason } from "../../src/shared/poi-research-outcome.js";

function product() {
  const p = buildProductSnapshot({ destination: "潮州", days: 2, productForm: "privateTour" });
  Object.assign(p.product.basicInfo!, { meetingCity: "潮州", province: "广东", subtitle: "潮州两日私家团", operationNotes: "按用户日程安排" });
  Object.assign(p.product.operations!, { pickupCity: "潮州", transport: "charter" });
  p.product.itinerary = [
    { day: 1, title: "潮州古城", description: "游览广济桥", hotel: "无", meals: "自理", spots: [{ name: "广济桥", poiName: null, poiId: null }] },
    { day: 2, title: "南澳海岸", description: "游览南澳大桥", hotel: "无", meals: "自理", spots: [{ name: "南澳大桥", poiName: null, poiId: null }] },
  ];
  return p;
}

function afterQuery(reason: PoiSelectionReason) {
  const p = product();
  const outcome = poiResearchFailure({ reason, reviewingComplete: false, invalidIdentity: false, invalidLocation: false,
    travelNode: false, queryFailed: false, suspended: false });
  p.researchTasks = [{ id: "poi", label: "核查 南澳大桥 的 VBK POI 映射", type: "vbk", state: "researching",
    status: "queued", evidence: [], detail: outcome.detail, gate: outcome.gate ?? undefined }];
  const events: any[] = [{ type: "user", runId: "r", content: "继续本地规划" }];
  const decide = () => nextPreparationLoopDecision({ preparationProduct: () => p } as any,
    { run: { id: "r", status: "running" }, events } as any);
  const first = decide();
  assert.equal(first.kind, "execute");
  assert.equal(first.action.node, "poiResolution");
  events.push({ type: "tool_call", runId: "r", data: { ...first.action, deterministicPreparation: true, toolCallId: "q" } },
    { type: "tool_result", runId: "r", content: '{"tasks":[],"repair":{"itinerary":[]}}', data: { toolCallId: "q" } });
  assert.equal(evaluatePreparationCompletion(p).ready, false);
  return decide();
}

test("多个候选要求人工选择时，查询后直接指出日期和景点，不再让模型猜选", () => {
  const d = afterQuery("ambiguous");
  assert.equal(d.kind, "pause");
  assert.match(d.reason, /第2天「南澳大桥」.*手动/);
  assert.equal(d.manualPoiBlocked, true);
});

test("只有上下级景点时进入名称核查，地域不符仍保留独立修复流程", () => {
  const mismatch = afterQuery("identity_mismatch");
  assert.equal(mismatch.kind, "pause");
  assert.match(mismatch.reason, /第2天「南澳大桥」.*核对景点名称/);
  assert.equal(afterQuery("location_mismatch").kind, "model");
});

test("安庆同名只提供能唯一定位的省份，等待运营选择", async () => {
  const cities = ["安徽省", "太原省", "宁平省"].map((provinceName, index) => ({
    cityName: "安庆", countryName: index ? "越南" : "中国", provinceName, cityId: index + 1,
  }));
  const report = await probeProductInputs({ search: async () => cities,
    lookup: async () => { throw new InputProbeMismatch("城市「安庆」无法唯一匹配：3 个规范候选"); } },
    { basicInfo: { meetingCity: "安庆" } });
  assert.deepEqual(report.autoFixes, []);
  assert.deepEqual(report.findings[0]?.suggestions.map(s => s.patch), [{ kind: "province", province: "安徽" }]);
});

test("保存首日追加前缀后超限只裁整段，旧超长标题在审批前阻塞", () => {
  const p = product();
  const day = (p.product.itinerary as any[])[0];
  const prefix = "【出发地-潮州】";
  day.hotel = "酒店"; day.hotelCity = "潮州";
  const body = "潮州-广济桥-123道班-古城漫步(欣赏沿途建筑)-沿岸风光游览(欣赏河畔美景)-广场参观(了解当地文化)-住潮州";
  day.title = body + "【含" + "景".repeat(82 - prefix.length - body.length - 3) + "】";
  const service = new ProductMutationService({ getProduct: () => p, updateProduct: (_, value) => { p.product = value; } });
  service.replace("test", p.product);
  const saved = (p.product.itinerary as any[])[0].title;
  service.replace("test", p.product);
  assert.equal((p.product.itinerary as any[])[0].title, saved);
  assert.equal(saved, prefix + body);
  day.title = prefix + day.title;
  assert.equal(day.title.length, 82);
  (p.product.itinerary as any[])[0] = day;
  assert.ok(evaluatePreparationCompletion(p).gaps.some(g => g.node === "itineraryDraft" && /82.*70/.test(g.detail)));
});

test("接团省份不覆盖原文明确的跨省住宿，缺原文或同名不放行", async () => {
  const { vbkInputProbeRemote } = await import("../../src/main/agent/integration-setup/input-probe-remote.js");
  const { probeFingerprint } = await import("../../src/main/planning/input-probe/inputs.js");
  const cities = [{ cityName: "安图", cityId: 1, provinceName: "吉林", countryName: "中国" }];
  const page = { nativeOnly: true, vbkSessionFetch: async ({ endpoint, body }: any) => {
    assert.ok(endpoint.endsWith("/suggestDepartureCity"));
    const result = body.keyword === "哈尔滨" ? [{ cityName: "哈尔滨", cityId: 2, provinceName: "黑龙江", countryName: "中国" }]
      : body.keyword === "安图" ? cities : [];
    return { status: 200, payload: { ResponseStatus: { Ack: "Success" }, cities: result } };
  } };
  const p = { basicInfo: { meetingCity: "哈尔滨", destinationCity: "哈尔滨", province: "黑龙江", nights: 1,
    userIdea: "第一天哈尔滨-住安图\n第二天安图-返程" }, itinerary: [{ day: 1, hotelCity: "安图", hotel: "平台酒店" }] };
  const probe = () => probeProductInputs(vbkInputProbeRemote(page, p), p);
  const original = probeFingerprint(p);
  assert.deepEqual((await probe()).findings, []);
  assert.equal(p.basicInfo.province, "黑龙江");
  cities.push({ ...cities[0]!, cityId: 3, provinceName: "辽宁" });
  assert.equal((await probe()).findings[0]?.id, "stay-1");
  cities.pop();
  p.basicInfo.userIdea = "";
  assert.notEqual(probeFingerprint(p), original);
  assert.equal((await probe()).findings[0]?.id, "stay-1");
});
