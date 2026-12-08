// 输入探测回归：城市输入核验不过时给出带 VBK 候选的建议，输入不变不重复探测，选中建议后写回产品输入。
import assert from "node:assert/strict";
import test from "node:test";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import { probeProductInputs } from "../../src/main/planning/input-probe/probe.js";
import { probeFingerprint } from "../../src/main/planning/input-probe/inputs.js";
import { findInputProbeSuggestion, inputProbeGaps, inputProbeQuestions, inputProbeState } from "../../src/main/planning/input-probe/gaps.js";
import { extraPreparationGaps } from "../../src/main/planning/preparation-checks.js";
import { inputProbeDecision } from "../../src/main/agent/core-preparation-input-probe.js";
import { applyInputProbeAnswers } from "../../src/main/agent/integration-setup/input-probe.js";
import { InputProbeMismatch, type InputProbeCity, type InputProbeRemote } from "../../src/main/planning/input-probe/types.js";

// 平台城市核验失败时的原始报错形态：候选列表是空占位、被地域筛掉、同名歧义三种。
const PLATFORM_NO_CANDIDATE = "城市「上岛」无法唯一匹配：0 个规范候选；要求俄罗斯/上岛唯一城市（1个）；实际同名0个，地域筛选后0个；差异0≠1；候选：无同名候选。";
const PLATFORM_OTHER_PROVINCE = "城市「眉县」无法唯一匹配：0 个规范候选；要求中国/四川/眉县唯一城市（1个）；实际同名1个，地域筛选后0个；差异0≠1；候选：中国/陕西/眉县(ID=21821)。";
const PLATFORM_AMBIGUOUS = "城市「松江」无法唯一匹配：2 个规范候选；要求中国/上海/松江唯一城市（1个）；实际同名2个，地域筛选后2个；差异2≠1；候选：中国/上海/松江区(ID=1)、中国/云南/松江县(ID=2)。";

const city = (cityId: number, cityName: string, provinceName: string, countryName: string): InputProbeCity => ({ cityId, cityName, provinceName, countryName });
const ALL = [
  city(672, "伊尔库茨克", "伊尔库茨克州", "俄罗斯"),
  city(223625, "伊尔库茨克区", "伊尔库茨克州", "俄罗斯"),
  city(71685, "胡日尔", "伊尔库茨克州", "俄罗斯"),
  city(212361, "奥尔洪", "伊尔库茨克州", "俄罗斯"),
  city(7372, "上岛", "巴斯特尔岛", "瓜德罗普岛"),
];
const remote: InputProbeRemote = {
  async lookup(name) {
    const exact = ALL.find((item) => item.cityName === name && item.countryName === "俄罗斯");
    if (!exact) throw new InputProbeMismatch(`VBK 城市列表没有「${name}」`);
    return exact;
  },
  async search(keyword) {
    return ALL.filter((item) => item.cityName.includes(keyword));
  },
};

function baikal(overrides: { meetingCity?: string; hotelCity?: string } = {}) {
  const detail = buildProductSnapshot({ destination: "贝加尔湖", days: 5, productForm: "privateTour" });
  const product = detail.product as Record<string, any>;
  const city = overrides.meetingCity ?? "贝加尔湖";
  Object.assign(product.basicInfo, {
    days: 5, nights: 4, meetingCity: city, destinationCity: city, province: "俄罗斯",
    userIdea: "D1：伊尔库茨克接机\nD2：伊尔库茨克-上岛\nD3：奥尔洪岛北线-入住胡日尔\nD4:奥尔洪岛南线-下岛-入住伊尔库茨克市区\nD5：伊尔库茨克-送机",
  });
  Object.assign(product.operations, { pickupCity: city });
  product.itinerary = [
    { day: 1, title: "接机", spots: [], hotel: "平台酒店", hotelCity: "伊尔库茨克" },
    { day: 2, title: "上岛", spots: [], hotel: "平台酒店", hotelCity: overrides.hotelCity ?? "上岛" },
    { day: 3, title: "北线", spots: [], hotel: "平台酒店", hotelCity: "胡日尔" },
    { day: 4, title: "南线", spots: [], hotel: "平台酒店", hotelCity: "伊尔库茨克" },
    { day: 5, title: "送机", spots: [], hotel: "无" },
  ];
  return { detail, product };
}

