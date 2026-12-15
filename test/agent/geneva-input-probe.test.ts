// 回放日内瓦同名城市查询，验证生产探测、运营选择及隔离数据库回读。
import { DbOrchestratorRuntime } from "../../src/main/planning/runtime.js";
import { AI_WRITABLE_PATHS } from "../../src/main/planning/schemas.js";
import { candidateCities } from "../../src/main/planning/input-probe/suggest.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { forbidNetwork } from "../../scripts/product-regression/isolation.js";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { ProductMutationService } from "../../src/main/application/product-mutation-service.js";
import { applyInputProbeAnswers, probeInputsForProduct } from "../../src/main/agent/integration-setup/input-probe.js";
import { inputProbeDecision } from "../../src/main/agent/core-preparation-input-probe.js";
import { inputProbeState, readInputProbeReport } from "../../src/main/planning/input-probe/gaps.js";
import { probeFingerprint } from "../../src/main/planning/input-probe/inputs.js";

const route = `D1：【日内瓦-日内瓦】瑞士/日内瓦州/日内瓦 -住日内瓦
D2：【日内瓦-采尔玛特】采尔玛特 → 马特宏峰 → 戈尔内格拉特铁路 → 利菲尔湖；住采尔玛特（含早餐）
D3：【采尔玛特-琉森】因特拉肯 → 少女峰 → 龙疆 → 龙疆湖；住琉森（含早餐）
D4：【琉森-日内瓦】卡佩尔廊桥 → 狮子纪念碑 → 伯尔尼老城 → 钟楼与大教堂；住日内瓦（含早餐）
D5：【日内瓦-米兰】米兰；住米兰（含早餐）
D6：【米兰-威尼斯】威尼斯主岛 → 圣马可大教堂 → 圣马可广场 → 叹息桥 → 总督宫；住威尼斯（含早餐）
D7：【威尼斯-比萨】圣母百花大教堂 → 领主广场 → 老桥 → 米开朗基罗广场 → 比萨斜塔；住佛罗伦萨（含早餐）
D8：【圣吉米尼亚诺-罗马】圣吉米尼亚诺 → 锡耶纳 → 丝柏景观；住罗马（含早餐）
D9：【罗马-罗马】罗马斗兽场 → 万神殿 → 特莱维喷泉 → 西班牙广场（含早餐）`;

function fixture(t: TestContext, userIdea = route) {
  const directory = mkdtempSync(path.join(tmpdir(), "vbk-geneva-"));
  const db = new VbkDatabase(directory);
  const network = forbidNetwork();
  t.after(() => {
    db.close();
    network.restore();
    rmSync(directory, { recursive: true, force: true });
    assert.deepEqual(network.attempts, []);
  });
  const { id } = db.createProduct({ destination: "日内瓦", days: 9, productForm: "freeTravel", userIdea });
  const cities = [
    ["日内瓦", "瑞士", "日内瓦州"], ["日内瓦", "美国", "伊利诺伊州"],
    ["马特", "瑞士"], ["戈尔内", "俄罗斯"], ["采尔玛特", "瑞士"], ["琉森", "瑞士"],
    ["米兰", "意大利"], ["威尼斯", "意大利"], ["佛罗伦萨", "意大利"], ["罗马", "意大利"],
  ].map(([cityName, countryName, provinceName = ""], i) => ({ cityId: i + 1, cityName, countryName, provinceName }));
  const requests: string[] = [];
  const page = { nativeOnly: true, vbkSessionFetch: async ({ endpoint, body }: { endpoint: string; body: { keyword: string } }) => {
    assert.match(endpoint, /\/suggestDepartureCity$/u);
    requests.push(body.keyword);
    return { status: 200, payload: { ResponseStatus: { Ack: "Success" }, cities: cities.filter(city => city.cityName === body.keyword) } };
  } };
  const context = {
    db, productMutations: new ProductMutationService(db), browser: { requestPage: async () => page },
    productWorkflows: { runVbkPageExclusive: (work: () => Promise<unknown>) => work() }, emitProduct: () => undefined,
  } as never;
  const read = () => db.getProduct(id)!;
  const decision = () => inputProbeDecision({ probeInputs: async () => [] } as never, read(), { events: [] } as never);
  const answer = (selectedLabel: string) => applyInputProbeAnswers(context, id, {
    selectedLabels: [selectedLabel], selectedQuestions: [{ id: "inputProbe:anchor", label: "", selectedLabel }],
  });
  return { db, directory, id, requests, cities, read, decision, answer, probe: () => probeInputsForProduct(context, id) };
}

