// 用隔离数据库和本地模型回放验证通用智能体的消息、记忆、审批和账号边界。
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MainIpcContext } from "../../src/main/ipc/context.js";
import type { AgentModelInput, AgentModelResult } from "../../src/main/agent/types.js";
import { AiSdkAgentModel } from "../../src/main/agent/ai-sdk-model.js";
import { OpenAIAgentModel } from "../../src/main/agent/openai-model.js";
import { localFileSkill, resolveProduct } from "../../src/main/agent-runtime/index.js";
import { AgentWorkspaceService } from "../../src/main/agent-workspace/service.js";
import { buildProductReadPort } from "../../src/main/agent-workspace/ports.js";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { MemoryService } from "../../src/main/memory/memory-service.js";

const OWNER = 1001;

function setup(t: TestContext, reply: (input: AgentModelInput) => AgentModelResult = () => ({ content: "完成" })) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vbk-turn-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const db = new VbkDatabase(path.join(base, "db"));
  const state = { owner: OWNER };
  const getExtensionUserId = () => state.owner;
  const memoryService = new MemoryService({ db, getOwnerUserId: getExtensionUserId });
  const context = {
    db, getExtensionUserId, memoryService,
    getSettings: () => ({ aiProvider: "deepseek", deepseekModel: "offline", deepseekBaseUrl: "https://offline.invalid" }),
    apiKey: async () => "offline",
  } as unknown as MainIpcContext;
  const requests: AgentModelInput[] = [];
  const complete = async (input: AgentModelInput) => {
    requests.push(input);
    return reply(input);
  };
  t.mock.method(AiSdkAgentModel.prototype, "complete", complete);
  t.mock.method(OpenAIAgentModel.prototype, "complete", complete);
  const workspace = new AgentWorkspaceService(context, { temporaryWorkspaceRoot: path.join(base, "threads") });
  const { id } = workspace.create();
  return { workspace, db, id, memoryService, requests, state, context };
}

test("未完成运行拒绝新请求时，不提前记录消息、长期记忆或改变任务", async t => {
  const { db, workspace, id, memoryService, requests } = setup(t);
  const active = db.createAgentRun(OWNER, { threadId: id, intent: "上轮任务" });
  const before = db.getAgentThreadDetail(OWNER, id);
  for (const status of ["needs_attention", "uncertain", "running", "queued", "waiting_approval"] as const) {
    db.updateAgentRun(OWNER, active.id, { status });
    await assert.rejects(workspace.send(id, "记住以后文案保持克制"));
    assert.deepEqual(db.getAgentThreadDetail(OWNER, id), before, status);
    assert.deepEqual(memoryService.list(), []);
    assert.equal(db.getAgentRun(OWNER, active.id)?.status, status);
  }
  assert.deepEqual(requests, []);
});

test("首次写消息出错后释放任务锁，重试只保存一次用户消息", async t => {
  const { db, workspace, id } = setup(t);
  t.mock.method(db, "addAgentThreadMessage", () => { throw new Error("写消息失败"); }, { times: 1 });
  await assert.rejects(workspace.send(id, "首次"), /写消息失败/);
  const result = await workspace.send(id, "重试");
  assert.deepEqual(result.messages.map(message => message.content), ["重试", "完成"]);
});

test("查询列表、唯一前缀、详情和就绪门禁只允许读取本轮账号的产品", t => {
  const { db, context, state } = setup(t);
  const ownProduct = db.createProduct({ destination: "成都", days: 3, productForm: "privateTour" });
  const otherProduct = db.createProduct({ destination: "西安", days: 4, productForm: "privateTour" });
  db.createProduct({ destination: "上海", days: 2, productForm: "privateTour" });
  db.attachLocalProductState(ownProduct, OWNER, 1);
  db.attachLocalProductState(otherProduct, OWNER + 1, 1);
  const checked: string[] = [];
  context.readiness = id => {
    checked.push(id);
    return { ready: false, completion: 0, issues: [] } as ReturnType<MainIpcContext["readiness"]>;
  };
  const port = buildProductReadPort(context, OWNER);
  assert.deepEqual(port.list().map(product => product.id), [ownProduct.id]);
  assert.equal(resolveProduct(port, ownProduct.id.slice(0, 16)).id, ownProduct.id);
  assert.throws(() => resolveProduct(port, otherProduct.id.slice(0, 16)), /未找到/);
  assert.equal(port.get(otherProduct.id), undefined);
  assert.equal(port.readiness(otherProduct.id), undefined);
  assert.equal(port.get(ownProduct.id)?.id, ownProduct.id);
  assert.equal(port.readiness(ownProduct.id)?.ready, false);
  assert.deepEqual(checked, [ownProduct.id]);
  state.owner++;
  assert.throws(() => port.list(), /账号/);
});

