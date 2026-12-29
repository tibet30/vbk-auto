// 验证封面地点候选的图片提取、批量补全与查询失败处理。
import test from "node:test";
import assert from "node:assert/strict";
import { searchCoverPlaceCandidates } from "../../src/main/infrastructure/cover-place-search.js";
import { flattenPoiTextFields } from "../../src/main/infrastructure/poi-suggest-detail.js";
import { buildBrowser, buildBrowserWithImages, candidate, detail } from "./cover-place-search-fixture.js";

test("searchCoverPlaceCandidates 有 imageId 时回填 imageUrl / score / resolution / imageInfoPoiId / imageInfoPoiName", async () => {
  const { calls, imageCalls, browser } = buildBrowserWithImages({
    table: {
      "云冈": detail([
        candidate({
          index: 0,
          poiName: "云冈石窟",
          poiId: 100,
          textFields: [
            { path: "extend[0].imageId", value: "12345" },
            { path: "cityName", value: "大同" },
          ],
        }),
      ]),
      "云冈景区": detail([]),
      "云冈景点": detail([]),
      "云冈城市": detail([]),
    },
    infoTable: new Map([
      [
        12345,
        {
          thumbnailUrl: "https://images.c-ctrip.com/s200/12345.jpg",
          previewUrl: "https://images.c-ctrip.com/s500/12345.jpg",
          originalUrl: "https://images.c-ctrip.com/orig/12345.jpg",
          poiId: 79413,
          poiName: "云冈石窟",
          score: 4.7,
          resolution: "1280*1917",
        },
      ],
    ]),
  });
  const result = await searchCoverPlaceCandidates(browser, "云冈");
  assert.equal(result.candidates.length, 1);
  const [first] = result.candidates;
  assert.ok(first);
  assert.equal(first.poiName, "云冈石窟");
  assert.equal(first.imageId, 12345);
  assert.equal(first.imageUrl, "https://images.c-ctrip.com/s200/12345.jpg");
  assert.equal(first.score, 4.7);
  assert.equal(first.resolution, "1280*1917");
  assert.equal(first.imageInfoPoiId, 79413);
  assert.equal(first.imageInfoPoiName, "云冈石窟");
  // textFields 的 imageUrl 兜底应被 fetchCtripImageInfo 返回的 thumbnailUrl 覆盖。
  assert.deepEqual(calls.sort(), ["云冈", "云冈城市", "云冈景区", "云冈景点"].sort());
  assert.deepEqual(imageCalls, [[12345]]);
  assert.equal(result.errors.length, 0);
});

test("searchCoverPlaceCandidates 多 imageId 时一次性批量回填 + 不同 imageId 互不污染", async () => {
  const { imageCalls, browser } = buildBrowserWithImages({
    table: {
      "山西": detail([
        candidate({
          index: 0,
          poiName: "云冈石窟",
          poiId: 100,
          textFields: [{ path: "imageId", value: "1001" }],
        }),
        candidate({
          index: 1,
          poiName: "平遥古城",
          poiId: 101,
          textFields: [{ path: "imageId", value: "1002" }],
        }),
      ]),
      "山西景区": detail([]),
      "山西景点": detail([]),
      "山西城市": detail([]),
    },
    infoTable: new Map([
      [1001, { thumbnailUrl: "https://images.c-ctrip.com/s200/1001.jpg", score: 4.0, resolution: "800*600", poiId: 200, poiName: "云冈石窟" }],
      [1002, { thumbnailUrl: "https://images.c-ctrip.com/s200/1002.jpg", score: 4.8, resolution: "1024*768", poiId: 201, poiName: "平遥古城" }],
    ]),
  });
  const result = await searchCoverPlaceCandidates(browser, "山西");
  assert.equal(result.candidates.length, 2);
  const yungang = result.candidates.find((c) => c.poiName === "云冈石窟");
  const pingyao = result.candidates.find((c) => c.poiName === "平遥古城");
  assert.ok(yungang && pingyao);
  assert.equal(yungang.imageUrl, "https://images.c-ctrip.com/s200/1001.jpg");
  assert.equal(yungang.score, 4.0);
  assert.equal(yungang.imageInfoPoiId, 200);
  assert.equal(pingyao.imageUrl, "https://images.c-ctrip.com/s200/1002.jpg");
  assert.equal(pingyao.score, 4.8);
  assert.equal(pingyao.imageInfoPoiId, 201);
  // 两个 imageId 应一次性下发，调用次数 = 1。
  assert.equal(imageCalls.length, 1);
  assert.deepEqual([...imageCalls[0]].sort(), [1001, 1002]);
});