test("日内瓦九天自由行从空白产品补齐瑞士和意大利，重开库后通过输入门禁，锁定城市不变", async t => {
  const f = fixture(t);
  assert.equal(f.decision()?.kind, "probeInputs");
  const notices = await f.probe();
  const reader = new VbkDatabase(f.directory);
  t.after(() => reader.close());
  const saved = reader.getProduct(f.id)!.product;
  assert.equal(saved.basicInfo?.province, "瑞士、意大利");
  assert.equal(saved.basicInfo?.meetingCity, "日内瓦");
  assert.equal(saved.basicInfo?.destinationCity, "日内瓦");
  assert.equal(saved.basicInfo?.userIdea, route);
  assert.equal(inputProbeState(saved), "clean");
  assert.equal(f.decision(), undefined);
  assert.match(notices.join(""), /瑞士、意大利/u);
  assert.ok(!f.requests.some(name => ["马特", "戈尔内"].includes(name)));
  assert.deepEqual(await f.probe(), []);
});

test("无首日国家证据只问同名城市所属国家，选定后复核，修改首日会使旧报告失效", async t => {
  const f = fixture(t, route.replace("瑞士/日内瓦州/日内瓦", "日内瓦接机"));
  await f.probe();
  const product = f.read().product;
  const ask = f.decision();
  assert.ok(ask?.kind === "askInputProbe");
  const report = readInputProbeReport(product)!;
  assert.deepEqual(report.findings[0]!.suggestions.map(s => s.patch), [
    { kind: "province", province: "瑞士" }, { kind: "province", province: "美国" },
  ]);
  assert.notEqual(probeFingerprint({ ...product, basicInfo: { ...product.basicInfo, userIdea: route } }), report.fingerprint);
  assert.ok(f.answer(ask.questions[0]!.options![0]!.label));
  assert.equal(f.decision()?.kind, "probeInputs");
  await f.probe();
  assert.equal(f.decision(), undefined);
  assert.equal(f.read().product.basicInfo?.meetingCity, "日内瓦");
});

test("同一国家内仍有两个日内瓦时不自动放行，也不提供无法消歧的选项", async t => {
  const f = fixture(t);
  f.cities.push({ ...f.cities[0]!, cityId: 101 });
  await f.probe();
  assert.equal(f.decision()?.kind, "askInputProbe");
  assert.equal(f.read().product.basicInfo?.province, "");
  assert.deepEqual(readInputProbeReport(f.read().product)!.findings[0]!.suggestions.map(s => s.patch), []);
});

test("基础信息生成只返回瑞士时不能丢弃已经核验的意大利", async t => {
  const f = fixture(t);
  await f.probe();
  const result = await new DbOrchestratorRuntime(f.db).writeModule(f.id, "basicInfo", AI_WRITABLE_PATHS.basicInfo, {
    province: "瑞士", subtitle: "瑞意九日", operationNotes: "按原始路线安排",
  });
  assert.ok(result.ok, result.reason);
  assert.equal(f.read().product.basicInfo?.province, "瑞士、意大利");
  assert.equal(f.decision(), undefined);
});

test("候选搜索不得把山峰与铁路逐字截短为城市", async t => {
  const f = fixture(t);
  const found = await candidateCities({
    lookup: async () => { throw new Error("不应核验"); },
    search: async keyword => f.cities.filter(city => city.cityName === keyword),
  }, f.read().product, "", "日内瓦");
  assert.ok(!found.some(city => ["马特", "戈尔内"].includes(city.cityName!)));
});

test("升级后提交旧版马特选项不改城市，下一次准备重新探测", async t => {
  const f = fixture(t);
  const current = f.read();
  const label = "接团城市和目的地城市改为「马特」";
  const report = { version: 1, fingerprint: "old", findings: [{ id: "anchor", suggestions: [
    { label, patch: { kind: "anchorCity", city: "马特" } },
  ] }], autoFixes: [] };
  new ProductMutationService(f.db).commands.mergeChanges(f.id, current, {
    ...current.product, diagnostics: { ...current.product.diagnostics, inputProbe: report },
  } as never, "resource", { status: current.status });
  assert.equal(readInputProbeReport(f.read().product)?.fingerprint, "old");
  assert.equal(f.answer(label), false);
  assert.equal(f.decision()?.kind, "probeInputs");
  await f.probe();
  assert.equal(f.read().product.basicInfo?.meetingCity, "日内瓦");
  assert.equal(f.decision(), undefined);
});

test("意大利四晚均跨国同名，排除同国内多重匹配后只有意大利能唯一覆盖四城", async t => {
  const f = fixture(t);
  for (const cityName of ["米兰", "威尼斯", "佛罗伦萨", "罗马"]) {
    for (const provinceName of ["纽约州", "俄亥俄州"]) {
      f.cities.push({ cityName, countryName: "美国", provinceName, cityId: f.cities.length + 1 });
    }
  }
  await f.probe();
  assert.equal(f.read().product.basicInfo?.province, "瑞士、意大利");
});

