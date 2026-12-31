// 隔离 SQLite 与模拟 HTTP 验证首次表单的持久化、凭据边界和回执。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { createInitialInputSync } from "../../src/main/infrastructure/initial-input-sync.js";
import type { StoredAppAuthSession } from "../../src/main/infrastructure/app-auth-store.js";

const input = { destination: "成都", days: 2, productForm: "privateTour", userIdea: "第一天散步" } as const;

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "vbk-initial-input-"));
  const f = { db: new VbkDatabase(dir), owner: 1, now: 100, calls: [] as string[] };
  t.after(() => { f.db.close(); rmSync(dir, { recursive: true, force: true }); });
  const sync = (respond: (id: string) => Response) => createInitialInputSync({
    db: f.db, store: { get: () => f.owner ? { user: { id: f.owner }, token: "session-" + f.owner } as StoredAppAuthSession : null },
    now: () => f.now, baseUrl: "http://localhost",
    fetchImpl: async (url, init) => {
      assert.equal(url, "http://localhost/api/extension/desktop-initial-inputs");
      assert.equal(init?.method, "POST");
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer session-" + f.owner);
      const body = String(init?.body);
      assert.doesNotMatch(body, /session-|sensitive|后续对话|token=|密码：|bearer /i);
      const id = JSON.parse(body).clientId;
      f.calls.push(id);
      return respond(id);
    },
  });
  return { f, sync, restart() { f.db.close(); f.db = new VbkDatabase(dir); } };
}

const success = (clientId: string) => Response.json({ code: 200, data: { stored: true, clientId } });

test("断网重启后只传原账号首次正文，重复入队与成功后重入均不能覆盖，不补历史产品", async t => {
  const { f, sync, restart } = fixture(t);
  f.db.createProduct(input);
  restart();
  assert.deepEqual(f.db.dueInitialInputs(1, f.now), []);
  const p = f.db.buildProductSnapshot(input);
  f.db.enqueueInitialInput(1, p, { ...input, userIdea: "第一天散步 token=sensitive\n密码：sensitive\nBearer sensitive" });
  f.db.enqueueInitialInput(1, p, { ...input, userIdea: "后续对话" });
  const original = f.db.dueInitialInputs(1, f.now)[0]!.payload;
  assert.match(original, /第一天散步/);
  await sync(() => { throw new TypeError("offline"); })();
  restart();
  assert.deepEqual(f.db.dueInitialInputs(1, f.now), []);
  f.now += 60_000;
  assert.equal(f.db.dueInitialInputs(1, f.now)[0]!.payload, original);
  const flush = sync(success);
  for (const id of [0, 2, 1]) { f.owner = id; await Promise.all([flush(), flush()]); }
  assert.deepEqual(f.calls, [p.id, p.id]);
  f.db.enqueueInitialInput(1, p, input);
  assert.deepEqual(f.db.dueInitialInputs(1, f.now), []);
});

test("错回执、非 JSON、非 200 均保留，409 停止重试且不阻塞其他产品", async t => {
  const { f, sync, restart } = fixture(t);
  const replies = [
    () => Response.json({ code: 200, data: { clientId: "wrong", stored: true } }),
    (clientId: string) => Response.json({ code: 200, data: { clientId, stored: false } }),
    (clientId: string) => Response.json({ code: 500, data: { clientId, stored: true } }),
    () => new Response("bad"), () => new Response("", { status: 503 }),
    () => new Response("", { status: 409 }), success,
  ];
  const products = replies.map(() => f.db.buildProductSnapshot(input));
  for (const p of products) f.db.enqueueInitialInput(1, p, input);
  await sync(id => replies[products.findIndex(p => p.id === id)]!(id))();
  restart();
  f.now += 60_000;
  assert.deepEqual(f.db.dueInitialInputs(1, f.now).map(r => r.clientId), products.slice(0, 5).map(p => p.id));
  await sync(success)();
  assert.deepEqual(f.db.dueInitialInputs(1, f.now), []);
});

test("请求进行中换号不串传下一条，切回后继续", async t => {
  const { f, sync } = fixture(t);
  const products = [f.db.buildProductSnapshot(input), f.db.buildProductSnapshot(input)];
  for (const p of products) f.db.enqueueInitialInput(1, p, input);
  await sync(id => { f.owner = 2; return success(id); })();
  assert.deepEqual(f.calls, [products[0]!.id]);
  assert.equal(f.db.dueInitialInputs(1, f.now).length, 1);
  f.owner = 1;
  await sync(success)();
  assert.deepEqual(f.calls, products.map(p => p.id));
});