test("目的地不是 VBK 城市时，报告里带上原文里出现过的同国城市候选", async () => {
  const { product } = baikal();
  const report = await probeProductInputs(remote, product);
  const anchor = report.findings.find((finding) => finding.id === "anchor")!;
  assert.match(anchor.problem, /VBK 城市库里没有这个城市/);
  assert.deepEqual(anchor.suggestions.map((item) => item.patch), [
    { kind: "anchorCity", city: "伊尔库茨克" },
    { kind: "anchorCity", city: "胡日尔" },
    { kind: "anchorCity", city: "奥尔洪" },
  ]);
});

test("路线词（奥尔洪岛北线）整词查不到城市时，取它开头的本国城市名（奥尔洪）作候选", async () => {
  const { product } = baikal();
  const report = await probeProductInputs(remote, product);
  const cities = report.findings.find((finding) => finding.id === "anchor")!.suggestions.map((item) => item.label);
  assert.ok(cities.some((label) => label.includes("「奥尔洪」") && label.includes("ID 212361")));
});

test("同名城市只在别国时按住宿城市报问题，且别国城市不进入候选", async () => {
  const { product } = baikal({ meetingCity: "伊尔库茨克" });
  const report = await probeProductInputs(remote, product);
  assert.deepEqual(report.findings.map((finding) => finding.id), ["stay-2"]);
  const stay = report.findings[0]!;
  assert.equal(stay.stage, "completion");
  assert.ok(stay.suggestions.every((item) => item.patch.kind === "stayCity" && item.patch.day === 2));
  assert.ok(!stay.suggestions.some((item) => item.label.includes("瓜德罗普")));
});

test("所有城市都能核验时报告为空，修改任一输入后旧报告失效", async () => {
  const { product } = baikal({ meetingCity: "伊尔库茨克", hotelCity: "胡日尔" });
  const report = await probeProductInputs(remote, product);
  assert.deepEqual(report.findings, []);
  const probed = { ...product, diagnostics: { inputProbe: report } };
  assert.equal(inputProbeState(probed), "clean");
  const edited = structuredClone(probed) as Record<string, any>;
  edited.itinerary[1].hotelCity = "伊尔库茨克";
  assert.notEqual(probeFingerprint(edited), report.fingerprint);
  assert.equal(inputProbeState(edited), "missing");
});

test("未通过的报告变成准备缺项并附带建议，过期报告不拦截", async () => {
  const { product } = baikal();
  const report = await probeProductInputs(remote, product);
  const probed = { ...product, diagnostics: { inputProbe: report } };
  const gaps = inputProbeGaps(probed);
  assert.deepEqual(gaps.map((gap) => [gap.stage, gap.node]), [
    ["foundation", "skeleton"], ["completion", "finalValidation"],
  ]);
  assert.match(gaps[0]!.detail, /建议：接团城市和目的地城市改为「伊尔库茨克」/);
  const stale = structuredClone(probed) as Record<string, any>;
  stale.basicInfo.meetingCity = "伊尔库茨克";
  stale.basicInfo.destinationCity = "伊尔库茨克";
  assert.deepEqual(inputProbeGaps(stale), []);
});

test("问题选项含各条建议和保持原样，选中的建议能还原成对应修改", async () => {
  const { product } = baikal();
  const report = await probeProductInputs(remote, product);
  const [question] = inputProbeQuestions(report);
  assert.equal(question!.id, "inputProbe:anchor");
  assert.equal(question!.options!.at(-1)!.label, "保持原样，我自己去修改输入");
  const chosen = question!.options![0]!.label;
  assert.deepEqual(findInputProbeSuggestion(report, question!.id, chosen)?.patch, { kind: "anchorCity", city: "伊尔库茨克" });
  assert.equal(findInputProbeSuggestion(report, question!.id, "保持原样，我自己去修改输入"), undefined);
});

