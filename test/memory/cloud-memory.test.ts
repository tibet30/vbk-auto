// 验证真实 IPC 到账号同步、团队授权和模型组装的边界，网络仅使用内存响应。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AgentWorkspaceService } from "../../src/main/agent-workspace/service.js";
import type { AgentModelInput } from "../../src/main/agent/types.js";
import { AiSdkAgentModel } from "../../src/main/agent/ai-sdk-model.js";
import { OpenAIAgentModel } from "../../src/main/agent/openai-model.js";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import type { MainIpcContext } from "../../src/main/ipc/context.js";
import { CloudMemoryService } from "../../src/main/memory/cloud-service.js";
import { sensitiveCloudText } from "../../src/main/memory/cloud-schema.js";
import { MemoryService } from "../../src/main/memory/memory-service.js";
import type {
  CloudMemoryView, MemoryTeam, PrivateRecord, RemoteMemorySnapshot,
} from "../../src/shared/contracts-cloud-memory.js";
import { installElectronFixture, invoke } from "../ipc/electron-main-fixture.js";

const ownerUserId = 17;
const enable = { action: "configure", ownerUserId, enabled: true } as const;
const authorize = { action: "configureTeam", ownerUserId, teamId: 5, useTeam: true } as const;
const advice = "长途行程预留休息时间";
function team(contributors = 2): MemoryTeam {
  return {
    id: 5, name: "行程组", joinedAt: "2025-01-01T00:00:00Z", contributors, reviewCount: contributors,
    topics: contributors < 2 ? [] : [{
      productForm: "privateTour", topic: "itinerary", contributors, summary: contributors + " 人建议" + advice,
      points: [{ code: "itinerary_reworked", content: advice, contributors, products: contributors }],
    }],
  };
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "vbk-memory-cloud-"));
  const db = new VbkDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const user = { id: ownerUserId, name: "测试运营", phone: "", status: "active" };
  const session = { token: "fixture-session", user, expiresAt: "2099-01-01" };
  const data: RemoteMemorySnapshot = { ownerUserId, team: null, privateMemories: [] };
  const calls: Array<{ method: string; scope: string | null; body?: Record<string, unknown> }> = [];
  const network = { reply: (): Response => Response.json({ code: 200, data }) };
  const fetchImpl: typeof fetch = async (url, options) => {
    assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer fixture-session");
    assert.equal(options?.redirect, "error");
    assert.equal(options?.cache, "no-store");
    assert.ok(options?.signal);
    calls.push({
      method: options.method!, scope: new URL(String(url)).searchParams.get("scope"),
      body: options.body ? JSON.parse(String(options.body)) : undefined,
    });
    return network.reply();
  };
  const cloud = new CloudMemoryService(db, { get: () => session }, { baseUrl: "https://fixture.invalid", fetchImpl });
  const mem = new MemoryService({ db, cloud, getOwnerUserId: () => user.id });
  return { dir, db, session, data, calls, network, mem, cloud };
}

test("办公记忆默认不联网，IPC 拒绝冒用其他账号、手工贡献、伪造复盘或未选团队的授权", async t => {
  installElectronFixture(t);
  const { registerMemoryIpc } = await import("../../src/main/ipc/memory-ipc.js");
  const { db, mem, calls, cloud } = fixture(t);
  registerMemoryIpc({ db, memoryService: mem } as MainIpcContext);
  const run = async (command: unknown) => await invoke("memory:cloud", command) as CloudMemoryView;
  const status = await run({ action: "status" });
  assert.equal(status.enabled, false);
  assert.equal(status.useTeam, false);
  cloud.background();
  await mem.modelContext({ query: "团队成果" });
  await assert.rejects(run({ ...enable, ownerUserId: 18 }), /账号/);
  for (const action of ["contribute", "withdraw", "review"]) {
    await assert.rejects(run({ action, ownerUserId, teamId: 5, id: randomUUID(), content: advice }), /invalid arguments/);
  }
  await assert.rejects(run({ action: "review", teamId: 5, id: randomUUID(), productForm: "privateTour",
    findings: ["manual_cover"] }), /invalid arguments/);
  await assert.rejects(run({ ...authorize, teamId: undefined }), /invalid arguments/);
  for (const content of ["联系人 李四", "游客姓名刘七", "原始需求：请安排成都", "电话：１３８００１３８０００", "API_KEY=example"]) {
    assert.equal(sensitiveCloudText(content), true);
  }
  assert.equal(calls.length, 0);
});

