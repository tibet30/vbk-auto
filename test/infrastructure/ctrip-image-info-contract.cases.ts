// 验证携程图库图片信息请求契约、响应解析及无效编号过滤。
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCtripImageInfoRequest,
  parseCtripImageInfoPayload,
  fetchCtripImageInfoMap,
} from "../../src/main/infrastructure/ctrip-image-info.js";
import type { PoiSuggestBrowser } from "../../src/main/infrastructure/poi-suggest.js";

const successEnvelope = (body: unknown[]) => ({
  ResponseStatus: { Ack: "Success", Errors: [] },
  body,
});

test("parseCtripImageInfoPayload 解析 200 / 500 两档 imageUrls，并保留原始 resolution / score / poiName", () => {
  const payload = successEnvelope([
    {
      imageId: 12345,
      poiId: 79413,
      poiName: "云冈石窟",
      originalPath: "https://images.c-ctrip.com/orig/12345.jpg",
      fileName: "yungang-original.jpg",
      districtName: "云冈区",
      countryName: "中国",
      width: 1280,
      height: 1917,
      noteImgScore: 4.7,
      imageUrls: [
        { url: "https://images.c-ctrip.com/s200/12345.jpg", width: 200, height: 200, type: "thumbnail" },
        { url: "https://images.c-ctrip.com/s500/12345.jpg", width: 500, height: 500, type: "preview" },
        { url: "https://images.c-ctrip.com/o/12345.jpg", width: 1280, height: 1917, type: "original" },
      ],
    },
  ]);
  const response = parseCtripImageInfoPayload(payload, 200);
  assert.equal(response.httpStatus, 200);
  assert.equal(response.businessStatus, "Success");
  assert.equal(response.items.length, 1);
  const item = response.items[0];
  assert.equal(item.imageId, 12345);
  assert.equal(item.poiId, 79413);
  assert.equal(item.poiName, "云冈石窟");
  assert.equal(item.thumbnailUrl, "https://images.c-ctrip.com/s200/12345.jpg");
  assert.equal(item.previewUrl, "https://images.c-ctrip.com/s500/12345.jpg");
  assert.equal(item.originalUrl, "https://images.c-ctrip.com/orig/12345.jpg");
  assert.equal(item.resolution, "1280*1917");
  assert.equal(item.score, 4.7);
  assert.equal(item.fileName, "yungang-original.jpg");
  assert.equal(item.districtName, "云冈区");
  assert.equal(item.countryName, "中国");
  assert.equal(item.imageUrls.length, 3);
});

test("parseCtripImageInfoPayload 缺 imageUrls 时回退 originalPath", () => {
  const payload = successEnvelope([
    {
      imageId: 67890,
      poiName: "西安城墙",
      originalPath: "https://images.c-ctrip.com/orig/67890.jpg",
    },
  ]);
  const response = parseCtripImageInfoPayload(payload);
  assert.equal(response.items.length, 1);
  const item = response.items[0];
  assert.equal(item.thumbnailUrl, "https://images.c-ctrip.com/orig/67890.jpg");
  assert.equal(item.previewUrl, "https://images.c-ctrip.com/orig/67890.jpg");
  assert.equal(item.originalUrl, "https://images.c-ctrip.com/orig/67890.jpg");
  assert.equal(item.resolution, null);
  assert.equal(item.score, null);
});

test("parseCtripImageInfoPayload imageUrls 缺 200 档时按尺寸相近兜底匹配", () => {
  const payload = successEnvelope([
    {
      imageId: 11111,
      originalPath: "https://images.c-ctrip.com/orig/11111.jpg",
      imageUrls: [
        { url: "https://images.c-ctrip.com/m210/11111.jpg", width: 210, height: 210, type: "thumbnail" },
      ],
    },
  ]);
  const response = parseCtripImageInfoPayload(payload);
  const item = response.items[0];
  // 210×210 视为 200×200 的 ±10% 区间兜底
  assert.equal(item.thumbnailUrl, "https://images.c-ctrip.com/m210/11111.jpg");
  // preview 缺 → 回退 originalPath
  assert.equal(item.previewUrl, "https://images.c-ctrip.com/orig/11111.jpg");
});

test("parseCtripImageInfoPayload Ack 非 Success 抛中文错误并包含响应描述", () => {
  const payload = {
    ResponseStatus: {
      Ack: "Failure",
      Errors: [{ Code: "AUTH_EXPIRED", Message: "登录态失效" }],
    },
    body: [],
  };
  assert.throws(() => parseCtripImageInfoPayload(payload), /业务失败/);
  try {
    parseCtripImageInfoPayload(payload);
  } catch (error) {
    assert.ok(error instanceof Error);
    assert.match(error.message, /登录态失效/);
  }
});