function snapshotWith(events: Array<Record<string, any>>) {
  return { run: { id: "run-1" }, events: events.map((event) => ({ runId: "run-1", ...event })) } as never;
}

test("准备循环：缺报告先探测，探测过不重试，出问题只问一次，问完输入没变就暂停", async () => {
  const { detail, product } = baikal();
  const deps = { probeInputs: async () => undefined } as never;
  const fingerprint = probeFingerprint(product);
  assert.equal(inputProbeDecision(deps, detail as never, snapshotWith([]))?.kind, "probeInputs");
  const attempted = snapshotWith([{ type: "status", data: { inputProbeFingerprint: fingerprint } }]);
  assert.equal(inputProbeDecision(deps, detail as never, attempted), undefined);
  assert.equal(inputProbeDecision({} as never, detail as never, snapshotWith([])), undefined);

  const report = await probeProductInputs(remote, product);
  const blocked = { ...detail, product: { ...product, diagnostics: { inputProbe: report } } } as never;
  const ask = inputProbeDecision(deps, blocked, snapshotWith([]));
  assert.equal(ask?.kind, "askInputProbe");
  const asked = snapshotWith([{ type: "tool_call", data: { inputProbeInput: true, inputProbeFingerprint: fingerprint } }]);
  const pause = inputProbeDecision(deps, blocked, asked);
  assert.equal(pause?.kind, "pause");
  assert.match((pause as { reason: string }).reason, /请在产品里修改这些输入后继续/);

  const probedAgain = snapshotWith([
    { type: "tool_call", data: { inputProbeInput: true, inputProbeFingerprint: fingerprint } },
    { type: "user", content: "继续当前本地规划与资源核验。" },
  ]);
  assert.equal(inputProbeDecision(deps, blocked, probedAgain)?.kind, "probeInputs", "问过之后用户发了新消息，要重新只读探测");
  const answered = snapshotWith([
    { type: "tool_call", data: { inputProbeInput: true, inputProbeFingerprint: fingerprint } },
    { type: "user", content: "用户回答：{}", data: { requestId: "r1" } },
  ]);
  assert.equal(inputProbeDecision(deps, blocked, answered)?.kind, "pause", "回答问题不算新消息，不重新探测");
  const afterRetry = snapshotWith([
    { type: "tool_call", data: { inputProbeInput: true, inputProbeFingerprint: fingerprint } },
    { type: "user", content: "继续当前本地规划与资源核验。" },
    { type: "status", data: { inputProbeFingerprint: fingerprint } },
  ]);
  assert.equal(inputProbeDecision(deps, blocked, afterRetry)?.kind, "pause", "每条新消息只重新探测一次，仍未通过就暂停，不循环");
});

test("探测规则升级后，旧版本生成的未通过报告失效，需要重新探测", () => {
  const { detail, product } = baikal();
  const stale = { ...product, diagnostics: { inputProbe: { version: 1, fingerprint: "旧规则版本算出的指纹", probedAt: "2026-12-08T09:36:33.707Z", findings: [{ id: "anchor", field: "x", value: "y", problem: "p", stage: "foundation", suggestions: [] }], autoFixes: [] } } };
  assert.equal(inputProbeState(stale), "missing");
  const deps = { probeInputs: async () => undefined } as never;
  assert.equal(inputProbeDecision(deps, { ...detail, product: stale } as never, snapshotWith([]))?.kind, "probeInputs");
});

