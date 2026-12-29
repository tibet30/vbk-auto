// 收集携程图库图片信息测试并验证请求日志和敏感字段保护。
import "./ctrip-image-info-contract.cases.js";
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import {
  fetchCtripImageInfo,
  GET_IMAGE_INFO_ENDPOINT,
} from "../../src/main/infrastructure/ctrip-image-info.js";
import type { PoiSuggestBrowser } from "../../src/main/infrastructure/poi-suggest.js";
import type { CtripImageInfoLogEvent } from "../../src/main/infrastructure/ctrip-image-info.js";
import { EMPTY_COVER_PLACE_SEARCH_CONTEXT } from "../../src/main/infrastructure/cover-place-search-logger.js";

function captureImageInfoLogger() {
  const events: CtripImageInfoLogEvent[] = [];
  const logger = (record: CtripImageInfoLogEvent) => {
    events.push(record);
  };
  return { events, logger };
}

function buildSummaryBrowser(summary: {
  status: number;
  ack: string;
  items: unknown[];
  durationMs: number;
  errorMessage: string | null;
}): { browser: PoiSuggestBrowser; calls: unknown[] } {
  const calls: unknown[] = [];
  const browser: PoiSuggestBrowser = {
    async evaluate<T, A>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T> {
      calls.push(summary);
      const body = summary.errorMessage ?? JSON.stringify({ ResponseStatus: { Ack: summary.ack }, body: summary.items });
      const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
      let now = Date.now();
      const fetchStub = mock.method(globalThis, "fetch", async () => {
        now += summary.durationMs;
        return new Response(body, { status: summary.status });
      });
      const clock = mock.method(Date, "now", () => now);
      try {
        Object.defineProperty(globalThis, "document", { configurable: true, value: { cookie: "GUID=GUID-VALUE" } });
        return await fn(arg);
      } finally {
        clock.mock.restore();
        fetchStub.mock.restore();
        if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
        else Reflect.deleteProperty(globalThis, "document");
      }
    },
  };
  return { browser, calls };
}

/**
 * fetchCtripImageInfo 在成功路径应发出 fetch-start + fetch-end，且 payload
 * 不带 imageIds / body / cookie / token / header；任何 phone-token /
 * raw body 字符串都不应出现在输出里。
 */
test("fetchCtripImageInfo logger：成功路径发出 fetch-start + fetch-end，且不含敏感字段", async () => {
  const { browser, calls } = buildSummaryBrowser({
    status: 200,
    ack: "Success",
    items: [
      {
        imageId: 12345,
        poiName: "云冈石窟",
        originalPath: "https://images.c-ctrip.com/orig/12345.jpg",
      },
    ],
    durationMs: 87,
    errorMessage: null,
  });
  const { events, logger } = captureImageInfoLogger();
  const response = await fetchCtripImageInfo(browser, [12345], { logger });
  assert.equal(calls.length, 1, "evaluate 应被调用一次");
  assert.equal(response.httpStatus, 200);
  assert.equal(response.businessStatus, "Success");
  assert.equal(response.items.length, 1);
  assert.deepEqual(
    events.map((event) => event.event),
    ["fetch-start", "fetch-end"],
  );
  const start = events[0];
  assert.ok(start.event === "fetch-start");
  assert.equal(start.endpoint, GET_IMAGE_INFO_ENDPOINT);
  assert.equal(start.timeoutMs > 0, true, "start 应携带 timeoutMs");
  assert.equal(start.imageIdCount, 1);
  const end = events[1];
  assert.ok(end.event === "fetch-end");
  assert.equal(end.endpoint, GET_IMAGE_INFO_ENDPOINT);
  assert.equal(end.httpStatus, 200);
  assert.equal(end.ack, "Success");
  assert.equal(end.itemCount, 1);
  assert.equal(end.imageIdCount, 1);
  assert.equal(end.durationMs, 87);
  // 敏感内容：cookie 值 / token / header / 原始 imageUrl 列表都不应在日志里出现。
  const joined = JSON.stringify(events);
  for (const keyword of ["GUID-VALUE", "token", "Token", "header", "Header", "originalPath", "imageList", "imageUrls"]) {
    assert.ok(
      !joined.toLowerCase().includes(keyword.toLowerCase()),
      `logger payload 不应携带 ${keyword}：实际 ${joined}`,
    );
  }
  // 同时检 assert 最重要的可观测字段。
  assert.match(joined, /"httpStatus":200/);
  assert.match(joined, /"ack":"Success"/);
});

/**
 * fetchCtripImageInfo 在 HTTP 4xx/5xx 时应发出 fetch-start + fetch-failure，
 * message 携带 HTTP 状态码；不出现 body / cookie。
 */
