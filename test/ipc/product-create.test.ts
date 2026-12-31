// 通过真实 IPC 和隔离数据库验证建档、首次派发、恢复与原始偏好来源。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import Database from "better-sqlite3";
import { installElectronFixture, invoke } from "./electron-main-fixture.js";
import type { MainIpcContext } from "../../src/main/ipc/context.js";
import type { AppAuthStore } from "../../src/main/infrastructure/app-auth-store.js";
import type { AgentSnapshot, CreateProductInput, ProductDetail, ProductWorkflowTask } from "../../src/shared/contracts.js";
import { ProductTaskScheduler } from "../../src/main/application/product-task-scheduler.js";
import { PRODUCT_PREPARATION_INSTRUCTION } from "../../src/main/agent/preparation-run.js";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { createLocalProductService } from "../../src/main/infrastructure/local-product-service.js";
import { MemoryService } from "../../src/main/memory/memory-service.js";
import { fingerprint } from "../../src/main/planning/product-idea-optimizer.js";

const brief = { destination: "成都市", days: 2, productForm: "privateTour" } as const;
const account = "vbk_123456";

async function fixture(t: TestContext) {
  installElectronFixture(t);
  const { registerRemoteProductIpc } = await import("../../src/main/ipc/remote-product-ipc.js");
  const dir = mkdtempSync(join(tmpdir(), "vbk-product-create-"));
  const db = new VbkDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const session = { owner: 42, account, check() {}, fail: false };
  const owner = () => session.owner;
  db.setExtensionUserIdResolver(owner);
  db.setAccountFixedInfo(`42:${account}`, { servicePhone: "400-820-1234",
    butlerName: { contactCardId: 9, providerId: 12, displayName: "管家" } });
  const store = { get: () => ({ user: { id: owner() } }) } as AppAuthStore;
  const remoteProducts = createLocalProductService({ db, store, capture() {} });
  const memoryService = new MemoryService({ db, getOwnerUserId: owner });
  const calls: Array<{ id: string; text: string; status?: string; memories: string[] }> = [];
  const products: ProductDetail[] = [];
  const tasks: ProductWorkflowTask[] = [];
  const agent = {
    get: async (id: string) => db.getAgentSnapshot(id) ?? { localProductId: id, run: null, events: [] },
    send: async (id: string, text: string) => {
      calls.push({ id, text, status: db.latestWorkflowTaskForProduct(id)?.status,
        memories: memoryService.list().map(memory => memory.content) });
      if (session.fail) throw new Error("无法启动规划，token=private-value");
      const stamp = new Date().toISOString();
      const snapshot: AgentSnapshot = { localProductId: id, events: [],
        run: { id: "first", status: "running", createdAt: stamp, updatedAt: stamp } };
      db.saveAgentSnapshot(snapshot);
      return snapshot;
    },
    resume: async () => { throw new Error("首次派发没有可恢复的运行"); },
    abandon: async () => { throw new Error("禁止废弃"); },
  };
  const scheduler = new ProductTaskScheduler({ db, agent, emitTask: task => tasks.push(task), emitProduct() {} });
  const context = {
    db, remoteProducts, getExtensionUserId: owner, memoryService, agentCore: agent,
    desktopAccess: { observe() {}, assertAllowed: async () => session.check(), currentAccountKey: () => session.account },
    browser: { status: async () => ({ loggedIn: true, loginAccount: account, accountName: "展示名称" }) },
    productWorkflows: { runVbkPageExclusive: (fn: () => Promise<unknown>) => fn() },
    enqueueProductTask: (product: ProductDetail) => scheduler.enqueue(product),
    resumeProductTask: scheduler.resume.bind(scheduler),
    abandonProductTask: (id: string) => scheduler.abandon(id),
    broadcastProduct: (product: ProductDetail) => products.push(product),
  } as unknown as MainIpcContext;
  registerRemoteProductIpc(context);
  const create = (overrides: Partial<CreateProductInput> = {}) =>
    invoke("products:create", { ...brief, ...overrides }) as Promise<ProductDetail>;
  return { create, db, dir, calls, session, context, products, tasks, memoryService, agent };
}

test("建档前检查调度服务，缺失不会残留产品或排队任务", async t => {
  const f = await fixture(t);
  const core = f.context.agentCore;
  f.context.agentCore = undefined;
  await assert.rejects(f.create(), /尚未就绪/);
  f.context.agentCore = core;
  f.context.enqueueProductTask = undefined;
  await assert.rejects(f.create(), /尚未就绪/);
  assert.deepEqual(f.db.listProducts(), []);
  assert.deepEqual(f.db.listWorkflowTasks(), []);
  assert.deepEqual(f.calls, []);
});