test("用户选中建议后，接团城市、目的地城市、接送城市一起改，住宿城市只改对应天", async () => {
  const { detail, product } = baikal();
  const report = await probeProductInputs(remote, product);
  let current: Record<string, any> = { ...detail, product: { ...product, diagnostics: { inputProbe: report } }, productJsonVersion: 3, status: "planning" };
  const calls: Array<{ source: string; options: Record<string, unknown> }> = [];
  const context = {
    db: { getProduct: () => current },
    emitProduct: () => undefined,
    productMutations: { commands: { mergeChanges: (_id: string, _base: unknown, next: Record<string, any>, source: string, options: Record<string, unknown>) => {
      calls.push({ source, options });
      current = { ...current, product: next };
      return current;
    } } },
  } as never;
  const anchorLabel = report.findings[0]!.suggestions[0]!.label;
  assert.equal(applyInputProbeAnswers(context, "p1", { selectedLabels: [anchorLabel], selectedQuestions: [{ id: "inputProbe:anchor", label: "", selectedLabel: anchorLabel }] }), true);
  const after = current.product.basicInfo;
  assert.deepEqual([after.meetingCity, after.destinationCity, current.product.operations.pickupCity], ["伊尔库茨克", "伊尔库茨克", "伊尔库茨克"]);
  assert.deepEqual(calls[0], { source: "user", options: { status: "planning", expectedVersion: 3, allowMeetingCityCorrection: true } });
  assert.equal(current.product.itinerary[1].hotelCity, "上岛");
});

test("选择保持原样或无关问题时不改产品", async () => {
  const { detail, product } = baikal();
  const report = await probeProductInputs(remote, product);
  const current = { ...detail, product: { ...product, diagnostics: { inputProbe: report } }, productJsonVersion: 1, status: "planning" };
  const context = { db: { getProduct: () => current }, emitProduct: () => undefined, productMutations: { commands: { mergeChanges: () => { throw new Error("不应写入"); } } } } as never;
  const selected = [{ id: "inputProbe:anchor", label: "", selectedLabel: "保持原样，我自己去修改输入" }, { id: "other", label: "", selectedLabel: "x" }];
  assert.equal(applyInputProbeAnswers(context, "p1", { selectedLabels: [], selectedQuestions: selected }), false);
});

test("探测未通过的缺项进入准备阶段总缺项，未探测或已通过时不新增缺项", async () => {
  const { detail, product } = baikal();
  const labels = (value: Record<string, any>) => extraPreparationGaps(value, detail as never).map((gap) => gap.label);
  assert.ok(!labels(product).some((label) => label.startsWith("输入核验")));
  const report = await probeProductInputs(remote, product);
  const blocked = labels({ ...product, diagnostics: { inputProbe: report } });
  assert.deepEqual(blocked.filter((label) => label.startsWith("输入核验")), ["输入核验：接团城市与目的地城市", "输入核验：第 2 天住宿城市"]);
  const fixed = baikal({ meetingCity: "伊尔库茨克", hotelCity: "伊尔库茨克" }).product;
  const clean = await probeProductInputs(remote, fixed);
  assert.ok(!labels({ ...fixed, diagnostics: { inputProbe: clean } }).some((label) => label.startsWith("输入核验")));
});

function failingRemote(message: string): InputProbeRemote {
  return {
    async lookup() { throw new InputProbeMismatch(message); },
    async search() { return []; },
  };
}

test("平台明确没有同名候选时，问题文案不得说平台里有这个城市", async () => {
  const { product } = baikal();
  const report = await probeProductInputs(failingRemote(PLATFORM_NO_CANDIDATE), product);
  const anchor = report.findings.find((finding) => finding.id === "anchor")!;
  assert.match(anchor.problem, /VBK 城市库里没有这个城市/);
  assert.doesNotMatch(anchor.problem, /VBK 里有这个城市/);
  assert.doesNotMatch(anchor.problem, /无同名候选/);
});