test("parseCtripImageInfoPayload body 缺失或非数组时返回空 items，不抛错", () => {
  const empty = parseCtripImageInfoPayload(successEnvelope([]));
  assert.equal(empty.items.length, 0);
  const noBody = parseCtripImageInfoPayload({
    ResponseStatus: { Ack: "Success" },
  });
  assert.equal(noBody.items.length, 0);
  const wrongBody = parseCtripImageInfoPayload({
    ResponseStatus: { Ack: "Success" },
    body: { not: "array" },
  });
  assert.equal(wrongBody.items.length, 0);
});

test("parseCtripImageInfoPayload 完全空对象会被丢弃", () => {
  const payload = successEnvelope([
    {}, // 没有任何可识别字段：imageId/poiName/originalPath/imageUrls 全空 → 丢弃
    {
      imageId: 1,
      originalPath: "https://images.c-ctrip.com/orig/1.jpg",
    },
  ]);
  const response = parseCtripImageInfoPayload(payload);
  assert.equal(response.items.length, 1);
  assert.equal(response.items[0].imageId, 1);
});

test("parseCtripImageInfoPayload score 同时支持 number 与字符串", () => {
  const payload = successEnvelope([
    { imageId: 2, noteImgScore: "4.2", originalPath: "https://x/2.jpg" },
    { imageId: 3, tourImgAiScore: 5, originalPath: "https://x/3.jpg" },
  ]);
  const response = parseCtripImageInfoPayload(payload);
  assert.equal(response.items[0].score, 4.2);
  assert.equal(response.items[1].score, 5);
});

test("buildCtripImageInfoRequest 拒绝空 imageIds 并去重 / 过滤非法值", () => {
  const imageIds = [1, 2, 2, 0, -1, 1.5];
  Reflect.set(imageIds, 1, "2");
  assert.equal(imageIds[1], "2", "模拟未经过类型检查的字符串编号");
  const request = buildCtripImageInfoRequest({ cid: "ignored-for-real-fetch", imageIds });
  assert.deepEqual(request.imageIds, [1, 2]);
  assert.throws(() => buildCtripImageInfoRequest({ cid: "", imageIds: [] }), /至少一个 imageId/);
  assert.throws(() => buildCtripImageInfoRequest({ cid: "", imageIds: [0, -1, 1.5] }), /至少一个 imageId/);
});

/** fetchCtripImageInfoMap 依赖的 evaluate mock：直接调 fn(arg) 取结果，便于纯单测。 */
function buildStaticBrowser(payload: unknown): { browser: PoiSuggestBrowser; calls: unknown[] } {
  const calls: unknown[] = [];
  const browser: PoiSuggestBrowser = {
    evaluate: async <T, A>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T> => {
      calls.push(arg);
      // evaluate 内部会读 document.cookie / 发 fetch；mock 一个最小 fakeResponse。
      const fakeResponse = { status: 200, text: JSON.stringify(payload) };
      void fakeResponse;
      // 由于 evaluate 函数内部还会 fetch 真实接口，这里模拟它在 BrowserView
      // 之外被直接调用：实际上 fetchCtripImageInfo 的实现固定走真实 fetch，
      // 因此本测只验证 fetchCtripImageInfoMap 的“去重+过滤+空集合快速返回”逻辑，
      // 不走真实 fetch。
      return await fn(arg);
    },
  };
  return { browser, calls };
}

test("fetchCtripImageInfoMap 空集合 → 返回空 Map 且不发起 evaluate", async () => {
  const { browser, calls } = buildStaticBrowser({});
  const map = await fetchCtripImageInfoMap(browser, []);
  assert.equal(map.size, 0);
  assert.deepEqual(calls, [], "空 imageIds 不应触发任何 evaluate");
});

test("fetchCtripImageInfoMap 过滤非法 imageIds（0 / 负数 / 非整数 / 重复）", async () => {
  // 即使过滤后为空，仍然不发起 evaluate，直接返回空 Map。
  const { browser, calls } = buildStaticBrowser({});
  const map = await fetchCtripImageInfoMap(browser, [0, -1, 1.5, Number.NaN, 0, -2]);
  assert.equal(map.size, 0);
  assert.deepEqual(calls, [], "过滤后空集合不应触发 evaluate");
});
test("buildCtripImageInfoRequest 请求体与 VBK SOA 约定一致（contentType/head/urlOptions/returnTagTypes）", () => {
  const request = buildCtripImageInfoRequest({ cid: "GUID-VALUE", imageIds: [12345] });
  assert.equal(request.contentType, "json");
  assert.deepEqual(request.head, {
    cid: "GUID-VALUE", ctok: "", cver: "1.0", lang: "01",
    sid: "8888", syscode: "09", auth: "", xsid: "", extension: [],
  });
  assert.deepEqual(request.returnTagTypes, ["Attraction", "Country", "District", "PoiId"]);
  assert.deepEqual(request.urlOptions, [
    { width: 200, height: 200, quality: 0.9, type: "R" },
    { width: 500, height: 500, quality: 0.9, type: "R" },
  ]);
  // 不允许在源码里硬编码任何用户身份：cid 由调用方 / 浏览器 cookie 提供。
  assert.equal(buildCtripImageInfoRequest({ cid: "", imageIds: [1] }).head.cid, "");
});
