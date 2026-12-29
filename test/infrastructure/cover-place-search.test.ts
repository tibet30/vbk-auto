// 收集封面地点搜索测试并验证日志事件和敏感字段保护。
import "./cover-place-search-candidates.cases.js";
import "./cover-place-search-images.cases.js";
import test from "node:test";
import assert from "node:assert/strict";
import { searchCoverPlaceCandidates } from "../../src/main/infrastructure/cover-place-search.js";
import { EMPTY_COVER_PLACE_SEARCH_CONTEXT, type CoverPlaceSearchLogEvent } from "../../src/main/infrastructure/cover-place-search-logger.js";
import { buildBrowser, buildBrowserWithImages, candidate, detail } from "./cover-place-search-fixture.js";

/** 简易 event spy：把每条 logger event 推入数组，断言「收到了 X 但没收到 Y」。 */
function captureLogger() {
  const events: CoverPlaceSearchLogEvent[] = [];
  const logger = (record: CoverPlaceSearchLogEvent) => {
    events.push(record);
  };
  return { events, logger };
}

/**
 * cover-ipc 注入的 logger 在「无 imageId」分支应发出 skip-image-info：
 *  - 走 cachedImageIds.length === 0 的 else 分支，reason 明确写出 no imageIds；
 *  - 同时打 search-start + candidates-after-dedup，作为最小闭环；
 *  - 不应进入 image-info-request-start / image-info-success。
 */
test("searchCoverPlaceCandidates logger：无 imageId 时发出 skip-image-info，不发 request-start / success", async () => {
  const fake = buildBrowser({
    "云冈": detail([
      candidate({
        index: 0,
        poiName: "云冈石窟",
        poiId: 100,
        textFields: [{ path: "cityName", value: "大同" }],
      }),
    ]),
    "云冈景区": detail([]),
    "云冈景点": detail([]),
    "云冈城市": detail([]),
  });
  fake.browser.fetchCtripImageInfo = async () => new Map();
  const { events, logger } = captureLogger();
  await searchCoverPlaceCandidates(fake.browser, "云冈", { logger });
  const kinds = events.map((event) => event.event);
  assert.deepEqual(kinds[0], "search-start", "首条事件应为 search-start");
  assert.ok(kinds.includes("candidates-after-dedup"), "应发出 candidates-after-dedup");
  const skip = events.find((event) => event.event === "skip-image-info");
  assert.ok(skip && skip.event === "skip-image-info", "无 imageId 时应发出 skip-image-info");
  assert.match(skip.reason, /no imageIds/);
  assert.equal(skip.candidateCount, 1);
  assert.ok(
    !kinds.includes("image-info-request-start"),
    "无 imageId 时不应发出 image-info-request-start",
  );
  assert.ok(
    !kinds.includes("image-info-success"),
    "无 imageId 时不应发出 image-info-success",
  );
});

/**
 * cover-ipc 注入的 logger 在「有 imageId」分支应发出完整事件链：
 * search-start → candidates-after-dedup → image-ids-extracted →
 * image-info-request-start → image-info-success。
 * 同时断言 imageInfoEndpoint 透传成功（不带 endpoint 时不该看到外部 URL）。
 */
test("searchCoverPlaceCandidates logger：有 imageId 时发出 request-start + success，且 imageInfoEndpoint 透传", async () => {
  const { imageCalls, browser } = buildBrowserWithImages({
    table: {
      "云冈": detail([
        candidate({
          index: 0,
          poiName: "云冈石窟",
          poiId: 100,
          textFields: [{ path: "imageId", value: "12345" }],
        }),
      ]),
      "云冈景区": detail([]),
      "云冈景点": detail([]),
      "云冈城市": detail([]),
    },
    infoTable: new Map([
      [12345, { thumbnailUrl: "https://images.c-ctrip.com/s200/12345.jpg", poiName: "云冈石窟", poiId: 79413 }],
    ]),
  });
  const { events, logger } = captureLogger();
  const endpoint = "https://online.ctrip.com/restapi/soa2/12719/getImageInfo";
  await searchCoverPlaceCandidates(browser, "云冈", {
    logger,
    imageInfoEndpoint: endpoint,
  });
  assert.deepEqual(imageCalls, [[12345]]);
  const eventsByKind = new Map(events.map((event) => [event.event, event]));
  assert.ok(eventsByKind.has("search-start"));
  assert.ok(eventsByKind.has("candidates-after-dedup"));
  const extracted = eventsByKind.get("image-ids-extracted");
  assert.ok(extracted && extracted.event === "image-ids-extracted");
  assert.deepEqual([...extracted.imageIds], [12345], "image-ids-extracted 应携带截断后的 imageId 列表");
  const requestStart = eventsByKind.get("image-info-request-start");
  assert.ok(requestStart && requestStart.event === "image-info-request-start");
  assert.equal(requestStart.endpoint, endpoint, "imageInfoEndpoint 应原样下传给 request-start 事件");
  assert.deepEqual([...requestStart.imageIds], [12345]);
  const success = eventsByKind.get("image-info-success");
  assert.ok(success && success.event === "image-info-success");
  assert.equal(success.httpStatus, 200);
  assert.equal(success.ack, "Success");
  assert.equal(success.itemCount, 1);
  assert.equal(success.imageIdCount, 1);
  assert.ok(success.durationMs >= 0);
  assert.ok(!eventsByKind.has("skip-image-info"), "有 imageId 时不应再发出 skip-image-info");
});

/**
 * 用 createConsoleCoverPlaceLogger 拿到 sink 行：顺手验证 console.warn 输出
 * 不带原始 imageUrls / cookie / token / 大段字符串，便于主进程 grep。
 */
test("cover-place-search-logger 的 console.warn 行不泄漏敏感字段", async () => {
  const lines: string[] = [];
  const sink = (line: string) => lines.push(line);
  const consoleLogger = (
    await import("../../src/main/infrastructure/cover-place-search-logger.js")
  ).createConsoleCoverPlaceLogger({ sink });
  consoleLogger({ event: "search-start", keyword: "云冈" });
  consoleLogger({
    event: "image-ids-extracted",
    imageIds: [1001, 1002],
  });
  consoleLogger({
    event: "image-info-request-start",
    imageIds: [1001, 1002, 1003],
    endpoint: "https://online.ctrip.com/restapi/soa2/12719/getImageInfo",
  });
  consoleLogger({
    event: "image-info-success",
    httpStatus: 200,
    ack: "Success",
    itemCount: 1,
    imageIdCount: 3,
    durationMs: 42,
    ctx: EMPTY_COVER_PLACE_SEARCH_CONTEXT,
  });
  const joined = lines.join("\n");
  for (const keyword of ["imageList", "imageUrls", "originalPath", "cookie=", "token", "Token", "set-cookie", "Set-Cookie"]) {
    assert.ok(
      !joined.toLowerCase().includes(keyword.toLowerCase()),
      `console.warn 行不应出现 ${keyword}：实际 ${joined}`,
    );
  }
  // 必须出现 imageId 计数 + ack=Success 这类可观测字段。
  assert.match(joined, /ack=Success/);
  assert.match(joined, /imageIdCount=3/);
});