test("模型准备期间切换账号时不会混入其他用户的偏好，原任务可继续", async t => {
  const { workspace, db, id, context, state, requests } = setup(t);
  t.mock.method(context, "apiKey", async () => { state.owner++; return "offline"; }, { times: 1 });
  await assert.rejects(workspace.send(id, "继续整理"), /账号/);
  assert.equal(requests.length, 0);
  assert.equal(db.findActiveAgentRun(OWNER, id)?.status, "needs_attention");
  state.owner = OWNER;
  const resumed = await workspace.resume(id);
  assert.equal(resumed.runtime.run?.status, "completed");
});

test("发送、续跑和审批按任务技能说明执行并加载最近一条用户需求对应的记忆", async t => {
  let step = 0;
  const { workspace, db, id, memoryService, requests } = setup(t, () => {
    if (++step === 1) throw new Error("模拟中断");
    if (step === 2) return {
      toolCalls: [{ name: "file.create", id: "test", arguments: { path: "文案.txt", content: "成稿" } }],
    };
    return { content: "任务完成" };
  });
  const prompt = "请整理产品文案并保存";
  memoryService.saveExplicit({ topic: "copywriting", content: "文案简短清晰" });
  const recalls = t.mock.method(memoryService, "promptContext");
  workspace.update(id, { enabledSkills: [] });
  await assert.rejects(workspace.send(id, prompt), /模拟中断/);
  workspace.update(id, { enabledSkills: ["local-file"] });
  const pending = await workspace.resume(id);
  assert.ok(pending.runtime.approval);
  const filename = path.join(pending.thread.workingDirectory!, "文案.txt");
  assert.equal(fs.existsSync(filename), false);
  const completed = await workspace.approve(id, pending.runtime.approval.toolCallId, "once");
  assert.equal(completed.runtime.run?.status, "completed");
  assert.equal(fs.readFileSync(filename, "utf8"), "成稿");
  assert.equal(db.listAgentActionReceipts(OWNER, id).length, 1);
  assert.equal(requests.length, 3);
  assert.deepEqual(recalls.mock.calls.map(call => call.arguments[0]?.query), [prompt, prompt, prompt]);
  for (const [index, request] of requests.entries()) {
    const system = request.messages[0].content;
    assert.equal(request.tools.some(tool => tool.name === "file.create"), index > 0);
    assert.equal(system.includes("file.create"), index > 0);
    assert.doesNotMatch(system, /product\.status|product\.list/);
    assert.match(system, /文案简短清晰/);
    assert.match(system, /背景/);
  }
});

test("审批核对目标期间换号，不授予任务权限，也不写文件", async t => {
  const { workspace, db, state, id } = setup(t, () => ({
    toolCalls: [{ name: "file.create", id: "one", arguments: { path: "文案.txt", content: "成稿" } }],
  }));
  const pending = await workspace.send(id, "保存文案");
  assert.ok(pending.runtime.approval);
  const create = localFileSkill.actions.find(action => action.name === "file.create")!;
  const target = create.target;
  t.mock.method(create, "target", async (...args: Parameters<typeof target>) => {
    const resolved = await target(...args);
    state.owner++;
    return resolved;
  });
  await assert.rejects(workspace.approve(id, pending.runtime.approval.toolCallId, "thread"), /账号/);
  assert.equal(db.findActiveAgentRun(OWNER, id)?.status, "waiting_approval");
  assert.deepEqual(db.listAgentPermissionGrants(OWNER, id), []);
  assert.deepEqual(db.listAgentActionReceipts(OWNER, id), []);
  assert.equal(fs.existsSync(path.join(pending.thread.workingDirectory!, "文案.txt")), false);
  state.owner = OWNER;
  const rejected = await workspace.reject(id, pending.runtime.approval.toolCallId);
  assert.equal(rejected.runtime.run?.status, "rejected");
});

test("模型返回工具动作前切换账号，动作不会进入新账号的读取队列", async t => {
  const { workspace, db, state, id } = setup(t, () => {
    state.owner++;
    return { toolCalls: [{ name: "product.list", id: "list", arguments: {} }] };
  });
  await assert.rejects(workspace.send(id, "查看产品"), /账号/);
  assert.deepEqual(db.listAgentToolCallsByThread(OWNER, id), []);
  assert.deepEqual(db.listAgentActionReceipts(OWNER, id), []);
  assert.equal(db.findActiveAgentRun(OWNER, id)?.status, "needs_attention");
});

test("模型回复后立即更新摘要，再次对话中摘要和近期原文保持衔接", async t => {
  const { workspace, db, id, requests } = setup(t);
  for (let i = 1; i <= 23; i++) db.addAgentThreadMessage(OWNER, id, "user", `需求第${i}条`);
  const result = await workspace.send(id, "继续");
  assert.equal(result.thread.summary?.coveredMessageCount, 1);
  assert.match(result.thread.summary!.text, /需求第1条/);
  const next = await workspace.send(id, "继续处理");
  assert.match(requests[1].messages[0].content, /需求第2条/);
  assert.equal(requests[1].messages[1].content, "需求第3条");
  assert.equal(next.thread.summary?.coveredMessageCount, 3);
  assert.deepEqual(db.getAgentThread(OWNER, id)?.summary, next.thread.summary);
  assert.equal(db.listAgentThreadMessages(OWNER, id).length, 27);
});
