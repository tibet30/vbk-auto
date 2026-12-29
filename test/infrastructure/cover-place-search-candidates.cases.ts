// 验证封面地点候选的搜索容错、归一化和去重。
import test from "node:test";
import assert from "node:assert/strict";
import { searchCoverPlaceCandidates } from "../../src/main/infrastructure/cover-place-search.js";
import { buildBrowser, buildFailingBrowser, candidate, detail } from "./cover-place-search-fixture.js";

test("searchCoverPlaceCandidates 单 variant 失败不影响其它候选返回", async () => {
  const fake = buildBrowser({
    "云冈": detail([
      candidate({ index: 0, poiName: "云冈石窟", poiId: 100, textFields: [{ path: "cityName", value: "大同" }, { path: "provinceName", value: "山西" }] }),
    ]),
    "云冈景区": detail([candidate({ index: 0, poiName: "云冈石窟景区", poiId: 200, textFields: [{ path: "cityName", value: "大同" }] })]),
    "云冈景点": detail([candidate({ index: 0, poiName: "云冈石窟景点", poiId: 300 })]),
    "云冈城市": null,
  });
  const result = await searchCoverPlaceCandidates(fake.browser, "云冈");
  // 3 个 variant 成功 → 恰好 3 个候选；1 个 variant 失败写到 errors。
  assert.deepEqual(
    result.candidates.map((item) => [item.label, item.kind, item.poiId]),
    [
      ["云冈石窟", "keyword", 100],
      ["云冈石窟景区", "scenic", 200],
      ["云冈石窟景点", "spot", 300],
    ],
  );
  assert.equal(result.candidates[0].detail, "大同 · 山西");
  assert.deepEqual(result.errors.map((entry) => entry.variant), ["云冈城市"]);
  assert.equal(result.keyword, "云冈");
  assert.deepEqual([...fake.calls].sort(), ["云冈", "云冈城市", "云冈景区", "云冈景点"].sort());
});

test("searchCoverPlaceCandidates 同名/同 id 候选去重，kind 优先级保留 keyword 胜出", async () => {
  const fake = buildBrowser({
    "太原": detail([candidate({ index: 0, poiName: "太原", poiId: 1 })]),
    "太原景区": detail([candidate({ index: 0, poiName: "太原", poiId: 1 })]),
    "太原景点": detail([candidate({ index: 0, poiName: "太原", poiId: 1 })]),
    "太原城市": detail([candidate({ index: 0, poiName: "太原", poiId: 1 })]),
  });
  const result = await searchCoverPlaceCandidates(fake.browser, "太原");
  assert.equal(result.candidates.length, 1, "4 个 variant 同名应合并为 1 条");
  assert.equal(result.candidates[0].kind, "keyword");
  assert.equal(result.candidates[0].poiId, 1);
});

test("searchCoverPlaceCandidates 全部 variant 失败时 errors 全列，candidates 为空", async () => {
  const fake = buildFailingBrowser((keyword) => new Error(`boom for ${keyword}`));
  const result = await searchCoverPlaceCandidates(fake.browser, "厦门");
  assert.equal(result.candidates.length, 0);
  assert.equal(result.errors.length, 4, "keyword + 3 variants 共 4 条 error");
  for (const entry of result.errors) {
    assert.match(entry.message, /boom/);
  }
  assert.deepEqual(result.errors.map((entry) => entry.variant), ["厦门", "厦门景区", "厦门景点", "厦门城市"]);
  assert.equal(result.keyword, "厦门");
  assert.equal(fake.calls.length, 4);
});

test("searchCoverPlaceCandidates 空 keyword 直接返回空结果，不调用 browser", async () => {
  const fake = buildBrowser({});
  const result = await searchCoverPlaceCandidates(fake.browser, "   ");
  assert.equal(result.keyword, "");
  assert.equal(result.candidates.length, 0);
  assert.equal(result.errors.length, 0);
  assert.equal(fake.calls.length, 0, "空 keyword 不应触发任何 browser 调用");
});

test("searchCoverPlaceCandidates 候选 detail 文本字段归一为 cityName / provinceName / address", async () => {
  const fake = buildBrowser({
    "厦门": detail([
      candidate({
        index: 0,
        poiName: "鼓浪屿",
        poiId: 7,
        textFields: [
          { path: "cityName", value: "厦门" },
          { path: "districtName", value: "思明区" },
          { path: "provinceName", value: "福建" },
        ],
      }),
    ]),
    "厦门景区": detail([]),
    "厦门景点": detail([]),
    "厦门城市": detail([]),
  });
  const result = await searchCoverPlaceCandidates(fake.browser, "厦门");
  const found = result.candidates.find((item) => item.label === "鼓浪屿");
  assert.ok(found);
  assert.equal(found?.detail, "厦门 · 思明区 · 福建");
  assert.equal(found?.kind, "keyword");
});

test("searchCoverPlaceCandidates 缺失 poiName 的候选会被丢弃", async () => {
  const fake = buildBrowser({
    "测试": detail([
      candidate({ index: 0, poiName: "  ", poiId: 1 }),
      candidate({ index: 1, poiName: "合法景点", poiId: 2 }),
    ]),
    "测试景区": detail([]),
    "测试景点": detail([]),
    "测试城市": detail([]),
  });
  const result = await searchCoverPlaceCandidates(fake.browser, "测试");
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].label, "合法景点");
});

test("searchCoverPlaceCandidates textFields 含 imageUrl 路径会让 candidate.imageUrl 等于该 URL", async () => {
  const imageUrl = "https://images4.c-ctrip.com/foo.jpg";
  const fake = buildBrowser({
    "云冈": detail([
      candidate({
        index: 0,
        poiName: "云冈石窟",
        poiId: 100,
        textFields: [
          { path: "cityName", value: "大同" },
          { path: "imageUrl", value: imageUrl },
        ],
      }),
    ]),
    "云冈景区": detail([]),
    "云冈景点": detail([]),
    "云冈城市": detail([]),
  });
  const result = await searchCoverPlaceCandidates(fake.browser, "云冈");
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].imageUrl, imageUrl);
});

test("searchCoverPlaceCandidates 同 id 去重时 keyword 无图、scenic 有图，最终保留 imageUrl", async () => {
  const scenicImage = "https://images4.c-ctrip.com/scenic.jpg";
  const fake = buildBrowser({
    "太原": detail([candidate({ index: 0, poiName: "太原", poiId: 1 })]),
    "太原景区": detail([
      candidate({
        index: 0,
        poiName: "太原",
        poiId: 1,
        textFields: [{ path: "imageUrl", value: scenicImage }],
      }),
    ]),
    "太原景点": detail([candidate({ index: 0, poiName: "太原", poiId: 1 })]),
    "太原城市": detail([candidate({ index: 0, poiName: "太原", poiId: 1 })]),
  });
  const result = await searchCoverPlaceCandidates(fake.browser, "太原");
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].kind, "keyword");
  assert.equal(result.candidates[0].imageUrl, scenicImage);
});
