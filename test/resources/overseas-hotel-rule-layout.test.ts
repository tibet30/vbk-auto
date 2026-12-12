// 验证境外住宿城市的生产解析和酒店规则回读。
import assert from "node:assert/strict";
import test from "node:test";
import { resolveHotelRuleRouteCities } from "../../src/main/automation/ctrip/hotel-rule-cities.js";
import { assertHotelRulesLayout, ensurePlatformHotelRulesApi, verifyPlatformHotelDraftRulesReadback } from "../../src/main/automation/ctrip/hotel-rule-api.js";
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

test("境外住宿城市按产品国家集合解析，省份缺字段仍可核验", async () => {
  const tromso = { cityId: 50001, cityName: "特罗姆瑟", countryName: "挪威" };
  const input = {
    basicInfo: { meetingCity: "雷克雅未克", province: "冰岛、挪威", userIdea: "D1 特罗姆瑟-住宿特罗姆瑟" },
    itinerary: [{ day: 1, hotelCity: "特罗姆瑟", hotel: RULE_HOTEL }],
  };
  const client = { nativeOnly: true, async vbkSessionFetch(request: { endpoint: string }) {
    assert.ok(request.endpoint.endsWith("suggestDepartureCity"));
    return { status: 200, payload: { ResponseStatus: { Ack: "Success" }, cities: [tromso] } };
  } };
  assert.deepEqual((await resolveHotelRuleRouteCities(client, input)).get("特罗姆瑟"), tromso);
  await assert.rejects(resolveHotelRuleRouteCities(client, {
    ...input, basicInfo: { ...input.basicInfo, province: "冰岛、芬兰" },
  }), /无法唯一匹配/u);
});

test("跨国住宿段已有错误城市时用核验过的城市修正，然后回读自动匹配规则", async () => {
  const reykjavik = { cityId: 1001, cityName: "雷克雅未克", countryName: "冰岛" };
  const tromso = { cityId: 50001, cityName: "特罗姆瑟", countryName: "挪威" };
  const candidateQueries: string[] = [];
  const segments = structuredClone(payload(reykjavik).draftProductSegments.segments);
  const input = normalisePlatformHotelProduct({
    basicInfo: { meetingCity: reykjavik.cityName, province: "冰岛、挪威", days: 2, nights: 1 },
    itinerary: [{ day: 1, hotelCity: tromso.cityName, hotel: RULE_HOTEL }, { day: 2, hotel: "无" }],
  });
  const client = { nativeOnly: true, async vbkSessionFetch({ endpoint, body }: { endpoint: string; body: any }) {
    const response = { ResponseStatus: { Ack: "Success" } };
    if (endpoint.endsWith("suggestDepartureCity")) {
      candidateQueries.push(body.keyword);
      return { status: 200, payload: { ...response, cities: [tromso] } };
    }
    if (endpoint.endsWith("saveSegment")) {
      assert.equal(body.segment.segmentId, "stay");
      segments[1] = body.segment;
    } else {
      assert.ok(endpoint.endsWith("getSegments"));
    }
    return { status: 200, payload: { ...response, draftProductSegments: { segments } } };
  } };
  assert.equal((await ensurePlatformHotelRulesApi(client, input, "100", { draftOnly: true })).verified, true);
  assert.deepEqual(segments[1]?.segmentBase.destinationCity, tromso);
  assert.equal(segments[1]?.segmentBase.stayNights, 1);
  assert.deepEqual(candidateQueries, [tromso.cityName]);
  assert.equal((await verifyPlatformHotelDraftRulesReadback(client, input, "100")).verified, true);
});
