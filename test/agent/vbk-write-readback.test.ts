// 使用固定 VBK 响应核对通用智能体的锁内复核、写入次数与失败收据。
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { createAgentRuntime } from "../../src/main/agent-runtime/index.js";
import { buildVbkWritePortFromContext } from "../../src/main/agent-workspace/vbk-write-adapter.js";
import { ProductWorkflowCoordinator } from "../../src/main/application/product-workflow-coordinator.js";
import { agentProductVersion } from "../../src/main/agent/integration-gates.js";
import { ITINERARY_REVIEW_UNLOCK_SCOPE } from "../../src/shared/itinerary-review-approval.js";
import type { MainIpcContext } from "../../src/main/ipc/context.js";

const account = "vbk_671205";
const product = {
  sales: { productForm: "privateTour" },
  basicInfo: { days: 2, nights: 1, meetingCity: "太原", destinationCity: "太原", province: "山西",
    subtitle: "晋祠+古城2日私家团｜木构与壁画探访", supplierProductName: "太原2日", supplierProductCode: "CODE" },
  operations: { advanceBooking: { days: 1, time: "18:00" },
    bookingControls: { butler: { contactCardId: 6, providerId: 1, displayName: "管家" } } },
  itinerary: [{ day: 1, title: "游览", spots: [{ name: "晋祠", poiId: 2, ticketType: { key: 1 } }] }],
};

function setup(t: test.TestContext) {
  const data = mkdtempSync(join(tmpdir(), "vbk-agent-readback-"));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const db = new VbkDatabase(data);
  const ownerUserId = 42;
  const threadId = db.createAgentThread(ownerUserId, { title: "回读" }).id;
  const state = { ready: true, account, remoteId: 1, writes: 0, calls: 0, modelCalls: 0,
    drift: "", invalidateAfterLookup: false, readFails: false, denyWrites: false };
  const workflows = new ProductWorkflowCoordinator();
  const now = new Date().toISOString();
  const snapshot = {
    localProductId: "local", run: { id: "run", status: "completed", intentVersion: "intent" },
    events: [{ type: "approval", runId: "run", data: { approval: {
      id: "approved", accountKey: account, intentVersion: "intent", status: "approved",
      scope: ["vbk.write_phase:basic", ITINERARY_REVIEW_UNLOCK_SCOPE], itineraryReviewUnlockAuthorized: true,
      productVersion: agentProductVersion({ product }), createdAt: now,
    } } }],
  };
  let saved: Record<string, any> | undefined;
  const page = { nativeOnly: true, vbkSessionFetch: async (request: any) => {
    assert.equal(workflows.activeWorkflow("local"), "automation");
    state.calls++;
    const endpoint = request.endpoint.split("/").at(-1);
    let payload;
    switch (endpoint) {
      case "getProductBaseInfo":
        if (state.readFails) throw new Error("基本信息不可读");
        payload = saved ? {
          ...saved,
          baseInfo: { ...saved.baseInfo, ...(state.drift ? { [state.drift]: "错误" } : {}) },
          bookingControls: saved.bookingControl, nameAreas: saved.nameAreaRules,
        } : {
          baseInfo: { productId: state.remoteId, vendorId: 1, mainName: "旧标题" },
          bookingControls: { forChild: "T", localInfoID: 3, vendorComplainContactId: 11,
            vendorBookingContactId: 12, vendorBookingEmergencyContactId: 13 },
          meta: { nameJoinRuleDto: { pattern: "私家团" } },
        };
        break;
      case "getProviderLocalInfo": payload = { localInfoDtos: [{ localInfoID: 3, localInfoName: "地接社", active: "T" }] }; break;
      case "suggestDepartureCity": payload = { cities: [{ cityId: 1, cityName: "太原", provinceName: "山西", countryId: 1, countryName: "中国" }] }; break;
      case "getProductLinesByDestinationCityId":
        if (state.invalidateAfterLookup) state.ready = false;
        payload = { productLineDtos: [] };
        break;
      case "getExtNumberList": payload = { extNumberDtos: [{ extNumberId: 5, extNumber: "400-test" }] }; break;
      case "searchProviderContactCardList": payload = { contactCardList: [{ contactCardId: 6, contactCardName: "管家" }] }; break;
      case "saveProductBaseInfo": state.writes++; saved = request.body; payload = {}; break;
      default: throw new Error(`unexpected ${endpoint}`);
    }
    return { status: 200, payload: { ResponseStatus: { Ack: "Success" }, ...payload }, durationMs: 1, ctx: {} };
  } };
  const context = {
    productWorkflows: workflows,
    db: {
      getProduct: () => ({ id: "local", productId: "1", vbkAccount: account, product }),
      readLocalProductState: () => ({ ownerUserId }),
      getAgentSnapshot: () => snapshot,
      getAccountFixedInfo: () => ({ values: { servicePhone: "400-test" } }),
      getItineraryReviewUnlockState: () => ({
        localProductId: "local", status: "verified", productId: "1", accountKey: account,
        agentRunId: "run", approvalId: "approved", tourInfoId: "tour",
        receipt: { verified: true, productId: "1", tourInfoId: "tour" },
      }),
    },
    getExtensionUserId: () => ownerUserId,
    readiness: () => ({ ready: state.ready, issues: [] }),
    desktopAccess: {
      assertAllowed: async () => { if (state.denyWrites) throw new Error("禁止写入"); },
      currentAccountKey: () => account,
    },
    browser: { status: async () => ({ loggedIn: true, loginAccount: state.account }), page: async () => page },
  } as unknown as MainIpcContext;
  const { runs } = createAgentRuntime(db, { skills: [], vbkWrite: buildVbkWritePortFromContext(context) });
  const common = {
    ownerUserId, threadId, history: [], intent: "写入",
    provider: async () => ({
      systemPrompt: "",
      model: { complete: async () => ++state.modelCalls === 1
        ? { toolCalls: [{ id: "write", name: "vbk.product.basicInfo", arguments: { productId: "local" } }] }
        : { content: "结束" } },
    }),
  };
  return { state, runs, common, async approve() {
    const run = await runs.start(common);
    assert.equal(run.status, "waiting_approval");
    assert.equal(state.calls, 0);
    const input = { ...common, toolCallId: runs.snapshot(common).approval!.toolCallId, scope: "once" as const };
    await runs.approve(input);
    return input;
  } };
}