test("同名城市被省份筛掉时按境内省份给建议，不套境外国家名话术", async () => {
  const detail = buildProductSnapshot({ destination: "眉县", days: 2, productForm: "privateTour" });
  const product = detail.product as Record<string, any>;
  Object.assign(product.basicInfo, {
    days: 2, nights: 1, meetingCity: "眉县", destinationCity: "眉县", province: "四川",
    userIdea: "D1：眉县接机\nD2：眉县送机",
  });
  Object.assign(product.operations, { pickupCity: "眉县" });
  product.itinerary = [{ day: 1, title: "接机", spots: [], hotel: "平台酒店", hotelCity: "眉县" }];
  const report = await probeProductInputs(failingRemote(PLATFORM_OTHER_PROVINCE), product);
  const anchor = report.findings.find((finding) => finding.id === "anchor")!;
  assert.match(anchor.problem, /不在产品省份「四川」内/);
  assert.doesNotMatch(anchor.problem, /境外产品的省份/);
  assert.match(anchor.problem, /把省份改成该城市实际所在的省份/);
});

test("同名城市有多个时报歧义，不说与省份对不上", async () => {
  const detail = buildProductSnapshot({ destination: "松江", days: 2, productForm: "privateTour" });
  const product = detail.product as Record<string, any>;
  Object.assign(product.basicInfo, {
    days: 2, nights: 1, meetingCity: "松江", destinationCity: "松江", province: "上海",
    userIdea: "D1：松江接机\nD2：松江送机",
  });
  Object.assign(product.operations, { pickupCity: "松江" });
  product.itinerary = [{ day: 1, title: "接机", spots: [], hotel: "平台酒店", hotelCity: "松江" }];
  const report = await probeProductInputs(failingRemote(PLATFORM_AMBIGUOUS), product);
  const anchor = report.findings.find((finding) => finding.id === "anchor")!;
  assert.match(anchor.problem, /多个同名城市/);
  assert.doesNotMatch(anchor.problem, /不在产品省份/);
});

test("省份自动归一后，候选城市按修正后的国家筛选，不再用旧省份", async () => {
  const detail = buildProductSnapshot({ destination: "贝加尔湖", days: 5, productForm: "privateTour" });
  const product = detail.product as Record<string, any>;
  Object.assign(product.basicInfo, {
    days: 5, nights: 4, meetingCity: "伊尔库茨克", destinationCity: "伊尔库茨克", province: "伊尔库茨克州",
    userIdea: "D1：伊尔库茨克接机\nD2：伊尔库茨克-上岛\nD3：奥尔洪岛北线-入住胡日尔\nD4:奥尔洪岛南线-下岛-入住伊尔库茨克市区\nD5：伊尔库茨克-送机",
  });
  Object.assign(product.operations, { pickupCity: "伊尔库茨克" });
  product.itinerary = [
    { day: 1, title: "接机", spots: [], hotel: "平台酒店", hotelCity: "伊尔库茨克" },
    { day: 2, title: "上岛", spots: [], hotel: "平台酒店", hotelCity: "上岛" },
    { day: 3, title: "北线", spots: [], hotel: "平台酒店", hotelCity: "胡日尔" },
    { day: 4, title: "南线", spots: [], hotel: "平台酒店", hotelCity: "伊尔库茨克" },
    { day: 5, title: "送机", spots: [], hotel: "无" },
  ];
  const scoped: InputProbeRemote = {
    async lookup(name, _subject, province) {
      if (name === "伊尔库茨克" && province === "俄罗斯") return city(672, "伊尔库茨克", "伊尔库茨克州", "俄罗斯");
      throw new InputProbeMismatch(PLATFORM_NO_CANDIDATE);
    },
    async search(keyword) { return ALL.filter((item) => item.cityName.includes(keyword)); },
  };
  const report = await probeProductInputs(scoped, product, new Date(), { splitProvince: async () => "俄罗斯" });
  assert.deepEqual(report.autoFixes.map((fix) => [fix.id, fix.to]), [["province", "俄罗斯"]]);
  const stay = report.findings.find((finding) => finding.id === "stay-2")!;
  assert.ok(stay.suggestions.length > 0, "省份修正后仍要给出同国候选");
  assert.ok(stay.suggestions.every((item) => item.patch.kind === "stayCity" && item.patch.day === 2));
});
