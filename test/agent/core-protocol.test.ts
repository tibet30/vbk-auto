// 验证工具调用、审批、阻断重试和用户问答的协议。
import "./core-protocol-history.cases.js";
import assert from "node:assert/strict";
import test from "node:test";
import { protocolHarness } from "./core-protocol-fixture.js";
import type { AgentModelResult } from "../../src/main/agent/types.js";

test("malformed tool JSON is fed back without executing or guessing empty arguments", async () => {
  const { core, deps, inputs } = protocolHarness([
    { toolCalls: [{ id: "bad-json", name: "write", arguments: {}, rawArguments: "{oops", argumentError: "Unexpected token" }] },
    { content: "done" },
  ]);
  let executions = 0;
  deps.tools = [{ name: "write", description: "write", parameters: { type: "object" }, write: true, requiresApproval: false,
    execute: async () => { executions += 1; return { content: "written" }; } }];
  await core.send("malformed", "start");
  await core.idle("malformed");
  assert.equal(executions, 0);
  const assistant = inputs[1]!.find((message) => message.role === "assistant" && message.toolCalls?.length);
  assert.equal(assistant?.toolCalls?.[0]?.rawArguments, "{oops");
  assert.ok(inputs[1]!.some((message) => message.role === "tool" && /JSON 无效/.test(message.content)));
});

test("pure queries complete without invoking a write completion gate", async () => {
  const { core, deps } = protocolHarness([{ content: "answer" }]);
  let gates = 0;
  deps.finishVerified = async () => { gates += 1; return { verified: false }; };
  await core.send("query", "question");
  await core.idle("query");
  assert.equal((await core.get("query")).run?.status, "completed");
  assert.equal(gates, 0);
});

test("denied, cancelled and failed local writers pause; no-op completes without final approval", async () => {
  for (const [id, data] of [
    ["denied", { preparationDenied: true, changedSections: [] }],
    ["cancelled", { cancelled: true }],
    ["failed", { error: "write failed" }],
    ["no-op", { changedSections: [] }],
  ] as const) {
    const { core, deps } = protocolHarness([
      { toolCalls: [{ id: `${id}-write`, name: "local", arguments: {} }] },
      { content: "保持现状" },
    ]);
    let gates = 0;
    deps.tools = [{ name: "local", description: "local", parameters: { type: "object" }, write: true,
      requiresApproval: false, execute: async () => ({ content: "unchanged", data: { ...data } }) }];
    deps.finishVerified = async () => {
      gates += 1;
      return { verified: false, finalApproval: { scope: ["vbk.write_phase:basic"], summary: "不应出现" } };
    };
    await core.send(id, "保持现状");
    await core.idle(id);
    const snapshot = await core.get(id);
    assert.equal(snapshot.run?.status, id === "no-op" ? "completed" : "paused");
    assert.equal(snapshot.pendingApproval, undefined);
    assert.equal(gates, 0);
  }
});

test("reading repairs a legacy synthetic approval created from a denied write", async () => {
  const { core, saved } = protocolHarness([]);
  const approval = {
    id: "legacy-approval", productVersion: "version", accountKey: "account",
    scope: ["vbk.write_phase:basic"], summary: "错误确认", status: "pending" as const,
    createdAt: "2026-09-05T00:00:00.000Z", intentVersion: "intent",
  };
  saved.set("legacy-noop", {
    localProductId: "legacy-noop",
    run: { id: "legacy-run", status: "waiting_approval", createdAt: "2026-09-05T00:00:00.000Z",
      updatedAt: "2026-09-05T00:00:00.000Z", intentVersion: "intent" },
    pendingApproval: approval,
    events: [
      { id: "result", runId: "legacy-run", type: "tool_result", createdAt: "2026-09-05T00:00:00.000Z",
        content: "denied", data: { toolCallId: "write", write: true, remoteWrite: false,
          preparationDenied: true, changedSections: [] } },
      { id: "approval", runId: "legacy-run", type: "approval_request", createdAt: "2026-09-05T00:00:00.000Z",
        content: "错误确认", data: { approval } },
    ],
  });
  const snapshot = await core.get("legacy-noop");
  assert.equal(snapshot.run?.status, "paused");
  assert.equal(snapshot.pendingApproval, undefined);
  assert.ok(snapshot.events.some((event) => event.type === "approval"
    && /错误确认请求/.test(event.content)));
});

