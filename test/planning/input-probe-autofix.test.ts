// 输入探测自动归一回归：住宿城市去后缀或由 AI 在 VBK 候选内选定并重新核验后自动修正；境外省份连写州名时由 AI 拆出国家并与 VBK 国家核对；接团城市从不自动改。
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import test from "node:test";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import { selectAdministrativeCity } from "../../src/main/automation/ctrip/basic-info/administrative-city.js";
import { pickVbkCity } from "../../src/main/minimax/city-pick.js";
import { splitCountryFromPlace } from "../../src/main/minimax/place-split.js";
import { probeFingerprint } from "../../src/main/planning/input-probe/inputs.js";
import { applyInputProbePatch } from "../../src/main/planning/input-probe/patch.js";
import { probeProductInputs } from "../../src/main/planning/input-probe/probe.js";
import { InputProbeMismatch, type InputProbeCity, type InputProbePicker, type InputProbeRemote, type InputProbeSplitter } from "../../src/main/planning/input-probe/types.js";

const city = (cityId: number, cityName: string): InputProbeCity => ({ cityId, cityName, provinceName: "伊尔库茨克州", countryName: "俄罗斯" });
const assist = (pick: InputProbePicker) => ({ pick });
const ALL = [city(672, "伊尔库茨克"), city(71685, "胡日尔"), city(212361, "奥尔洪")];

function remoteWith(unverifiable: string[] = []): InputProbeRemote {
  return {
    async lookup(name, _subject, province) {
      const candidates = ALL.filter((item) => item.cityName === name && !unverifiable.includes(name));
      if (!candidates.length) throw new InputProbeMismatch(`VBK 城市列表没有「${name}」`);
      try {
        const city = selectAdministrativeCity(candidates, name, { province });
        return { cityId: Number(city.cityId), cityName: city.cityName, provinceName: city.provinceName, countryName: city.countryName };
      } catch (error) {
        throw new InputProbeMismatch((error as Error).message);
      }
    },
    async search(keyword) {
      return ALL.filter((item) => item.cityName.includes(keyword));
    },
  };
}

function product(hotelCity: string, meetingCity = "伊尔库茨克", province = "俄罗斯") {
  const detail = buildProductSnapshot({ destination: "贝加尔湖", days: 3, productForm: "privateTour" });
  const value = detail.product as Record<string, any>;
  Object.assign(value.basicInfo, {
    days: 3, nights: 2, meetingCity, destinationCity: meetingCity, province,
    userIdea: "D1：伊尔库茨克接机\nD2：奥尔洪岛-入住胡日尔\nD3：下岛-入住伊尔库茨克市区",
  });
  Object.assign(value.operations, { pickupCity: meetingCity });
  value.itinerary = [
    { day: 1, title: "接机", spots: [], hotel: "平台酒店", hotelCity: "伊尔库茨克" },
    { day: 2, title: "奥尔洪", spots: [], hotel: "平台酒店", hotelCity },
    { day: 3, title: "送机", spots: [], hotel: "无" },
  ];
  return value;
}

const never: InputProbePicker = async () => { throw new Error("不应调用 AI"); };

test("住宿城市只是多了「市区」：去后缀核验通过后直接自动修正，不调用 AI，指纹对应修正后的产品", async () => {
  const input = product("伊尔库茨克市区");
  const report = await probeProductInputs(remoteWith(), input, new Date(), assist(never));
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.autoFixes.map(({ id, from, to, cityId, via }) => ({ id, from, to, cityId, via })), [
    { id: "stay-2", from: "伊尔库茨克市区", to: "伊尔库茨克", cityId: 672, via: "suffix" },
  ]);
  const repaired = applyInputProbePatch(input, report.autoFixes[0]!.patch);
  assert.equal(repaired.itinerary[1].hotelCity, "伊尔库茨克");
  assert.equal(report.fingerprint, probeFingerprint(repaired));
  assert.notEqual(report.fingerprint, probeFingerprint(input));
});

