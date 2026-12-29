// 验证用户逐日原文的景点、活动和备选意图解析。
import assert from "node:assert/strict";
import test from "node:test";
import { hasCompleteDailyUserItinerary, parsePlanningUserIntent, userPoiCandidateSeeds } from "../../src/main/planning/user-intent.js";

test("用户逐日想法解析后生成带日期关联的 POI 候选", () => {
  const intent = parsePlanningUserIntent("第一天布达拉宫，第二天下午做藏香", {
    preferences: ["以藏文化体验为主"],
    activities: [
      { id: "ignored", day: 1, title: "布达拉宫", kind: "poi", time: "上午", detail: null, durationMinutes: null },
      { id: "ignored", day: 2, title: "藏香制作", kind: "activity", time: "下午", detail: "体验藏香制作", durationMinutes: 120 },
    ],
  });
  assert.deepEqual(intent.activities.map((activity) => [activity.id, activity.day, activity.kind]), [
    ["user-1", 1, "poi"],
    ["user-2", 2, "activity"],
  ]);
  assert.deepEqual(userPoiCandidateSeeds(intent), [{
    requestedName: "布达拉宫",
    status: "proposed",
    source: "user",
    userActivityId: "user-1",
    preferredDay: 1,
  }]);
});

test("明确游览景点即使被模型标为 activity 也会纠正为 POI", () => {
  const intent = parsePlanningUserIntent("第二天游览翠湖公园", {
    preferences: [],
    activities: [{ id: "ignored", day: 2, title: "游览翠湖公园", kind: "activity" }],
  });
  assert.deepEqual(intent.activities, [{ id: "user-1", day: 2, title: "翠湖公园", kind: "poi", alternatives: ["翠湖公园"] }]);
  assert.deepEqual(userPoiCandidateSeeds(intent), [{
    requestedName: "翠湖公园", status: "proposed", source: "user", userActivityId: "user-1", preferredDay: 2,
  }]);
});

test("POI 标题去掉游览动词，手作体验不伪装成 POI", () => {
  const intent = parsePlanningUserIntent("第二天游览翠湖公园，第一天下午手作", {
    preferences: [],
    activities: [
      { day: 2, title: "游览翠湖公园", kind: "poi" },
      { day: 1, title: "云上秘境亲子工坊验证点手作体验", kind: "poi" },
    ],
  });
  assert.deepEqual(intent.activities.map((activity) => [activity.title, activity.kind]), [
    ["翠湖公园", "poi"],
    ["云上秘境亲子工坊验证点手作体验", "activity"],
  ]);
});

test("场所加体验或自由活动时仍提取场所 POI，纯手作活动保持普通活动", () => {
  const intent = parsePlanningUserIntent("西安文化体验", {
    preferences: [],
    activities: [
      { day: 1, title: "回坊小吃一条街自由活动", kind: "free" },
      { day: 2, title: "易俗社【皮影制作+秦腔欣赏】", kind: "activity" },
      { day: 2, title: "西影博物馆【刻章+国画+书法体验】", kind: "activity" },
      { day: 3, title: "藏香制作", kind: "activity" },
    ],
  });
  assert.deepEqual(intent.activities.map((activity) => [activity.title, activity.kind]), [
    ["回坊小吃一条街", "poi"],
    ["易俗社", "poi"],
    ["西影博物馆", "poi"],
    ["藏香制作", "activity"],
  ]);
  assert.deepEqual(userPoiCandidateSeeds(intent).map((candidate) => candidate.requestedName), [
    "回坊小吃一条街", "易俗社", "西影博物馆",
  ]);
});

test("用户 POI 二选一拆成独立名称，并保留备选和讲解诉求", () => {
  const intent = parsePlanningUserIntent("D2 日喀则非物质遗产中心或者日喀则博物馆二选一【配讲解】", {
    preferences: [],
    activities: [{
      day: 2,
      title: "日喀则非物质遗产中心或者日喀则博物馆二选一【配讲解】",
      kind: "poi",
      alternatives: [],
      serviceNotes: [],
      time: "下午",
      detail: null,
      durationMinutes: null,
    }],
  });
  assert.deepEqual(intent.activities, [{
    id: "user-1",
    day: 2,
    title: "日喀则非物质遗产中心",
    kind: "poi",
    alternatives: ["日喀则非物质遗产中心", "日喀则博物馆"],
    serviceNotes: ["讲解"],
    time: "下午",
  }]);
  assert.deepEqual(userPoiCandidateSeeds(intent), [{
    requestedName: "日喀则非物质遗产中心",
    status: "proposed",
    source: "user",
    userActivityId: "user-1",
    alternativeNames: ["日喀则非物质遗产中心", "日喀则博物馆"],
    preferredDay: 2,
  }]);
});

test("用户逐日写明活动时跳过 AI 景点推荐，未覆盖日期时仍可推荐", () => {
  const complete = parsePlanningUserIntent("第一天布达拉宫，第二天大昭寺", {
    preferences: [],
    activities: [
      { day: 1, title: "布达拉宫", kind: "poi" },
      { day: 2, title: "大昭寺", kind: "poi" },
    ],
  });
  const incomplete = parsePlanningUserIntent("第一天布达拉宫", {
    preferences: [],
    activities: [{ day: 1, title: "布达拉宫", kind: "poi" }],
  });
  assert.equal(hasCompleteDailyUserItinerary(complete, 2), true);
  assert.equal(hasCompleteDailyUserItinerary(incomplete, 2), false);
  assert.equal(hasCompleteDailyUserItinerary({ rawIdea: "", preferences: [], activities: [] }, 2), false);
});
