// postSoa 对「返回无效 JSON」的只读退避重试与写入幂等保护回归。
import test from "node:test";
import assert from "node:assert/strict";

import {
  GET_DAILY_TEMPLATE_URL,
  SAVE_TOUR_DAILY_URL,
  SOHEAD,
  postSoa,
} from "../../src/main/automation/ctrip/itinerary-api/transport.ts";

type FetchArgs = Parameters<typeof fetch>;

function makeFakePage() {
  return {
    async evaluate<T, A = unknown>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T> {
      return await fn(arg);
    },
  };
}

function installFetch(responder: (url: string) => { status: number; body: string; json?: boolean }) {
  const prevDoc = (globalThis as any).document;
  const prevFetch = globalThis.fetch;
  const calls: string[] = [];
  (globalThis as any).document = { cookie: "GUID=GUID-VALUE" };
  globalThis.fetch = (async (input: FetchArgs[0]) => {
    const url = String(input);
    calls.push(new URL(url).pathname);
    const r = responder(url);
    return new Response(r.body, {
      status: r.status,
      headers: { "content-type": r.json === false ? "text/html" : "application/json" },
    });
  }) as typeof fetch;
  return {
    calls,
    restore() {
      if (prevFetch === undefined) delete (globalThis as any).fetch; else globalThis.fetch = prevFetch;
      if (prevDoc === undefined) delete (globalThis as any).document; else (globalThis as any).document = prevDoc;
    },
  };
}

const ok = JSON.stringify({ ResponseStatus: { Ack: "Success", Errors: [] }, template: { templateId: 3 } });
const htmlGateway = "<!DOCTYPE html><html><body>系统繁忙，请稍后再试</body></html>";

test("只读模板查询返回非 JSON：退避重试，后续恢复后成功返回 payload", async () => {
  let n = 0;
  const stub = installFetch(() => {
    n += 1;
    return n < 3 ? { status: 200, body: htmlGateway, json: false } : { status: 200, body: ok };
  });
  try {
    const { payload } = await postSoa(makeFakePage() as any, GET_DAILY_TEMPLATE_URL, { templateId: 3, contentType: "json" }, "VBK 行程模板查询");
    assert.equal((payload as any).ResponseStatus.Ack, "Success");
    assert.equal(stub.calls.filter((p) => p === "/restapi/soa2/20049/getDailyTemplateDetail").length, 3);
  } finally {
    stub.restore();
  }
});

test("只读查询连续 3 次非 JSON：抛瞬时网关异常，不误报鉴权或写入", async () => {
  const stub = installFetch(() => ({ status: 200, body: htmlGateway, json: false }));
  try {
    await assert.rejects(
      () => postSoa(makeFakePage() as any, GET_DAILY_TEMPLATE_URL, { templateId: 3, contentType: "json" }, "VBK 行程模板查询"),
      /连续 3 次返回无效 JSON（疑似平台瞬时网关异常）/,
    );
    assert.equal(stub.calls.length, 3);
  } finally {
    stub.restore();
  }
});

test("写入端点返回非 JSON：结果不明，不得重发，立即抛「返回无效 JSON」", async () => {
  const stub = installFetch(() => ({ status: 200, body: htmlGateway, json: false }));
  try {
    await assert.rejects(
      () => postSoa(makeFakePage() as any, SAVE_TOUR_DAILY_URL, { head: SOHEAD, tourInfo: {} }, "VBK 行程保存"),
      /返回无效 JSON/,
    );
    assert.equal(stub.calls.length, 1);
  } finally {
    stub.restore();
  }
});