test("AI 在 VBK 候选内选定且重新核验通过时自动修正；回传候选里的 cityId 与原文上下文", async () => {
  const requests: Array<Parameters<InputProbePicker>[0]> = [];
  const pick: InputProbePicker = async (request) => { requests.push(request); return 71685; };
  const report = await probeProductInputs(remoteWith(), product("上岛"), new Date(), assist(pick));
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.autoFixes.map((fix) => [fix.to, fix.via]), [["胡日尔", "ai"]]);
  assert.equal(requests[0]!.subject.id, "stay-2");
  assert.match(requests[0]!.userIdea, /入住胡日尔/u);
  assert.ok(requests[0]!.candidates.some((item) => item.cityId === 71685));
});

test("AI 没选、选了候选之外的城市、或选中的候选重新核验不过：保留问题交给用户", async () => {
  const none = await probeProductInputs(remoteWith(), product("上岛"), new Date(), assist(async () => undefined));
  assert.deepEqual([none.findings.map((item) => item.id), none.autoFixes], [["stay-2"], []]);
  const outside = await probeProductInputs(remoteWith(), product("上岛"), new Date(), assist(async () => 999));
  assert.deepEqual([outside.findings.map((item) => item.id), outside.autoFixes], [["stay-2"], []]);
  const unverified = await probeProductInputs(remoteWith(["胡日尔"]), product("上岛"), new Date(), assist(async () => 71685));
  assert.deepEqual([unverified.findings.map((item) => item.id), unverified.autoFixes], [["stay-2"], []]);
  assert.equal(unverified.fingerprint, probeFingerprint(product("上岛")));
});

test("接团城市是运营锁定的约束：核验不过也不调用 AI、不自动改，只给建议", async () => {
  const report = await probeProductInputs(remoteWith(), product("胡日尔", "贝加尔湖"), new Date(), assist(never));
  assert.deepEqual(report.autoFixes, []);
  assert.deepEqual(report.findings.map((item) => item.id), ["anchor"]);
  assert.ok(report.findings[0]!.suggestions.length > 0);
});

