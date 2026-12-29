// 用隔离的两台 SQLite 和可注入故障的云端协议验证个人记忆同步。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { MemoryInput } from "../../src/shared/contracts.js";
import type { PrivateChange, PrivateRecord } from "../../src/shared/contracts-cloud-memory.js";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { PrivateMemorySync } from "../../src/main/memory/private-sync.js";
import { CloudAccountError, CloudConflictError, CloudMemoryError } from "../../src/main/memory/cloud-error.js";

function device(t: TestContext, owner = 11) {
  const path = mkdtempSync(join(tmpdir(), "vbk-private-sync-"));
  let db = new VbkDatabase(path);
  t.after(() => { db.close(); rmSync(path, { recursive: true, force: true }); });
  let sync = new PrivateMemorySync(db, owner);
  return {
    get db() { return db; },
    get sync() { return sync; },
    restart() { db.close(); db = new VbkDatabase(path); sync = new PrivateMemorySync(db, owner); },
    add(content: string, extra: Partial<MemoryInput> = {}) {
      return db.saveUserMemory({ kind: "explicit", ownerUserId: owner, topic: "copywriting", content, ...extra }).memory;
    },
    list() { return db.listUserMemories(owner, { includeInactive: true, limit: 200 }); },
    edit(id: string, content: string) { db.updateUserMemory(owner, id, { content }); },
    remove(id: string) { db.deleteUserMemory(owner, id); },
  };
}

function cloud() {
  const records = new Map<string, PrivateRecord>();
  const changes: PrivateChange[] = [];
  let reads = 0;
  return {
    records, changes,
    get reads() { return reads; },
    assertActive() {},
    async read() { reads++; return structuredClone([...records.values()]); },
    async write(change: PrivateChange) {
      const { id, baseVersion } = change;
      const previous = records.get(id);
      if ((previous?.version ?? 0) !== baseVersion || previous?.deleted) throw new CloudConflictError("版本冲突");
      if (change.action === "save" && [...records.values()].some(row => !row.deleted && row.id !== id
        && row.topic === change.topic && row.content === change.content)) throw new CloudConflictError("已有同正文");
      changes.push(structuredClone(change));
      const version = baseVersion + 1;
      records.set(id, change.action === "delete" ? { id, version, deleted: true } : {
        id, version, deleted: false, content: change.content, topic: change.topic,
        conditions: change.conditions, enabled: change.enabled,
      });
    },
  };
}

async function paired(t: TestContext) {
  const a = device(t), b = device(t), remote = cloud();
  const first = a.add("文案短一些", { conditions: ["写标题"], preferenceKey: "default", sourceKind: "agent:user",
    taskId: "真实任务", sourceEventId: "真实事件", rawExcerpt: "不应发送的原文" });
  await a.sync.sync(remote);
  await b.sync.sync(remote);
  const second = b.list()[0]!;
  return { a, b, remote, first, second, id: remote.changes[0]!.id };
}

test("独立 ID 双向同步，只有个人偏好字段离开设备，回读后无重复上传", async t => {
  const { a, b, remote, first, second, id } = await paired(t);
  assert.equal(new Set([first.id, second.id, id]).size, 3);
  assert.deepEqual(remote.changes, [{ action: "save", id, baseVersion: 0,
    topic: "copywriting", content: "文案短一些", conditions: ["写标题"], enabled: true }]);
  assert.equal(remote.reads, 3);
  assert.deepEqual(b.db.listMemoryEvidence(11, second.id), []);
  assert.doesNotMatch(a.db.getSetting("privateMemorySync:v1:11")!.value, /真实|文案|标题|原文/);
  b.db.updateUserMemory(11, second.id, { status: "inactive", conditions: ["节假日"], topic: "itinerary" });
  assert.equal(b.sync.status().pending, 1);
  await b.sync.sync(remote);
  a.restart();
  await a.sync.sync(remote);
  const current = a.db.getUserMemory(11, first.id)!;
  assert.equal(current.status, "inactive");
  assert.equal(current.topic, "itinerary");
  assert.deepEqual(current.conditions, ["节假日"]);
  assert.equal(current.preferenceKey, "default");
  assert.equal(a.db.listMemoryEvidence(11, first.id).length, 1);
  await a.sync.sync(remote);
  assert.equal(remote.changes.length, 2);
  assert.deepEqual(a.sync.status(), { pending: 0, conflicts: [] });
});