test("write completion gate can create a durable final approval without a synthetic tool result", async () => {
  const { core, deps } = protocolHarness([
    { toolCalls: [{ id: "local-write", name: "local", arguments: {} }] },
    { content: "ready" },
  ]);
  deps.tools = [{ name: "local", description: "local", parameters: { type: "object" }, write: true, requiresApproval: false,
    execute: async () => ({ content: "saved" }) }];
  deps.finishVerified = async (_id, context) => ({
    verified: false,
    message: `writes=${context?.hadWrites}`,
    finalApproval: { scope: ["vbk.write_phase:basic"], summary: "确认写入 VBK 基础信息" },
  });
  await core.send("finish", "create");
  await core.idle("finish");
  const snapshot = await core.get("finish");
  assert.equal(snapshot.run?.status, "waiting_approval");
  assert.deepEqual(snapshot.pendingApproval?.scope, ["vbk.write_phase:basic"]);
  assert.ok(snapshot.events.filter((event) => event.type === "tool_result")
    .every((event) => typeof event.data?.toolCallId === "string"));
});

test("invalidated final approval is fed back to the model as completion guidance", async () => {
  const { core, deps, inputs } = protocolHarness([
    { toolCalls: [{ id: "local-write", name: "local", arguments: {} }] },
    { content: "ready" },
    { content: "adjusted" },
  ]);
  deps.tools = [{ name: "local", description: "local", parameters: { type: "object" }, write: true, requiresApproval: false,
    execute: async () => ({ content: "saved" }) }];
  let changed = false;
  deps.approvalPrecondition = async () => changed ? "产品状态已变化" : undefined;
  deps.finishVerified = async () => ({
    verified: false,
    finalApproval: { scope: ["vbk.write_phase:basic"], summary: "确认写入 VBK 基础信息" },
  });
  await core.send("finish-invalid", "create");
  await core.idle("finish-invalid");
  const waiting = await core.get("finish-invalid");
  changed = true;
  await core.approve("finish-invalid", {
    approvalId: waiting.pendingApproval!.id,
    productVersion: waiting.pendingApproval!.productVersion,
  });
  await core.idle("finish-invalid");
  assert.ok(inputs[2]!.some((message) => message.role === "system"
    && /完成检查反馈：授权前置条件已变化：产品状态已变化/.test(message.content)));
});

test("approval scopes are normalized before precondition checks and storage", async () => {
  const { core, deps } = protocolHarness([{
    toolCalls: [{ id: "approval", name: "request_approval", arguments: { scope: ["basic"], summary: "写入基础信息" } }],
  }]);
  let checked: string[] | undefined;
  deps.normalizeApprovalScope = async (_id, scope) => scope.map((item) => `vbk.write_phase:${item}`);
  deps.approvalPrecondition = async (_id, scope) => { checked = scope; return undefined; };
  await core.send("normalized-scope", "start");
  await core.idle("normalized-scope");
  const snapshot = await core.get("normalized-scope");
  assert.deepEqual(checked, ["vbk.write_phase:basic"]);
  assert.deepEqual(snapshot.pendingApproval?.scope, ["vbk.write_phase:basic"]);
});

test("an approved full scope is reused when the model asks for a remaining subset", async () => {
  const { core, deps } = protocolHarness([
    { toolCalls: [{ id: "full", name: "request_approval", arguments: { scope: ["basic", "pricingInventory"], summary: "完整录入授权" } }] },
    { toolCalls: [{ id: "remaining", name: "request_approval", arguments: { scope: ["pricingInventory"], summary: "价格库存授权" } }] },
    { content: "继续执行已授权阶段" },
  ]);
  let preconditionChecks = 0;
  deps.approvalPrecondition = async () => { preconditionChecks += 1; return undefined; };
  await core.send("reuse-approval", "开始");
  await core.idle("reuse-approval");
  const waiting = await core.get("reuse-approval");
  await core.approve("reuse-approval", {
    approvalId: waiting.pendingApproval!.id,
    productVersion: waiting.pendingApproval!.productVersion,
  });
  await core.idle("reuse-approval");
  const snapshot = await core.get("reuse-approval");
  assert.equal(snapshot.events.filter((event) => event.type === "approval_request").length, 1);
  assert.equal(snapshot.events.find((event) => event.type === "tool_result" && event.data?.toolCallId === "remaining")?.data?.reusedApproval, true);
  // Creation, renderer refresh, and user approval each validate once; the
  // repeated subset must not create another approval-precondition check.
  assert.equal(preconditionChecks, 3);
});

