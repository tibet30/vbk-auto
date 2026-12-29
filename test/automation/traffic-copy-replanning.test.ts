// 交通子产品并行时，任一子产品退回规划都必须拦住同批后续请求并等待在途调用结束。
import test from "node:test";
import assert from "node:assert/strict";
import { ItineraryCopyReplanningError } from "../../src/main/automation/automation.main/itinerary-copy-safety.js";
import { runTrafficItineraryCopyRepair } from "../../src/main/automation/ctrip/traffic-line/itinerary-copy-repair.js";
import { ensureTrafficLineApi } from "../../src/main/automation/ctrip/traffic-line/main.js";

const endpointPlan = {
  arrivalCity: "成都", departureCity: "成都", resolvedAt: "2026-09-19T09:00:00.000Z",
  flight: {
    arrival: { code: "TFU", name: "天府国际机场" },
    departure: { code: "TFU", name: "天府国际机场" },
  },
  train: {
    arrival: { code: "CN001ICW", name: "成都东", resourceKey: "28" },
    departure: { code: "CN001ICW", name: "成都东", resourceKey: "28" },
  },
};

for (const nativeOnly of [true, false]) {
  test(`${nativeOnly ? "原生" : "页面"}会话退回规划后不再发起同批子产品保存`, async () => {
    const trace: string[] = [];
    const stop = new ItineraryCopyReplanningError("子产品不能改变服务含项。");
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const request = async ({ endpoint }: { endpoint: string }) => {
      const method = endpoint.split("/").at(-1)!;
      trace.push(method);
      if (method !== "getPackageProductDetail") throw new Error("不应提交同批子产品");
      if (trace.length === 2) {
        setImmediate(release);
        throw stop;
      }
      await wait;
      trace.push("readback");
      return { status: 200, payload: { ResponseStatus: { Ack: "Success", Errors: [] },
        generalInfoDto: { keep: true }, subLineInfoDto: {} }, durationMs: 1, ctx: {} };
    };
    const page = {
      nativeOnly,
      vbkSessionGetText: async () => ({ status: 200, text: '<script>window.__INITIAL_STATE__ = {"childList":[]};</script>' }),
      vbkSessionFetch: request,
      evaluate: (_fn: unknown, input: { endpoint: string }) => request(input),
    };
    await assert.rejects(ensureTrafficLineApi(page as never, "1", {
      enabled: true, variants: ["flightRoundTrip", "trainRoundTrip"],
    }, {
      itinerary: [{ spots: [{ city: "成都" }] }], endpointPlan,
    }), error => error === stop);
    assert.deepEqual(trace, ["getPackageProductDetail", "getPackageProductDetail", "readback"]);
  });
}

test("同批子产品退回规划后，迟到的模型返回不能落库或重试", async () => {
  const trace: string[] = [];
  const controller = new AbortController();
  const stop = new ItineraryCopyReplanningError("其他子产品含项发生变化。");
  const detail = { tourDailyDescriptions: [{ subDesc: "首次到访成都" }] };
  await assert.rejects(runTrafficItineraryCopyRepair({
    detail,
    repair: {
      signal: controller.signal,
      rewrite: async ({ targets }) => {
        controller.abort(stop);
        return {
          reply: "", questions: [], researchTasks: [],
          patch: [{ op: "replace", path: targets[0]!.path, value: "初到成都" }],
        };
      },
      onRepaired: () => trace.push("learn"),
    },
    execute: async () => {
      trace.push("check");
      throw new Error("校验子产品行程交通失败（Ack=Failure）：非法关键词：首次");
    },
  }), error => error === stop);
  assert.deepEqual(trace, ["check"]);
  assert.equal(detail.tourDailyDescriptions[0].subDesc, "首次到访成都");
});