test("任务入库失败时一并回滚新产品与归属，不留偏好或启动规划，修复后可重试", async t => {
  const f = await fixture(t);
  const reader = new Database(join(f.dir, "vbk-desktop.sqlite"));
  t.after(() => reader.close());
  reader.exec("CREATE TRIGGER reject_new_task BEFORE INSERT ON workflow_tasks BEGIN SELECT RAISE(ABORT,'task unavailable'); END");
  const input = { ideaSource: "manual", userIdea: "记住这个产品行程宽松" } as const;
  await assert.rejects(f.create(input), /task unavailable/);
  for (const table of ["products", "local_product_state", "workflow_tasks", "user_memories"]) {
    assert.equal(reader.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get(), undefined, table);
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.tasks, []);
  assert.deepEqual(f.products, []);
  reader.exec("DROP TRIGGER reject_new_task");
  const created = await f.create(input);
  assert.deepEqual(f.db.listProducts().map(product => product.id), [created.id]);
  assert.deepEqual(f.db.listWorkflowTasks().map(task => task.id), [created.workflowTask!.id]);
  assert.equal(created.workflowTask?.status, "running");
  assert.equal(f.memoryService.list().length, 1);
});

test("桌面授权等待期间切换应用或 VBK 账号，不能写入新账号或派发任务", async t => {
  const f = await fixture(t);
  f.session.check = () => { f.session.account = "vbk_123457"; };
  await assert.rejects(f.create(), /账号已切换/);
  f.session.account = account;
  f.session.check = () => { f.session.owner = 43; };
  await assert.rejects(f.create({ ideaSource: "manual", userIdea: "请记住以后文案简洁" }), /账号已切换/);
  assert.deepEqual(f.db.listProducts(), []);
  assert.deepEqual(f.memoryService.list(), []);
  assert.deepEqual(f.calls, []);
});

test("创建先落任务再启动规划，返回最新工作区版本并且只从人工原文获取明确偏好", async t => {
  const f = await fixture(t);
  const originalIdea = "请记住以后文案简洁";
  const optimizedIdea = "请记住以后文案幽默";
  const ideaOptimization = { optimizedIdea, originalIdea, preservedItems: [], changes: [], recommendations: [], warnings: [],
    sourceFingerprint: fingerprint({ ...brief, userIdea: originalIdea }), provider: "test", model: "fixture",
    optimizedAt: "2026-10-24T08:00:00.000Z" };
  await assert.rejects(f.create({ ideaSource: "manual", userIdea: optimizedIdea,
    ideaOptimization: { ...ideaOptimization, originalIdea: "请记住以后都用英文" } }), /优化记录与原始需求不一致/);
  assert.deepEqual(f.db.listProducts(), []);
  assert.deepEqual(f.memoryService.list(), []);
  const product = await f.create({ ideaSource: "manual", userIdea: optimizedIdea, ideaOptimization, autoConfirm: true });
  const queue = f.db.dueInitialInputs(42, Date.now());
  assert.equal(queue.length, 1);
  assert.equal(queue[0]!.clientId, product.id);
  assert.deepEqual(JSON.parse(queue[0]!.payload).initialInput, { ...brief, userIdea: originalIdea, ideaSource: "manual" });
  assert.ok(!queue[0]!.payload.includes(optimizedIdea));
  assert.deepEqual(f.calls, [{ id: product.id, text: PRODUCT_PREPARATION_INSTRUCTION,
    status: "queued", memories: ["以后文案简洁"] }]);
  assert.equal(product.status, "planning");
  assert.equal(product.vbkAccount, account);
  assert.equal(product.workflowTask?.status, "running");
  assert.equal(product.viewRevision, f.db.getProduct(product.id)?.viewRevision);
  assert.equal(f.products.at(-1)?.viewRevision, product.viewRevision);
  assert.equal(f.db.getAgentSnapshot(product.id)?.pendingApproval, undefined);
  assert.equal(f.memoryService.evidence(f.memoryService.list()[0]!.id)[0]?.sourceKind, "product:create");
  await f.create({ ideaSource: "document", userIdea: "请记住以后文案夸张" });
  await f.create({ userIdea: "请记住以后文案正式" });
  await f.create({ ideaSource: "manual", userIdea: "只安排两个景点" });
  assert.deepEqual(f.memoryService.list().map(memory => memory.content), ["以后文案简洁"]);
});

