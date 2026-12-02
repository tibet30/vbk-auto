import test from "node:test";
import assert from "node:assert/strict";
import { patchValueSchemas } from "../../src/main/minimax/minimax-constants/writable-paths.ts";

const meetingCity = patchValueSchemas["/basicInfo/meetingCity"]!;
const pickupCity = patchValueSchemas["/operations/pickupCity"]!;

test("城市字段接受具体城市名", () => {
  assert.equal(meetingCity.safeParse("圣彼得堡").success, true);
  assert.equal(meetingCity.safeParse("成都").success, true);
  assert.equal(pickupCity.safeParse("圣彼得堡").success, true);
});

test("城市字段拒绝国家名（会让 VBK 城市查询命中美国同名小镇）", () => {
  assert.equal(meetingCity.safeParse("俄罗斯").success, false);
  assert.equal(meetingCity.safeParse("日本").success, false);
  assert.equal(pickupCity.safeParse("美国").success, false);
});

test("城市字段保留省份写法的原有行为，不额外收紧", () => {
  assert.equal(meetingCity.safeParse("四川省").success, true);
});