test("同步仅上传允许的全局字段，未独立读到对应版本不确认成功，重试复用原云端编号", async t => {
  const { mem, calls, data, network } = fixture(t);
  const local = mem.saveExplicit({
    topic: "copywriting", content: "标题简洁", rawExcerpt: "不应外传的原文", sourceEventId: "event-private",
  }).memory;
  mem.saveExplicit({ topic: "general", scopeType: "product", scopeKey: "local", content: "仅本产品" });
  mem.saveExplicit({ topic: "general", content: "联系人 李四" });
  const first = await mem.cloudCommand(enable);
  assert.match(first.error!, /版本/);
  assert.equal(first.lastSyncAt, undefined);
  assert.equal(first.pending, 1);
  assert.deepEqual(calls.map(c => [c.method, c.scope]), [["GET", "private"], ["POST", null], ["GET", "private"]]);
  const posted = calls[1].body!;
  assert.notEqual(posted.id, local.id);
  const fields = { topic: "copywriting", content: "标题简洁", conditions: [], enabled: true };
  assert.deepEqual(posted, { ...fields, action: "save", baseVersion: 0, id: posted.id });
  network.reply = () => {
    if (calls.at(-1)?.method === "POST") {
      assert.deepEqual(calls.at(-1)?.body, posted);
      data.privateMemories = [{ ...fields, id: String(posted.id), version: 1, deleted: false }];
    }
    return Response.json({ code: 200, data });
  };
  const next = await mem.cloudCommand({ action: "sync", ownerUserId });
  assert.ok(next.lastSyncAt);
  assert.equal(next.pending, 0);
  assert.equal(next.error, undefined);
});

test("错误账号、混入其他范围、会话在请求途中变化和非法版本均不能改写本机", async t => {
  const { mem, data, session, network } = fixture(t);
  const row: PrivateRecord = {
    id: randomUUID(), version: 1, deleted: false, content: "错误偏好", conditions: [], enabled: true, topic: "general",
  };
  data.privateMemories = [row];
  data.ownerUserId++;
  await assert.rejects(mem.cloudCommand(enable), /归属/);
  data.ownerUserId--;
  data.team = team();
  assert.match((await mem.cloudCommand(enable)).error!, /范围/);
  await assert.rejects(mem.cloudCommand(authorize), /范围/);
  data.team = null;
  row.version = 0;
  assert.match((await mem.cloudCommand(enable)).error!, /完整性/);
  row.version = 1;
  network.reply = () => {
    session.token = "replaced";
    return Response.json({ code: 200, data });
  };
  await assert.rejects(mem.cloudCommand(enable), /账号已变化/);
  assert.deepEqual(mem.list(), []);
  session.user.id++;
  assert.equal((await mem.cloudCommand({ action: "status" })).enabled, false);
});

test("未授权、单人、无关主题与撤回均不注入，用户明确询问团队时即便已有八条本地偏好也能汇总", async t => {
  const { mem, data, calls } = fixture(t);
  const context = async (query = "行程") => (await mem.modelContext({ query }))!;
  data.team = team(1);
  assert.equal((await context()).lines.length, 0);
  assert.equal(calls.length, 0);
  await mem.cloudCommand(authorize);
  assert.equal((await context()).lines.length, 0);
  data.team = team();
  assert.equal((await context("报价")).lines.length, 0);
  assert.equal((await context("你好")).lines.length, 0);
  assert.match((await context()).lines[0], /团队经验.*仅供参考.*长途行程/);
  for (let i = 0; i < 8; i++) mem.saveExplicit({ topic: "general", content: "个人偏好" + i });
  const summary = await context("总结多人共同成果");
  assert.equal(summary.lines.length, 8);
  assert.equal(summary.skipped, 1);
  assert.match(summary.lines[0], /团队经验/);
  assert.ok(summary.budgets.usedTokens <= summary.maxTokens);
  assert.equal(mem.list().length, 8);
  data.team = team(1);
  assert.doesNotMatch((await context("团队经验")).lines.join(""), /团队经验/);
  assert.ok(calls.every(c => c.scope === "team"));
});

