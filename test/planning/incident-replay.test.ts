// 脱敏故障最小回放，所有平台查询仅使用本地响应。
import assert from "node:assert/strict";
import test from "node:test";
import { mergedDailyRouteSources } from "../../src/main/agent/daily-route-source.js";
import { vbkInputProbeRemote } from "../../src/main/agent/integration-setup/input-probe-remote.js";
import { resolveHotelRuleRouteCities } from "../../src/main/automation/ctrip/hotel-rule-cities.js";
import { checkServiceCards } from "../../src/main/automation/ctrip/itinerary-api/readback-service-cards.js";
import { checkPois } from "../../src/main/automation/ctrip/itinerary-api/readback/checks.js";
import { verifiedReadbackNames } from "../../src/main/automation/ctrip/itinerary-api/readback/verified-names.js";
import { routeFingerprint } from "../../src/main/planning/daily-route-structure.js";
import { restoreGeneratedAlternatives } from "../../src/main/planning/generated-alternatives.js";
import { probeProductInputs } from "../../src/main/planning/input-probe/probe.js";
import { explicitAlternativeGroupError } from "../../src/main/planning/itinerary-input-contract/alternative.js";
import { normalisePlatformHotelProduct } from "../../src/shared/platform-hotel-rules.js";

const cities = [
  ["哈尔滨", "黑龙江"],
  ["安图", "吉林"],
  ["石家庄", "河北"],
  ["张家口", "河北"],
  ["克什克腾旗", "内蒙古"],
].map(([cityName, provinceName], i) => ({ cityName, provinceName, countryName: "中国", cityId: i + 1 }));
const district = {
  districtId: 1,
  districtName: "崇礼区",
  districtType: "District",
  parents: [
    ["City", "张家口"],
    ["Province", "河北"],
    ["Country", "中国"],
  ].map(([districtType, districtName]) => ({ districtType, districtName })),
};
const reply = (data: object) => ({ status: 200, payload: { ResponseStatus: { Ack: "Success" }, ...data } });
function fixture(count = 1) {
  return {
    nativeOnly: true,
    vbkSessionFetch: async ({ endpoint, body }: { endpoint: string; body: { keyword: string } }) => {
      assert.match(endpoint, /suggestDepartureCity|suggestDistrict/);
      return reply({
        cities: cities.filter((c) => c.cityName === body.keyword),
        districts: body.keyword === "崇礼区" ? Array(count).fill(district) : [],
      });
    },
  };
}
const probe = (p: Record<string, unknown>, count = 1) => probeProductInputs(vbkInputProbeRemote(fixture(count), p), p);

test("区名仅有唯一父链时交运营确认，旗名补查仍要求平台同名同省", async () => {
  const p = { basicInfo: { meetingCity: "崇礼", destinationCity: "崇礼", province: "河北" } };
  assert.deepEqual((await probe(p)).findings[0]?.suggestions[0]?.patch, { kind: "anchorCity", city: "张家口" });
  const stay = {
    basicInfo: {
      meetingCity: "石家庄",
      destinationCity: "石家庄",
      province: "河北",
      days: 2,
      nights: 1,
      userIdea: "第一天石家庄-雪场 | 住崇礼\n第二天崇礼-返程",
    },
    itinerary: [{ day: 1, hotelCity: "崇礼", hotel: "平台酒店", spots: [] }],
  };
  assert.deepEqual((await probe(stay)).findings[0]?.suggestions[0]?.patch, { kind: "stayCity", day: 1, city: "张家口" });
  for (const count of [0, 2]) assert.deepEqual((await probe(p, count)).findings[0]?.suggestions, []);
  assert.deepEqual(
    (await probe({ basicInfo: { meetingCity: "克什克腾", destinationCity: "克什克腾", province: "内蒙古" } })).findings,
    []
  );
});

for (const route of ["住安图", "夜宿安图", "当晚在安图过夜", "安图"])
  test("跨省住宿规划与录入一致 " + route, async () => {
    const userIdea = "第一天哈尔滨-雪场 | " + route + "\n第二天安图-返程";
    const diagnostics = route.includes("过夜")
      ? {
          dailyRouteStructure: {
            version: 2,
            fingerprint: routeFingerprint(mergedDailyRouteSources(userIdea)),
            days: [
              {
                day: 1,
                nodes: [
                  { name: "哈尔滨", kind: "place" },
                  { name: "雪场", kind: "attraction" },
                ],
                overnight: { name: "安图" },
              },
              { day: 2, nodes: [{ name: "安图", kind: "place" }] },
            ],
          },
        }
      : {};
    const p = normalisePlatformHotelProduct({
      diagnostics,
      sales: { productForm: "privateTour" },
      basicInfo: { meetingCity: "哈尔滨", destinationCity: "哈尔滨", province: "黑龙江", days: 2, nights: 1, userIdea },
      itinerary: [
        { day: 1, hotelCity: "安图", hotel: "平台酒店", spots: [] },
        { day: 2, hotel: "无", spots: [] },
      ],
    });
    assert.deepEqual((await probe(p)).findings, []);
    assert.equal((await resolveHotelRuleRouteCities(fixture(), p)).get("安图")?.provinceName, "吉林");
  });

test("原文二选一仅补同一时段原顺序的关系", () => {
  const p = { product: { basicInfo: { userIdea: "第4天：狼牙山滑雪场或太行水镇", days: 4 } } } as never;
  const spots = ["狼牙山滑雪场", "太行水镇"].map((name) => ({
    name,
    kind: "attraction",
    relation: "and",
    timeOfDay: "morning",
  }));
  const run = (items: typeof spots) => restoreGeneratedAlternatives(p, [{ day: 4, spots: items }]);
  assert.match(explicitAlternativeGroupError(p, [{ day: 4, spots }])!, /relation/);
  assert.equal(explicitAlternativeGroupError(p, run(spots)), undefined);
  for (const items of [spots.slice(1), spots.slice().reverse(), [spots[0]!, { ...spots[1]!, timeOfDay: "afternoon" }]]) {
    assert.deepEqual(run(items), [{ day: 4, spots: items }]);
  }
});

test("同 ID 异名须平台单条候选证明双名，禁止改动原回读", async () => {
  const poi = { poiId: 1, poiName: "Kukly" };
  const expected = [{ poiId: 1, poiName: "Куклы", suffixKey: 0 }];
  const infos = [{ activeType: { key: 3 }, description: "", tourDailyPois: [{ poi }] }];
  const candidate = { ...poi, localName: "Куклы" };
  const run = async (poiList: object[]) =>
    checkPois(
      "第6天",
      expected,
      await verifiedReadbackNames(
        { nativeOnly: true, vbkSessionFetch: async () => reply({ poiList }) } as never,
        expected,
        infos
      )
    );
  await run([candidate]);
  assert.equal(poi.poiName, "Kukly");
  for (const rows of [[], [poi], [{ ...candidate, poiId: 2 }], [candidate, candidate]])
    await assert.rejects(run(rows), /poiName 不一致/);
});

test("交通卡片分别报告时间和说明异常", () => {
  const run = (key: string, description: string) =>
    checkServiceCards("第1天", { hotels: [], transport: { description: "接站" } } as never, [
      { activeType: { key: 8 }, takeoffTime: { key }, description },
    ]);
  run("D", "接站");
  assert.throws(() => run("A", "接站"), /时间不一致/);
  assert.throws(() => run("D", "其他"), /说明不一致/);
});