test("fetchCtripImageInfo logger：HTTP 4xx 时发出 fetch-start + fetch-failure", async () => {
  const { browser } = buildSummaryBrowser({
    status: 503,
    ack: "Unknown",
    items: [],
    durationMs: 33,
    errorMessage: null,
  });
  const { events, logger } = captureImageInfoLogger();
  await assert.rejects(() => fetchCtripImageInfo(browser, [1], { logger }), /HTTP 503/);
  assert.equal(events.length, 2);
  assert.equal(events[0].event, "fetch-start");
  assert.equal(events[1].event, "fetch-failure");
  assert.match(events[1].message, /HTTP 503/);
  assert.equal(events[1].durationMs, 0);
  const joined = JSON.stringify(events);
  for (const keyword of ["GUID-VALUE", "token", "Token", "header", "Header"]) {
    assert.ok(!joined.toLowerCase().includes(keyword.toLowerCase()));
  }
});

/** Ack 非 Success 时仍走 fetch-failure，message 携带原始 Ack 字符串。 */
test("fetchCtripImageInfo logger：Ack 非 Success 走 fetch-failure 携带原始 Ack", async () => {
  const { browser } = buildSummaryBrowser({
    status: 200,
    ack: "Failure",
    items: [],
    durationMs: 12,
    errorMessage: null,
  });
  const { events, logger } = captureImageInfoLogger();
  await assert.rejects(() => fetchCtripImageInfo(browser, [7], { logger }), /业务失败/);
  assert.equal(events.length, 2);
  assert.equal(events[0].event, "fetch-start");
  assert.equal(events[1].event, "fetch-failure");
  assert.match(events[1].message, /业务失败/);
});

/** JSON 解析报错 → fetch-failure 携带错误描述；errorMessage 不会泄漏原始 cookie / header。 */
test("fetchCtripImageInfo logger：JSON 解析报错走 fetch-failure 带错误描述", async () => {
  const { browser } = buildSummaryBrowser({
    status: 200,
    ack: "Unknown",
    items: [],
    durationMs: 5,
    // 使用不含 cookie / token / header 关键字的纯 JSON 解析错误信息。
    errorMessage: "Unexpected end of JSON input",
  });
  const { events, logger } = captureImageInfoLogger();
  await assert.rejects(() => fetchCtripImageInfo(browser, [9], { logger }), /无效 JSON/);
  assert.equal(events.length, 2);
  assert.equal(events[1].event, "fetch-failure");
  assert.match(events[1].message, /无效 JSON/);
  // 送进 fetch-failure 的 errorMessage 不会泄漏原始 cookie 值 / header / token。
  const joined = JSON.stringify(events);
  for (const keyword of ["GUID-VALUE", "token", "Token", "header", "Header"]) {
    assert.ok(!joined.toLowerCase().includes(keyword.toLowerCase()));
  }
});

/**
 * createConsoleCtripImageInfoLogger 的实际 console.warn 输出不含 cookie / token /
 * raw response body；它是主进程 grep 时的唯一面，不应在这里注入任何敏感字段。
 */
test("createConsoleCtripImageInfoLogger 的 console.warn 行不含 cookie / token / raw body", async () => {
  const lines: string[] = [];
  const sink = (line: string) => lines.push(line);
  const consoleLogger = (
    await import("../../src/main/infrastructure/cover-place-search-logger.js")
  ).createConsoleCtripImageInfoLogger({ sink });
  const ctx = { ...EMPTY_COVER_PLACE_SEARCH_CONTEXT, hasCid: true, cookieNameCount: 2, hasGuidCookie: true };
  consoleLogger({
    event: "fetch-start",
    endpoint: GET_IMAGE_INFO_ENDPOINT,
    timeoutMs: 12_000,
    imageIdCount: 2,
    ctx,
  });
  consoleLogger({
    event: "fetch-end",
    endpoint: GET_IMAGE_INFO_ENDPOINT,
    httpStatus: 200,
    ack: "Success",
    itemCount: 1,
    imageIdCount: 2,
    durationMs: 123,
    ctx,
  });
  consoleLogger({
    event: "fetch-failure",
    endpoint: GET_IMAGE_INFO_ENDPOINT,
    message: "HTTP 503",
    durationMs: 33,
    httpStatus: 503,
    ctx,
  });
  const joined = lines.join("\n");
  for (const keyword of ["GUID-VALUE", "token", "Token", "header", "Header", "originalPath", "imageList", "imageUrls"]) {
    assert.ok(
      !joined.toLowerCase().includes(keyword.toLowerCase()),
      `ctrip image info 日志不应出现 ${keyword}：实际 ${joined}`,
    );
  }
  assert.match(joined, /ack=Success/);
  assert.match(joined, /HTTP 503/);
  assert.match(joined, new RegExp(`endpoint=${GET_IMAGE_INFO_ENDPOINT.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}`));
});