test("three approval blockers pause across reads and resume opens one finite retry window", async () => {
  const results: AgentModelResult[] = [
    ...["basic", "itinerary", "traffic"].map((scope, index) => ({ toolCalls: [
      { id: `read-${index}`, name: "read", arguments: {} },
      { id: `approval-${index}`, name: "request_approval", arguments: { scope: [scope], summary: scope } },
    ] })),
    ...["hotel", "quote", "publish"].map((scope, index) => ({ toolCalls: [
      { id: `retry-${index}`, name: "request_approval", arguments: { scope: [scope], summary: scope } },
    ] })),
    { content: "must not run" },
  ];
  const { core, deps, inputs } = protocolHarness(results);
  let accountLookups = 0;
  deps.accountFor = async () => { accountLookups += 1; return { accountKey: "account", productVersion: "version" }; };
  deps.approvalPrecondition = async () => "当前产品还未准备好";
  await core.send("approval-loop", "start");
  await core.idle("approval-loop");
  let snapshot = await core.get("approval-loop");
  assert.equal(snapshot.run?.status, "paused");
  assert.equal(inputs.length, 3);
  assert.equal(accountLookups, 0);
  assert.equal(snapshot.events.filter((event) => event.data?.noProgressBlocker === "approval_precondition").length, 3);
  assert.match(snapshot.events.at(-1)?.content ?? "", /连续 3 次卡在：最终确认前置条件反复失效/);
  assert.match(snapshot.events.at(-1)?.content ?? "", /最近一次原因：.*当前产品还未准备好/);
  for (const call of snapshot.events.filter((event) => event.type === "tool_call")) {
    assert.ok(snapshot.events.some((event) => event.type === "tool_result" && event.data?.toolCallId === call.data?.toolCallId));
  }

  await core.resume("approval-loop");
  await core.idle("approval-loop");
  snapshot = await core.get("approval-loop");
  assert.equal(snapshot.run?.status, "paused");
  assert.equal(inputs.length, 6);
  assert.equal(snapshot.events.filter((event) => event.data?.noProgressRetryWindow === true).length, 1);
});

test("three unauthorized writes pause even when read calls and write scopes differ", async () => {
  const results: AgentModelResult[] = ["basic", "itinerary", "traffic"].map((phase, index) => ({ toolCalls: [
    { id: `read-${index}`, name: "read", arguments: {} },
    { id: `write-${index}`, name: "write", arguments: { phase } },
  ] }));
  const { core, deps, inputs } = protocolHarness(results);
  let writes = 0;
  deps.tools.push({
    name: "write", description: "write", parameters: { type: "object" }, write: true,
    approvalScope: (args) => [`vbk.write_phase:${String(args.phase)}`],
    execute: async () => { writes += 1; return { content: "written" }; },
  });
  await core.send("authorization-loop", "start");
  await core.idle("authorization-loop");
  const snapshot = await core.get("authorization-loop");
  assert.equal(snapshot.run?.status, "paused");
  assert.equal(inputs.length, 3);
  assert.equal(writes, 0);
  assert.equal(snapshot.events.filter((event) => event.data?.noProgressBlocker === "authorization_denied").length, 3);
  assert.match(snapshot.events.at(-1)?.content ?? "", /连续 3 次卡在：连续尝试未经授权的写入/);
});

