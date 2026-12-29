// 验证 POI 请求契约、超时取消与候选查询结果。
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPoiSuggestRequest,
  POI_BROWSER_REQUEST_TIMEOUT_MS,
  PoiSuggestTimeoutError,
  pickBestPoi,
  suggestPoi,
  suggestPoiDetail,
  suggestPoiDemo,
} from "../../src/main/infrastructure/poi-suggest.js";
import { fakeBrowser } from "./poi-suggest-fixture.js";

test("POI 请求体使用当前 VBK SuggestPoi 契约，且不传递会话凭据", () => {
  assert.deepEqual(buildPoiSuggestRequest(" 晋祠 "), {
    requestHeader: { locale: "zh-CN" },
    poiTypes: [
      { key: 3, name: "SIGHT" },
      { key: 19, name: "EDUCATION" },
      { key: 66, name: "SIGHTPLAY" },
      { key: 99, name: "ACTIVITIES" },
    ],
    count: 100,
    keyword: "晋祠",
    tagIds: [],
    useENameSort: "T",
    districtSortDto: { districtIds: [], poiIds: [] },
    contentType: "json",
  });
  assert.doesNotMatch(JSON.stringify(buildPoiSuggestRequest("晋祠")), /cookie|ticket|authorization/i);
});

test("新产品 POI 请求使用空的地区和锚点筛选", () => {
  assert.deepEqual(buildPoiSuggestRequest("贝加尔湖").districtSortDto, { districtIds: [], poiIds: [] });
});

test("业务成功时匹配候选，浏览器调用只传端点、请求体和超时配置", async () => {
  const fake = fakeBrowser({
    status: 200,
    text: JSON.stringify({ ResponseStatus: { Ack: "Success" }, poiList: [{ poiName: "晋祠", poiId: 79413 }] }),
  });
  assert.deepEqual(await suggestPoi(fake.browser, "晋祠"), { poiName: "晋祠", poiId: 79413 });
  assert.equal(fake.calls.length, 1);
  const call = fake.calls[0] as Record<string, unknown>;
  assert.equal(call.endpoint, "https://online.ctrip.com/restapi/soa2/20049/suggestPoi");
  assert.deepEqual(call.body, buildPoiSuggestRequest("晋祠"));
  assert.equal(call.timeoutMs, POI_BROWSER_REQUEST_TIMEOUT_MS);
  assert.equal(call.includeCidQuery, false);
});

test("英文 districtName 会追加 suggestDistrict 并按 districtId 映成中文展示", async () => {
  const { browser, calls } = fakeBrowser((url) => {
    const payload = url.includes("suggestDistrict")
      ? {
        ResponseStatus: { Ack: "Success" },
        districts: [{
          districtId: 2437,
          districtName: "江孜",
          districtType: "City",
          parents: [
            { districtId: 100, districtName: "日喀则", districtType: "City" },
            { districtId: 100003, districtName: "西藏", districtType: "Province" },
          ],
        }],
      }
      : {
        ResponseStatus: { Ack: "Success" },
        poiList: [{
          localName: "白居寺",
          poiId: 76349,
          district: {
            districtId: 2437,
            districtName: "Gyantse",
            districtType: "City",
            parents: [
              { districtId: 100, districtName: "Shigatse", districtType: "City" },
              { districtId: 100003, districtName: "Tibet", districtType: "Province" },
            ],
          },
          address: "Gyantse",
        }],
      };
    return { status: 200, text: JSON.stringify(payload) };
  });
  const detail = await suggestPoiDetail(browser, "白居寺");
  assert.equal(detail.candidates[0]?.province, "西藏");
  assert.equal(detail.candidates[0]?.city, "日喀则");
  assert.equal(detail.candidates[0]?.district, "江孜");
  assert.equal(calls.length, 2);
  assert.equal((calls[1] as { endpoint: string }).endpoint, "https://online.ctrip.com/restapi/soa2/20049/suggestDistrict");
});

test("带目的地前缀的景点从 VBK 嵌套地域字段中解析同城官方 POI", () => {
  assert.deepEqual(pickBestPoi("北京故宫", {
    poiList: [
      { localName: "陈武帝故宫", poiId: 86018, district: { districtName: "长兴", parents: [{ districtName: "湖州" }, { districtName: "浙江省" }] } },
      { localName: "故宫博物院", poiId: 75595, district: { districtName: "北京市", districtType: "City" } },
    ],
  }, { destinationCity: "北京", province: "北京市" }), { poiName: "故宫博物院", poiId: 75595 });
});

test("BrowserView evaluate 悬挂时主进程在上限后返回可识别超时", async () => {
  const browser = {
    evaluate<T>(): Promise<T> {
      return new Promise<T>(() => undefined);
    },
  };

  await assert.rejects(
    suggestPoi(browser, "晋祠", { evaluateTimeoutMs: 1 }),
    (error: unknown) => error instanceof PoiSuggestTimeoutError && /BrowserView 执行超时/.test(error.message),
  );
});

test("页内 fetch 使用 AbortController 在请求超时后取消", async () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = (globalThis as { document?: unknown }).document;
  let requestInit: RequestInit | undefined;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { cookie: "GUID=test-cid" },
  });
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    requestInit = init;
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  })) as typeof fetch;
  const browser = {
    evaluate<T, A>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T> {
      return Promise.resolve(fn(arg));
    },
  };
  try {
    await assert.rejects(
      suggestPoi(browser, "晋祠", { browserRequestTimeoutMs: 1, evaluateTimeoutMs: 50 }),
      /VBK POI 查询浏览器请求超时（1ms）/,
    );
    assert.equal(requestInit?.credentials, "include");
    assert.equal(new Headers(requestInit?.headers).get("content-type"), "application/json;charset=UTF-8");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: originalDocument,
      });
    }
  }
});

test("业务成功但没有候选时返回 null", async () => {
  const fake = fakeBrowser({ status: 200, text: JSON.stringify({ ResponseStatus: { Ack: "Success" }, poiList: [] }) });
  const result = await suggestPoiDemo(fake.browser, "晋祠");
  assert.equal(result.poiListCount, 0);
  assert.equal(result.best, null);
  assert.equal("candidates" in result, false);
  const detail = await suggestPoiDetail(fake.browser, "晋祠");
  assert.deepEqual(detail.candidates, []);
  assert.equal("rawPayload" in detail, false);
});