test("团队参考只绑定已确认的组，未入组或换组后清除授权，新的组必须重新确认", async t => {
  const { mem, data, calls } = fixture(t);
  await assert.rejects(mem.cloudCommand(authorize), /团队已变更/);
  data.team = team();
  await mem.cloudCommand(authorize);
  data.team.id++;
  assert.deepEqual((await mem.modelContext({ query: "行程" }))?.lines, []);
  assert.equal((await mem.cloudCommand({ action: "status" })).useTeam, false);
  const before = calls.length;
  data.team = team();
  assert.deepEqual((await mem.modelContext({ query: "行程" }))?.lines, []);
  assert.equal(calls.length, before);
  await mem.cloudCommand(authorize);
  data.team = null;
  assert.equal((await mem.cloudCommand({ action: "refreshTeam", ownerUserId })).useTeam, false);
});

test("超时、登录失效和团队拒绝访问只保留个人偏好，不缓存上一次团队成果，离线可以关闭", async t => {
  const { mem, data, network, calls } = fixture(t);
  data.team = team();
  mem.saveExplicit({ topic: "general", content: "简明回复" });
  await mem.cloudCommand(authorize);
  assert.equal((await mem.modelContext({ query: "行程" }))?.lines.length, 2);
  for (const status of [401, 403, 0]) {
    network.reply = () => {
      if (!status) throw new DOMException("deadline", "TimeoutError");
      return new Response(null, { status });
    };
    const context = await mem.modelContext({ query: "行程" });
    assert.deepEqual(context?.lines, ["- 全局偏好：简明回复"]);
    assert.match((await mem.cloudCommand(enable)).error!, /登录|团队|网络/);
  }
  const last = calls.length;
  await mem.cloudCommand({ ...authorize, useTeam: false });
  await mem.cloudCommand({ ...enable, enabled: false });
  await mem.modelContext({ query: "行程" });
  assert.equal(calls.length, last);
});

test("自动参考只取当前产品形态、匹配主题和有效多人要点，关闭私人同步与办公授权不影响新产品", async t => {
  const { mem, data, db, calls } = fixture(t);
  data.team = team();
  const create = (productForm: "privateTour" | "freeTravel") =>
    db.saveLocalProductState(db.buildProductSnapshot({ destination: "成都", days: 2, productForm }), ownerUserId, 1).id;
  const localProductId = create("privateTour");
  const other = create("freeTravel");
  for (let i = 0; i < 8; i++) mem.saveExplicit({ topic: "general", content: "个人偏好" + i });
  const recall = async (id: string, query: string) => (await mem.modelContext({ localProductId: id, query }))!.lines;
  const first = await recall(localProductId, "行程");
  assert.equal(first.length, 8);
  assert.ok(first.some(s => s.includes(advice) && s.includes("私家团")));
  assert.ok(!(await recall(other, "行程")).some(s => s.includes(advice)));
  assert.ok(!(await recall(localProductId, "报价")).some(s => s.includes(advice)));
  assert.ok(!(await mem.modelContext({ query: "行程" }))!.lines.some(s => s.includes(advice)));
  assert.equal(calls.length, 3);
  data.team.topics[0].points[0].contributors = 1;
  assert.ok(!(await recall(localProductId, "行程")).some(s => s.includes(advice)));
  data.team = null;
  assert.ok(!(await recall(localProductId, "行程")).some(s => s.includes(advice)));
  assert.equal(mem.list().length, 8);
  assert.ok(calls.every(c => c.method === "GET" && c.scope === "team"));
});