test("searchCoverPlaceCandidates 候选无 imageId 时不调用 fetchCtripImageInfo 且不崩", async () => {
  const fake = buildBrowser({
    "云冈": detail([
      candidate({
        index: 0,
        poiName: "云冈石窟",
        poiId: 100,
        // 注意：故意不放 imageId 字段。
        textFields: [{ path: "cityName", value: "大同" }],
      }),
    ]),
    "云冈景区": detail([
      candidate({
        index: 0,
        poiName: "云冈石窟景区",
        poiId: 200,
        textFields: [{ path: "cityName", value: "大同" }],
      }),
    ]),
    "云冈景点": detail([]),
    "云冈城市": detail([]),
  });
  let imageCallCount = 0;
  fake.browser.fetchCtripImageInfo = async () => {
    imageCallCount += 1;
    return new Map();
  };
  const result = await searchCoverPlaceCandidates(fake.browser, "云冈");
  assert.equal(result.candidates.length, 2);
  // imageUrl 未回填（textFields 没给，fetchCtripImageInfo 也没给）。
  for (const candidate of result.candidates) {
    assert.equal(candidate.imageUrl, undefined);
    assert.equal(candidate.imageId, undefined);
  }
  assert.equal(imageCallCount, 0, "没有 imageId 时不应调用 fetchCtripImageInfo");
  assert.equal(result.errors.length, 0);
});

test("searchCoverPlaceCandidates browser 完全未注入 fetchCtripImageInfo 时仍能正常返回候选", async () => {
  const fake = buildBrowser({
    "云冈": detail([
      candidate({
        index: 0,
        poiName: "云冈石窟",
        poiId: 100,
        textFields: [{ path: "imageId", value: "999" }],
      }),
    ]),
    "云冈景区": detail([]),
    "云冈景点": detail([]),
    "云冈城市": detail([]),
  });
  // 故意不注入 fetchCtripImageInfo。
  const result = await searchCoverPlaceCandidates(fake.browser, "云冈");
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].poiName, "云冈石窟");
  assert.equal(result.candidates[0].imageId, 999);
  // imageUrl 未回填（兜底未触发）。
  assert.equal(result.candidates[0].imageUrl, undefined);
  assert.equal(result.errors.length, 0);
});

test("searchCoverPlaceCandidates fetchCtripImageInfo 抛错时候选仍返回且 errors 记录失败原因", async () => {
  const { calls, imageCalls, browser } = buildBrowserWithImages({
    table: {
      "云冈": detail([
        candidate({
          index: 0,
          poiName: "云冈石窟",
          poiId: 100,
          textFields: [{ path: "imageId", value: "8888" }],
        }),
      ]),
      "云冈景区": detail([]),
      "云冈景点": detail([]),
      "云冈城市": detail([]),
    },
    failImageInfo: new Error("getImageInfo 网络异常"),
  });
  const result = await searchCoverPlaceCandidates(browser, "云冈");
  assert.equal(result.candidates.length, 1, "即使图片补全失败，候选仍返回");
  assert.equal(result.candidates[0].poiName, "云冈石窟");
  assert.equal(result.candidates[0].imageId, 8888);
  // 关键：imageUrl 没有被覆盖为 undefined，依然保持原状（这里原状就是 undefined）。
  assert.equal(result.candidates[0].imageUrl, undefined);
  assert.equal(result.candidates[0].score, undefined);
  // errors 至少记录到 getImageInfo 失败原因，整体查询不中断。
  const imageError = result.errors.find((entry) => entry.variant === "getImageInfo");
  assert.ok(imageError, "errors 中应包含 getImageInfo 失败条目");
  assert.match(imageError!.message, /图片详情查询失败/);
  assert.match(imageError!.message, /getImageInfo 网络异常/);
  // suggestPoiDetail 仍按 4 个 variant 并行调用。
  assert.equal(calls.length, 4);
  assert.equal(imageCalls.length, 1, "失败也应尝试调用一次后被 catch");
});

