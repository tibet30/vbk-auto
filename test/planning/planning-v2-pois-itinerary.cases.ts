// 验证已核验景点池对逐日编排与餐食安排的约束。
import assert from "node:assert/strict";
import test from "node:test";
import { expandVerifiedItinerary } from "../../src/main/planning/planning-v2-pois.js";

test("itinerary only accepts pool POIs, repairs safe duplicates, and rejects A-B-A", () => {
  const pool = [
    { requestedName: "A1", status: "resolved" as const, poiId: 1, poiName: "A1", city: "拉萨" },
    { requestedName: "B1", status: "resolved" as const, poiId: 2, poiName: "B1", city: "日喀则" },
    { requestedName: "A2", status: "resolved" as const, poiId: 3, poiName: "A2", city: "拉萨" },
  ];
  const base = (poiIds: number[][]) => poiIds.map((ids, index) => ({
    day: index + 1,
    title: `第${index + 1}天`,
    description: "合理游览",
    poiIds: ids,
    meals: "早餐自理；午餐自理；晚餐自理",
  }));
  assert.equal(expandVerifiedItinerary({ drafts: base([[1], [2]]), pool, days: 2 }).ok, true);
  const duplicate = expandVerifiedItinerary({ drafts: base([[1], [1]]), pool, days: 2 });
  assert.equal(duplicate.ok, true);
  if (duplicate.ok) {
    const ids = duplicate.itinerary.flatMap((day) => (day.spots as Array<{ poiId: number }>).map((spot) => spot.poiId));
    assert.equal(new Set(ids).size, 2);
    assert.equal(ids[0], 1);
    assert.notEqual(ids[1], 1);
  }
  const outside = expandVerifiedItinerary({ drafts: base([[99], [2]]), pool, days: 2 });
  assert.equal(outside.ok, false);
  if (!outside.ok) assert.match(outside.reason, /候选池外/);
  const backtrack = expandVerifiedItinerary({ drafts: base([[1], [2], [3]]), pool, days: 3 });
  assert.equal(backtrack.ok, false);
  if (!backtrack.ok) assert.match(backtrack.reason, /折返/);
});

test("展开后的每日文案强制首尾餐食边界，并把景点拆为上午和下午", () => {
  const pool = [
    { requestedName: "甲", status: "resolved" as const, poiId: 1, poiName: "甲景点", city: "杭州" },
    { requestedName: "乙", status: "resolved" as const, poiId: 2, poiName: "乙景点", city: "杭州" },
    { requestedName: "丙", status: "resolved" as const, poiId: 3, poiName: "丙景点", city: "杭州" },
  ];
  const expanded = expandVerifiedItinerary({
    days: 2,
    pool,
    drafts: [
      { day: 1, title: "首日", description: "模型旧描述", poiIds: [1, 2], meals: "三餐自理" },
      { day: 2, title: "尾日", description: "模型旧描述", poiIds: [3], meals: "三餐自理" },
    ],
  });
  assert.equal(expanded.ok, true);
  if (!expanded.ok) return;
  const [first, last] = expanded.itinerary as Array<{ description: string; meals: string; mealDescriptions: string[]; spots: Array<{ timeOfDay: string; relation: string }> }>;
  assert.equal(first.meals, "午餐自理；晚餐自理");
  assert.deepEqual(first.mealDescriptions, ["", "午餐自理", "晚餐自理"]);
  assert.match(first.description, /^上午游览甲景点；午餐自理；下午游览乙景点；晚餐自理；入住当地住宿/);
  assert.deepEqual(first.spots.map((spot) => spot.timeOfDay), ["morning", "afternoon"]);
  assert.deepEqual(first.spots.map((spot) => spot.relation), ["and", "and"]);
  assert.equal(last.meals, "是否含餐，以酒店房型为准；午餐自理");
  assert.deepEqual(last.mealDescriptions, ["是否含餐，以酒店房型为准。", "午餐自理", ""]);
  assert.doesNotMatch(last.description, /晚餐/);
});

test("多日规划的空白日只用未占用的已核验 POI 确定性补位", () => {
  const pool = Array.from({ length: 7 }, (_, index) => ({
    requestedName: `西安景点${index + 1}`,
    status: "resolved" as const,
    source: "ai" as const,
    poiId: index + 1,
    poiName: `西安景点${index + 1}`,
    city: "西安",
  }));
  const drafts = Array.from({ length: 7 }, (_, index) => ({
    day: index + 1,
    title: index === 5 ? "" : `第${index + 1}天`,
    description: index === 5 ? "" : "合理游览",
    poiIds: index === 5 ? [] : [index + 1],
    meals: "三餐自理",
  }));

  const expanded = expandVerifiedItinerary({ drafts, pool, days: 7 });

  assert.equal(expanded.ok, true);
  if (!expanded.ok) return;
  const sixth = expanded.itinerary[5] as { title: string; description: string; spots: Array<{ poiId: number }> };
  assert.equal(sixth.spots[0].poiId, 6);
  assert.match(sixth.title, /西安景点6/);
  assert.match(sixth.description, /西安景点6/);
  assert.equal(new Set(expanded.itinerary.flatMap((day) =>
    (day.spots as Array<{ poiId: number }>).map((spot) => spot.poiId))).size, 7);
});

test("逐日用户 POI 已匹配时，编排不能擅自增加或遗漏当天景点", () => {
  const pool = [
    { requestedName: "故宫", status: "resolved" as const, source: "user" as const, preferredDay: 1, poiId: 75595, poiName: "故宫博物院", city: "北京" },
    { requestedName: "景山", status: "resolved" as const, source: "ai" as const, poiId: 76610, poiName: "景山公园", city: "北京" },
  ];
  const expanded = expandVerifiedItinerary({
    days: 1,
    pool,
    userIntent: { rawIdea: "第一天故宫", preferences: [], activities: [] },
    drafts: [{ day: 1, title: "北京中轴", description: "游览故宫与景山", poiIds: [75595, 76610], meals: "午餐自理" }],
  });
  assert.equal(expanded.ok, false);
  if (!expanded.ok) assert.match(expanded.reason, /用户未指定/);
});
