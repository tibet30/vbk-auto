import assert from "node:assert/strict";
import test from "node:test";
import { checkPois } from "../../src/main/automation/ctrip/itinerary-api/readback/checks.js";

function attractionInfo(poiId: number, poiName: string) {
  return { activeType: { key: 3, name: "景点" }, description: "", tourDailyPois: [{ poi: { poiId, poiName } }] };
}

test("回读 poiName 比较忽略 BOM/零宽字符差异", () => {
  const bom = String.fromCodePoint(0xfeff);
  const expected = [{ poiId: 24651446, poiName: "哈帕音乐厅和会议中心", suffixKey: 0 }];
  const actual = [attractionInfo(24651446, `${bom}哈帕音乐厅和会议中心`)];
  assert.equal(checkPois("第 1 天", expected, actual), 1);
});

test("回读 poiName 真实不一致仍然报错", () => {
  const expected = [{ poiId: 137774998, poiName: "Henningsvær Football Stadion", suffixKey: 0 }];
  const actual = [attractionInfo(137774998, "Henningsvær Football Stadium")];
  assert.throws(() => checkPois("第 8 天", expected, actual), /第 8 天 第 1 个景点 poiName 不一致/);
});
