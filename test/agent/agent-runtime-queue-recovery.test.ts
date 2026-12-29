// 验证排队、落收据和回填模型结果之间中断时，重启不重放动作且仍可继续。
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { createAgentRuntime, type AgentSkillAction } from "../../src/main/agent-runtime/index.js";

const owner = 17;
const target = { action: "remote.write", targetKey: "product", accountKey: "account", risk: "high" as const };

async function queued(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "vbk-queue-restart-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new VbkDatabase(dir);
  const threadId = db.createAgentThread(owner, { title: "重启" }).id;
  const counters = { writes: 0, turns: 0 };
  const action: AgentSkillAction = {
    name: target.action, kind: "write", risk: "high", label: "写入", description: "写入", parameters: {},
    async target() { return target; },
    async execute() {
      counters.writes++;
      return { summary: "已保存", content: "已保存", result: "已保存" };
    },
    async reconcile() { return { landed: true, detail: "已核查" }; },
  };
  const runtime = () => createAgentRuntime(db, {
    skills: [{ id: "remote", label: "测试", description: "", actions: [action] }],
  }).runs;
  const input = {
    ownerUserId: owner, threadId, intent: "写入", history: [],
    provider: async () => ({
      systemPrompt: "",
      model: { complete: async () => ++counters.turns === 1
        ? { toolCalls: [{ id: "model:1", name: target.action, arguments: {} }] }
        : { content: "完成" } },
    }),
  };
  const run = await runtime().start(input);
  const call = db.listAgentToolCalls(owner, run.id)[0];
  const ids = { threadId, runId: run.id, toolCallId: call.id };
  const grant = db.createAgentPermissionGrant(owner, { ...ids, ...target, scope: "thread" });
  db.updateAgentRun(owner, run.id, { status: "running" });
  const restart = () => {
    const runs = runtime();
    runs.recoverInterrupted();
    assert.deepEqual(runs.recoverInterrupted(), { runs: 0, toolCalls: 0 });
    assert.deepEqual(counters, { writes: 0, turns: 1 });
    return runs;
  };
  const saveReceipt = (status: "succeeded" | "failed" | "uncertain") =>
    db.saveAgentActionReceipt(owner, {
      ...ids, ...target, idempotencyKey: call.idempotencyKey, status, result: "真实收据内容",
    }).receipt;
  return { db, run, call, grant, counters, restart, saveReceipt, input: { ...input, toolCallId: call.id, scope: "once" as const } };
}

for (const choice of ["approve", "reject"] as const) {
  test(`已授权但仍在同账号队列的动作重启后允许重新 ${choice}，旧授权失效`, async t => {
    const { db, grant, counters, restart, input } = await queued(t);
    const runs = restart();
    const snapshot = runs.snapshot(input);
    assert.equal(snapshot.run?.status, "waiting_approval");
    assert.equal(snapshot.approval?.toolCallId, input.toolCallId);
    assert.equal(snapshot.receipts.length, 0);
    assert.ok(db.listAgentPermissionGrants(owner, input.threadId).find(item => item.id === grant.id)?.revokedAt);
    await assert.rejects(runs.resume(input), /待审批/);
    const next = await runs[choice](input);
    assert.equal(next.status, choice === "approve" ? "completed" : "rejected");
    assert.equal(counters.writes, choice === "approve" ? 1 : 0);
  });
}

for (const status of ["succeeded", "failed"] as const) {
  test(`收据已保存但模型尚未收到 ${status} 结果，重启从收据补齐且不重写`, async t => {
    const { db, run, call, counters, restart, input, saveReceipt } = await queued(t);
    const receipt = saveReceipt(status);
    if (status === "succeeded") db.updateAgentToolCall(owner, call.id, { status: "executing" });
    else db.updateAgentToolCall(owner, call.id, { status, receiptId: receipt.id });
    const runs = restart();
    assert.equal(runs.snapshot(input).run?.status, "needs_attention");
    const transcript = db.getAgentRunTranscript(owner, run.id);
    assert.equal(transcript.length, 2);
    assert.equal(transcript[1].role, "tool");
    assert.equal(transcript[1].toolCallId, "model:1");
    assert.match(String(transcript[1].content), /真实收据内容/);
    assert.match(String(transcript[1].content), status === "succeeded" ? /成功/ : /失败/);
    assert.equal((await runs.resume(input)).status, "completed");
    assert.equal(counters.writes, 0);
    assert.deepEqual(runs.snapshot(input).receipts, [receipt]);
  });
}

test("已有不确定写入时优先核查，即使同一运行还残留排队动作", async t => {
  const { db, call, input, restart } = await queued(t);
  db.insertAgentToolCall(owner, { ...call, idempotencyKey: call.idempotencyKey + ":other", status: "executing" });
  const runs = restart();
  assert.equal(runs.snapshot(input).run?.status, "uncertain");
  assert.equal(runs.snapshot(input).approval, undefined);
  await assert.rejects(runs.resume(input), /先核查/);
});

test("只读核查已更新原收据但尚未回填动作和模型结果时，用核查结论恢复", async t => {
  const { db, call, run, input, restart, counters, saveReceipt } = await queued(t);
  const receipt = saveReceipt("uncertain");
  db.updateAgentToolCall(owner, call.id, { status: "uncertain", receiptId: receipt.id });
  db.updateAgentRun(owner, run.id, { status: "uncertain" });
  const transcript = db.getAgentRunTranscript(owner, run.id);
  db.saveAgentRunTranscript(owner, run.id, [...transcript, { role: "tool", toolCallId: "model:1", content: "待核查" }]);
  db.markAgentActionReceiptReconciled(owner, receipt.id, { status: "succeeded", detail: "核查确认已保存" });
  const runs = restart();
  assert.equal(runs.snapshot(input).run?.status, "needs_attention");
  assert.equal(db.getAgentToolCall(owner, call.id)?.status, "succeeded");
  const restored = db.getAgentRunTranscript(owner, run.id);
  assert.equal(restored.length, 2);
  assert.match(String(restored[1].content), /核查确认已保存/);
  assert.equal((await runs.resume(input)).status, "completed");
  assert.equal(counters.writes, 0);
});
