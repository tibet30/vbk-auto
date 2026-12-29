// 验证诊断器异常时的人工介入及阶段重试次数限制。
import {
  test, assert, makeRun, makeSpyAdvisor, now, runPhaseWithRecovery, makeExecute, MAX_PHASE_ATTEMPTS,
  type AutomationRun, type AdvisorRequest, type AdvisorOutcome,
} from "./automation-recovery.shared.js";

test("advisor 抛错 → needs_user，finalError 含 AI 诊断失败", async () => {
  const advisor = {
    fn: async () => {
      throw new Error("network down");
    },
    calls: [] as AdvisorRequest[],
  };
  let executeCalls = 0;
  const applied: string[] = [];
  const run: AutomationRun = makeRun();
  const result = await runPhaseWithRecovery({
    run,
    phase: "basic",
    completedPhases: [],
    productIdExists: true,
    basicInfoSaved: false,
    execute: async () => {
      executeCalls++;
      throw new Error("handler fail");
    },
    advisor: advisor.fn,
    applyAction: async (action) => {
      applied.push(action);
    },
    log: () => undefined,
    persist: () => undefined,
    now: now(),
  });
  assert.equal(result.status, "needs_user");
  assert.match(result.finalError || "", /AI 诊断失败/);
  const rec = run.recovery?.phases.basic;
  assert.equal(rec?.state, "needs_user");
  assert.match(rec?.finalError || "", /AI 诊断失败/);
  assert.equal(executeCalls, 1);
  assert.deepEqual(applied, []);
});

test("advisor 返回非法 shape（action 不在白名单）→ needs_user", async () => {
  const advisor = makeSpyAdvisor([
    {
      summary: "x",
      rootCause: "y",
      action: "something_else" as unknown as AdvisorOutcome["action"],
      expectedEvidence: "z",
    } as AdvisorOutcome,
  ]);
  let executeCalls = 0;
  const applied: string[] = [];
  const run: AutomationRun = makeRun();
  const result = await runPhaseWithRecovery({
    run,
    phase: "basic",
    completedPhases: [],
    productIdExists: true,
    basicInfoSaved: false,
    execute: async () => {
      executeCalls++;
      throw new Error("fail");
    },
    advisor: advisor.fn,
    applyAction: async (action) => {
      applied.push(action);
    },
    log: () => undefined,
    persist: () => undefined,
    now: now(),
  });
  assert.equal(result.status, "needs_user");
  assert.match(result.finalError || "", /AI 诊断失败/);
  const rec = run.recovery?.phases.basic;
  assert.equal(rec?.state, "needs_user");
  assert.equal(executeCalls, 1);
  assert.deepEqual(applied, []);
});

test("attempt=3 后不再调 advisor、handler 不再被第 4 次执行", async () => {
  // advisor 队列里给前两次失败都备好合法 action，让循环能走到 attempt=3 上限
  const advisor = makeSpyAdvisor([
    {
      summary: "s1",
      rootCause: "r1",
      action: "retry_same_phase",
      expectedEvidence: "e1",
    },
    {
      summary: "s2",
      rootCause: "r2",
      action: "reload_and_retry_phase",
      expectedEvidence: "e2",
    },
  ]);
  let executeCalls = 0;
  const applied: string[] = [];
  const run: AutomationRun = makeRun();
  const result = await runPhaseWithRecovery({
    run,
    phase: "basic",
    completedPhases: [],
    productIdExists: true,
    basicInfoSaved: false,
    execute: async () => {
      executeCalls++;
      throw new Error("always fails");
    },
    advisor: advisor.fn,
    applyAction: async (action) => {
      applied.push(action);
    },
    log: () => undefined,
    persist: () => undefined,
    now: now(),
  });
  assert.equal(result.status, "needs_user");
  // handler 仅被调用 3 次
  assert.equal(executeCalls, MAX_PHASE_ATTEMPTS);
  // 第 3 次失败后不再调用 advisor 也不再调用 applyAction
  assert.equal(advisor.calls.length, 2, "仅前两次失败调用 advisor");
  assert.equal(applied.length, 2, "仅前两次失败调用 applyAction");
  const rec = run.recovery?.phases.basic;
  assert.equal(rec?.state, "needs_user");
  assert.equal(rec?.attempts.length, MAX_PHASE_ATTEMPTS);
});

// ─────────── 用户要求扩展的 3 条断言 ───────────

test("扩展: handler 调用次数最多 3 次（含首次），恰好 3 次失败时 attempts.length=3", async () => {
  // advisor 必须每次返回合法 action，让循环走到 attempt=3 上限
  const advisor = makeSpyAdvisor([
    {
      summary: "s1",
      rootCause: "r1",
      action: "retry_same_phase",
      expectedEvidence: "e1",
    },
    {
      summary: "s2",
      rootCause: "r2",
      action: "retry_same_phase",
      expectedEvidence: "e2",
    },
  ]);
  const exec = makeExecute({ failTimes: MAX_PHASE_ATTEMPTS });
  const run: AutomationRun = makeRun();
  const result = await runPhaseWithRecovery({
    run,
    phase: "basic",
    completedPhases: [],
    productIdExists: true,
    basicInfoSaved: false,
    execute: exec.fn,
    advisor: advisor.fn,
    applyAction: async () => undefined,
    log: () => undefined,
    persist: () => undefined,
    now: now(),
  });
  assert.equal(result.status, "needs_user");
  assert.equal(exec.calls(), MAX_PHASE_ATTEMPTS, "handler 调用恰好 3 次");
  const rec = run.recovery?.phases.basic;
  assert.equal(rec?.attempts.length, MAX_PHASE_ATTEMPTS);
  // attempts 序号 1..3
  assert.deepEqual(rec?.attempts.map((a) => a.attempt), [1, 2, 3]);
});
