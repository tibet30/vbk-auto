// 境外产品 POI 匹配回归：候选取中文名、按国家限定地域，不能套用国内省/市两级判定。
import assert from "node:assert/strict";
import test from "node:test";
import { poiDisplayName } from "../../src/shared/poi-display-name.js";
import { buildPoiSuggestDetailResult } from "../../src/main/infrastructure/poi-suggest-detail.js";
import { parsePoiSuggestPayload } from "../../src/main/infrastructure/poi-suggest/parse.js";
import { hasDefinitePoiLocationConflict } from "../../src/main/planning/poi-location-conflict.js";
import { applyPoiMatch, backfillItineraryPoiCoordinates } from "../../src/main/planning/poi-enrichment/query.js";
import { normaliseItinerary } from "../../src/main/data/product-normalize/itinerary.js";
import { isPlanningPoiCandidateInContext, resolvePlanningPoiAutoSelection, type PoiAutoDisambiguator } from "../../src/main/planning/poi-auto-selection.js";

const peterhof = {
  poiId: 80645, poiName: "彼得霍夫宫", localName: 'Государственный музей-заповедник "Петергоф"',
  district: { districtId: 359, districtName: "圣彼得堡", districtType: "City", parents: [
    { districtId: 100083, districtName: "俄罗斯", districtType: "Country" }, { districtId: 120002, districtName: "欧洲", districtType: "Continent" }] },
};
const kazanMoscow = {
  poiId: 144218110, poiName: "喀山大教堂", localName: "Казанский собор на Красной площади",
  district: { districtId: 1, districtName: "莫斯科", districtType: "City", parents: [{ districtName: "俄罗斯", districtType: "Country" }] },
};
const kazanPetersburg = {
  poiId: 85178, poiName: "喀山主教座堂", localName: "Казанский кафедральный собор",
  district: { districtId: 359, districtName: "圣彼得堡", districtType: "City", parents: [{ districtName: "俄罗斯", districtType: "Country" }] },
};
const forbiddenCity = {
  poiId: 75595, poiName: "故宫博物院", localName: "故宫博物院",
  district: { districtId: 1, districtName: "北京", districtType: "City", parents: [{ districtName: "中国", districtType: "Country" }] },
};

const russiaProduct = {
  basicInfo: { destination: "俄罗斯", meetingCity: "俄罗斯", destinationCity: "俄罗斯", province: "俄罗斯联邦" },
  itinerary: [
    { day: 2, title: "圣彼得堡-彼得霍夫宫-叶卡捷琳娜宫-住圣彼得堡", spots: [{ name: "彼得霍夫宫", kind: "attraction" }] },
    { day: 4, title: "圣彼得堡-涅瓦大街-喀山大教堂-住圣彼得堡", spots: [{ name: "喀山大教堂", kind: "attraction" }] },
  ],
};
const russiaContext = (day: number, spotName: string) => ({ destinationCity: "俄罗斯", province: "俄罗斯联邦", itineraryDay: day, spotName });

function candidates(list: unknown[]) {
  return buildPoiSuggestDetailResult({ httpStatus: 200, businessStatus: "Success", best: null, payload: {}, poiList: list }).candidates;
}

test("展示名取含汉字的字段：境外景点用 poiName，国内与英文 poiName 场景保持原行为", () => {
  assert.equal(poiDisplayName(peterhof), "彼得霍夫宫");
  assert.equal(poiDisplayName({ poiName: "Forbidden City", localName: "故宫博物院" }), "故宫博物院");
  assert.equal(poiDisplayName({ poiName: "沈阳故宫", localName: "沈阳故宫" }), "沈阳故宫");
  assert.equal(poiDisplayName({ poiName: "Rybaki", localName: "Рыбаки" }), "Рыбаки");
  assert.equal(poiDisplayName({}), "");
});

test("候选解析：境外候选带国家，名称是中文名", () => {
  const [candidate] = candidates([peterhof]);
  assert.equal(candidate!.poiName, "彼得霍夫宫");
  assert.equal(candidate!.country, "俄罗斯");
  assert.equal(candidate!.city, "圣彼得堡");
  assert.equal(candidate!.province, null);
  assert.equal(candidates([forbiddenCity])[0]!.country, "中国");
});

