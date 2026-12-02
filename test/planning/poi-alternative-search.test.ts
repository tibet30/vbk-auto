// 境外景点按原名查不到时，让 AI 给出同一地点的其他名称并合并候选；国内产品一律不触发。
import assert from "node:assert/strict";
import test from "node:test";
import { buildPoiSuggestDetailResult } from "../../src/main/infrastructure/poi-suggest-detail.js";
import { isOverseasProduct, widenPoiSearch } from "../../src/main/planning/poi-alternative-search.js";
import { resolvePlanningPoiAutoSelection } from "../../src/main/planning/poi-auto-selection.js";

const ru = (id: number, name: string, city: string, lat = 59.93, lng = 30.31) => ({ poiId: id, poiName: name, localName: "x", latitude: lat, longitude: lng,
  district: { districtName: city, districtType: "City", parents: [{ districtName: "俄罗斯", districtType: "Country" }] } });
const cn = (id: number, name: string) => ({ poiId: id, poiName: name, localName: name,
  district: { districtName: "成都", districtType: "City", parents: [{ districtName: "四川", districtType: "Province" }, { districtName: "中国", districtType: "Country" }] } });
const detailOf = (list: unknown[]) => buildPoiSuggestDetailResult({ httpStatus: 200, businessStatus: "Success", best: null, payload: {}, poiList: list });

const russiaProduct = {
  basicInfo: { destination: "俄罗斯", destinationCity: "俄罗斯", meetingCity: "俄罗斯", province: "俄罗斯联邦" },
  itinerary: [{ day: 1, title: "圣彼得堡-冬宫博物馆", spots: [{ name: "冬宫博物馆", kind: "attraction", poiId: null, poiName: null }] }],
};
const sichuanProduct = { basicInfo: { destinationCity: "成都", meetingCity: "成都", province: "四川" }, itinerary: [] };

test("境外产品判定：省份不是国内省级行政区即为境外；空省份按国内处理", () => {
  assert.equal(isOverseasProduct(russiaProduct), true);
  assert.equal(isOverseasProduct(sichuanProduct), false);
  assert.equal(isOverseasProduct({ basicInfo: { province: "内蒙古自治区" } }), false);
  assert.equal(isOverseasProduct({ basicInfo: {} }), false);
});

test("国内产品不触发：不调用 AI，也不发新的搜索", async () => {
  let proposed = 0, searched = 0;
  const result = await widenPoiSearch({ keyword: "晋祠", product: sichuanProduct, context: {}, detail: detailOf([cn(1, "成都博物馆")]),
    propose: async () => { proposed += 1; return ["x"]; }, search: async () => { searched += 1; return detailOf([]); } });
  assert.equal(result, undefined);
  assert.deepEqual([proposed, searched], [0, 0]);
});

test("境外产品：AI 给出的名称逐个搜索，候选合并去重，best 置空交给 AI 裁决", async () => {
  const searched: string[] = [];
  const first = detailOf([cn(99, "成都博物馆")]);
  const result = await widenPoiSearch({ keyword: "冬宫博物馆", product: russiaProduct, context: { itineraryDay: 1 }, detail: first,
    propose: async (input) => { assert.deepEqual(input.tried, ["冬宫博物馆"]); return ["冬宫", "艾尔米塔什博物馆", "冬宫博物馆", "冬宫"]; },
    search: async (name) => { searched.push(name); return detailOf(name === "冬宫" ? [ru(80643, "冬宫", "圣彼得堡"), cn(99, "成都博物馆")] : []); } });
  assert.deepEqual(searched, ["冬宫", "艾尔米塔什博物馆"]);
  assert.deepEqual(result!.candidates.map((item) => item.poiId), [99, 80643]);
  assert.equal(result!.best, null);
});

test("AI 失败或搜索失败不阻断：返回已拿到的部分，全部失败则不拓宽", async () => {
  const first = detailOf([cn(99, "成都博物馆")]);
  assert.equal(await widenPoiSearch({ keyword: "冬宫博物馆", product: russiaProduct, context: {}, detail: first,
    propose: async () => { throw new Error("ai down"); }, search: async () => detailOf([]) }), undefined);
  const partial = await widenPoiSearch({ keyword: "冬宫博物馆", product: russiaProduct, context: {}, detail: first,
    propose: async () => ["甲", "冬宫"], search: async (name) => { if (name === "甲") throw new Error("timeout"); return detailOf([ru(80643, "冬宫", "圣彼得堡")]); } });
  assert.deepEqual(partial!.candidates.map((item) => item.poiId), [99, 80643]);
});

test("端到端：合并候选后由 AI 裁决绑定，置信度不足时不绑", async () => {
  const merged = (await widenPoiSearch({ keyword: "冬宫博物馆", product: russiaProduct, context: {}, detail: detailOf([cn(99, "成都博物馆")]),
    propose: async () => ["冬宫"], search: async () => detailOf([ru(80643, "冬宫", "圣彼得堡")]) }))!;
  const select = (confidence: number) => resolvePlanningPoiAutoSelection({ localProductId: "ru", keyword: "冬宫博物馆", product: russiaProduct as never,
    context: { destinationCity: "俄罗斯", province: "俄罗斯联邦", itineraryDay: 1, spotName: "冬宫博物馆" } as never, detail: merged,
    checkAvailability: async () => ({ status: "available" as const }),
    disambiguate: async ({ candidates }) => ({ pickedText: candidates.find((item) => item.id === "80643")?.text ?? null, confidence, reasoning: "冬宫即冬宫博物馆" }) });
  const bound = await select(0.92);
  assert.equal(bound.status, "available");
  assert.equal(bound.status === "available" && bound.match.poiId, 80643);
  assert.notEqual((await select(0.5)).status, "available");
});
