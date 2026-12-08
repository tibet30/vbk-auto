// itinerary 写前零写入的 uncertainWrite 恢复回归：远端行程关联列表为空时判可重试，有草稿时保持不可重试。
import assert from "node:assert/strict";
import test from "node:test";
import { reconcileUncertainAgentWrite } from "../../src/main/agent/integration-setup/reconcile-uncertain-write.js";
import {
  clearRouteHandlers,
  installFetchStub,
  makeFakePage,
  resetCallLog,
  routeHandlers,
  uninstallFetchStub,
} from "../automation/itinerary-api.test-helpers.ts";

const localProductId = "85643b12-c1d3-498d-8eca-3427bb9f98e9";
const productId = "83636958";
const TOUR_INFO_LIST = "/restapi/soa2/15638/getProductTourInfoList";

test.beforeEach(() => {
  resetCallLog();
  installFetchStub();
});
test.afterEach(() => clearRouteHandlers());
test.after(() => uninstallFetchStub());

function run(tourInfos: unknown[]) {
  routeHandlers[TOUR_INFO_LIST] = () => ({
    ResponseStatus: { Ack: "Success", Errors: [] }, templateId: 3, tourInfos,
  });
  const context = {
    db: {
      runProductTransaction: (work: () => unknown) => work(),
      getItineraryReviewUnlockState: () => undefined,
      getProduct: () => ({ id: localProductId, productId, vbkAccount: "vbk_2405770" }),
      getAgentSnapshot: () => ({ run: { id: "run-1" }, events: [] }),
      saveItineraryReviewUnlockState: () => {},
      recordResourceObservation: () => {},
    },
    productWorkflows: { runVbkPageExclusive: async (work: () => Promise<unknown>) => work() },
    browser: {
      status: async () => ({ loggedIn: true, loginAccount: "vbk_2405770" }),
      requestPage: async () => makeFakePage(),
    },
  } as any;
  return reconcileUncertainAgentWrite(context)(localProductId, {
    toolCallId: "phase:itinerary", message: "VBK 行程模板查询返回无效 JSON",
  });
}

test("远端行程关联列表为空：确认写入前失败、零远端草稿，判可重试", async () => {
  const result = await run([]);
  assert.equal(result.reconciled, false);
  assert.equal(result.retryable, true);
  assert.match(result.message ?? "", /行程关联列表为空|未形成任何远端草稿/);
});

test("远端已存在行程草稿：不能判零写入，保持不可自动重试", async () => {
  const result = await run([{ tourInfoId: "420282192824975390", draftTourInfoId: "417899634191761447", main: true, sort: 0, productId: Number(productId) }]);
  assert.equal(result.reconciled, false);
  assert.notEqual(result.retryable, true);
  assert.match(result.message ?? "", /不会以旧确认自动重试/);
});

test("VBK 停在别的账号：列表为空也不能判零写入，保持不可自动重试", async () => {
  routeHandlers[TOUR_INFO_LIST] = () => ({ ResponseStatus: { Ack: "Success", Errors: [] }, templateId: 3, tourInfos: [] });
  const context = {
    db: {
      runProductTransaction: (work: () => unknown) => work(),
      getItineraryReviewUnlockState: () => undefined,
      getProduct: () => ({ id: localProductId, productId, vbkAccount: "vbk_2405770" }),
      getAgentSnapshot: () => ({ run: { id: "run-1" }, events: [] }),
      saveItineraryReviewUnlockState: () => {},
      recordResourceObservation: () => {},
    },
    productWorkflows: { runVbkPageExclusive: async (work: () => Promise<unknown>) => work() },
    browser: {
      status: async () => ({ loggedIn: true, loginAccount: "vbk_9999999" }),
      requestPage: async () => makeFakePage(),
    },
  } as any;
  const result = await reconcileUncertainAgentWrite(context)(localProductId, {
    toolCallId: "phase:itinerary", message: "VBK 行程模板查询返回无效 JSON",
  });
  assert.equal(result.retryable, undefined);
  assert.match(result.message ?? "", /不会以旧确认自动重试/);
});
