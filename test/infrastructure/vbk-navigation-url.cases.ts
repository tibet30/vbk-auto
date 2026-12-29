// 验证 VBK 导航地址规范化和目标地址比较。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  normalizeUrlForCompare,
  urlsMatch,
} from "../../src/main/infrastructure/vbk-navigation.js";

test("normalizeUrlForCompare 去掉非根路径的尾斜杠", () => {
  assert.equal(normalizeUrlForCompare("https://x.com/foo/"), "https://x.com/foo");
  assert.equal(normalizeUrlForCompare("https://x.com/foo///"), "https://x.com/foo");
  assert.equal(normalizeUrlForCompare("https://x.com/foo"), "https://x.com/foo");
});

test("normalizeUrlForCompare 保留根路径的斜杠", () => {
  assert.equal(normalizeUrlForCompare("https://x.com"), "https://x.com/");
  assert.equal(normalizeUrlForCompare("https://x.com/"), "https://x.com/");
});

test("normalizeUrlForCompare 忽略 hash 且 protocol/host 小写化", () => {
  assert.equal(
    normalizeUrlForCompare("HTTPS://X.COM/FOO?a=1#frag"),
    "https://x.com/FOO?a=1",
  );
});

test("normalizeUrlForCompare 解析失败 / 空串返回 null", () => {
  assert.equal(normalizeUrlForCompare("not-a-url"), null);
  assert.equal(normalizeUrlForCompare(""), null);
  assert.equal(normalizeUrlForCompare(undefined as unknown as string), null);
});

test("urlsMatch 容忍尾斜杠与 hash 差异", () => {
  assert.equal(urlsMatch("https://x.com/foo", "https://x.com/foo/"), true);
  assert.equal(urlsMatch("https://x.com/foo?a=1#x", "https://x.com/foo/?a=1"), true);
  assert.equal(urlsMatch("https://x.com/foo", "https://x.com/bar"), false);
  assert.equal(urlsMatch("https://x.com/foo", "not-a-url"), false);
});