test("best 解析：中文关键词能命中境外景点，且受产品所在国限定", () => {
  const ctx = { destinationCity: "俄罗斯", province: "俄罗斯联邦" };
  assert.equal(parsePoiSuggestPayload("彼得霍夫宫", { ResponseStatus: { Ack: "Success" }, poiList: [forbiddenCity, peterhof] }, 200, ctx).best?.poiId, 80645);
  assert.equal(parsePoiSuggestPayload("故宫博物院", { ResponseStatus: { Ack: "Success" }, poiList: [forbiddenCity] }, 200, ctx).best, null);
});

test("best 解析：同名的白俄罗斯景点不会被当成俄罗斯产品的 best", () => {
  const ctx = { destinationCity: "俄罗斯", province: "俄罗斯联邦" };
  const minsk = { poiId: 18695937, poiName: "圣灵大教堂", localName: "Свято-Духов собор",
    district: { districtName: "明斯克", districtType: "City", parents: [{ districtName: "白俄罗斯", districtType: "Country" }] } };
  assert.equal(parsePoiSuggestPayload("圣灵大教堂", { ResponseStatus: { Ack: "Success" }, poiList: [minsk] }, 200, ctx).best, null);
  assert.equal(parsePoiSuggestPayload("圣灵大教堂", { ResponseStatus: { Ack: "Success" }, poiList: [minsk] }, 200, { destinationCity: "白俄罗斯", province: "白俄罗斯" }).best?.poiId, 18695937);
});

test("地域范围：产品是国家级目的地时，同国景点通过，外国景点被拒", () => {
  const austria = { ...peterhof, poiId: 10758185, district: { districtName: "维也纳", districtType: "City", parents: [{ districtName: "奥地利", districtType: "Country" }] } };
  const [ru, at] = candidates([peterhof, austria]);
  assert.equal(isPlanningPoiCandidateInContext(ru!, russiaContext(2, "彼得霍夫宫"), russiaProduct, "彼得霍夫宫", [ru!, at!]), true);
  assert.equal(isPlanningPoiCandidateInContext(at!, russiaContext(2, "彼得霍夫宫"), russiaProduct, "彼得霍夫宫", [ru!, at!]), false);
});

test("地域范围：国家名整名相等，白俄罗斯景点不算俄罗斯", () => {
  const minsk = { ...peterhof, poiId: 18695937, poiName: "圣灵大教堂", district: { districtName: "明斯克", districtType: "City", parents: [{ districtName: "白俄罗斯", districtType: "Country" }] } };
  const [by] = candidates([minsk]);
  assert.equal(isPlanningPoiCandidateInContext(by!, russiaContext(4, "圣以撒大教堂"), russiaProduct, "圣以撒大教堂", [by!]), false);
  const belarusProduct = { basicInfo: { destination: "白俄罗斯", destinationCity: "白俄罗斯", province: "白俄罗斯" }, itinerary: [] };
  assert.equal(isPlanningPoiCandidateInContext(by!, { destinationCity: "白俄罗斯", province: "白俄罗斯", spotName: "圣灵大教堂" }, belarusProduct, "圣灵大教堂", [by!]), true);
});

test("国内产品行为不变：境外候选一律不通过，国内候选仍按省市判定", () => {
  const shanxi = { basicInfo: { destinationCity: "太原", province: "山西", meetingCity: "太原" }, itinerary: [{ day: 1, title: "太原-晋祠", spots: [{ name: "晋祠", kind: "attraction" }] }] };
  const [ru] = candidates([peterhof]);
  assert.equal(isPlanningPoiCandidateInContext(ru!, { destinationCity: "太原", province: "山西", itineraryDay: 1, spotName: "晋祠" }, shanxi, "晋祠", [ru!]), false);
});

const isaac = { poiId: 85180, poiName: "圣以撒大教堂", localName: "Исаакиевский собор",
  district: { districtName: "圣彼得堡", districtType: "City", parents: [{ districtName: "俄罗斯", districtType: "Country" }] } };
