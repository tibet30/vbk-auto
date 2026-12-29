// 提供历史截图失败回归所需的隔离数据库、运行记录、浏览器模拟和互斥锁。
import type test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import type { VbkBrowser } from "../../src/main/infrastructure/vbk-browser.js";
import type { AutomationRun } from "../../src/shared/contracts.js";
import type { AutomationRunContext } from "../../src/main/automation/automation.main/automation.main.context.js";

export async function freshDb(t: test.TestContext) {
  const dataPath = await fs.mkdtemp(path.join(os.tmpdir(), "vbk-legacy-recovery-"));
  t.after(() => fs.rm(dataPath, { recursive: true, force: true }));
  return new VbkDatabase(dataPath);
}

/** 历史 bug 留下的 run：业务全 completed、run=failed、最后一条 error log 是截图错误。 */
export function makeStuckRun(): AutomationRun {
  return {
    id: "run-stuck",
    status: "failed",
    currentPhase: undefined,
    phases: [
      { phase: "basic", status: "completed" },
      { phase: "presentation", status: "completed" },
      { phase: "itinerary", status: "completed" },
      { phase: "package", status: "completed" },
      { phase: "preflight", status: "completed" },
    ],
    logs: [
      { at: "2026-08-12T01:00:00.000Z", message: "正在保存：preflight", level: "info" },
      { at: "2026-08-12T01:01:00.000Z", message: "产品草稿已保存", level: "info" },
      { at: "2026-08-12T01:01:30.000Z", message: "Cannot take screenshot with 0 width", level: "error" },
    ],
  };
}

interface BrowserMock {
  browser: VbkBrowser;
  setVisibleCalls: boolean[];
  ensureBoundsCalls: number;
  pageCalls: number;
  ensureBrowserHasBounds: () => void;
}

export function makeBrowserMock(opts: { page?: unknown } = {}): BrowserMock {
  const setVisibleCalls: boolean[] = [];
  const counters = { ensureBounds: 0, page: 0 };
  const page = opts.page ?? { id: "mock-page" };
  const browser = {
    setVisible(v: boolean) { setVisibleCalls.push(v); },
    view: { getBounds: () => ({ width: 0, height: 0 }) },
    setBounds() { /* noop mock */ },
    async page() { counters.page += 1; return page; },
  } as unknown as VbkBrowser;
  const ensureBrowserHasBounds = () => { counters.ensureBounds += 1; };
  return {
    browser,
    setVisibleCalls,
    // 用 getter 让外部读到的计数与 mock 内部闭包累加同源
    get ensureBoundsCalls() { return counters.ensureBounds; },
    get pageCalls() { return counters.page; },
    ensureBrowserHasBounds,
  };
}

export function makeContext(
  db: VbkDatabase,
  browser: VbkBrowser,
  ensureBrowserHasBounds: () => void,
  emit: (id: string) => void,
): AutomationRunContext {
  return {
    db,
    browser,
    advisor: async () => { throw new Error("advisor 不应被调用"); },
    disambiguator: undefined,
    resolveActiveButlerContext: () => null,
    emit,
    markCancelled: () => undefined,
    cancellationRequested: new Set<string>(),
    ensureBrowserHasBounds,
    runVbkPageExclusive: async () => { throw new Error("历史截图恢复不应启动 VBK 页面独占任务"); },
  };
}

export async function setupStuckProduct(db: VbkDatabase, run: AutomationRun) {
  const product = db.createProduct({ destination: "太原", days: 2, productForm: "privateTour" });
  db.setProductId(product.id, "P-Ctrip-1");
  db.updateProduct(product.id, product.product, "blocked");
  db.saveAutomation(product.id, run);
  return product.id;
}

/** 互斥体工厂：模拟 DraftAutomation 真实持有集合；用于断言"未命中/异常路径也释放锁"。 */
export function makeRealLock(localProductId: string): { acquire: () => boolean; release: () => void; held: Set<string> } {
  const held = new Set<string>();
  return {
    held,
    acquire: () => (held.has(localProductId) ? false : (held.add(localProductId), true)),
    release: () => { held.delete(localProductId); },
  };
}

/** 简化锁：用于只关心"未命中返回 false"的判定，持有集合不参与断言。 */
export function makeLock() {
  return { acquire: () => true, release: () => undefined, held: new Set<string>() };
}

/** 永远 acquire 失败的锁：模拟"另一个 runner 正在跑"。 */
export function makePreHeldLock() {
  return { acquire: () => false, release: () => undefined, held: new Set<string>() };
}
