// 验证批准、执行、重启恢复和只读核查共用同一动作目标。
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { createAgentRuntime, type AgentSkillAction } from "../../src/main/agent-runtime/index.js";

function setup(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vbk-agent-approval-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new VbkDatabase(dir);
  const ownerUserId = 42;
  const threadId = db.createAgentThread(ownerUserId, { title: "核查" }).id;
  const state = { accountKey: "A", targetKey: "123", writable: true, readable: false, writes: 0, modelCalls: 0 };
  const action: AgentSkillAction = {
    name: "remote.write", kind: "write", risk: "high", label: "写入", description: "远端写入", parameters: {},
    async target() {
      if (!state.writable) throw new Error("失效");
      return { action: "remote.write", risk: "high", targetKey: state.targetKey, accountKey: state.accountKey };
    },
    async execute() {
      state.writes++;
      throw new Error("返回超时");
    },
    async reconcile() {
      if (!state.readable) throw new Error("暂不可读");
      return { landed: true, detail: "已核验" };
    },
  };
  const runtime = () => createAgentRuntime(db, { skills: [{ id: "remote", label: "远端", description: "", actions: [action] }] });
  const common = {
    ownerUserId, threadId, history: [], intent: "写入",
    provider: async () => ({
      systemPrompt: "",
      model: { complete: async () => ++state.modelCalls === 1
        ? { toolCalls: [{ id: "write", name: "remote.write", arguments: {} }] }
        : { content: "结束" } },
    }),
  };
  const { runs } = runtime();
  return { db, common, state, runtime, runs, async pending() {
    await runs.start(common);
    return { ...common, toolCallId: runs.snapshot(common).approval!.toolCallId, scope: "thread" as const };
  } };
}

test("批准的写入收据不确定时停止模型循环，核查后才允许继续", async t => {
  const { db, common, state, runs, pending } = setup(t);
  const input = await pending();
  const result = await runs.approve(input);
  assert.equal(result.status, "uncertain");
  assert.equal(state.modelCalls, 1);
  assert.equal(state.writes, 1);
  await assert.rejects(runs.resume(common), /先核查/);
  await assert.rejects(runs.reconcile(input), /暂不可读/);
  state.readable = true;
  const settled = await runs.reconcile(input);
  assert.equal(settled.receipt.status, "succeeded");
  assert.match(JSON.stringify(db.getAgentRunTranscript(common.ownerUserId, result.id)), /已核验/);
  assert.equal((await runs.resume(common)).status, "completed");
  assert.equal(state.writes, 1);
});

for (const field of ["accountKey", "targetKey"] as const) {
  test(`审批期间 ${field} 改变时不授权、不执行且仍可拒绝`, async t => {
    const { db, common, state, runs, pending } = setup(t);
    const input = await pending();
    state[field] = "changed";
    await assert.rejects(runs.approve(input), /变化/);
    assert.equal(state.writes, 0);
    assert.deepEqual(db.listAgentPermissionGrants(common.ownerUserId, common.threadId), []);
    state.writable = false;
    assert.equal((await runs.reject(input)).status, "rejected");
  });
}

test("审批刚进入执行就重启时恢复为待核查，同一张收据只读核对后能续跑", async t => {
  const { db, state, common, runtime, pending } = setup(t);
  const input = await pending();
  db.updateAgentToolCall(common.ownerUserId, input.toolCallId, { status: "executing" });
  const { runs } = runtime();
  runs.recoverInterrupted();
  runs.recoverInterrupted();
  const recovered = runs.snapshot(common);
  assert.equal(recovered.run?.status, "uncertain");
  assert.equal(recovered.approval, undefined);
  assert.equal(recovered.receipts.length, 1);
  assert.equal(recovered.receipts[0].status, "uncertain");
  state.readable = true;
  const settled = await runs.reconcile(input);
  assert.equal(settled.receipt.id, recovered.receipts[0].id);
  assert.equal((await runs.resume(common)).status, "completed");
  assert.equal(state.writes, 0);
});