const bloodChurch = { poiId: 85179, poiName: "救世主滴血大教堂", localName: "Спас на Крови",
  district: { districtName: "圣彼得堡", districtType: "City", parents: [{ districtName: "俄罗斯", districtType: "Country" }] } };
const russiaCtx = { destinationCity: "俄罗斯", province: "俄罗斯联邦" };


function select(keyword: string, day: number, list: unknown[], disambiguate?: PoiAutoDisambiguator) {
  const detail = buildPoiSuggestDetailResult({ httpStatus: 200, businessStatus: "Success", best: null, payload: {}, poiList: list });
  return resolvePlanningPoiAutoSelection({
    localProductId: "ru", keyword, product: russiaProduct as never,
    context: { ...russiaCtx, itineraryDay: day, spotName: keyword } as never,
    detail, checkAvailability: async () => ({ status: "available" as const }),
    ...(disambiguate ? { disambiguate } : {}),
  });
}
const aiPick = (poiId: number, confidence = 0.95): PoiAutoDisambiguator => async ({ candidates }) =>
  ({ pickedText: candidates.find(choice => choice.id === String(poiId))?.text ?? null, confidence, reasoning: "译名相近，同在圣彼得堡" });

test("AI 裁决：译名对不上字面时，AI 带着国家城市与当天路线选，不靠程序字符规则", async () => {
  const seen: Array<{ candidates: Array<{ id: string; text: string }>; context?: Record<string, unknown> }> = [];
  const result = await select("喀山大教堂", 4, [kazanMoscow, kazanPetersburg], async (input) => {
    seen.push(input);
    return aiPick(85178)(input);
  });
  assert.equal(result.status, "available");
  assert.equal(result.status === "available" && result.match.poiId, 85178);
  const { candidates, context } = seen[0]!;
  assert.match(candidates.find(item => item.id === "85178")!.text, /俄罗斯\/圣彼得堡/u);
  assert.match(String((context as { originalRoute?: unknown }).originalRoute ? JSON.stringify(context) : ""), /originalRoute/u);
  assert.equal((context as { destination?: unknown }).destination, "俄罗斯");
});

test("AI 裁决：置信度不足时不采纳", async () => {
  const result = await select("喀山大教堂", 4, [kazanPetersburg], aiPick(85178, 0.6));
  assert.notEqual(result.status, "available");
});

test("AI 裁决：硬门仍有效，AI 选了外国候选或不在候选里的 id 一律拒绝", async () => {
  const minsk = { poiId: 18695937, poiName: "圣灵大教堂", localName: "Свято-Духов собор",
    district: { districtName: "明斯克", districtType: "City", parents: [{ districtName: "白俄罗斯", districtType: "Country" }] } };
  assert.notEqual((await select("圣灵大教堂", 4, [minsk], aiPick(18695937))).status, "available");
  assert.notEqual((await select("圣以大教堂", 4, [isaac], aiPick(999999))).status, "available");
});

test("AI 裁决：译名差一字的境外景点交给 AI 选择，选中后核验营业状态才写回", async () => {
  const checked: number[] = [];
  const detail = buildPoiSuggestDetailResult({ httpStatus: 200, businessStatus: "Success", best: null, payload: {}, poiList: [bloodChurch, isaac] });
  const result = await resolvePlanningPoiAutoSelection({ localProductId: "ru", keyword: "圣以大教堂", product: russiaProduct as never,
    context: { ...russiaCtx, itineraryDay: 4, spotName: "圣以大教堂" } as never, detail,
    checkAvailability: async (poiId) => { checked.push(poiId); return { status: "available" as const }; }, disambiguate: aiPick(85180) });
  assert.equal(result.status, "available");
  assert.equal(result.status === "available" && result.match.poiId, 85180);
  assert.deepEqual(checked, [85180]);
});

test("没有 AI 可用时境外译名不匹配也不猜，保持待核查", async () => {
  const result = await select("圣以大教堂", 4, [bloodChurch, isaac]);
  assert.equal(result.status, "uncertain");
});