test("同一组住宿地在两国都唯一时不猜国家", async t => {
  const f = fixture(t);
  for (const cityName of ["米兰", "威尼斯", "佛罗伦萨", "罗马"]) {
    f.cities.push({ cityName, countryName: "美国", provinceName: "纽约州", cityId: f.cities.length + 1 });
  }
  await f.probe();
  assert.equal(f.read().product.basicInfo?.province, "瑞士");
});

test("保存与重新生成均保留住宿译名、原路线和逐日明确的早餐", async t => {
  const f = fixture(t);
  const current = f.read();
  const hotelCities = ["日内瓦", "采尔玛特", "琉森", "日内瓦", "米兰", "威尼斯", "佛罗伦萨", "罗马"];
  const itinerary = [...hotelCities, undefined].map((hotelCity, index) => ({
    day: index + 1, title: "行程", spots: [], hotel: hotelCity ? "平台酒店" : "无", hotelCity, meals: "自理",
  }));
  new ProductMutationService(f.db).replace(f.id, { ...current.product, itinerary });
  const saved = f.read().product;
  assert.deepEqual(saved.itinerary!.map(d => d.hotelCity), ["日内瓦", "采尔马特", "卢塞恩", ...hotelCities.slice(3), undefined]);
  assert.equal(saved.basicInfo?.userIdea, route);
  assert.equal(saved.itinerary![0]!.meals, "自理");
  assert.ok(saved.itinerary!.slice(1).every(day => day.meals.includes("早餐含")));
  assert.equal(saved.operations?.mealsIncluded, true);
});

test("湖泊与村镇不能被同前缀教堂替代，同一湖泊的译名允许核验", async () => {
  const { isCompatiblePoiIdentity } = await import("../../src/shared/poi-candidate-identity.js");
  assert.equal(isCompatiblePoiIdentity("龙疆湖", "龙疆教堂"), false);
  assert.equal(isCompatiblePoiIdentity("龙疆", "龙疆教堂"), false);
  assert.equal(isCompatiblePoiIdentity("龙疆湖", "隆格恩湖"), true);
});

test("同城返程须有前晚佐证，明确的散团城市优先", async () => {
  const { explicitTrafficLineCities } = await import("../../src/shared/traffic-line-user-endpoints.js");
  const end = (userIdea: string) => explicitTrafficLineCities({ basicInfo: { userIdea, days: 9 } }).departureCity;
  assert.equal(end(route), "罗马");
  assert.equal(end(route.replace("住罗马", "住米兰")), undefined);
  assert.equal(end(route + "\n米兰散团"), "米兰");
});

test("并列地标分别核验，普通专名、二选一关系不拆", async () => {
  const { structureDailyRoute } = await import("../../src/main/planning/daily-route-structure.js");
  const result = await structureDailyRoute({ userIdea: "D1：伯尔尼老城 → 钟楼与大教堂 → 和平与友谊公园",
    generate: async () => [{ day: 1, nodes: ["伯尔尼老城", "钟楼与大教堂", "和平与友谊公园"].map(name => ({ name, kind: "attraction" })) }] });
  assert.deepEqual(result?.days[0]?.nodes.map(node => node.name), ["伯尔尼老城", "钟楼", "大教堂", "和平与友谊公园"]);
});

test("行政路径、括号和否定词不进入标题含项", async () => {
  const { generateItineraryDayTitles, ensureDayTitleFits } = await import("../../src/main/planning/itinerary-day-titles.js");
  const product = { basicInfo: { meetingCity: "日内瓦", userIdea: route } };
  const first = { day: 1, spots: [], hotelCity: "日内瓦", title: route.split("\n")[0]!.slice(3) };
  assert.equal(ensureDayTitleFits(product, first).title, "日内瓦-住日内瓦");
  const transfer = { day: 5, title: "【日内瓦-米兰】米兰；住米兰（含早餐）", hotelCity: "米兰", spots: [] };
  assert.equal(ensureDayTitleFits(product, transfer).title, "日内瓦-米兰-住米兰【含早餐】");
  const d8 = { day: 8, title: "圣吉米尼亚诺-锡耶纳", hotelCity: "罗马", spots: [{ name: "丝柏景观" }] };
  assert.equal(ensureDayTitleFits(product, d8).title, "佛罗伦萨-圣吉米尼亚诺-锡耶纳-丝柏景观-住罗马【含早餐】");
  const itinerary = [{ day: 2, title: "日内瓦-马特宏峰", spots: [{ name: "马特宏峰" }] }];
  let notes: string[] | undefined;
  await generateItineraryDayTitles({ product, itinerary, sourceText: () => route.split("\n")[1] + "；不包含午餐",
    generate: async requests => {
      notes = requests[0]?.includeNotes;
      return [];
    } });
  assert.deepEqual(notes, ["含早餐"]);
});

