// 回归：境外产品里 AI 结构标为 place 的城市节点不得投影成景点，已绑定的境外 POI 不得被境内省份门判成地域不符（f4946b8b 贝加尔湖卡在 poiResolution）。
import assert from "node:assert/strict";
import test from "node:test";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import { projectCompleteItinerary } from "../../src/main/planning/complete-itinerary-projection.js";
import { routeFingerprint } from "../../src/main/planning/daily-route-structure.js";
import { mergedDailyRouteSources } from "../../src/main/agent/daily-route-source.js";
import { constraintUserIdea } from "../../src/shared/product-idea-optimization.js";
import { routeLocationBlockers } from "../../src/shared/route-location-evidence.js";
import { exactRouteAdministrativeDistrict } from "../../src/main/planning/numbered-route-administrative.js";

const BAIKAL_ROUTE = `D1：伊尔库茨接机
D2：伊尔库茨克-上岛
D3：奥尔洪岛北线-入住胡日尔
D4:奥尔洪岛南线-下岛-入住伊尔库茨克市区
D5：伊尔库茨-送机`;

function baikal() {
  const detail = buildProductSnapshot({ destination: "贝加尔湖", days: 5, productForm: "privateTour" });
  Object.assign(detail.product.basicInfo!, {
    days: 5, nights: 4, meetingCity: "贝加尔湖", destinationCity: "贝加尔湖", destination: "贝加尔湖",
    province: "俄罗斯", userIdea: BAIKAL_ROUTE,
  });
  Object.assign(detail.product.operations!, { pickupCity: "贝加尔湖", transport: "charter" });
  detail.product.itinerary = [];
  const fingerprint = routeFingerprint(mergedDailyRouteSources(constraintUserIdea(detail.product.basicInfo as Record<string, unknown>)));
  detail.product.diagnostics = {
    dailyRouteStructure: {
      version: 2,
      fingerprint,
      days: [
        { day: 1, nodes: [{ name: "伊尔库茨", kind: "place" }] },
        { day: 2, nodes: [{ name: "伊尔库茨克", kind: "place" }, { name: "上岛", kind: "place" }] },
        { day: 3, nodes: [{ name: "奥尔洪岛北线", kind: "attraction" }], overnight: { name: "胡日尔" } },
        { day: 4, nodes: [{ name: "奥尔洪岛南线", kind: "attraction" }, { name: "下岛", kind: "place" }], overnight: { name: "伊尔库茨克市区" } },
        { day: 5, nodes: [{ name: "伊尔库茨", kind: "place" }] },
      ],
    },
  } as never;
  return detail;
}

test("结构标为 place 的城市节点不投影成景点，真景点保留", () => {
  const output = projectCompleteItinerary(baikal());
  assert.ok(output, "完整逐日路线应能本地投影");
  const itinerary = output.modules[0]!.value as Array<{ day: number; spots: Array<{ name: string }> }>;
  assert.deepEqual(itinerary.map((day) => day.spots.map((spot) => spot.name)), [
    [], [], ["奥尔洪岛北线"], ["奥尔洪岛南线"], [],
  ]);
});

const olkhon = { name: "奥尔洪岛南线", poiName: "奥尔洪岛", poiId: 22864579, kind: "attraction", province: "伊尔库茨克州", city: "奥尔洪", district: "奥尔洪", country: "俄罗斯" };

test("境外 POI 的国家等于产品目的地国家时不算跨省", () => {
  const product = { basicInfo: { province: "俄罗斯" }, itinerary: [{ day: 4, title: "奥尔洪岛南线", spots: [olkhon] }] };
  assert.deepEqual(routeLocationBlockers(product), []);
});

test("国家与产品目的地不一致的境外 POI 仍被拦住", () => {
  const product = { basicInfo: { province: "俄罗斯" }, itinerary: [{ day: 4, title: "奥尔洪岛南线", spots: [{ ...olkhon, country: "蒙古" }] }] };
  assert.equal(routeLocationBlockers(product).length, 1);
});

const guadeloupe = { districtId: 31790, districtName: "上岛", districtType: "City", parents: [
  { districtName: "巴斯特尔岛", districtType: "Province" }, { districtName: "瓜德罗普岛", districtType: "Country" }] };
const japan = { districtId: 60660, districtName: "上岛町", districtType: "City", parents: [
  { districtName: "爱媛县", districtType: "Province" }, { districtName: "日本", districtType: "Country" }] };
const irkutsk = { districtId: 47699, districtName: "伊尔库茨克", districtType: "City", parents: [
  { districtName: "伊尔库茨克州", districtType: "Province" }, { districtName: "俄罗斯", districtType: "Country" }] };

test("境外产品的路线行政节点必须落在产品国家内，全球同名地不能背书", () => {
  assert.equal(exactRouteAdministrativeDistrict({ districts: [guadeloupe, japan] }, "上岛", undefined, { country: "俄罗斯" }), undefined);
  assert.equal(exactRouteAdministrativeDistrict({ districts: [irkutsk] }, "伊尔库茨克", undefined, { country: "俄罗斯" })?.districtId, 47699);
  assert.equal(exactRouteAdministrativeDistrict({ districts: [irkutsk] }, "伊尔库茨克", undefined, { country: "白俄罗斯" }), undefined);
});

test("未限定国家（境内与港澳台产品）时匹配范围保持不变", () => {
  assert.equal(exactRouteAdministrativeDistrict({ districts: [guadeloupe] }, "上岛")?.districtId, 31790);
});
