import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAppAuthStore, type AppAuthStore } from "../../src/main/infrastructure/app-auth-store.js";
import { createDesktopAccessGate } from "../../src/main/infrastructure/desktop-access.js";
import type { DesktopAccessSnapshot } from "../../src/shared/contracts-desktop-access.js";

const future = "2099-08-27 12:00:00";

function fixture(t: test.TestContext, options: { withSession?: boolean } = {}): AppAuthStore {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vbk-desktop-access-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createAppAuthStore(path.join(root, "session.json"));
  if (options.withSession !== false) {
    store.set({
      token: "access-token",
      expiresAt: future,
      user: { id: 7, name: "运营", phone: "13800138000", status: "active", expiresAt: future },
    });
  }
  return store;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function allowBody(key = "vbk_671205") {
  return {
    code: 200,
    message: "success",
    data: { allowed: true, reason: null, message: "", vbkAccountKey: key, checkedAt: "2026-11-30T10:00:00+08:00" },
  };
}

function denyBody(key = "vbk_9999999") {
  return {
    code: 200,
    message: "success",
    data: {
      allowed: false,
      reason: "not_whitelisted",
      message: `VBK 账号 ${key} 不在授权名单内。`,
      vbkAccountKey: key,
      checkedAt: "2026-11-30T10:00:00+08:00",
    },
  };
}

function gateFor(
  store: AppAuthStore,
  fetchImpl: typeof fetch,
  onChange?: (snapshot: DesktopAccessSnapshot) => void,
  clock = { now: 1_000_000 },
) {
  const gate = createDesktopAccessGate({
    store,
    baseUrl: "https://example.test",
    fetchImpl,
    now: () => clock.now,
    onChange,
  });
  return { gate, clock };
}

test("白名单内的账号放行，并带上应用登录 token 与 vbk 账号参数", async (t) => {
  const store = fixture(t);
  const calls: string[] = [];
  const { gate } = gateFor(store, async (input, init) => {
    calls.push(String(input));
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer access-token");
    return json(allowBody());
  });
  gate.observe("vbk_671205");
  const snapshot = await gate.check({ force: true });
  assert.equal(snapshot.state, "allowed");
  assert.equal(snapshot.vbkAccountKey, "vbk_671205");
  assert.equal(
    calls[0],
    "https://example.test/api/extension/desktop-access?vbkAccountKey=vbk_671205",
  );
  await gate.assertAllowed("创建产品");
});

test("不在白名单时阻断，理由与文案取自服务端", async (t) => {
  const store = fixture(t);
  const { gate } = gateFor(store, async () => json(denyBody()));
  gate.observe("vbk_9999999");
  const snapshot = await gate.check({ force: true });
  assert.equal(snapshot.state, "blocked");
  assert.equal(snapshot.reason, "not_whitelisted");
  await assert.rejects(
    () => gate.assertAllowed("创建产品"),
    /无法创建产品：VBK 账号 vbk_9999999 不在授权名单内。/,
  );
});

test("离线一律阻断，不沿用上次放行结论，也不落盘", async (t) => {
  const store = fixture(t);
  let online = true;
  const { gate, clock } = gateFor(store, async () => {
    if (!online) throw new Error("ENOTFOUND");
    return json(allowBody());
  });
  gate.observe("vbk_671205");
  assert.equal((await gate.check({ force: true })).state, "allowed");
  online = false;
  clock.now += 6 * 60_000;
  const offline = await gate.check();
  assert.equal(offline.state, "blocked");
  assert.equal(offline.reason, "unverified_offline");
  await assert.rejects(() => gate.assertAllowed("发起行程规划"), /无法发起行程规划：无法连接授权服务/);
});

test("判定结果只在内存缓存：同一账号 5 分钟内不重复联网", async (t) => {
  const store = fixture(t);
  let requests = 0;
  const { gate, clock } = gateFor(store, async () => {
    requests += 1;
    return json(allowBody());
  });
  gate.observe("vbk_671205");
  await gate.check({ force: true });
  await gate.check();
  await gate.check();
  assert.equal(requests, 1);
  clock.now += 6 * 60_000;
  await gate.check();
  assert.equal(requests, 2);
});

test("切换账号立刻作废旧结论并重新校验", async (t) => {
  const store = fixture(t);
  const seen: string[] = [];
  const { gate } = gateFor(store, async (input) => {
    const key = new URL(String(input)).searchParams.get("vbkAccountKey") ?? "";
    seen.push(key);
    return key === "vbk_671205" ? json(allowBody(key)) : json(denyBody(key));
  });
  gate.observe("vbk_671205");
  assert.equal((await gate.check({ force: true })).state, "allowed");
  gate.observe("vbk_9999999");
  assert.equal(gate.peek().state, "unknown");
  const next = await gate.check();
  assert.equal(next.state, "blocked");
  assert.deepEqual(seen, ["vbk_671205", "vbk_9999999"]);
});

test("未登录 VBK 时本地即阻断，不发起请求", async (t) => {
  const store = fixture(t);
  let requests = 0;
  const { gate } = gateFor(store, async () => {
    requests += 1;
    return json(allowBody());
  });
  gate.observe(null);
  const snapshot = await gate.check();
  assert.equal(snapshot.reason, "no_vbk_account");
  assert.equal(requests, 0);
});

test("只抓到页面展示名时判为账号未识别，而不是未授权", async (t) => {
  const store = fixture(t);
  const { gate } = gateFor(store, async () => json(denyBody()));
  gate.observe("小璐");
  const snapshot = await gate.check();
  assert.equal(snapshot.reason, "identity_unknown");
});

test("应用登录缺失时阻断，且不清本机登录态（由 tibet-auth 统一处理）", async (t) => {
  const store = fixture(t, { withSession: false });
  let requests = 0;
  const { gate } = gateFor(store, async () => {
    requests += 1;
    return json(allowBody());
  });
  gate.observe("vbk_671205");
  const snapshot = await gate.check({ force: true });
  assert.equal(snapshot.reason, "no_app_session");
  assert.equal(requests, 0);
});

test("授权服务返回 401 时只阻断，不清登录态；清登录态是 tibet-auth 的职责", async (t) => {
  const store = fixture(t);
  const { gate } = gateFor(store, async () => json({ code: 401, message: "登录已失效" }, 401));
  gate.observe("vbk_671205");
  const snapshot = await gate.check({ force: true });
  assert.equal(snapshot.reason, "no_app_session");
  assert.ok(store.get(), "本机登录态必须保留，否则运营会被莫名踢回登录页");
});

test("授权服务返回非信封数据时按服务异常阻断", async (t) => {
  const store = fixture(t);
  const { gate } = gateFor(store, async () => new Response("<html>gateway</html>", { status: 200 }));
  gate.observe("vbk_671205");
  assert.equal((await gate.check({ force: true })).reason, "service_error");
});

test("判定变化才广播，重复同样的结论不重复通知界面", async (t) => {
  const store = fixture(t);
  const events: DesktopAccessSnapshot[] = [];
  const { gate, clock } = gateFor(
    store,
    async () => json(allowBody()),
    (snapshot) => events.push(snapshot),
    { now: 1_000_000 },
  );
  gate.observe("vbk_671205");
  await gate.check({ force: true });
  clock.now += 6 * 60_000;
  await gate.check();
  assert.deepEqual(events.map((item) => item.state), ["allowed"]);
});
