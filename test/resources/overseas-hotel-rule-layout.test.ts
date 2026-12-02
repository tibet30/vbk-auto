import assert from "node:assert/strict";
import test from "node:test";
import { assertHotelRulesLayout } from "../../src/main/automation/ctrip/hotel-rule-api.js";
import { normalisePlatformHotelProduct } from "../../src/shared/platform-hotel-rules.js";

const RULE_HOTEL = "使用携程平台酒店，自动匹配三钻、四钻、五钻酒店";
const spb = { cityId: 798, cityName: "圣彼得堡", countryName: "俄罗斯" };
const rules = { autoMatch: true, grades: [3, 4, 5] };

const product = (province: string) => normalisePlatformHotelProduct({
  sales: { productForm: "privateTour" },
  basicInfo: { meetingCity: "圣彼得堡", destinationCity: "圣彼得堡", province, days: 5, nights: 4 },
  operations: { hotelMatchingMode: "rules", hotelRules: rules },
  itinerary: [1, 2, 3, 4].map(day => ({ day, hotelCity: "圣彼得堡", hotel: RULE_HOTEL, spots: [] }))
    .concat([{ day: 5, hotelCity: "", hotel: "无当日住宿安排", spots: [] }]),
});

const payload = (city: object) => ({ draftProductSegments: { segments: [
  { segmentId: "full", segmentBase: { stayNights: 0, minStayNights: 0, maxStayNights: 0, destinationCity: city } },
  { segmentId: "stay", segmentBase: { stayNights: 4, minStayNights: 4, maxStayNights: 4, destinationCity: city } },
] } });

test("境外住宿段按产品国家回读，不要求国家为中国、也不要求省份", () => {
  const lodging = assertHotelRulesLayout(payload(spb), product("俄罗斯联邦"));
  assert.equal(lodging.length, 1);
});

test("境外住宿段国家与产品不一致时仍报回读不一致", () => {
  const florida = { cityId: 3140, cityName: "圣彼得堡", countryName: "美国", provinceName: "佛罗里达州" };
  assert.throws(() => assertHotelRulesLayout(payload(florida), product("俄罗斯联邦")), /住宿城市或晚数回读不一致/);
});

test("境内产品仍要求国家为中国", () => {
  const chengdu = { cityId: 28, cityName: "成都", countryName: "日本", provinceName: "四川" };
  const domestic = normalisePlatformHotelProduct({
    sales: { productForm: "privateTour" },
    basicInfo: { meetingCity: "成都", destinationCity: "成都", province: "四川", days: 5, nights: 4 },
    operations: { hotelMatchingMode: "rules", hotelRules: rules },
    itinerary: [1, 2, 3, 4].map(day => ({ day, hotelCity: "成都", hotel: RULE_HOTEL, spots: [] }))
      .concat([{ day: 5, hotelCity: "", hotel: "无当日住宿安排", spots: [] }]),
  });
  assert.throws(() => assertHotelRulesLayout(payload(chengdu), domestic), /住宿城市或晚数回读不一致/);
});