function routeSearch(t: TestContext) {
  const f = fixture(t);
  const product = f.read().product;
  const queries: string[] = [];
  const verified: number[] = [];
  const candidates = new Map<string, any[]>();
  const stopped = new Set<number>();
  const runtime = new DbOrchestratorRuntime(f.db, {} as never, undefined, undefined, undefined, undefined, {
    poi: async keyword => {
      queries.push(keyword);
      const items = candidates.get(keyword) ?? [];
      return { httpStatus: 200, businessStatus: "Success", best: null, poiListCount: items.length, candidates: items };
    },
    poiAvailability: async id => {
      verified.push(id);
      return { status: stopped.has(id) ? "suspended" : "available" };
    },
  });
  const candidate = (poiName: string, poiId: number, city = "隆格恩") => ({
    index: 0, poiName, poiId, country: "瑞士", city, selectable: true, textFields: [], latitude: 46.78, longitude: 8.16,
  });
  const day = { day: 3, spots: [{ ...candidate("少女峰", 10), name: "少女峰", latitude: 46.54 }, { name: "龙疆湖" }] };
  const itinerary = [day, { day: 4, spots: [{ name: "钟楼" }, { name: "大教堂" }] }];
  new ProductMutationService(f.db).replace(f.id, { ...product, basicInfo: { ...product.basicInfo, province: "瑞士、意大利" } });
  const resolve = (keyword = "龙疆湖") => runtime.resolvePoiSelection(f.id, keyword, { province: "瑞士、意大利" }, itinerary);
  return { queries, verified, candidates, stopped, candidate, day, resolve, read: f.read };
}

test("先查湖泊本体，译名命中时不取观景台，停业也不替换", async t => {
  const f = routeSearch(t);
  f.candidates.set("龙疆湖", [f.candidate("龙疆教堂", 20), f.candidate("隆格恩湖观景台", 21)]);
  f.candidates.set("伦格恩湖", [f.candidate("伦格恩湖", 22)]);
  assert.equal((await f.resolve()).match?.poiName, "伦格恩湖");
  f.stopped.add(22);
  assert.equal((await f.resolve()).status, "suspended");
  assert.deepEqual(f.verified, [22, 22]);
});

test("只接受同湖唯一同名、有当日坐标佐证、同国且营业的观景台，回读须带定位说明", async t => {
  const f = routeSearch(t);
  const { applyPoiMatch } = await import("../../src/main/planning/poi-enrichment/query.js");
  const { poiIdentityBlockers } = await import("../../src/shared/poi-candidate-identity.js");
  const point = f.candidate("隆格恩湖观景台", 23);
  f.candidates.set("龙疆湖", [point]);
  const result = await f.resolve();
  assert.equal(result.status, "available");
  const spot = f.day.spots[1]!;
  applyPoiMatch(spot, result.match!);
  applyPoiMatch(spot, result.match!);
  assert.equal(spot.name, "龙疆湖");
  assert.equal(Reflect.get(spot, "description"), "湖泊定位点为隆格恩湖观景台。");
  const product = { ...f.read().product, itinerary: [f.day] };
  assert.deepEqual(poiIdentityBlockers(product), []);
  Reflect.deleteProperty(spot, "description");
  assert.equal(poiIdentityBlockers(product).length, 1);
  f.stopped.add(23);
  assert.equal((await f.resolve()).status, "suspended");
  for (const invalid of [[point, { ...point, poiId: 24 }], [{ ...point, country: "意大利" }],
    [{ ...point, latitude: 23 }], [{ ...point, latitude: undefined }], [{ ...point, poiName: "图恩湖观景台" }]]) {
    f.candidates.set("龙疆湖", invalid);
    assert.equal((await f.resolve()).status, "uncertain");
  }
  assert.deepEqual(f.verified, [23, 23]);
});

test("老城后的通用地标按原文城市检索，不能选到另一国的大教堂或用老城替代钟楼", async t => {
  const f = routeSearch(t);
  f.candidates.set("伯尔尼大教堂", [f.candidate("米兰大教堂", 30, "米兰"), f.candidate("伯尔尼大教堂", 31, "伯尔尼")]);
  f.candidates.set("伯尔尼钟楼", [f.candidate("伯尔尼老城", 32, "伯尔尼")]);
  f.candidates.set("Zytglogge", [{ ...f.candidate("时钟塔", 33, "伯尔尼"), localName: "Zytglogge (Zeitglockenturm)" }]);
  assert.equal((await f.resolve("钟楼")).match?.poiId, 33);
  assert.equal((await f.resolve("大教堂")).match?.poiId, 31);
  assert.deepEqual(f.verified, [33, 31]);
});
