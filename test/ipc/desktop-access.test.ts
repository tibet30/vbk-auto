// 验证真实主进程注册的 AI 与录入入口先检查白名单，拒绝时不调用业务动作。
import assert from "node:assert/strict";
import test from "node:test";
import type { MainIpcContext } from "../../src/main/ipc/context.js";
import { installElectronFixture, invoke } from "./electron-main-fixture.js";

const id = "6819c030-7d4f-4f62-8350-30fcbc911abb";

test("桌面使用授权覆盖继续规划、生成封面、通用智能体与独立录入入口", async t => {
  installElectronFixture(t);
  const { registerAgentIpc } = await import("../../src/main/ipc/agent-ipc.js");
  const { registerAgentWorkspaceIpc } = await import("../../src/main/ipc/agent-workspace-ipc.js");
  const { registerRemoteProductIpc } = await import("../../src/main/ipc/remote-product-ipc.js");
  const { registerBrowserAutomationIpc } = await import("../../src/main/ipc/browser-automation-ipc.js");
  const { registerHotelDraftRetryIpc } = await import("../../src/main/ipc/hotel-draft-retry-ipc.js");
  const { registerItineraryReviewUnlockIpc } = await import("../../src/main/ipc/itinerary-review-unlock-ipc.js");
  const { AgentWorkspaceService } = await import("../../src/main/agent-workspace/service.js");
  const { HotelDraftRetry } = await import("../../src/main/operations/hotel-draft-retry.js");
  const { ItineraryReviewUnlock } = await import("../../src/main/operations/itinerary-review-unlock.js");

  let allowed = false;
  const calls: string[] = [];
  const action = (name: string) => async () => {
    calls.push(name);
    return { localProductId: id, run: null, events: [] };
  };
  t.mock.method(AgentWorkspaceService.prototype, "recover", () => ({ runs: 0, toolCalls: 0 }));
  for (const method of ["send", "resume", "approve", "reject", "cancel", "reconcile"] as const) {
    t.mock.method(AgentWorkspaceService.prototype, method, action("workspace." + method));
  }
  t.mock.method(HotelDraftRetry.prototype, "execute", action("hotel.execute"));
  t.mock.method(ItineraryReviewUnlock.prototype, "execute", action("review.execute"));
  const context = {
    desktopAccess: {
      async assertAllowed(label: string) {
        assert.ok(label.trim());
        calls.push("check");
        if (!allowed) throw new Error("未获桌面授权");
      },
    },
    getExtensionUserId: () => 42,
    db: {
      getProduct: () => ({ id }),
      getWorkflowTask: () => ({ id, localProductId: id }),
      readLocalProductState: () => ({ ownerUserId: 42 }),
    },
    agentCore: { resume: action("agent.resume"), send: action("agent.send"), pause: action("agent.pause"), get: action("agent.get") },
    resumeProductTask: action("tasks.resume"),
    automation: { executeApprovedWorkflow: action("automation.execute") },
    productWorkflows: { runExclusive: action("cover.generate") },
    emitProduct() { calls.push("emitProduct"); },
  } as unknown as MainIpcContext;

  registerAgentIpc(context);
  registerAgentWorkspaceIpc(context);
  registerRemoteProductIpc(context);
  registerBrowserAutomationIpc(context);
  registerHotelDraftRetryIpc(context);
  registerItineraryReviewUnlockIpc(context);

  const protectedActions = [
    ["agent:resume", [id], ["agent.resume"]],
    ["workflowTasks:resume", [id, "from_error"], ["tasks.resume"]],
    ["automation:continueApproved", [id], ["automation.execute"]],
    ["automation:saveHotelDraftRetry", [id], ["hotel.execute"]],
    ["automation:executeItineraryReviewUnlock", [id], ["review.execute"]],
    ["cover:generate", [id], ["cover.generate", "emitProduct", "agent.send"]],
    ["agentWorkspace:send", [id, "继续"], ["workspace.send"]],
    ["agentWorkspace:approve", [id, "tool-id", "once"], ["workspace.approve"]],
    ["agentWorkspace:resume", [id], ["workspace.resume"]],
  ] as const;

  for (const [channel, args, effects] of protectedActions) {
    await t.test(channel, async () => {
      calls.length = 0;
      allowed = false;
      await assert.rejects(invoke(channel, ...args), /未获桌面授权/);
      assert.deepEqual(calls, ["check"]);
      calls.length = 0;
      allowed = true;
      await invoke(channel, ...args);
      assert.deepEqual(calls, ["check", ...effects]);
    });
  }
  await t.test("未授权时仍可查看、暂停、取消、拒绝和只读核查", async () => {
    allowed = false;
    calls.length = 0;
    await invoke("agent:get", id);
    await invoke("agent:pause", id);
    await invoke("agentWorkspace:cancel", id);
    await invoke("agentWorkspace:reject", id, "tool-id");
    await invoke("agentWorkspace:reconcile", id, "tool-id");
    assert.deepEqual(calls, ["agent.get", "agent.pause", "workspace.cancel", "workspace.reject", "workspace.reconcile"]);
  });
});
