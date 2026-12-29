// 验证实际恢复交接不可绕过已批准版本或已放弃的任务。
import assert from "node:assert/strict";
import test from "node:test";
import { AgentCore } from "../../src/main/agent/core.js";
import { agentProductVersion, recoverEquivalentApproval } from "../../src/main/agent/integration-gates.js";
import type { AgentSnapshot, ProductDetail } from "../../src/shared/contracts.js";

const product = { id: "p", product: { commercial: { pricing: { adult: 1000 } } } } as ProductDetail;
const version = agentProductVersion(product);
const otherVersion = agentProductVersion({ product: { commercial: { pricing: { adult: 2000 } } } });

function fixture(productVersion: string) {
  let snapshot: AgentSnapshot = { localProductId: product.id,
    run: { id: "run", status: "paused", intentVersion: "intent", createdAt: "x", updatedAt: "x" },
    events: [
      { id: "read", runId: "run", type: "tool_result", content: JSON.stringify(product), createdAt: "x" },
      { id: "approve", runId: "run", type: "approval", content: "确认", createdAt: "x", data: {
        approval: { id: "a", accountKey: "account", intentVersion: "intent", status: "approved",
          scope: ["vbk.write_phase:basic"], summary: "录入", createdAt: "x", productVersion },
      } },
    ] };
  let handoffs = 0;
  const core = new AgentCore({
    tools: [], model: { complete: async () => ({ content: "等待重新确认" }) },
    accountFor: async () => ({ accountKey: "account", productVersion: version }),
    recoverApproval: async (_, value) => recoverEquivalentApproval(product, value),
    handoffApprovedWorkflow: () => { handoffs++; return true; },
  }, { getAgentSnapshot: () => structuredClone(snapshot), saveAgentSnapshot: value => { snapshot = structuredClone(value); } });
  return { core, snapshot: () => snapshot, handoffs: () => handoffs };
}

test("审批前读过的旧价格不能覆盖实际已批准价格，未知版本也不得迁移", async () => {
  assert.notEqual(version, otherVersion);
  for (const approved of [otherVersion, "unknown-version", version]) {
    const state = fixture(approved);
    await state.core.resume(product.id);
    await state.core.idle(product.id);
    assert.equal(state.handoffs(), approved === version ? 1 : 0, approved);
  }
});

test("已批准任务被放弃后，新任务的继续指令不能跨越放弃事件复用授权", async () => {
  const state = fixture(version);
  await state.core.abandon(product.id);
  const snapshot = state.snapshot();
  snapshot.run = { ...snapshot.run!, id: "new", intentVersion: "new", status: "failed" };
  snapshot.events.push({ id: "retry", runId: "new", type: "user", content: "继续", createdAt: "y" });
  await state.core.resume(product.id);
  await state.core.idle(product.id);
  assert.equal(state.handoffs(), 0);
});