async function fakeAi(t: test.TestContext, reply: (body: Record<string, any>) => unknown) {
  let captured: Record<string, any> = {};
  const server = createServer(async (request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    captured = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(reply(captured)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { config: { apiKey: "k", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "m", provider: "minimax" }, body: () => captured };
}

const toolReply = (args: unknown) => ({
  choices: [{ message: { tool_calls: [{ type: "function", function: { name: "submit_city_pick", arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
});
const request = { field: "第 2 天住宿城市", value: "上岛", userIdea: "D2：奥尔洪岛-入住胡日尔", candidates: ALL };

test("AI 选城市：工具参数把 cityId 限定在候选加 0；返回候选之外或 0 时视为没选", async (t) => {
  const picked = await fakeAi(t, () => toolReply({ cityId: 71685 }));
  assert.equal(await pickVbkCity(picked.config, request), 71685);
  assert.deepEqual(picked.body().tools[0].function.parameters.properties.cityId.enum, [0, 672, 71685, 212361]);
  assert.equal(picked.body().tool_choice.function.name, "submit_city_pick");
  assert.equal(await pickVbkCity((await fakeAi(t, () => toolReply({ cityId: 0 }))).config, request), undefined);
  assert.equal(await pickVbkCity((await fakeAi(t, () => toolReply({ cityId: 999 }))).config, request), undefined);
});

const neverSplit: InputProbeSplitter = async () => { throw new Error("省份已是国家名，不应调用 AI"); };

test("省份只写了州名（伊尔库茨克州）：接团城市在 VBK 里唯一，AI 判断它属于该国家，核对后改写省份并重新核验通过，不再追问用户", async () => {
  const input = product("胡日尔", "伊尔库茨克", "伊尔库茨克州");
  const requests: Array<Parameters<InputProbeSplitter>[0]> = [];
  const report = await probeProductInputs(remoteWith(), input, new Date(), { splitProvince: async (request) => { requests.push(request); return "俄罗斯"; } });
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.autoFixes.map(({ id, from, to, via, patch }) => ({ id, from, to, via, patch })), [
    { id: "province", from: "伊尔库茨克州", to: "俄罗斯", via: "ai", patch: { kind: "province", province: "俄罗斯" } },
  ]);
  assert.deepEqual([requests[0]!.text, requests[0]!.country, requests[0]!.region], ["伊尔库茨克州", "俄罗斯", "伊尔库茨克州"]);
  const repaired = applyInputProbePatch(input, report.autoFixes[0]!.patch);
  assert.equal(repaired.basicInfo.province, "俄罗斯");
  assert.equal(report.fingerprint, probeFingerprint(repaired));
});

test("省份写成「国家名+州名」时核验本来就能通过，也不调用 AI；省份已是国家名或「国家联邦」、国内产品同样不调用 AI", async () => {
  for (const province of ["俄罗斯伊尔库茨克州", "俄罗斯", "俄罗斯联邦"]) {
    const report = await probeProductInputs(remoteWith(), product("胡日尔", "伊尔库茨克", province), new Date(), { splitProvince: neverSplit });
    assert.deepEqual([report.findings, report.autoFixes], [[], []], province);
  }
  const domestic: InputProbeRemote = { ...remoteWith(), lookup: async () => ({ ...ALL[0]!, countryName: "中国" }) };
  const report = await probeProductInputs(domestic, product("胡日尔", "伊尔库茨克", "四川"), new Date(), { splitProvince: neverSplit });
  assert.deepEqual(report.autoFixes, []);
});

test("AI 判断是别的国家、没有结果、或 VBK 里同名候选分属不同国家：不改省份，保留问题，提示说清是省份对不上而不是「别的国家」", async () => {
  const input = product("胡日尔", "伊尔库茨克", "伊尔库茨克州");
  for (const answer of ["蒙古", undefined]) {
    const report = await probeProductInputs(remoteWith(), input, new Date(), { splitProvince: async () => answer });
    assert.deepEqual(report.autoFixes, [], String(answer));
    assert.deepEqual(report.findings.map((item) => item.id), ["anchor"], "同一个省份根因只问一次，住宿城市不连带追问");
    assert.match(report.findings[0]!.problem, /VBK 里有这个城市（俄罗斯\/伊尔库茨克州\/伊尔库茨克），但和产品省份「伊尔库茨克州」对不上；境外产品的省份请只填国家名/);
    assert.doesNotMatch(report.findings[0]!.problem, /只在别的国家/);
    assert.equal(report.fingerprint, probeFingerprint(input));
  }
  const twin: InputProbeRemote = { ...remoteWith(), search: async () => [ALL[0]!, { ...ALL[0]!, cityId: 999, countryName: "蒙古" }] };
  const report = await probeProductInputs(twin, input, new Date(), { splitProvince: neverSplit });
  assert.deepEqual(report.autoFixes, []);
});

test("VBK 同名候选不止一条但同属一个国家（伊尔库茨克 / 伊尔库茨克区）：唯一性按国家判定，仍调用 AI 并改写省份", async () => {
  const input = product("胡日尔", "伊尔库茨克", "伊尔库茨克州");
  const siblings: InputProbeRemote = {
    ...remoteWith(),
    search: async () => [ALL[0]!, { cityId: 223625, cityName: "伊尔库茨克区", provinceName: "伊尔库茨克州", countryName: "俄罗斯" }],
  };
  const requests: Array<Parameters<InputProbeSplitter>[0]> = [];
  const report = await probeProductInputs(siblings, input, new Date(), { splitProvince: async (request) => { requests.push(request); return "俄罗斯"; } });
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.autoFixes.map(({ id, from, to, via, patch }) => ({ id, from, to, via, patch })), [
    { id: "province", from: "伊尔库茨克州", to: "俄罗斯", via: "ai", patch: { kind: "province", province: "俄罗斯" } },
  ]);
  assert.deepEqual([requests[0]!.text, requests[0]!.country, requests[0]!.region], ["伊尔库茨克州", "俄罗斯", "伊尔库茨克州"]);
});

const splitReply = (args: unknown) => ({
  choices: [{ message: { tool_calls: [{ type: "function", function: { name: "submit_place_split", arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
});
const splitRequest = { text: "伊尔库茨克州", country: "俄罗斯", region: "伊尔库茨克州", destination: "贝加尔湖", userIdea: "D1：伊尔库茨克接机" };

test("AI 拆国家：提示词带原文、VBK 国家与州；返回空字符串视为没判断出，其余原样交给调用方用 VBK 数据核对", async (t) => {
  const ok = await fakeAi(t, () => splitReply({ country: "俄罗斯", region: "伊尔库茨克州" }));
  assert.equal(await splitCountryFromPlace(ok.config, splitRequest), "俄罗斯");
  const user = JSON.parse(ok.body().messages.find((item: { role: string }) => item.role === "user").content);
  assert.deepEqual([user.text, user.expectedCountry, user.expectedRegion], ["伊尔库茨克州", "俄罗斯", "伊尔库茨克州"]);
  assert.equal(ok.body().tool_choice.function.name, "submit_place_split");
  assert.equal(await splitCountryFromPlace((await fakeAi(t, () => splitReply({ country: "蒙古", region: "" }))).config, splitRequest), "蒙古");
  assert.equal(await splitCountryFromPlace((await fakeAi(t, () => splitReply({ country: "", region: "" }))).config, splitRequest), undefined);
});

test("住宿城市少写了结尾的字：候选搜索包含失败名本身，建议里有补全后的 VBK 城市", async () => {
  const input = product("伊尔库茨");
  const report = await probeProductInputs(remoteWith(), input, new Date(), assist(async () => undefined));
  const stay = report.findings.find((item) => item.id === "stay-2")!;
  assert.deepEqual(stay.suggestions[0]!.patch, { kind: "stayCity", day: 2, city: "伊尔库茨克" });
  const fixed = await probeProductInputs(remoteWith(), input, new Date(), assist(async () => 672));
  assert.deepEqual(fixed.autoFixes.map((fix) => [fix.from, fix.to, fix.via]), [["伊尔库茨", "伊尔库茨克", "ai"]]);
});

const meixian = (provinceName: string): InputProbeCity => ({ cityId: 21821, cityName: "眉县", provinceName, countryName: "中国" });

function wrongProvinceRemote(): InputProbeRemote {
  return {
    async lookup(name, _subject, province) {
      if (name === "眉县" && province === "陕西") return meixian("陕西");
      throw new InputProbeMismatch("城市「眉县」无法唯一匹配：0 个规范候选；要求中国/四川/眉县唯一城市（1个）；实际同名1个，地域筛选后0个；差异0≠1；候选：中国/陕西/眉县(ID=21821)。");
    },
    async search(keyword) {
      return keyword === "眉县" ? [meixian("陕西")] : [];
    },
  };
}

test("同名城市只是省份对不上时不给同名城市选项，改给改省份的建议；按建议改省份后重新核验通过", async () => {
  const detail = buildProductSnapshot({ destination: "眉县", days: 2, productForm: "privateTour" });
  const input = detail.product as Record<string, any>;
  Object.assign(input.basicInfo, {
    days: 2, nights: 1, meetingCity: "眉县", destinationCity: "眉县", province: "四川",
    userIdea: "D1：眉县接机\nD2：眉县送机",
  });
  Object.assign(input.operations, { pickupCity: "眉县" });
  input.itinerary = [{ day: 1, title: "接机", spots: [], hotel: "平台酒店", hotelCity: "眉县" }];
  const report = await probeProductInputs(wrongProvinceRemote(), input);
  const anchor = report.findings.find((item) => item.id === "anchor")!;
  assert.deepEqual(anchor.suggestions.map((item) => item.patch), [{ kind: "province", province: "陕西" }]);
  const repaired = applyInputProbePatch(input, anchor.suggestions[0]!.patch);
  assert.equal(repaired.basicInfo.province, "陕西");
  const recheck = await probeProductInputs(wrongProvinceRemote(), repaired);
  assert.deepEqual(recheck.findings, []);
  assert.equal(recheck.fingerprint, probeFingerprint(repaired));
});