test("较早的团队授权响应不能覆盖关闭操作，切号再切回也不得沿用同一令牌的在途请求", async t => {
  const { mem, data, session } = fixture(t);
  data.team = team();
  const first = mem.cloudCommand(authorize);
  await mem.cloudCommand({ ...authorize, useTeam: false });
  await assert.rejects(first, /团队参考设置已变化/);
  assert.equal((await mem.cloudCommand({ action: "status" })).useTeam, false);
  const old = mem.cloudCommand(authorize);
  session.user.id++;
  const other = mem.cloudCommand({ action: "status" });
  await other;
  session.user.id--;
  await mem.cloudCommand({ ...authorize, useTeam: false });
  await assert.rejects(old, /账号已变化/);
  assert.equal((await mem.cloudCommand({ action: "status" })).useTeam, false);
});

test("同步索引损坏不会发请求，设置仍能关闭个人同步与撤销团队参考", async t => {
  const { mem, data, db, calls } = fixture(t);
  data.team = team();
  await mem.cloudCommand(authorize);
  db.setSetting("privateMemorySync:v1:" + ownerUserId, "{");
  const fail = await mem.cloudCommand(enable);
  assert.match(fail.error!, /索引异常/);
  assert.equal(fail.useTeam, true);
  assert.equal(fail.enabled, true);
  assert.equal((await mem.cloudCommand({ ...authorize, useTeam: false })).useTeam, false);
  assert.equal((await mem.cloudCommand({ ...enable, enabled: false })).enabled, false);
  assert.equal(calls.length, 1);
});

test("通用智能体在同一任务执行只读工具后，下一次模型请求不再引用刚撤销的团队成果", async t => {
  const { dir, mem, db, data, calls } = fixture(t);
  data.team = team();
  await mem.cloudCommand(authorize);
  const workspace = new AgentWorkspaceService({
    db, getExtensionUserId: () => ownerUserId, memoryService: mem,
    getSettings: () => ({ aiProvider: "deepseek", deepseekModel: "offline", deepseekBaseUrl: "https://offline.invalid" }),
    apiKey: async () => "offline",
  } as unknown as MainIpcContext, { temporaryWorkspaceRoot: join(dir, "threads") });
  const prompts: string[] = [];
  const complete = async (input: AgentModelInput) => {
    prompts.push(input.messages[0].content);
    if (prompts.length > 1) return { content: "已读取" };
    await mem.cloudCommand({ ...authorize, useTeam: false });
    return { toolCalls: [{ name: "product.list", id: "list", arguments: {} }] };
  };
  t.mock.method(AiSdkAgentModel.prototype, "complete", complete);
  t.mock.method(OpenAIAgentModel.prototype, "complete", complete);
  const { id } = workspace.create();
  const result = await workspace.send(id, "根据团队行程经验查看产品");
  assert.equal(result.runtime.run?.status, "completed");
  assert.equal(prompts.length, 2);
  assert.ok(prompts[0].includes(advice));
  assert.ok(!prompts[1].includes(advice));
  assert.equal(calls.length, 2);
});

test("含本人姓名的偏好留在本机，单条校验失败不阻塞其他偏好的独立回读", async t => {
  const { mem, calls, data, network } = fixture(t);
  mem.saveExplicit({ topic: "general", content: "标题简洁" });
  mem.saveExplicit({ topic: "general", content: "删减口号" });
  mem.saveExplicit({ topic: "general", content: "落款写测试运营" });
  let rejected = false;
  network.reply = () => {
    const body = calls.at(-1)?.body;
    if (body && !rejected) {
      rejected = true;
      return Response.json({ code: 400 }, { status: 400 });
    }
    if (body) data.privateMemories.push({
      id: String(body.id), version: 1, deleted: false, topic: "general",
      content: String(body.content), enabled: true, conditions: [],
    });
    return Response.json({ code: 200, data });
  };
  const first = await mem.cloudCommand(enable);
  assert.equal(calls.some(c => c.body?.content === "落款写测试运营"), false);
  assert.equal(first.pending, 2);
  assert.match(first.error!, /校验|姓名/);
  assert.equal(data.privateMemories.length, 1);
  const next = await mem.cloudCommand({ action: "sync", ownerUserId });
  assert.equal(next.pending, 1);
  assert.match(next.error!, /姓名/);
  assert.equal(data.privateMemories.length, 2);
});
