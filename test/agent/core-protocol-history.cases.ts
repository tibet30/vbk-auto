// 验证多工具消息配对、历史截断与流式回复的模型输入。
import assert from "node:assert/strict";
import test from "node:test";
import { protocolHarness } from "./core-protocol-fixture.js";
import { buildModelMessages } from "../../src/main/agent/core-transcript.js";
import type { AgentEvent } from "../../src/shared/contracts.js";

test("native transcript keeps one assistant multi-call message adjacent to all results", async () => {
  const { core, inputs } = protocolHarness([
    { content: "checking", toolCalls: [
      { id: "call-a", name: "read", arguments: {} },
      { id: "call-b", name: "read", arguments: {} },
    ] },
    { content: "done" },
  ]);
  await core.send("protocol", "start");
  await core.idle("protocol");
  const history = inputs[1]!.slice(1);
  assert.deepEqual(history.map((message) => message.role), ["user", "assistant", "tool", "tool"]);
  assert.equal(history[1]?.content, "checking");
  assert.deepEqual(history[1]?.toolCalls?.map((call) => call.id), ["call-a", "call-b"]);
  assert.deepEqual(history.slice(2).map((message) => message.toolCallId), ["call-a", "call-b"]);
});

test("tool calls without assistant text get a visible pre-call explanation", async () => {
  const { core, saved } = protocolHarness([
    { toolCalls: [{ id: "call-a", name: "read_product", arguments: {} }] },
    { content: "done" },
  ]);
  await core.send("protocol-preamble", "start");
  await core.idle("protocol-preamble");
  const events = saved.get("protocol-preamble")!.events;
  const assistantIndex = events.findIndex((event) => event.type === "assistant"
    && event.data?.generatedToolPreamble === true);
  const callIndex = events.findIndex((event) => event.type === "tool_call"
    && event.data?.toolCallId === "call-a");
  assert.ok(assistantIndex >= 0);
  assert.ok(callIndex > assistantIndex);
  assert.match(events[assistantIndex]!.content, /我先读取当前产品/);
});

test("waiting in a multi-call group cancels omitted calls and keeps protocol valid after response", async () => {
  const { core, inputs } = protocolHarness([
    { toolCalls: [
      { id: "ask", name: "ask_user", arguments: { questions: [{ id: "city", label: "城市", kind: "text" }] } },
      { id: "omitted", name: "read", arguments: {} },
    ] },
    { content: "done" },
  ]);
  await core.send("native", "start");
  await core.idle("native");
  const waiting = await core.get("native");
  const omitted = waiting.events.find((event) => event.type === "tool_result" && event.data?.toolCallId === "omitted");
  assert.equal(omitted?.data?.cancelled, true);
  await core.respond("native", { requestId: waiting.pendingInput!.id, answers: { city: "成都" } });
  await core.idle("native");
  const history = inputs[1]!.slice(1);
  assert.deepEqual(history.map((message) => message.role), ["user", "assistant", "tool", "tool", "user"]);
  assert.deepEqual(history.slice(2, 4).map((message) => message.toolCallId), ["ask", "omitted"]);
});

test("history truncation retains complete tool groups and drops orphan results", () => {
  const events: AgentEvent[] = Array.from({ length: 130 }, (_, index) => ({
    id: `user-${index}`, runId: "run", type: "user", createdAt: "x", content: `u${index}`,
  }));
  events.push(
    { id: "tc-a", runId: "run", type: "tool_call", createdAt: "x", content: "read", data: { modelTurnId: "turn", toolCallId: "a", arguments: {} } },
    { id: "tc-b", runId: "run", type: "tool_call", createdAt: "x", content: "read", data: { modelTurnId: "turn", toolCallId: "b", arguments: {} } },
    { id: "tr-a", runId: "run", type: "tool_result", createdAt: "x", content: "a", data: { toolCallId: "a" } },
    { id: "tr-b", runId: "run", type: "tool_result", createdAt: "x", content: "b", data: { toolCallId: "b" } },
    { id: "orphan", runId: "run", type: "tool_result", createdAt: "x", content: "bad", data: { toolCallId: "missing" } },
  );
  const messages = buildModelMessages("system", events, 6);
  assert.deepEqual(messages.slice(-3).map((message) => message.role), ["assistant", "tool", "tool"]);
  assert.deepEqual(messages.slice(-2).map((message) => message.toolCallId), ["a", "b"]);
  assert.ok(messages.every((message) => message.content !== "bad"));
});

test("history character budget keeps the newest user and only complete tool groups", () => {
  const events: AgentEvent[] = [
    { id: "old-user", runId: "run", type: "user", createdAt: "x", content: "old" },
    { id: "old-call", runId: "run", type: "tool_call", createdAt: "x", content: "read",
      data: { modelTurnId: "old-turn", toolCallId: "old", arguments: {} } },
    { id: "old-result", runId: "run", type: "tool_result", createdAt: "x", content: "x".repeat(500), data: { toolCallId: "old" } },
    { id: "latest-user", runId: "run", type: "user", createdAt: "x", content: "latest" },
    { id: "new-call", runId: "run", type: "tool_call", createdAt: "x", content: "read",
      data: { modelTurnId: "new-turn", toolCallId: "new", arguments: {} } },
    { id: "new-result", runId: "run", type: "tool_result", createdAt: "x", content: "small", data: { toolCallId: "new" } },
  ];
  const messages = buildModelMessages("system", events, 120, 220);
  assert.ok(messages.some((message) => message.role === "user" && message.content === "latest"));
  assert.ok(messages.some((message) => message.role === "tool" && message.toolCallId === "new"));
  assert.ok(messages.every((message) => message.toolCallId !== "old"));
  assert.ok(messages.every((message) => message.toolCalls?.every((call) => call.id !== "old") ?? true));
});

test("stored assistant reasoning is stripped from model history", () => {
  const messages = buildModelMessages("system", [{
    id: "assistant", runId: "run", type: "assistant", createdAt: "x",
    content: "<think>private chain</think>Visible answer",
  }]);
  assert.equal(messages[1]?.content, "Visible answer");
});

test("incomplete streamed assistant text is excluded from model history", () => {
  const events: AgentEvent[] = [
    { id: "user", runId: "run", type: "user", createdAt: "x", content: "继续" },
    { id: "stream", runId: "run", type: "assistant", createdAt: "x", content: "半截回复", data: { streaming: true } },
    { id: "interrupted", runId: "run", type: "assistant", createdAt: "x", content: "已中止回复", data: { interrupted: true } },
  ];
  assert.deepEqual(buildModelMessages("system", events).map((message) => message.content), ["system", "继续"]);
});
