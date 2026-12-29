// 用隔离的完成凭据验证产品录入回调、复盘队列和远端回读，不调用任何平台录入入口。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test, { type TestContext } from "node:test";
import { loadCase, productDetail } from "../../scripts/product-regression/corpus.js";
import { installProductAgent } from "../../src/main/agent/integration-setup.js";
import { agentProductVersion, requiredAgentPhases } from "../../src/main/agent/integration-gates.js";
import { persistAgentProgress } from "../../src/main/agent/integration-setup/product-review.js";
import { ProductWorkflowCoordinator } from "../../src/main/application/product-workflow-coordinator.js";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import type { MainIpcContext } from "../../src/main/ipc/context.js";
import { CloudMemoryService } from "../../src/main/memory/cloud-service.js";
import { MemoryService } from "../../src/main/memory/memory-service.js";
import { queueReview } from "../../src/main/memory/review-outbox.js";
import type { AgentApproval, AgentSnapshot } from "../../src/shared/contracts.js";
import type { MemoryTeam, ProductReview } from "../../src/shared/contracts-cloud-memory.js";
import { normalisePlatformHotelProduct } from "../../src/shared/platform-hotel-rules.js";

const account = "isolated-account";
const productId = "fixture-product";
const owner = 701;
const example = { productForm: "privateTour" as const, findings: ["manual_cover" as const] };

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "vbk-review-"));
  const db = new VbkDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const user = { id: owner, name: "测试运营", phone: "", status: "active" };
  const auth = { get: () => ({ user, token: "fixture-session-" + user.id, expiresAt: "2099-01-01" }) };
  const team: MemoryTeam = {
    id: 13, name: "模拟产品组", joinedAt: "2020-01-01T00:00:00Z", contributors: 0, reviewCount: 0, topics: [],
  };
  const remote = {
    team: team as MemoryTeam | null, offline: false, receipt: true, conflict: false, duplicate: false, otherOwner: false,
    saved: new Set<string>(), methods: [] as string[], posted: [] as ProductReview[],
  };
  const fetchImpl: typeof fetch = async (url, init) => {
    const request = new URL(String(url));
    assert.equal(request.origin, "https://fixture.invalid");
    assert.equal(request.pathname, "/api/extension/desktop-memory");
    remote.methods.push(init!.method!);
    if (remote.offline) throw new TypeError("disconnected");
    let reviewId: string | undefined;
    if (init!.method === "POST") {
      const body = JSON.parse(String(init!.body)) as ProductReview;
      remote.posted.push(body);
      assert.equal(body.action, "review");
      assert.equal(body.teamId, remote.team!.id);
      assert.equal(body.joinedAt, remote.team!.joinedAt);
      if (remote.duplicate && remote.posted.length === 1) {
        return Response.json({ code: 409, reason: "already_reviewed" }, { status: 409 });
      }
      if (remote.conflict) return Response.json({ code: 409 }, { status: 409 });
      remote.saved.add(body.id);
      reviewId = body.id;
    } else {
      assert.equal(request.searchParams.get("scope"), "team");
      const query = request.searchParams.get("reviewId");
      if (query && remote.receipt && remote.saved.has(query)) reviewId = query;
    }
    return Response.json({ code: 200, data: {
      reviewId, team: remote.team, privateMemories: [], ownerUserId: remote.otherOwner ? 702 : user.id,
    } });
  };
  const start = () => new CloudMemoryService(db, auth, { baseUrl: "https://fixture.invalid", fetchImpl });
  const cloud = start();
  const memoryService = new MemoryService({ db, cloud, getOwnerUserId: () => user.id });
  const context = {
    db, memoryService, getExtensionUserId: () => user.id,
    productWorkflows: new ProductWorkflowCoordinator(),
    browser: { status: async () => ({ loggedIn: true, loginAccount: account }) },
    remoteProducts: { get: async (id: string) => db.getProduct(id) },
    readiness: () => ({ ready: true, issues: [], completion: 100 }), emitProduct() {},
  } as unknown as MainIpcContext;
  installProductAgent(context);
  const status = () => cloud.run({ action: "status" });
  const queue = (key = productId) => db.runProductTransaction(() => queueReview(db, owner, account, key, example));
  return { context, dir, db, cloud, remote, team, user, queue, start, status };
}

