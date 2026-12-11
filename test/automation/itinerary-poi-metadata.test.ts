import assert from "node:assert/strict";
import test from "node:test";
import { enrichItineraryPoiMetadata } from "../../src/main/automation/ctrip/itinerary-api/poi-metadata.js";

test("行程 POI 元数据接受平台以字符串返回的枚举 key", async () => {
  const page = {
    async evaluate<T>() {
      return {
        status: 200,
        payload: {
          poiList: [{ poiId: 149958711, poiType: { key: "3", name: "景点" }, ticketType: { key: "2", name: "免费" } }],
        },
        durationMs: 1,
        ctx: {},
      } as T;
    },
  };
  const [day] = await enrichItineraryPoiMetadata(page, [{ day: 1, spots: [{ poiId: 149958711, poiName: "鼓楼" }] }]);
  assert.deepEqual(day.spots?.[0]?.poiType, { key: 3, name: "景点" });
  assert.deepEqual(day.spots?.[0]?.ticketType, { key: 2, name: "免费" });
});

function pageReturning(poi: Record<string, unknown>) {
  return {
    async evaluate<T>() {
      return { status: 200, payload: { poiList: [poi] }, durationMs: 1, ctx: {} } as T;
    },
  };
}

test("行程 POI 元数据把漂移的规划期名回填为 suggestPoi 权威名", async () => {
  const page = pageReturning({ poiId: 137774998, poiName: "Henningsvær Football Stadium", poiType: { key: 3, name: "景点" } });
  const [day] = await enrichItineraryPoiMetadata(page, [{ day: 8, spots: [{ poiId: 137774998, poiName: "Henningsvær Football Stadion" }] }]);
  assert.equal(day.spots?.[0]?.poiName, "Henningsvær Football Stadium");
});

test("行程 POI 元数据剥离 suggestPoi 权威名里的 BOM/零宽字符", async () => {
  const bom = String.fromCodePoint(0xfeff);
  const page = pageReturning({ poiId: 24651446, poiName: `${bom}哈帕音乐厅和会议中心`, poiType: { key: 3, name: "景点" } });
  const [day] = await enrichItineraryPoiMetadata(page, [{ day: 1, spots: [{ poiId: 24651446, poiName: "哈帕音乐厅和会议中心" }] }]);
  assert.equal(day.spots?.[0]?.poiName, "哈帕音乐厅和会议中心");
});

test("行程 POI 元数据在权威名为空时保留原名", async () => {
  const page = pageReturning({ poiId: 149958711, poiName: "", poiType: { key: 3, name: "景点" } });
  const [day] = await enrichItineraryPoiMetadata(page, [{ day: 1, spots: [{ poiId: 149958711, poiName: "鼓楼" }] }]);
  assert.equal(day.spots?.[0]?.poiName, "鼓楼");
});
