// 在核查 IPC 未返回时切换产品，验证真实工作区动作不会覆盖新产品或清除其输入。
import assert from "node:assert/strict";
import test from "node:test";
import { buildResearchHandlers } from "../../src/renderer/app/actions/workflow/research.js";
import type { WorkflowDeps } from "../../src/renderer/app/actions/workflow/types.js";

type Operation = "删除 POI" | "刷新待处理事项" | "核验酒店草稿" | "人工确认" | "匹配车辆";

function start(t: test.TestContext, operation: Operation, readback?: () => Promise<{ ready: boolean }>) {
  const product = {
    id: "A", product: { operations: { hotelMatchingMode: "rules" } },
    automation: { phases: operation === "核验酒店草稿" ? [{ phase: "hotelResource", status: "failed" }] : [] },
  };
  const reply = {
    product: { ...product, updatedAt: "new" }, readiness: { ready: true },
    removedNames: ["古城"], reopened: 0, confirmed: 1, resourceGroupName: "车辆", resourceGroupId: 23,
  };
  let resolve!: (result: typeof reply) => void;
  let reject!: (error: Error) => void;
  const response = new Promise<typeof reply>((yes, no) => { resolve = yes; reject = no; });
  const calls: string[] = [];
  const request = (name: Operation) => (id: string) => {
    calls.push(name + id);
    return response;
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const timers: Array<() => void> = [];
  const loading: boolean[] = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: { setTimeout: (fn: () => void) => timers.push(fn), vbk: {
    research: { removePoiIssue: request("删除 POI"), refreshIssues: request("刷新待处理事项"),
      accept: request("人工确认"), resolveVehicleResource: request("匹配车辆") },
    agent: { send: async (id: string) => { calls.push("续答" + id); } },
    products: { readiness: async (id: string) => { calls.push("就绪" + id); return readback ? readback() : reply.readiness; } },
    automation: { refreshHotelDraftState: request("核验酒店草稿") },
  } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let active = true;
  const visible = { product: { id: "A" }, readiness: { ready: false }, task: "任务 A" as string | null,
    note: "输入 A", notice: null as string | null, refreshing: false,
    vehicle: null as string | null, confirmed: null as string | null };
  const state = {
    product, refreshingIssues: false,
    activeTask: { id: "任务 A", label: "核查" }, verificationNote: "输入 A", isVbkLoggedIn: true,
    setBrowserOpen() {},
    setLoading: (value: boolean) => loading.push(value),
    setResolvingVehicleTaskId: (value: string | null) => { visible.vehicle = value; },
    setJustConfirmedTaskId: (value: string | null | ((old: string | null) => string | null)) => {
      visible.confirmed = typeof value === "function" ? value(visible.confirmed) : value;
    },
    setProduct: (value: typeof visible.product) => { visible.product = value; },
    setReadiness: (value: typeof visible.readiness) => { visible.readiness = value; },
    setActiveTaskId: (value: string | null) => { visible.task = value; },
    setVerificationNote: (value: string) => { visible.note = value; },
    setNotice: (value: string | null) => { visible.notice = value; },
    setRefreshingIssues: (value: boolean) => { visible.refreshing = value; },
  } as unknown as WorkflowDeps["state"];
  const handlers = buildResearchHandlers({ state, openLogin() {}, isCurrentProduct: () => active });
  const pending = operation === "人工确认" ? handlers.confirmTask()
    : operation === "匹配车辆" ? handlers.resolveVehicleTask()
      : operation === "删除 POI" ? handlers.deletePoiIssue({ taskId: "poi" }, "古城") : handlers.refreshResearchIssues();
  assert.deepEqual(calls, [operation + "A"]);
  const switchTo = (id: string) => {
    active = false;
    Object.assign(visible, { product: { id }, readiness: { ready: false }, task: "任务 " + id,
      note: "输入 " + id, notice: "提示 " + id, refreshing: true, vehicle: "匹配 " + id, confirmed: "已确认 " + id });
    return structuredClone(visible);
  };
  return { pending, visible, reply, switchTo, calls, loading, timers,
    succeed: () => resolve(reply), fail: () => reject(new Error("核查失败")) };
}

for (const operation of ["删除 POI", "刷新待处理事项", "核验酒店草稿"] as const) {
  for (const outcome of ["成功", "失败"] as const) {
    test(`${operation}后切换到 B，A 的${outcome}响应不改变 B 的核查状态`, async t => {
      const action = start(t, operation);
      const before = action.switchTo("B");
      if (outcome === "成功") action.succeed();
      else action.fail();
      if (operation === "删除 POI" && outcome === "失败") await assert.rejects(action.pending, /核查失败/);
      else await action.pending;
      assert.deepEqual(action.visible, before);
    });
  }

  test(`${operation}未切换产品时回读产品、就绪状态和提示`, async t => {
    const action = start(t, operation);
    action.succeed();
    await action.pending;
    assert.equal(action.visible.product, action.reply.product);
    assert.equal(action.visible.readiness, action.reply.readiness);
    assert.equal(action.visible.refreshing, false);
    assert.ok(action.visible.notice);
    if (operation !== "核验酒店草稿") {
      assert.equal(action.visible.task, null);
      assert.equal(action.visible.note, "");
    }
  });

  test(`${operation}未切换产品时显示失败并保留核查输入`, async t => {
    const action = start(t, operation);
    action.fail();
    if (operation === "删除 POI") await assert.rejects(action.pending, /核查失败/);
    else await action.pending;
    assert.equal(action.visible.notice, "核查失败");
    assert.equal(action.visible.note, "输入 A");
    assert.equal(action.visible.refreshing, false);
  });
}

test("A 切至 B 再打开 A，首次打开的回包仍然失效", async t => {
  const action = start(t, "刷新待处理事项");
  action.switchTo("B");
  const before = action.switchTo("A");
  action.succeed();
  await action.pending;
  assert.deepEqual(action.visible, before);
});

for (const operation of ["人工确认", "匹配车辆"] as const) {
  for (const success of [true, false]) {
    test(`${operation}后切到 B，A 的${success ? "成功" : "失败"}不影响 B 的提示和输入`, async t => {
      const action = start(t, operation);
      const before = action.switchTo("B");
      if (success) action.succeed();
      else action.fail();
      await action.pending;
      assert.deepEqual(action.visible, before);
      assert.deepEqual(action.calls, operation === "人工确认" && success ? ["人工确认A", "续答A"] : [operation + "A"]);
      assert.deepEqual(action.loading, operation === "人工确认" ? [true, false] : []);
    });
    test(`${operation}停留在 A 时正确处理${success ? "成功" : "失败"}结果`, async t => {
      const action = start(t, operation);
      if (success) action.succeed();
      else action.fail();
      await action.pending;
      assert.equal(action.visible.note, success ? "" : "输入 A");
      assert.equal(action.visible.vehicle, null);
      if (!success) assert.equal(action.visible.notice, "核查失败");
      if (operation === "人工确认") {
        assert.deepEqual(action.loading, [true, false]);
        if (success) {
          assert.equal(action.visible.confirmed, "任务 A");
          action.switchTo("B");
          action.visible.confirmed = "任务 A";
          action.timers[0]();
          assert.equal(action.visible.confirmed, "任务 A");
        }
      } else if (success) {
        assert.deepEqual(action.calls, ["匹配车辆A", "就绪A"]);
        assert.equal(action.visible.readiness.ready, true);
      }
    });
  }
}

for (const success of [true, false]) {
  test(`车辆已匹配、就绪结果尚未返回时切换产品，迟到的${success ? "结果" : "错误"}不覆盖新产品`, async t => {
    let before: ReturnType<typeof action.switchTo> | undefined;
    const action = start(t, "匹配车辆", async () => {
      before = action.switchTo("B");
      if (!success) throw new Error("就绪检查失败");
      return { ready: true };
    });
    action.succeed();
    await action.pending;
    assert.deepEqual(action.calls, ["匹配车辆A", "就绪A"]);
    assert.deepEqual(action.visible, before);
  });
}