test("首次派发失败保留可继续的产品，任务回读与失败重试均只使用这份产品", async t => {
  const f = await fixture(t);
  f.session.fail = true;
  const created = await f.create({ ideaSource: "manual", userIdea: "请记住以后行程节奏慢些" });
  const task = created.workflowTask!;
  assert.equal(task.status, "needs_attention");
  assert.match(task.error!, /无法启动规划/);
  assert.doesNotMatch(task.error!, /private-value/);
  assert.equal(f.tasks.at(-1)?.status, "needs_attention");
  assert.equal(f.products.at(-1)?.id, created.id);
  assert.equal(f.calls[0]?.status, "queued");
  assert.deepEqual(f.calls[0]?.memories, ["以后行程节奏慢些"]);
  const reader = new VbkDatabase(f.dir);
  try {
    assert.deepEqual(reader.getWorkflowTask(task.id), task);
    assert.equal(reader.getProduct(created.id)?.name, created.name);
    assert.equal(reader.getAgentSnapshot(created.id)?.run, undefined);
    f.session.fail = false;
    const resumed = await invoke("workflowTasks:resume", task.id, "from_error") as ProductWorkflowTask;
    assert.equal(resumed.status, "running");
    assert.equal(resumed.error, undefined);
    assert.equal(reader.getWorkflowTask(task.id)?.status, "running");
    assert.deepEqual(reader.listWorkflowTasks().map(row => row.id), [task.id]);
    assert.deepEqual(reader.listProducts().map(row => row.id), [created.id]);
    assert.deepEqual(f.calls.map(call => call.text), [PRODUCT_PREPARATION_INSTRUCTION, PRODUCT_PREPARATION_INSTRUCTION]);
  } finally { reader.close(); }
});

test("任务只对产品所属应用账号可见，授权期间切换账号也不能续跑旧产品", async t => {
  const f = await fixture(t);
  f.session.fail = true;
  const { workflowTask: task } = await f.create();
  assert.ok(task);
  assert.deepEqual(await invoke("workflowTasks:list"), [task]);
  assert.deepEqual(await invoke("workflowTasks:get", task.id), task);
  f.session.owner = 43;
  f.session.fail = false;
  assert.deepEqual(await invoke("workflowTasks:list"), []);
  await assert.rejects(invoke("workflowTasks:get", task.id), /任务不存在/);
  await assert.rejects(invoke("workflowTasks:abandon", task.id), /任务不存在/);
  await assert.rejects(invoke("workflowTasks:resume", task.id, "from_error"), /任务不存在/);
  f.session.owner = 42;
  f.session.account = "vbk_123457";
  await assert.rejects(invoke("workflowTasks:resume", task.id, "from_error"), /VBK 账号/);
  f.session.account = account;
  f.session.check = () => { f.session.owner = 43; };
  await assert.rejects(invoke("workflowTasks:resume", task.id, "from_error"), /账号已切换|任务不存在/);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.db.getWorkflowTask(task.id), task);
});

test("查询 Agent 快照期间换号阻止派发，切回后可重试，旧任务不能停止新规划", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-11T04:00:00Z") });
  const f = await fixture(t);
  f.session.fail = true;
  const product = await f.create();
  const task = product.workflowTask!;
  f.session.fail = false;
  t.mock.method(f.agent, "get", async () => {
    f.session.owner++;
    return { localProductId: product.id, run: null, events: [] };
  }, { times: 1 });
  const resume = () => invoke("workflowTasks:resume", task.id, "from_error");
  await assert.rejects(resume(), /账号已切换/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.db.getWorkflowTask(task.id)?.retryMode, undefined);
  f.session.owner--;
  await resume();
  assert.equal(f.calls.length, 2);
  f.db.updateWorkflowTask(task.id, { status: "failed" });
  t.mock.timers.tick(1000);
  const next = f.db.createWorkflowTask(product.id, product.name);
  assert.equal(f.db.latestWorkflowTaskForProduct(product.id)?.id, next.id);
  await assert.rejects(resume(), /最新任务/);
  await invoke("workflowTasks:abandon", task.id);
  assert.equal(f.db.getWorkflowTask(task.id)?.status, "abandoned");
  assert.equal(f.db.getWorkflowTask(next.id)?.status, "queued");
  assert.equal(f.calls.length, 2);
});

test("首次提交在账号检查前独立落库，切换账号后仍只属于提交者", async t => {
  const f = await fixture(t);
  f.session.check = () => { f.session.owner = 43; };
  await assert.rejects(f.create({ ideaSource: "document", productForm: "groupTour", operatorSplitGroup: false,
    userIdea: "原始路线", autoConfirm: true }), /账号已切换/);
  assert.deepEqual(f.db.listProducts(), []);
  assert.deepEqual(f.db.dueInitialInputs(43, Date.now()), []);
  const rows = f.db.dueInitialInputs(42, Date.now());
  assert.equal(rows.length, 1);
  const row = JSON.parse(rows[0]!.payload);
  assert.match(row.clientId, /^[a-f0-9-]{36}$/);
  assert.equal(new Date(row.createdAt).toISOString(), row.createdAt);
  assert.deepEqual(row, { schemaVersion: 1, clientId: rows[0]!.clientId, createdAt: row.createdAt,
    initialInput: { destination: brief.destination, days: 2, productForm: "groupTour", operatorSplitGroup: false,
      ideaSource: "document", userIdea: "原始路线" } });
});