function completionFixture(t: TestContext, preflight = true) {
  const setupData = setup(t);
  const { context, db } = setupData;
  const p = productDetail(loadCase("xian"));
  p.product = normalisePlatformHotelProduct(p.product);
  Object.assign(p, { productId, vbkAccount: account, basicInfoSaved: true, status: "automating" });
  const phases = requiredAgentPhases(db.saveLocalProductState(p, owner, 1));
  db.saveAutomation(p.id, {
    id: "simulated-run", status: "succeeded", logs: [],
    phases: phases.map(phase => ({ phase, status: !preflight && phase === "preflight" ? "failed" : "completed" })),
  });
  const at = new Date().toISOString();
  const approval: AgentApproval = {
    id: "fixture-approval", accountKey: account, status: "approved", createdAt: at,
    scope: phases.map(phase => "vbk.write_phase:" + phase), summary: "隔离回读样例",
    productVersion: agentProductVersion(db.getProduct(p.id)!), generateTrafficChildren: false,
  };
  const snapshot: AgentSnapshot = {
    localProductId: p.id, run: { id: "run", status: "running", createdAt: at, updatedAt: at },
    events: [{ id: "ev", type: "approval", runId: "run", createdAt: at, content: "样例审批", data: { approval } }],
  };
  db.saveAgentSnapshot(snapshot);
  const complete = () => context.agentCore!.completeApprovedWorkflow(p.id, approval.id);
  return { ...setupData, id: p.id, snapshot, approval, complete };
}

