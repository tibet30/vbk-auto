// 写请求派发前的只读失败回归：平台零写入时归一成 WriteNotDispatched（不设 uncertainWrite），且不发任何 check/save。
import test from "node:test";
import assert from "node:assert/strict";

import { ensureItineraryApi } from "../../src/main/automation/ctrip/itinerary-api.ts";
import { WriteNotDispatchedError } from "../../src/main/automation/automation.main/automation.main.errors.ts";
import { baseProductNoHotel, callLog, makeFakePage, makeHandlers } from "./itinerary-api.test-helpers.ts";

const WRITE_ENDPOINTS = /checkTourDaily|saveTourDailyDetail|saveProductTourInfo/;

function installStub(gatewayFailPath: string) {
  const prevDoc = (globalThis as any).document;
  const prevFetch = globalThis.fetch;
  const handlers = makeHandlers({ readbackOverrides: { hotelName: () => "" } });
  (globalThis as any).document = { cookie: "GUID=GUID-VALUE" };
  globalThis.fetch = (async (input: any, init?: any) => {
    const path = new URL(String(input)).pathname;
    callLog.push({ endpoint: path, body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (path === gatewayFailPath) return new Response("<html><body>502 Bad Gateway</body></html>", { status: 502 });
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const handler = handlers[path];
    const payload = handler ? handler(body) : { ResponseStatus: { Ack: "Failure", Errors: [{ Message: `no handler: ${path}` }] } };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return () => {
    if (prevFetch === undefined) delete (globalThis as any).fetch; else globalThis.fetch = prevFetch;
    if (prevDoc === undefined) delete (globalThis as any).document; else (globalThis as any).document = prevDoc;
  };
}

test("写前只读查询网关失败（HTTP 502）：抛 WriteNotDispatched，不误判成不确定写入，不发任何写请求", async () => {
  callLog.length = 0;
  const restore = installStub("/restapi/soa2/15638/getProductTourInfoList");
  try {
    await assert.rejects(
      () => ensureItineraryApi(makeFakePage() as any, baseProductNoHotel as any, "83636958"),
      (error: unknown) => {
        assert.ok(error instanceof WriteNotDispatchedError, `应为 WriteNotDispatchedError，实际：${error}`);
        assert.equal((error as { writeDispatched: boolean }).writeDispatched, false);
        assert.equal((error as { uncertainWrite?: boolean }).uncertainWrite ?? false, false);
        return true;
      },
    );
    assert.equal(callLog.some((call) => WRITE_ENDPOINTS.test(call.endpoint)), false, "写前失败不应发出任何写请求");
  } finally {
    restore();
  }
});

test("checkTourDaily 已派发后网关失败：结果不明，不得归一成 WriteNotDispatched，也不得重发写请求", async () => {
  callLog.length = 0;
  const restore = installStub("/restapi/soa2/15638/checkTourDaily");
  try {
    await assert.rejects(
      () => ensureItineraryApi(makeFakePage() as any, baseProductNoHotel as any, "83636958"),
      (error: unknown) => {
        assert.ok(!(error instanceof WriteNotDispatchedError), `写请求已派发后不得判零写入，实际：${error}`);
        assert.match((error as Error).message, /失败：HTTP 502/);
        return true;
      },
    );
    assert.equal(callLog.filter((call) => /checkTourDaily|saveTourDailyDetail/.test(call.endpoint)).length <= 1, true,
      "写入端点结果不明时不得重发");
  } finally {
    restore();
  }
});

test("写前只读查询连续返回网关页（非 JSON）：重试后归一成 WriteNotDispatched，可安全重试", async () => {
  callLog.length = 0;
  const prevDoc = (globalThis as any).document;
  const prevFetch = globalThis.fetch;
  const handlers = makeHandlers({ readbackOverrides: { hotelName: () => "" } });
  (globalThis as any).document = { cookie: "GUID=GUID-VALUE" };
  globalThis.fetch = (async (input: any, init?: any) => {
    const path = new URL(String(input)).pathname;
    callLog.push({ endpoint: path, body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (path === "/restapi/soa2/15638/getProductTourInfoList") {
      return new Response("<html><body>系统繁忙</body></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const handler = handlers[path];
    const payload = handler ? handler(body) : { ResponseStatus: { Ack: "Failure", Errors: [{ Message: `no handler: ${path}` }] } };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await assert.rejects(
      () => ensureItineraryApi(makeFakePage() as any, baseProductNoHotel as any, "83636958"),
      (error: unknown) => {
        assert.ok(error instanceof WriteNotDispatchedError, `应为 WriteNotDispatchedError，实际：${error}`);
        assert.equal((error as { uncertainWrite?: boolean }).uncertainWrite ?? false, false);
        return true;
      },
      );
    assert.equal(callLog.some((call) => WRITE_ENDPOINTS.test(call.endpoint)), false, "写前失败不应发出任何写请求");
  } finally {
    if (prevFetch === undefined) delete (globalThis as any).fetch; else globalThis.fetch = prevFetch;
    if (prevDoc === undefined) delete (globalThis as any).document; else (globalThis as any).document = prevDoc;
  }
});