test("completion gate feedback reaches the model and pauses after three blocked completions", async () => {
  const { core, deps, inputs } = protocolHarness([
    { toolCalls: [{ id: "local-write", name: "local", arguments: {} }] },
    { content: "ready one" },
    { content: "ready two" },
    { content: "ready three" },
    { content: "must not run" },
  ]);
  deps.tools = [{ name: "local", description: "local", parameters: { type: "object" }, write: true, requiresApproval: false,
    execute: async () => ({ content: "saved", data: { changedSections: ["commercial"] } }) }];
  deps.finishVerified = async () => ({ verified: false, message: "缺少 commercial.packageName" });
  await core.send("completion-loop", "create product");
  await core.idle("completion-loop");
  const snapshot = await core.get("completion-loop");
  assert.equal(snapshot.run?.status, "paused");
  assert.equal(inputs.length, 4);
  assert.equal(snapshot.events.filter((event) => event.data?.completionBlocked === true).length, 3);
  assert.match(snapshot.events.at(-1)?.content ?? "", /连续 3 次卡在：完成检查反复未通过/);
  assert.match(snapshot.events.at(-1)?.content ?? "", /最近一次原因：缺少 commercial\.packageName/);
  assert.ok(inputs[2]!.some((message) => message.role === "system"
    && message.content === "完成检查反馈：缺少 commercial.packageName"));
});

test("only a local write with material changes resets the blocker count, unresolved approval still blocks completion", async () => {
  for (const changedSections of [[], ["basicInfo"]]) {
    const results: AgentModelResult[] = [
      { toolCalls: [{ id: "approval-1", name: "request_approval", arguments: { scope: ["one"], summary: "one" } }] },
      { toolCalls: [{ id: "approval-2", name: "request_approval", arguments: { scope: ["two"], summary: "two" } }] },
      { toolCalls: [{ id: "local", name: "local", arguments: {} }] },
      { toolCalls: [{ id: "approval-3", name: "request_approval", arguments: { scope: ["three"], summary: "three" } }] },
      { toolCalls: [{ id: "approval-4", name: "request_approval", arguments: { scope: ["four"], summary: "four" } }] },
      { content: "done" },
    ];
    const { core, deps } = protocolHarness(results);
    deps.approvalPrecondition = async () => "not ready";
    deps.tools = [{ name: "local", description: "local", parameters: { type: "object" }, write: true, requiresApproval: false,
      execute: async () => ({ content: "saved", data: { changedSections: [...changedSections] } }) }];
    await core.send(`material-${changedSections.length}`, "start");
    await core.idle(`material-${changedSections.length}`);
    const snapshot = await core.get(`material-${changedSections.length}`);
    assert.equal(snapshot.run?.status, "paused");
    assert.equal(snapshot.events.filter(event => event.data?.noProgressBlocker === "approval_precondition").length,
      changedSections.length ? 4 : 3);
    assert.equal(snapshot.events.some(event => event.data?.noProgressPaused === true), !changedSections.length);
  }
});

test("native question schema tells the model the exact item and option shapes", async () => {
  const { core, deps } = protocolHarness([{ toolCalls: [{ id: "ask", name: "ask_user", arguments: { questions: [{ id: "x", label: "X", kind: "text" }] } }] }]);
  let schema: Record<string, unknown> | undefined;
  deps.model = { complete: async (input) => {
    schema = input.tools.find((tool) => tool.name === "ask_user")?.parameters;
    return { toolCalls: [{ id: "ask", name: "ask_user", arguments: { questions: [{ id: "x", label: "X", kind: "text" }] } }] };
  } };
  await core.send("schema-shape", "start");
  await core.idle("schema-shape");
  const questions = (schema?.properties as Record<string, Record<string, unknown>>).questions;
  assert.equal(questions.type, "array");
  assert.equal((questions.items as Record<string, unknown>).type, "object");
  assert.deepEqual((questions.items as Record<string, unknown>).required, ["id", "label", "kind"]);
});

test("answers reject whitespace required values and unknown keys", async () => {
  const invalidAnswers: Record<string, string>[] = [{ x: "   " }, { x: "ok", hidden: "value" }];
  for (const answers of invalidAnswers) {
    const { core } = protocolHarness([{ toolCalls: [{ id: "ask", name: "ask_user", arguments: { questions: [{ id: "x", label: "X", kind: "text" }] } }] }]);
    await core.send("answers", "start");
    await core.idle("answers");
    const waiting = await core.get("answers");
    const result = await core.respond("answers", { requestId: waiting.pendingInput!.id, answers });
    assert.equal(result.run?.status, "waiting_input");
  }
});