test("searchCoverPlaceCandidates fetchCtripImageInfo 抛非 Error 时仍写到 errors 不中断候选", async () => {
  const { browser } = buildBrowserWithImages({
    table: {
      "云冈": detail([
        candidate({
          index: 0,
          poiName: "云冈石窟",
          poiId: 100,
          textFields: [{ path: "imageId", value: "7777" }],
        }),
      ]),
      "云冈景区": detail([]),
      "云冈景点": detail([]),
      "云冈城市": detail([]),
    },
    failImageInfo: new Error("boom-string-not-error"),
  });
  // 让 fetchCtripImageInfo 抛一个字符串，验证容错：searchCoverPlaceCandidates 内部
  // 走 `String(error ?? "未知错误")` 兜底。
  browser.fetchCtripImageInfo = async () => {
    throw "boom-string-not-error";
  };
  const result = await searchCoverPlaceCandidates(browser, "云冈");
  assert.equal(result.candidates.length, 1);
  const imageError = result.errors.find((entry) => entry.variant === "getImageInfo");
  assert.ok(imageError);
  assert.match(imageError!.message, /boom-string-not-error/);
});

/**
 * 真实路径风险回归：flattenPoiTextFields 会把嵌套数组/对象展平成
 * `imageList[0].imageId` / `cover.imageId` / `imageIds[0]` 这类 path，
 * extractImageId 必须都能命中，否则候选永远走占位图。
 */
test("searchCoverPlaceCandidates 能从各种嵌套 path 提取 imageId", async () => {
  const paths = ["imageId", "imageIds[0]", "cover.imageId", "imageList[0].imageId", "coverImageIds[2]"];
  for (const [index, path] of paths.entries()) {
    const imageId = 5000 + index;
    const { imageCalls, browser } = buildBrowserWithImages({
      table: {
        "西安": detail([
          candidate({ index: 0, poiName: "西安城墙", poiId: 900 + index, textFields: [{ path, value: `${imageId}` }] }),
        ]),
        "西安景区": detail([]),
        "西安景点": detail([]),
        "西安城市": detail([]),
      },
      infoTable: new Map([[imageId, { thumbnailUrl: `https://images.c-ctrip.com/s200/${imageId}.jpg` }]]),
    });
    const result = await searchCoverPlaceCandidates(browser, "西安");
    assert.deepEqual(imageCalls, [[imageId]], `path ${path} 应提取出 imageId`);
    assert.equal(result.candidates[0].imageUrl, `https://images.c-ctrip.com/s200/${imageId}.jpg`);
  }
});

/** flattenPoiTextFields 的真实输出（嵌套对象/数组）能直接被 extractImageId 消费。 */
test("flattenPoiTextFields 产出的嵌套 imageId path 可被候选提取", async () => {
  const textFields = flattenPoiTextFields({
    poiName: "西安城墙",
    poiId: 900,
    cityName: "西安",
    imageList: [{ imageId: 66001, url: "https://images.c-ctrip.com/x.jpg" }],
  });
  assert.ok(textFields.some((field) => field.path === "imageList[0].imageId"));
  const { imageCalls, browser } = buildBrowserWithImages({
    table: {
      "西安": detail([candidate({ index: 0, poiName: "西安城墙", poiId: 900, textFields })]),
      "西安景区": detail([]),
      "西安景点": detail([]),
      "西安城市": detail([]),
    },
    infoTable: new Map([[66001, { thumbnailUrl: "https://images.c-ctrip.com/s200/66001.jpg" }]]),
  });
  const result = await searchCoverPlaceCandidates(browser, "西安");
  assert.deepEqual(imageCalls, [[66001]]);
  assert.equal(result.candidates[0].imageUrl, "https://images.c-ctrip.com/s200/66001.jpg");
});

/** getImageInfo 返回半空 item 时，不得把 textFields 兜底的 imageUrl 清空。 */
test("searchCoverPlaceCandidates getImageInfo 返回空 URL 时保留 textFields 兜底图", async () => {
  const { browser } = buildBrowserWithImages({
    table: {
      "西安": detail([
        candidate({
          index: 0,
          poiName: "西安城墙",
          poiId: 901,
          textFields: [
            { path: "imageId", value: "70001" },
            { path: "imageUrl", value: "https://images.c-ctrip.com/fallback.jpg" },
          ],
        }),
      ]),
      "西安景区": detail([]),
      "西安景点": detail([]),
      "西安城市": detail([]),
    },
    infoTable: new Map([[70001, { thumbnailUrl: null, previewUrl: null, originalUrl: null }]]),
  });
  const result = await searchCoverPlaceCandidates(browser, "西安");
  assert.equal(result.candidates[0].imageUrl, "https://images.c-ctrip.com/fallback.jpg");
});