const withCoords = (poi: Record<string, unknown>, latitude: number, longitude: number) => ({ ...poi, latitude, longitude });
const nevsky = { name: "涅瓦大街", kind: "attraction", poiId: 80652, poiName: "涅瓦大街", city: "圣彼得堡", latitude: 59.9343, longitude: 30.3351 };
const boundProduct = {
  ...russiaProduct,
  itinerary: [{ day: 4, title: "圣彼得堡-涅瓦大街-喀山大教堂-住圣彼得堡", spots: [nevsky, { name: "喀山大教堂", kind: "attraction", poiId: null, poiName: null }] }],
};

test("距离硬门：当天已绑定景点附近的同国候选通过，数百公里外的同名候选被拒", () => {
  const [moscow, petersburg] = candidates([withCoords(kazanMoscow, 55.7539, 37.6208), withCoords(kazanPetersburg, 59.9343, 30.3244)]);
  const all = [moscow!, petersburg!];
  const ctx = russiaContext(4, "喀山大教堂");
  assert.equal(isPlanningPoiCandidateInContext(petersburg!, ctx, boundProduct, "喀山大教堂", all), true);
  assert.equal(isPlanningPoiCandidateInContext(moscow!, ctx, boundProduct, "喀山大教堂", all), false);
});

test("距离硬门：当天没有已绑定景点或候选缺坐标时不据此排除，留给 AI 裁决", () => {
  const [moscow] = candidates([withCoords(kazanMoscow, 55.7539, 37.6208)]);
  const [noCoords] = candidates([kazanPetersburg]);
  assert.equal(isPlanningPoiCandidateInContext(moscow!, russiaContext(4, "喀山大教堂"), russiaProduct, "喀山大教堂", [moscow!]), true);
  assert.equal(isPlanningPoiCandidateInContext(noCoords!, russiaContext(4, "喀山大教堂"), boundProduct, "喀山大教堂", [noCoords!]), true);
});

test("距离硬门：解析候选保留平台坐标", () => {
  const [petersburg] = candidates([{ ...withCoords(kazanPetersburg, 59.9343, 30.3244) }]);
  assert.equal(petersburg!.latitude, 59.9343);
  assert.equal(petersburg!.longitude, 30.3244);
});

const saved = (extra: Record<string, unknown>) => ({ name: "彼得霍夫宫", kind: "attraction", poiId: 80645, poiName: "彼得霍夫宫", city: "圣彼得堡", district: "圣彼得堡",
  latitude: 59.8863, longitude: 29.9086, ...extra });
const recheck = (spot: Record<string, unknown>, product: Record<string, unknown>, ctx: Record<string, unknown>, keyword: string) =>
  hasDefinitePoiLocationConflict({ ...spot, index: 0, selectable: true, textFields: [] } as never, ctx as never, product, keyword);

test("绑定时把国家一并存进景点，回读后复核不会把正确的境外绑定当成冲突", () => {
  const spot: Record<string, unknown> = { name: "彼得霍夫宫", kind: "attraction", poiId: null, poiName: null };
  applyPoiMatch(spot, { poiName: "彼得霍夫宫", poiId: 80645, city: "圣彼得堡", district: "圣彼得堡", country: "俄罗斯", latitude: 59.8863, longitude: 29.9086 } as never);
  assert.equal(spot.country, "俄罗斯");
  assert.equal(recheck(spot, russiaProduct, russiaContext(2, "彼得霍夫宫"), "彼得霍夫宫"), false);
});

test("复核：同国但离当天已绑定景点数百公里的境外绑定仍判冲突", () => {
  const moscow = saved({ name: "喀山大教堂", poiId: 144218110, poiName: "喀山大教堂", city: "莫斯科", district: "莫斯科", country: "俄罗斯", latitude: 55.7554, longitude: 37.6192 });
  assert.equal(recheck(moscow, boundProduct, russiaContext(4, "喀山大教堂"), "喀山大教堂"), true);
});

test("复核：外国景点绑定在俄罗斯产品里判冲突", () => {
  const minsk = saved({ name: "圣灵大教堂", poiId: 18695937, poiName: "圣灵大教堂", city: "明斯克", country: "白俄罗斯" });
  assert.equal(recheck(minsk, russiaProduct, russiaContext(4, "圣灵大教堂"), "圣灵大教堂"), true);
});

