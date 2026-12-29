// 验证应用重启时未确认的外部写入及遗漏的同组工具调用如何恢复。
import assert from "node:assert/strict";
import test from "node:test";
import { AgentCore } from "../../src/main/agent/core.js";
import type { AgentCoreDependencies, AgentModelMessage } from "../../src/main/agent/types.js";
import type { AgentSnapshot } from "../../src/shared/contracts.js";

test("restart treats a dispatched external write without a result as uncertain and never replays it", async () => {
  let stored: AgentSnapshot | undefined = {
    localProductId: "restart-write",
    run: { id: "run", status: "running", createdAt: "x", updatedAt: "x", intentVersion: "intent" },
    events: [
      { id: "user", runId: "run", type: "user", createdAt: "x", content: "write" },
      { id: "call", runId: "run", type: "tool_call", createdAt: "x", content: "write", data: { toolCallId: "write-1", name: "write", arguments: {} } },
      { id: "dispatch", runId: "run", type: "status", createdAt: "x", content: "dispatched",
        data: { writeDispatch: true, toolCallId: "write-1", name: "write", arguments: {} } },
    ],
  };
  let modelCalls = 0;
  let writes = 0;
  const deps: AgentCoreDependencies = {
    model: { complete: async () => { modelCalls += 1; return { toolCalls: [{ id: "write-1", name: "write", arguments: {} }] }; } },
    tools: [{ name: "write", description: "write", parameters: { type: "object" }, write: true,
      execute: async () => { writes += 1; return { content: "written" }; } }],
    accountFor: async () => ({ accountKey: "account", productVersion: "version" }),
  };
  const core = new AgentCore(deps, {
    getAgentSnapshot: () => stored,
    saveAgentSnapshot: (snapshot) => { stored = structuredClone(snapshot); },
  });
  const recovered = await core.get("restart-write");
  assert.equal(recovered.run?.status, "paused");
  assert.equal(recovered.uncertainWrite?.toolCallId, "write-1");
  await core.resume("restart-write");
  await core.idle("restart-write");
  assert.equal((await core.get("restart-write")).run?.status, "paused");
  assert.equal(modelCalls, 0);
  assert.equal(writes, 0);
});

test("restart reconciles the dispatched write but does not complete an omitted read", async () => {
  let stored: AgentSnapshot | undefined = {
    localProductId: "restart-group",
    run: { id: "run", status: "running", createdAt: "x", updatedAt: "x", intentVersion: "intent" },
    events: [
      { id: "user", runId: "run", type: "user", createdAt: "x", content: "write" },
      { id: "call-1", runId: "run", type: "tool_call", createdAt: "x", content: "write",
        data: { modelTurnId: "turn", toolCallId: "write-1", name: "write", arguments: {}, index: 0, count: 2 } },
      { id: "call-2", runId: "run", type: "tool_call", createdAt: "x", content: "read",
        data: { modelTurnId: "turn", toolCallId: "read-2", name: "read", arguments: {}, index: 1, count: 2 } },
      { id: "dispatch", runId: "run", type: "status", createdAt: "x", content: "dispatched",
        data: { writeDispatch: true, toolCallId: "write-1", name: "write", arguments: {} } },
    ],
  };
  const inputs: AgentModelMessage[][] = [];
  let executions = 0;
  const deps: AgentCoreDependencies = {
    model: { complete: async (input) => { inputs.push(input.messages); return { content: "done" }; } },
    tools: [{ name: "write", description: "write", parameters: {}, write: true,
      execute: async () => { executions += 1; return { content: "bad" }; } }],
    accountFor: async () => ({ accountKey: "account", productVersion: "version" }),
    reconcileUncertainWrite: async () => ({ reconciled: true, message: "权威读回确认成功" }),
  };
  const core = new AgentCore(deps, {
    getAgentSnapshot: () => stored,
    saveAgentSnapshot: (snapshot) => { stored = structuredClone(snapshot); },
  });
  await core.get("restart-group");
  await core.resume("restart-group");
  await core.idle("restart-group");
  const snapshot = await core.get("restart-group");
  assert.equal(executions, 0);
  assert.equal(snapshot.run?.status, "paused");
  assert.match(snapshot.stages!.at(-1)!.summary!, /未执行/);
  assert.equal(snapshot.events.find((event) => event.type === "tool_result"
    && event.data?.toolCallId === "read-2")?.data?.cancelled, true);
  const history = inputs[0]!.slice(1);
  assert.deepEqual(history.map((message) => message.role), ["user", "assistant", "tool", "tool"]);
  assert.deepEqual(history.slice(2).map((message) => message.toolCallId), ["write-1", "read-2"]);
});
