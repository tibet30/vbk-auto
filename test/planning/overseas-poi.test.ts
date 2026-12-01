// 境外产品 POI 匹配回归：候选取中文名、按国家限定地域，不能套用国内省/市两级判定。
import assert from "node:assert/strict";
import test from "node:test";
import { poiDisplayName } from "../../src/shared/poi-display-name.js";
import { isNearMissPoiName } from "../../src/shared/poi-name-near-miss.js";
import { countryShortName } from "../../src/shared/location-short-name.js";
import { buildPoiSuggestDetailResult } from "../../src/main/infrastructure/poi-suggest-detail.js";
import { parsePoiSuggestPayload } from "../../src/main/infrastructure/poi-suggest/parse.js";
import { isPlanningPoiCandidateInContext } from "../../src/main/planning/poi-auto-selection.js";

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

test("国家短名去掉联邦、共和国等后缀，中国国内名称不受影响", () => {
  assert.equal(countryShortName("俄罗斯联邦"), "俄罗斯");
  assert.equal(countryShortName("俄罗斯"), "俄罗斯");
  assert.equal(countryShortName("大韩民国"), "韩国");
  assert.equal(countryShortName("山西"), "山西");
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

test("地域范围：同国同名景点按当天行程里写明的城市取舍", () => {
  const [moscow, petersburg] = candidates([kazanMoscow, kazanPetersburg]);
  const all = [moscow!, petersburg!];
  assert.equal(isPlanningPoiCandidateInContext(moscow!, russiaContext(4, "喀山大教堂"), russiaProduct, "喀山大教堂", all), false);
  assert.equal(isPlanningPoiCandidateInContext(petersburg!, russiaContext(4, "喀山主教座堂"), russiaProduct, "喀山大教堂", all), true);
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
const parseBest = (keyword: string, list: unknown[], ctx: { destinationCity: string; province: string }) =>
  parsePoiSuggestPayload(keyword, { ResponseStatus: { Ack: "Success" }, poiList: list }, 200, ctx).best;

test("译名近似：整名只差一个字、前两字与尾部类型词相同才算同名", () => {
  assert.equal(isNearMissPoiName("圣以大教堂", "圣以撒大教堂"), true);
  assert.equal(isNearMissPoiName("圣以撒大教堂", "圣以大教堂"), true);
  assert.equal(isNearMissPoiName("伊萨克大教堂", "伊撒克大教堂"), true);
  assert.equal(isNearMissPoiName("圣以撒大教堂", "圣以撒大教堂"), false);
  assert.equal(isNearMissPoiName("圣母大教堂", "圣母教堂"), false);
  assert.equal(isNearMissPoiName("一号门", "二号门"), false);
  assert.equal(isNearMissPoiName("喀山大教堂", "喀山主教座堂"), false);
  assert.equal(isNearMissPoiName("救世主大教堂", "圣以撒大教堂"), false);
  assert.equal(isNearMissPoiName("故宫", "故宫博"), false);
});

test("best 解析：境外译名差一个字也能命中唯一候选", () => {
  assert.equal(parseBest("圣以大教堂", [bloodChurch, isaac, kazanMoscow], russiaCtx)?.poiId, 85180);
});

test("best 解析：近似候选不唯一时不猜", () => {
  const twin = { ...isaac, poiId: 99999, poiName: "圣以萨大教堂" };
  assert.equal(parseBest("圣以大教堂", [isaac, twin], russiaCtx), null);
});

test("国内不受影响：国内候选即使名字只差一个字也不近似匹配", () => {
  const domestic = { poiId: 1, poiName: "圣以撒大教堂", localName: "圣以撒大教堂",
    district: { districtName: "太原", districtType: "City", parents: [{ districtName: "山西", districtType: "Province" }, { districtName: "中国", districtType: "Country" }] } };
  assert.equal(parseBest("圣以大教堂", [domestic], { destinationCity: "太原", province: "山西" }), null);
});