test("真实完成回调只发送匿名复盘，独立读取确认，重复完成及保存历史快照不会增加复盘数", async t => {
  const { db, dir, context, cloud, complete, remote, status, id } = completionFixture(t);
  assert.equal(remote.methods.length, 0);
  const result = await complete();
  assert.equal(result.run?.status, "completed");
  await cloud.flushReviews();
  assert.deepEqual(remote.methods, ["GET", "POST", "GET"]);
  const posted = remote.posted[0];
  assert.match(posted.id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(posted, { action: "review", id: posted.id, teamId: 13, joinedAt: "2020-01-01T00:00:00Z", productForm: "privateTour",
    findings: ["multi_city_stay", "separate_return", "manual_cover"] });
  assert.equal((await status()).pendingReviews, 0);
  const reader = new VbkDatabase(dir);
  try {
    assert.equal(reader.latestWorkflowTaskForProduct(id)?.status, "succeeded");
    assert.equal(reader.getAgentSnapshot(id)?.run?.status, "completed");
  } finally { reader.close(); }
  await complete();
  persistAgentProgress(context, result);
  persistAgentProgress(context, result, result.run!.id);
  await cloud.flushReviews();
  assert.equal(remote.posted.length, 1);
  assert.equal(db.getProduct(id)?.status, "draft_saved");
});

test("最终回读未通过时暂停，不复盘、不上传，普通完成消息、过期回调和待审批不能触发", async t => {
  const { context, snapshot, complete, cloud, remote, status } = completionFixture(t, false);
  assert.equal((await complete()).run?.status, "paused");
  for (const state of ["waiting_approval", "failed", "abandoned", "completed"] as const) {
    snapshot.run!.status = state;
    persistAgentProgress(context, snapshot);
    persistAgentProgress(context, snapshot, "old-run");
  }
  await cloud.flushReviews();
  assert.equal((await status()).pendingReviews, 0);
  assert.deepEqual(remote.methods, []);
});

test("仅重试向导阶段、切换应用账号均不能代替当前产品的创建完成", async t => {
  const { db, snapshot, approval, complete, user, cloud, remote } = completionFixture(t);
  approval.wizardStageRetry = { phase: "basic", alreadyAdvanced: true };
  db.saveAgentSnapshot(snapshot);
  await complete();
  delete approval.wizardStageRetry;
  db.saveAgentSnapshot(snapshot);
  user.id++;
  await complete();
  user.id--;
  await cloud.flushReviews();
  assert.deepEqual(remote.methods, []);
});

test("断网时已完成的产品仍成功，重启后按账号补传，丢失独立回执仍保留同一编号待核实", async t => {
  const { complete, db, id, remote, cloud, user, start, status } = completionFixture(t);
  remote.offline = true;
  assert.equal((await complete()).run?.status, "completed");
  await cloud.flushReviews();
  assert.equal(db.latestWorkflowTaskForProduct(id)?.status, "succeeded");
  assert.equal((await status()).pendingReviews, 1);
  assert.match((await status()).reviewError!, /网络/);
  const restarted = start();
  remote.offline = false;
  user.id++;
  await restarted.flushReviews();
  assert.equal(remote.posted.length, 0);
  user.id--;
  remote.receipt = false;
  await restarted.flushReviews();
  assert.equal((await restarted.run({ action: "status" })).pendingReviews, 1);
  remote.receipt = true;
  await restarted.flushReviews();
  assert.equal((await restarted.run({ action: "status" })).pendingReviews, 0);
  assert.equal(remote.saved.size, 1);
  assert.equal(remote.posted[0].id, remote.posted[1].id);
});

test("离线后才入组、转组和退组不会把既有复盘补给新的团队", async t => {
  const { cloud, queue, remote, status, team } = setup(t);
  queue("before");
  team.joinedAt = "2099-01-01T00:00:00Z";
  await cloud.flushReviews();
  assert.equal(remote.posted.length, 0);
  team.joinedAt = "2020-01-01T00:00:00Z";
  queue("pinned");
  remote.receipt = false;
  await cloud.flushReviews();
  team.id++;
  await cloud.flushReviews();
  assert.equal(remote.posted.length, 1);
  remote.team = null;
  queue("unassigned");
  await cloud.flushReviews();
  assert.equal(remote.posted.length, 1);
  assert.equal((await status()).pendingReviews, 0);
});

test("错账号响应与暂时冲突不能确认成功，多个并发任务共用一次队列消费", async t => {
  const { queue, remote, cloud, status } = setup(t);
  assert.ok(queue());
  assert.equal(queue(), false);
  assert.ok(queue("other-product"));
  remote.otherOwner = true;
  await cloud.flushReviews();
  assert.equal((await status()).pendingReviews, 2);
  assert.equal(remote.posted.length, 0);
  remote.otherOwner = false;
  remote.conflict = true;
  await cloud.flushReviews();
  assert.equal((await status()).pendingReviews, 2);
  remote.conflict = false;
  await Promise.all([cloud.flushReviews(), cloud.flushReviews()]);
  assert.equal(remote.saved.size, 2);
  assert.equal((await status()).pendingReviews, 0);
  assert.equal(queue(), false);
});

test("已有复盘的产品不覆盖他人经验，后续产品仍继续登记并回读", async t => {
  const { queue, remote, cloud, status } = setup(t);
  queue("already-reviewed");
  queue("new");
  remote.duplicate = true;
  await cloud.flushReviews();
  assert.deepEqual(remote.methods, ["GET", "POST", "POST", "GET"]);
  assert.equal(remote.saved.size, 1);
  assert.equal((await status()).pendingReviews, 0);
  assert.equal(queue("already-reviewed"), false);
});

test("旧的未入组回执只结算请求前的产品，入组后并发完成的新产品重新核对团队", async t => {
  const { cloud, queue, remote, status, team } = setup(t);
  remote.team = null;
  queue("before-joining");
  const sending = cloud.flushReviews();
  assert.deepEqual(remote.methods, ["GET"]);
  remote.team = team;
  queue("after-joining");
  await Promise.all([sending, cloud.flushReviews()]);
  assert.deepEqual(remote.methods, ["GET", "GET", "POST", "GET"]);
  assert.equal(remote.posted.length, 1);
  assert.equal((await status()).pendingReviews, 0);
});

test("即使设备时间偏快，同一团队退组重入也不能补发上一段成员资格的复盘", async t => {
  const { cloud, queue, remote, status, team } = setup(t);
  remote.conflict = true;
  queue("old");
  await cloud.flushReviews();
  assert.equal((await status()).pendingReviews, 1);
  team.joinedAt = "2021-01-01T00:00:00.100012+00:00";
  remote.conflict = false;
  queue("new");
  await cloud.flushReviews();
  assert.equal(remote.posted.length, 2);
  assert.notEqual(remote.posted[0].id, remote.posted[1].id);
  assert.equal((await status()).pendingReviews, 0);
});

test("断网恢复后立即规划新产品，先补传待复盘产品再读取团队经验", async t => {
  const { cloud, queue, remote, status } = setup(t);
  remote.offline = true;
  queue("offline");
  await cloud.flushReviews();
  assert.equal((await status()).pendingReviews, 1);
  remote.offline = false;
  await cloud.teamForModel(owner, true);
  assert.deepEqual(remote.methods, ["GET", "GET", "POST", "GET", "GET"]);
  assert.equal((await status()).pendingReviews, 0);
  assert.equal((await status()).reviewError, undefined);
});
