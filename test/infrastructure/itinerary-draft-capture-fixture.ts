// 模拟行程草稿抓取所需的调试器、接口地址和保存请求。
import assert from "node:assert/strict";
import type { DebuggerTarget } from "../../src/main/infrastructure/itinerary-draft-capture.js";

export class FakeDebugger implements DebuggerTarget {
  attached = false;
  enabled = false;
  failEnable = false;
  detached = 0;
  private listeners = new Set<(event: unknown, method: string, params: unknown) => void>();
  isAttached() { return this.attached; }
  attach() { this.attached = true; }
  detach() { this.attached = false; this.detached += 1; }
  private responses = new Map<string, { body: string; base64Encoded?: boolean }>();
  async sendCommand(command: string, params?: Record<string, unknown>) {
    if (command === "Network.enable") {
      if (this.failEnable) throw new Error("Network enable failed");
      this.enabled = true;
      return {};
    }
    assert.equal(command, "Network.getResponseBody");
    return this.responses.get(String(params?.requestId)) ?? { body: "{}" };
  }
  on(_event: "message", listener: (event: unknown, method: string, params: unknown) => void) { this.listeners.add(listener); }
  removeListener(_event: "message", listener: (event: unknown, method: string, params: unknown) => void) { this.listeners.delete(listener); }
  emit(requestId: string, url: string, body: unknown) {
    for (const listener of this.listeners) listener({}, "Network.requestWillBeSent", { requestId, request: { url, postData: JSON.stringify(body) } });
  }
  emitRaw(requestId: string, url: string, postData: string) {
    for (const listener of this.listeners) listener({}, "Network.requestWillBeSent", { requestId, request: { url, postData } });
  }
  finish(requestId: string, response: unknown, base64Encoded = false) {
    const text = JSON.stringify(response);
    this.responses.set(requestId, {
      body: base64Encoded ? Buffer.from(text, "utf8").toString("base64") : text,
      ...(base64Encoded ? { base64Encoded: true } : {}),
    });
    for (const listener of this.listeners) listener({}, "Network.loadingFinished", { requestId });
  }
  listenerCount() { return this.listeners.size; }
}

export const endpoints = {
  check: "https://online.ctrip.com/restapi/soa2/15638/checkTourDaily",
  detail: "https://online.ctrip.com/restapi/soa2/20049/saveTourDailyDetail.json",
  association: "https://online.ctrip.com/restapi/soa2/15638/saveProductTourInfo",
  relatedCopy: "https://online.ctrip.com/restapi/soa2/20049/copyTourInfoForDraft.json",
  unrelated: "https://online.ctrip.com/restapi/soa2/20049/otherProductMutation",
};
export const target = (debuggerApi: FakeDebugger) => ({ debugger: debuggerApi });
export const body = (productId: string | number) => ({
  saveType: 3,
  tourInfo: {
    productId, tourInfoId: 11, draftTourInfoId: 12, auditTourInfoId: 13,
    auditTourInfoStatus: "pending", draftTourInfoStatus: "saved", auditStatus: "pending",
    cookie: "must-not-capture", headers: { authorization: "must-not-capture" }, nested: { secret: "must-not-capture" },
  },
});