test("扫描超过一页只同步本人全局显式有效数据，异账号、推断、私密、过长和产品记录不参与", async t => {
  const a = device(t), remote = cloud();
  for (let i = 0; i < 205; i++) a.add("文案建议" + i, { status: i % 2 === 0 ? "inactive" : "active" });
  a.add("不应共享", { scopeType: "product", scopeKey: "p" });
  a.add("异账号", { ownerUserId: 12 });
  a.add("推断结论", { kind: "inferred" });
  a.add("等待确认", { status: "pending" });
  a.add("文案内有密码示例");
  a.add("条件敏感", { conditions: ["账户资料"] });
  a.add("含有旧敏感键", { preferenceKey: "api_key" });
  a.add("联系人示例@example.com");
  a.add("联系人 138-0013-8000");
  a.add("标题建议", { conditions: ["销售@example.com"] });
  a.add("原始需求", { topic: "basicInfo" });
  a.add('{"userIdea":"仅限本机"}');
  a.add("隐藏\u200b字符");
  a.add("条件过长", { conditions: ["字".repeat(121)] });
  a.add("文".repeat(1001));
  assert.equal(a.sync.status().pending, 205);
  await a.sync.sync(remote);
  assert.equal(remote.changes.length, 205);
  assert.ok(remote.changes.every(change => change.action === "save" && /^文案建议\d+$/u.test(change.content)));
  const other = new PrivateMemorySync(a.db, 12);
  assert.equal(other.status().pending, 1);
  assert.equal(a.sync.status().pending, 0);
  const linked = a.db.listUserMemories(11, { limit: 200 }).find(row => row.content.startsWith("文案建议"))!;
  a.db.updateUserMemory(11, linked.id, { status: "archived" });
  await a.sync.sync(remote);
  assert.equal(remote.changes.length, 205, "退出同步范围不等于删除");
});

test("双方修改保留两个版本，明确选择本机后按最新云端版本更新，冲突可在重启后重新识别", async t => {
  const { a, b, remote, first, second, id } = await paired(t);
  a.edit(first.id, "甲端修改");
  b.edit(second.id, "乙端修改");
  await b.sync.sync(remote);
  await a.sync.sync(remote);
  const expected = { id, version: 2, local: "甲端修改", remote: "乙端修改" };
  assert.deepEqual(a.sync.status().conflicts, [expected]);
  assert.equal(a.list()[0]?.content, "甲端修改");
  assert.equal(remote.changes.length, 2);
  a.restart();
  await a.sync.sync(remote);
  assert.deepEqual(a.sync.status().conflicts, [expected]);
  await a.sync.sync({ ...remote, resolve: { id, version: 2, choice: "local" } });
  assert.equal(remote.changes.at(-1)?.baseVersion, 2);
  await b.sync.sync(remote);
  assert.equal(b.list()[0]?.content, "甲端修改");
  assert.deepEqual(a.sync.status(), { pending: 0, conflicts: [] });
});

test("本机删除遇到云端修改需确认，选择云端后恢复；同步删除后离线旧设备不能复活", async t => {
  const { a, b, remote, first, second, id } = await paired(t);
  a.remove(first.id);
  b.edit(second.id, "云端修改");
  await b.sync.sync(remote);
  await a.sync.sync(remote);
  assert.deepEqual(a.sync.status().conflicts, [{ id, version: 2, local: null, remote: "云端修改" }]);
  await a.sync.sync({ ...remote, resolve: { id, version: 2, choice: "remote" } });
  assert.equal(a.list()[0]?.content, "云端修改");
  b.edit(second.id, "离线修改");
  a.remove(a.list()[0]!.id);
  await a.sync.sync(remote);
  b.restart();
  await b.sync.sync(remote);
  assert.deepEqual(b.sync.status().conflicts, [{ id, version: 3, local: "离线修改", remote: null }]);
  await assert.rejects(b.sync.sync({ ...remote, resolve: { id, version: 3, choice: "local" } }), /已删除/);
  assert.equal(b.list()[0]?.content, "离线修改");
  await b.sync.sync({ ...remote, resolve: { id, version: 3, choice: "remote" } });
  assert.deepEqual(b.list(), []);
  await b.sync.sync(remote);
  assert.equal(remote.changes.length, 3);
  assert.equal(remote.records.get(id)?.deleted, true);
});

