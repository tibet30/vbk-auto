// 在隔离的 SQLite 中验证记忆来源、偏好范围、选择顺序和生命周期。
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { MemoryService, buildMemoryPromptContext } from "../../src/main/memory/memory-service.js";
import { validateIpcArguments } from "../../src/main/infrastructure/ipc-input.js";

function fixture(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "vbk-recall-"));
  const db = new VbkDatabase(path);
  const service = new MemoryService({ db, getOwnerUserId: () => 7 });
  const product = db.saveLocalProductState(db.buildProductSnapshot({
    destination: "成都", days: 2, productForm: "privateTour",
  }), 7, 1);
  t.after(() => { db.close(); rmSync(path, { recursive: true, force: true }); });
  return { db, service, path, localProductId: product.id };
}

test("记忆开关只影响新增捕获，停用和恢复保留适用条件，删除同时清除证据", (t) => {
  const { service, path } = fixture(t);
  const saved = service.captureExplicitFromUserMessage("记住以后文案简洁些")!.memory;
  service.settings({ autoCapture: false });
  assert.equal(service.captureExplicitFromUserMessage("记住避免重复的景点"), undefined);
  assert.equal(service.loadContextMemories().lines.length, 1);
  service.disable(saved.id);
  assert.deepEqual(service.loadContextMemories().lines, []);
  service.update(saved.id, { status: "active" });
  const other = new VbkDatabase(path);
  try {
    const reader = new MemoryService({ db: other, getOwnerUserId: () => 7 });
    assert.equal(reader.settings().autoCapture, false);
    assert.deepEqual(reader.get(saved.id)?.conditions, ["长期偏好"]);
    assert.equal(reader.evidence(saved.id).length, 1);
    service.delete(saved.id);
    assert.equal(reader.get(saved.id), undefined);
    assert.deepEqual(reader.evidence(saved.id), []);
  } finally { other.close(); }
});

test("偏好摘录不携带口令前的私密信息或下一句行程，手工录入与修改也校验敏感内容", (t) => {
  const { service } = fixture(t);
  const { memory } = service.captureExplicitFromUserMessage("密码是示例，记住以后文案简洁。第一天去成都")!;
  assert.equal(memory.content, "以后文案简洁");
  assert.equal(service.evidence(memory.id)[0]?.rawExcerpt, memory.content);
  assert.throws(() => service.saveExplicit({ topic: "other", content: "password=example" }), /敏感/);
  assert.throws(() => service.update(memory.id, { conditions: ["验证码"] }), /敏感/);
  assert.throws(() => service.update(memory.id, { content: "联系 13800138000" }), /敏感/);
  assert.equal(service.captureExplicitFromUserMessage("记住我的 API Key 是示例"), undefined);
  assert.equal(service.captureExplicitFromUserMessage("不要 记住这次的报价"), undefined);
  assert.equal(service.captureExplicitFromUserMessage("你还记住了哪些偏好？"), undefined);
  assert.equal(service.list().length, 1);
});

test("产品偏好不扩散到新产品，通用任务的临时要求和缺产品上下文的指令不升级为全局偏好", (t) => {
  const { service, localProductId } = fixture(t);
  assert.equal(service.captureExplicitFromUserMessage("记住这个产品慢一点"), undefined);
  assert.equal(service.captureExplicitFromUserMessage("记住本次任务用蓝色", { taskId: "other" }), undefined);
  const saved = service.captureExplicitFromUserMessage("记住这次行程轻松一些", { localProductId });
  assert.equal(saved?.memory.scopeType, "product");
  assert.deepEqual(service.loadContextMemories().lines, []);
  assert.equal(service.loadContextMemories({ localProductId }).lines.length, 1);
});

test("优先选择本产品和当前话题，待确认、推断、历史敏感项及过长条目不会挤掉可用偏好", (t) => {
  const { service, db, localProductId } = fixture(t);
  const older = service.saveExplicit({ topic: "copywriting", content: "文案偏好简洁" }).memory;
  for (let i = 0; i < 28; i++) service.saveExplicit({ topic: "transport", content: "交通偏好" + i });
  service.saveExplicit({ topic: "copywriting", content: "超".repeat(250) });
  for (let i = 0; i < 15; i++) service.saveExplicit({ topic: "copywriting", content: "候选" + i, status: "pending" });
  db.saveUserMemory({ ownerUserId: 7, kind: "inferred", topic: "copywriting", content: "推断语气" });
  db.saveUserMemory({ ownerUserId: 7, kind: "explicit", topic: "copywriting", content: "密码是示例" });
  const product = service.captureExplicitFromUserMessage("记住本产品行程留白", { localProductId })!.memory;
  const context = service.loadContextMemories({ localProductId, query: "写文案", maxItems: 2, maxTokens: 100 });
  assert.equal(context.lines.length, 2);
  assert.match(context.lines[0]!, /本产品行程留白/);
  assert.match(context.lines[1]!, /文案偏好简洁/);
  assert.ok(context.budgets.usedTokens <= context.maxTokens);
  assert.ok(service.list({ status: ["active"] }).every(item => item.status === "active"));
  const restricted = buildMemoryPromptContext({
    scope: "global", scopeKey: null, memories: [product, { ...older, status: "pending" }, older, older],
  });
  assert.equal(restricted.lines.length, 1);
  assert.equal(restricted.skipped, 3);
});

test("写入来源证据失败时没有半条偏好，记忆不可用不打断对话", (t) => {
  const { service, path } = fixture(t);
  const raw = new Database(join(path, "vbk-desktop.sqlite"));
  try {
    raw.exec("CREATE TRIGGER deny_evidence BEFORE INSERT ON memory_evidence BEGIN SELECT RAISE(ABORT, 'test'); END");
    assert.equal(service.captureExplicitFromUserMessage("记住文案简洁"), undefined);
    assert.deepEqual(service.list(), []);
  } finally { raw.close(); }
});

test("设置页只能用 null 访问本账号管理入口，仍校验产品 ID 和分页参数", () => {
  assert.doesNotThrow(() => validateIpcArguments("memory:list", [null, { includeInactive: true, offset: 10100 }]));
  assert.doesNotThrow(() => validateIpcArguments("memory:settings", [null, { autoCapture: false }]));
  assert.doesNotThrow(() => validateIpcArguments("memory:update", [null, "m", { status: "active" }]));
  assert.throws(() => validateIpcArguments("memory:list", ["../bad"]));
  assert.throws(() => validateIpcArguments("memory:list", [null, { offset: -1 }]));
  assert.throws(() => validateIpcArguments("memory:saveExplicit", [null, { topic: "a", content: "ab" }]));
});