test("存储规范化保留 country，国内景点不带这个字段", () => {
  const out = normaliseItinerary([{ day: 1, title: "x", spots: [saved({ country: "俄罗斯" }), { name: "晋祠", kind: "attraction", poiId: 1, poiName: "晋祠", province: "山西", city: "太原" }] }] as never) as Array<{ spots: Array<Record<string, unknown>> }>;
  assert.equal(out[0]!.spots[0]!.country, "俄罗斯");
  assert.equal("country" in out[0]!.spots[1]!, false);
});

test("国内已绑定景点复核行为不变：同省同城不冲突", () => {
  const shanxi = { basicInfo: { destinationCity: "太原", province: "山西", meetingCity: "太原" }, itinerary: [{ day: 1, title: "太原-晋祠", spots: [] }] };
  const jinci = { name: "晋祠", kind: "attraction", poiId: 1, poiName: "晋祠", province: "山西", city: "太原", district: "晋源区" };
  assert.equal(recheck(jinci, shanxi, { destinationCity: "太原", province: "山西", itineraryDay: 1, spotName: "晋祠" }, "晋祠"), false);
});

test("旧数据补齐：已有坐标但缺国家的境外绑定，复核前回查补上国家；国内景点不受影响", async () => {
  const peterhofOld = { name: "彼得霍夫宫", kind: "attraction", poiId: 80645, poiName: "彼得霍夫宫", city: "圣彼得堡", latitude: 59.8863, longitude: 29.9086 };
  const jinci = { name: "晋祠", kind: "attraction", poiId: 1, poiName: "晋祠", province: "山西", city: "太原", latitude: 37.7, longitude: 112.4 };
  const calls: number[] = [];
  const runtime = { getPoiCoordinates: async (_name: string, poiId: number) => {
    calls.push(poiId);
    return poiId === 80645 ? { latitude: 59.8863, longitude: 29.9086, country: "俄罗斯" } : { latitude: 37.7, longitude: 112.4, country: "中国" };
  } };
  const changed = await backfillItineraryPoiCoordinates(runtime as never, "ru", [{ day: 2, spots: [peterhofOld, jinci] }]);
  assert.equal(changed, true);
  assert.equal((peterhofOld as Record<string, unknown>).country, "俄罗斯");
  assert.equal("country" in jinci, false);
});

test("旧数据补齐：回查不到同一 POI 或没有国家时保持原样", async () => {
  const spot = { name: "彼得霍夫宫", kind: "attraction", poiId: 80645, poiName: "彼得霍夫宫", city: "圣彼得堡", latitude: 59.8, longitude: 29.9 };
  const runtime = { getPoiCoordinates: async () => undefined };
  assert.equal(await backfillItineraryPoiCoordinates(runtime as never, "ru", [{ day: 2, spots: [spot] }]), false);
  assert.equal("country" in spot, false);
});

test("AI 裁决的上下文带上景点描述与当天描述，模糊的原名靠它判断", async () => {
  const described = { ...russiaProduct, itinerary: [{ day: 1, title: "圣彼得堡-圣彼得堡广场", description: "下午在市中心广场漫步，欣赏冬宫外立面",
    spots: [{ name: "圣彼得堡广场", kind: "attraction", poiId: null, poiName: null, description: "先在圣彼得堡广场漫步，欣赏冬宫与圣以大教堂外立面建筑群" }] }] };
  const detail = buildPoiSuggestDetailResult({ httpStatus: 200, businessStatus: "Success", best: null, payload: {}, poiList: [isaac] });
  let seen: Record<string, unknown> | undefined;
  await resolvePlanningPoiAutoSelection({ localProductId: "ru", keyword: "圣彼得堡广场", product: described as never,
    context: { ...russiaCtx, itineraryDay: 1, spotName: "圣彼得堡广场" } as never, detail,
    checkAvailability: async () => ({ status: "available" as const }),
    disambiguate: async ({ context }) => { seen = context; return { pickedText: null, confidence: 0 }; } });
  assert.match(String(seen?.spotDescription), /冬宫与圣以大教堂外立面建筑群/u);
  assert.match(String(seen?.dayDescription), /市中心广场漫步/u);
});