test("回执丢失后重启时按原 ID 识别首次写入，离线删除不能被重新下载", async t => {
  const a = device(t), remote = cloud();
  const first = a.add("记录原始偏好");
  await assert.rejects(a.sync.sync({ ...remote, write: async change => {
    await remote.write(change);
    throw new Error("响应中断");
  } }), /响应中断/);
  a.remove(first.id);
  a.restart();
  await a.sync.sync(remote);
  assert.deepEqual(a.list(), []);
  assert.equal(remote.changes.length, 2);
  assert.equal(remote.changes[1]?.id, remote.changes[0]?.id);
  assert.equal(remote.changes[1]?.action, "delete");
  assert.equal(a.sync.status().pending, 0);
});

test("云端同轮删除并明确重建同正文时，旧记录被移除且新记录有独立编号", async t => {
  const { a, b, first, second, id, remote } = await paired(t);
  a.remove(first.id);
  a.add(first.content, { conditions: ["新版条件"] });
  await a.sync.sync(remote);
  await b.sync.sync(remote);
  assert.equal(remote.records.get(id)?.deleted, true);
  assert.equal(b.db.getUserMemory(11, second.id), undefined);
  assert.deepEqual(b.list().map(row => row.conditions), [["新版条件"]]);
  assert.equal(b.sync.status().pending, 0);
});

test("同主题正文的初次合并不覆盖停用状态，选择云端前明确展示差异", async t => {
  const a = device(t), b = device(t), remote = cloud();
  const first = a.add("事先确认报价");
  const second = b.add(first.content, { status: "inactive" });
  await a.sync.sync(remote);
  await b.sync.sync(remote);
  const conflict = b.sync.status().conflicts[0]!;
  assert.match(conflict.local!, /已停用/);
  assert.match(conflict.remote!, /已启用/);
  assert.equal(b.db.getUserMemory(11, second.id)?.status, "inactive");
  assert.equal(remote.changes.length, 1);
  await b.sync.sync({ ...remote, resolve: { id: conflict.id, version: conflict.version, choice: "remote" } });
  assert.equal(b.db.getUserMemory(11, second.id)?.status, "active");
  assert.equal(b.list().length, 1);
});

test("两台设备同时上传同一偏好，冲突后绑定胜出的云端编号；不同启停状态仍需确认", async t => {
  for (const inactive of [false, true]) {
    const a = device(t), b = device(t), remote = cloud();
    const first = a.add("保留行程顺序", { status: inactive ? "inactive" : "active" });
    b.add(first.content);
    await a.sync.sync({ ...remote, write: async change => {
      await b.sync.sync(remote);
      await remote.write(change);
    } });
    const id = remote.changes[0]!.id;
    assert.equal(remote.changes.length, 1);
    assert.equal(a.list().length, 1);
    assert.equal(a.list()[0]?.status, first.status);
    if (inactive) {
      assert.equal(a.sync.status().conflicts[0]?.id, id);
      await a.sync.sync({ ...remote, resolve: { id, version: 1, choice: "local" } });
    }
    assert.deepEqual(a.sync.status(), { pending: 0, conflicts: [] });
    a.restart();
    a.edit(first.id, "改用原有顺序");
    await a.sync.sync(remote);
    await b.sync.sync(remote);
    assert.equal(remote.records.size, 1);
    assert.equal(remote.changes.at(-1)?.id, id);
    assert.equal(b.list()[0]?.status, first.status);
    assert.equal(b.list()[0]?.content, "改用原有顺序");
  }
});

