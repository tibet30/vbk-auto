// 验证逐日活动归位与未命中指定景点的阻断条件。
import assert from "node:assert/strict";
import test from "node:test";
import { expandVerifiedItinerary } from "../../src/main/planning/planning-v2-pois.js";
import { blockingUserPoiFailure, parsePlanningUserIntent } from "../../src/main/planning/user-intent.js";

test("未命中 POI 的非景点用户体验保留在原日期并落为 other", () => {
  const intent = parsePlanningUserIntent("第一天体验非遗手作", {
    preferences: [],
    activities: [{ id: "x", day: 1, title: "非遗手作体验", kind: "activity", time: "下午", detail: "体验手作", durationMinutes: 90 }],
  });
  const pool = [{
    requestedName: "非遗手作体验",
    status: "rejected" as const,
    source: "user" as const,
    userActivityId: "user-1",
    preferredDay: 1,
    reason: "未命中可确认的真实 POI",
  }];
  assert.equal(blockingUserPoiFailure(pool, intent), undefined);
  const expanded = expandVerifiedItinerary({
    days: 1,
    userIntent: intent,
    pool,
    drafts: [{ day: 1, title: "非遗体验", description: "按用户安排体验手作", poiIds: [], meals: "三餐自理" }],
  });
  assert.equal(expanded.ok, true);
  if (!expanded.ok) return;
  assert.deepEqual(expanded.itinerary[0].spots, []);
  assert.deepEqual(expanded.itinerary[0].activities, [{
    time: "下午",
    title: "非遗手作体验",
    detail: "体验手作",
    type: "other",
    durationMinutes: 90,
    source: "user",
  }]);
});

test("已匹配的用户同义 POI 不再重复写入 other", () => {
  const intent = {
    rawIdea: "第一天游览翠湖公园",
    preferences: [],
    activities: [{
      id: "user-1", day: 1, title: "游览翠湖公园", kind: "activity" as const,
      time: "全天", detail: "游览翠湖公园", durationMinutes: 120,
    }],
  };
  const expanded = expandVerifiedItinerary({
    days: 1,
    userIntent: intent,
    pool: [{
      requestedName: "翠湖公园", status: "resolved", source: "ai",
      poiId: 78617, poiName: "翠湖公园", city: "昆明",
    }],
    drafts: [
      { day: 1, title: "翠湖公园", description: "翠湖公园游览", poiIds: [78617], meals: "三餐自理" },
    ],
  });
  assert.equal(expanded.ok, true);
  if (!expanded.ok) return;
  assert.equal(expanded.itinerary[0].activities, undefined);
});

test("用户指定日期的已验证 POI 不可挪日或省略", () => {
  const intent = parsePlanningUserIntent("第二天布达拉宫", {
    preferences: [],
    activities: [{ id: "x", day: 2, title: "布达拉宫", kind: "poi", time: null, detail: null, durationMinutes: null }],
  });
  const pool = [{
    requestedName: "布达拉宫", status: "resolved" as const, source: "user" as const,
    userActivityId: "user-1", preferredDay: 2, poiId: 100, poiName: "布达拉宫", city: "拉萨",
  }];
  const moved = expandVerifiedItinerary({
    days: 2, userIntent: intent, pool,
    drafts: [
      { day: 1, title: "错误日期", description: "错误安排", poiIds: [100], meals: "三餐自理" },
      { day: 2, title: "自由活动", description: "休息", poiIds: [], meals: "三餐自理" },
    ],
  });
  assert.equal(moved.ok, false);
  if (!moved.ok) assert.match(moved.reason, /必须保留在第 2 天/);
});

test("用户 POI 地域不匹配不能伪装成 other", () => {
  assert.match(blockingUserPoiFailure([{
    requestedName: "外地景点", status: "rejected", source: "user",
    reason: "POI 地域不匹配（四川/成都）",
  }]) ?? "", /不能作为本次行程活动/);
});

test("用户指定到某一天的 POI 未命中时不能静默降级为 other", () => {
  assert.match(blockingUserPoiFailure([{
    requestedName: "天安门", status: "rejected", source: "user",
    preferredDay: 1, reason: "未命中可确认的真实 POI",
  }]) ?? "", /不能作为本次行程活动/);
});

test("未排期或未关联的 POI、未知类型和明确 POI 的失败候选仍 fail-closed", () => {
  const candidate = {
    requestedName: "待核验地点", status: "rejected" as const, source: "user" as const,
    preferredDay: 1, reason: "未命中可确认的真实 POI",
  };
  const missingActivity = parsePlanningUserIntent("第一天自由活动", {
    preferences: [], activities: [{ day: 1, title: "自由活动", kind: "free" }],
  });
  assert.match(blockingUserPoiFailure([{ ...candidate, userActivityId: "missing" }], missingActivity) ?? "", /不能作为本次行程活动/);
  const { preferredDay: _preferredDay, ...notScheduledCandidate } = candidate;
  assert.match(blockingUserPoiFailure([notScheduledCandidate]) ?? "", /不能作为本次行程活动/);

  const unknownKind = {
    ...missingActivity,
    activities: [{ ...missingActivity.activities[0]!, id: "unknown" }],
  };
  assert.ok(Reflect.set(unknownKind.activities[0], "kind", "unknown"));
  assert.match(blockingUserPoiFailure([{ ...candidate, userActivityId: "unknown" }], unknownKind) ?? "", /不能作为本次行程活动/);

  const poiIntent = parsePlanningUserIntent("第一天待核验地点", {
    preferences: [], activities: [{ day: 1, title: "待核验地点", kind: "poi" }],
  });
  assert.match(blockingUserPoiFailure([{ ...notScheduledCandidate, userActivityId: "user-1" }], poiIntent) ?? "", /不能作为本次行程活动/);
});