test("有效许可在锁内通过真实基本信息组装、写入及回读，仅提交一次", async t => {
  const { state, approve, runs, common } = setup(t);
  await approve();
  const result = runs.snapshot(common);
  assert.equal(result.receipts[0].status, "succeeded", result.receipts[0].result);
  assert.match(result.receipts[0].before ?? "", /旧标题/);
  assert.equal(state.writes, 1);
});

for (const change of [{ account: "other" }, { invalidateAfterLookup: true }, { remoteId: 2 }, { readFails: true }, { denyWrites: true }]) {
  test(`写入前发生 ${JSON.stringify(change)} 时阻断，不以核查结果冒充成功`, async t => {
    const { state, approve, runs, common } = setup(t);
    Object.assign(state, change);
    await approve();
    assert.equal(state.writes, 0);
    assert.equal(runs.snapshot(common).receipts[0].status, "failed");
  });
}

for (const field of ["travelDays", "masterDepartureCityName", "phone400", "vendorProductCode", "providerProductName"]) {
  test(`同标题但 ${field} 不一致时保持待核查，恢复后只读核验`, async t => {
    const { state, approve, runs, common } = setup(t);
    state.drift = field;
    const input = await approve();
    const halted = runs.snapshot(common);
    assert.equal(halted.run?.status, "uncertain", halted.receipts[0].result);
    assert.equal(halted.receipts[0].status, "uncertain");
    assert.equal(state.modelCalls, 1);
    state.drift = "";
    state.denyWrites = true;
    state.account = "other";
    await assert.rejects(runs.reconcile(input), /登录账号/);
    state.account = account;
    assert.equal((await runs.reconcile(input)).receipt.status, "succeeded");
    assert.equal(state.writes, 1);
  });
}