test("已有版本改成另一条同正文时明确提示，两个远端编号都不能被覆盖", async t => {
  const a = device(t), remote = cloud();
  const first = a.add("偏好第一条");
  const second = a.add("偏好第二条");
  await a.sync.sync(remote);
  a.edit(first.id, second.content);
  await assert.rejects(a.sync.sync(remote), /同主题|重复/);
  assert.equal(remote.changes.length, 2);
  assert.equal(a.sync.status().pending, 1);
  a.edit(first.id, "修改后的第一条");
  await a.sync.sync(remote);
  assert.equal(remote.changes.length, 3);
  assert.equal(a.sync.status().pending, 0);
});

test("上传时的本地更新与删除保留到下轮，断网重试不丢变更", async t => {
  const a = device(t), remote = cloud();
  const first = a.add("原始文字");
  await a.sync.sync({ ...remote, write: async change => {
    await remote.write(change);
    a.edit(first.id, "期间修改");
  } });
  assert.equal(a.sync.status().pending, 1);
  assert.equal(a.list()[0]?.content, "期间修改");
  await assert.rejects(a.sync.sync({ ...remote, write: async () => { throw new Error("断网"); } }), /断网/);
  a.restart();
  await a.sync.sync({ ...remote, write: async change => {
    await remote.write(change);
    a.remove(first.id);
  } });
  assert.equal(a.sync.status().pending, 1);
  assert.deepEqual(a.list(), []);
  await a.sync.sync(remote);
  assert.deepEqual(remote.changes.map(row => row.action), ["save", "save", "delete"]);
  assert.equal(a.sync.status().pending, 0);
});

test("云端并发更新返回冲突，选择时本地已变或远端版本已变均不能覆盖", async t => {
  const { a, b, remote, first, second, id } = await paired(t);
  a.edit(first.id, "甲端新值");
  b.edit(second.id, "乙端新值");
  await a.sync.sync({ ...remote, write: async change => {
    await b.sync.sync(remote);
    await remote.write(change);
  } });
  assert.equal(a.sync.status().conflicts[0]?.remote, "乙端新值");
  a.edit(first.id, "再次修改");
  const resolve = { id, version: 2, choice: "remote" } as const;
  await assert.rejects(a.sync.sync({ ...remote, resolve }), /冲突已变化/);
  await a.sync.sync(remote);
  b.edit(second.id, "云端再次修改");
  await b.sync.sync(remote);
  await assert.rejects(a.sync.sync({ ...remote, resolve }), /冲突已变化/);
  assert.equal(a.list()[0]?.content, "再次修改");
});

test("首次写入缺少独立回读不会当作已完成，下次使用相同云端 ID", async t => {
  const a = device(t), remote = cloud();
  a.add("使用相同编号");
  let attempted: PrivateChange | undefined;
  await assert.rejects(a.sync.sync({ ...remote, write: async change => { attempted = change; } }), /尚未返回/);
  assert.equal(a.sync.status().pending, 1);
  a.restart();
  await a.sync.sync(remote);
  assert.deepEqual(remote.changes, [attempted]);
  assert.equal(a.sync.status().pending, 0);
});

test("账号切换、敏感云端数据或缺失已同步的记录均不触发本地覆盖", async t => {
  const a = device(t), remote = cloud();
  const id = randomUUID();
  const incoming = { id, version: 1, deleted: false, enabled: true, content: "云端新偏好", topic: "general", conditions: [] } as const;
  remote.records.set(id, { ...incoming, conditions: [] });
  let active = true;
  await assert.rejects(a.sync.sync({ ...remote,
    assertActive: () => { if (!active) throw new CloudAccountError("账号切换"); },
    read: async () => { active = false; return remote.read(); },
  }), CloudAccountError);
  assert.deepEqual(a.list(), []);
  await assert.rejects(a.sync.sync({ ...remote, read: async () => [{ ...incoming, conditions: ["验证码"] }] }), CloudMemoryError);
  assert.deepEqual(a.list(), []);
  await a.sync.sync(remote);
  await assert.rejects(a.sync.sync({ ...remote, read: async () => [] }), /缺少/);
  assert.equal(a.list()[0]?.content, incoming.content);
  assert.equal(remote.changes.length, 0);
});
