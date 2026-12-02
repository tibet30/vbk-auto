// 回归：已授权录入卡在国家名城市时，继续必须交回 Agent 改城市，不能原样重放确定性录入。
import assert from "node:assert/strict";
import test from "node:test";
import { AgentCore } from "../../src/main/agent/core.js";
import type { AgentApproval, AgentSnapshot } from "../../src/shared/contracts.js";

function harness(fields: string[]) {
  const approval: AgentApproval = { id: "old-approval", accountKey: "fixture", productVersion: "same-version", intentVersion: "old-intent",
    scope: ["vbk.write_phase:basic"], summary: "旧授权", status: "approved", createdAt: "t" };
  let snapshot: AgentSnapshot = { localProductId: "product", run: { id: "old-run", intentVersion: "old-intent", status: "paused", createdAt: "t", updatedAt: "t" },
    events: [{ id: "approved", runId: "old-run", type: "approval", content: "已批准", createdAt: "t", data: { approval } }] };
  let handoffs = 0;
  let fixed = false;
  let prompts: string[] = [];
  const core = new AgentCore({
    model: { complete: async (input: unknown) => {
      prompts.push(JSON.stringify(input));
      return fixed ? { content: "城市已改成莫斯科" } : { toolCalls: [{ id: "fix", name: "fix_city", arguments: {} }] };
    } },
    tools: [{ name: "fix_city", description: "fix", parameters: {}, write: true, requiresApproval: false,
      execute: async () => { fixed = true; return { content: "已改成莫斯科", data: { productVersion: "moscow" } }; } }],
    accountFor: async () => ({ accountKey: "fixture", productVersion: fixed ? "moscow" : "same-version" }),
    countryNameCityFields: () => (fixed ? [] : fields),
    requiresCompletionVerification: () => true,
    finishVerified: async () => ({ verified: false, finalApproval: { scope: approval.scope, summary: "莫斯科方案待审批" } }),
    handoffApprovedWorkflow: () => { handoffs++; return true; },
  }, { getAgentSnapshot: () => structuredClone(snapshot), saveAgentSnapshot: value => { snapshot = structuredClone(value); } });
  return { core, snapshot: () => snapshot, handoffs: () => handoffs, prompts: () => prompts, fixed: () => fixed };
}

test("城市是国家名：继续时作废旧授权，交回 Agent 改城市，不重放录入", async () => {
  const h = harness(["basicInfo.meetingCity", "operations.pickupCity"]);
  await h.core.resume("product");
  await h.core.idle("product");
  const snapshot = h.snapshot();
  assert.equal(h.fixed(), true);
  assert.equal(h.handoffs(), 0);
  assert.notEqual(snapshot.run?.id, "old-run");
  assert.equal((snapshot.events[0]!.data?.approval as AgentApproval).status, "invalidated");
  assert.equal(snapshot.run?.status, "waiting_approval");
  assert.equal(snapshot.pendingApproval?.productVersion, "moscow");
  assert.ok(snapshot.events.some((event) => event.data?.countryNameCityRecovery === true && event.content.includes("basicInfo.meetingCity")));
});

test("城市是具体城市：已授权录入照常从确定性检查点恢复", async () => {
  const h = harness([]);
  await h.core.resume("product");
  assert.equal(h.handoffs(), 1);
  assert.equal(h.fixed(), false);
  assert.equal(h.snapshot().run?.id, "old-run");
});
