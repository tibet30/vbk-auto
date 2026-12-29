// 验证恢复历史的字段约束、错误脱敏和人工处理后的重试归档。
import {
  test, assert, makeRun, makeSpyAdvisor, now, runPhaseWithRecovery,
  type AutomationRun, type AdvisorRequest, type AdvisorOutcome,
} from "./automation-recovery.shared.js";

test("扩展: diagnosisHistory 仅含 summary/rootCause/action/expectedEvidence 四个字段", async () => {
  const advisor = makeSpyAdvisor([
    {
      summary: "页面状态陈旧。",
      rootCause: "DOM 缓存未刷新。",
      action: "retry_same_phase",
      expectedEvidence: "tab 可点击。",
      userInstruction: "不应进入 diagnosisHistory",
    },
    {
      summary: "再次失败。",
      rootCause: "仍是 DOM 问题。",
      action: "reload_and_retry_phase",
      expectedEvidence: "页面刷新。",
      userInstruction: "也不应进入",
    },
  ]);
  let executeCalls = 0;
  const run: AutomationRun = makeRun();
  // 故意造一个上一次的诊断历史，混入额外字段
  const previousExtra = { junk: "leak", apiKey: "sk-LEAK" };
  await runPhaseWithRecovery({
    run,
    phase: "basic",
    completedPhases: [],
    productIdExists: true,
    basicInfoSaved: false,
    execute: async () => {
      executeCalls++;
      if (executeCalls < 3) throw new Error("retry me");
    },
    advisor: async (req: AdvisorRequest): Promise<AdvisorOutcome> => {
      // 验证传进来的 diagnosisHistory 已经剥离了额外字段
      for (const item of req.diagnosisHistory) {
        assert.deepEqual(
          Object.keys(item).sort(),
          ["action", "expectedEvidence", "rootCause", "summary"],
        );
      }
      return advisor.fn(req);
    },
    applyAction: async () => undefined,
    log: () => undefined,
    persist: () => undefined,
    now: now(),
  });
  assert.equal(executeCalls, 3);
  assert.equal(advisor.calls.length, 2);
  // 第一次的 diagnosisHistory 是空
  assert.deepEqual(advisor.calls[0].diagnosisHistory, []);
  // 第二次的 diagnosisHistory 只有 4 个字段
  assert.equal(advisor.calls[1].diagnosisHistory.length, 1);
  assert.deepEqual(
    Object.keys(advisor.calls[1].diagnosisHistory[0]).sort(),
    ["action", "expectedEvidence", "rootCause", "summary"],
  );
  // 防止 prior 引用混淆
  void previousExtra;
});

test("扩展: 错误脱敏（剥掉 vbk 域名 / 11 位手机号 / 邮箱 / page.* 调用）", async () => {
  const advisor = makeSpyAdvisor([
    {
      summary: "v",
      rootCause: "r",
      action: "retry_same_phase",
      expectedEvidence: "e",
    },
  ]);
  let executeCalls = 0;
  const run: AutomationRun = makeRun();
  await runPhaseWithRecovery({
    run,
    phase: "basic",
    completedPhases: [],
    productIdExists: true,
    basicInfoSaved: false,
    execute: async () => {
      executeCalls++;
      if (executeCalls < 2) {
        const err = new Error(
          "在 https://www.vbk.example.com/page 上 await page.click('#submit') 失败，电话 13812345678，邮箱 test@example.com",
        );
        throw err;
      }
    },
    advisor: (req) => {
      // 传给 advisor 的错误文本必须不再含敏感片段
      assert.doesNotMatch(req.error, /vbk\.example\.com/i);
      assert.doesNotMatch(req.error, /13812345678/);
      assert.doesNotMatch(req.error, /test@example\.com/);
      assert.doesNotMatch(req.error, /page\.click/);
      return advisor.fn(req);
    },
    applyAction: async () => undefined,
    log: () => undefined,
    persist: () => undefined,
    now: now(),
  });
  const rec = run.recovery?.phases.basic;
  // attempts[0].error 也应该脱敏
  assert.doesNotMatch(rec?.attempts[0].error || "", /vbk\.example\.com/i);
  assert.doesNotMatch(rec?.attempts[0].error || "", /13812345678/);
  assert.doesNotMatch(rec?.attempts[0].error || "", /test@example\.com/);
  assert.doesNotMatch(rec?.attempts[0].error || "", /page\.click/);
});

// —— 从 needs_user 失败态重新进入同一 phase：旧失败可重试 ——
// 真实 bug 路径：basic 阶段因 VBK 下拉中没有「安思科/1368298」而 needs_user。
// 运营在 VBK 补完该联系人后点「重试」，run 对象仍是同一个、recovery 里
// 存在 state=needs_user / userInstruction / attempts 的旧记录。再次进入
// 同一 phase 时，runner 必须把这些陈旧上下文以「上次失败”身份归档到
// attemptsHistory，重置 userInstruction / finalError / attempts，让新轮
// 拥有干净的执行环境。两次 handler 都走同一闭包，第二次必须能成功。
test("needs_user 后再次进入同一 phase：旧 attempts 归档、userInstruction / finalError 清空", async () => {
  // 第一轮：handler 总是报「联系人不在下拉中」错误，advisor 给 wait_for_user。
  const advisor = makeSpyAdvisor([
    {
      summary: "管家联系人在 VBK 下拉中未找到。",
      rootCause: "账号固定联系人未同步到本账号的 VBK 联系人库。",
      action: "wait_for_user",
      expectedEvidence: "运营在 VBK 联系人库中添加 contactCardId=1368298 后重试。",
      userInstruction: "请在 VBK 添加联系人「安思科」(ID 1368298) 后重试。",
    },
  ]);
  let executeCalls = 0;
  const applied: string[] = [];
  const run: AutomationRun = makeRun();
  const execute = async () => {
    executeCalls++;
    throw new Error("管家联系人下拉未找到 ID 1368298 / 安思科；可选：李四、王五");
  };

  const first = await runPhaseWithRecovery({
    run,
    phase: "basic",
    completedPhases: [],
    productIdExists: true,
    basicInfoSaved: false,
    execute,
    advisor: advisor.fn,
    applyAction: async (action) => {
      applied.push(action);
    },
    log: () => undefined,
    persist: () => undefined,
    now: now(),
  });
  assert.equal(first.status, "needs_user");
  assert.equal(executeCalls, 1);
  const noActions: string[] = [];
  assert.deepEqual(applied, noActions);

  const firstRec = run.recovery?.phases.basic;
  assert.ok(firstRec, "needs_user 后 recovery 记录必须存在");
  assert.equal(firstRec!.state, "needs_user");
  assert.equal(firstRec!.userInstruction, "请在 VBK 添加联系人「安思科」(ID 1368298) 后重试。");
  assert.match(firstRec!.finalError || "", /管家联系人下拉未找到/);
  assert.equal(firstRec!.attempts.length, 1);

  // 第二轮：同一个 run，handler 现在成功（模拟运营在 VBK 补完了联系人）。
  const second = await runPhaseWithRecovery({
    run,
    phase: "basic",
    completedPhases: [],
    productIdExists: true,
    basicInfoSaved: false,
    execute: async () => {
      executeCalls++;
      return "ok";
    },
    advisor: advisor.fn,
    applyAction: async (action) => {
      applied.push(action);
    },
    log: () => undefined,
    persist: () => undefined,
    now: now(),
  });
  assert.equal(second.status, "completed", "修复后的重试必须能完成 phase");
  assert.equal(executeCalls, 2, "handler 恰好被调用第二次");
  assert.deepEqual(applied, noActions, "人工修复后直接成功，不再执行恢复动作");

  const secondRec = run.recovery?.phases.basic;
  assert.ok(secondRec, "重试后 recovery 记录仍必须存在");
  assert.equal(secondRec!.state, "completed");
  // 旧的 userInstruction / finalError 必须被清空，避免遗留误导信息
  assert.equal(secondRec!.userInstruction, undefined, "重试成功后 userInstruction 必须清空");
  assert.equal(secondRec!.finalError, undefined, "重试成功后 finalError 必须清空");
  // 新一轮的 attempts 是空的；旧 attempts 必须归档到 attemptsHistory 供 UI 查看
  assert.equal(secondRec!.attempts.length, 0);
  assert.ok(secondRec!.attemptsHistory && secondRec!.attemptsHistory.length === 1, "上轮 attempt 必须归档到 attemptsHistory");
  assert.match(secondRec!.attemptsHistory![0].error, /管家联系人下拉未找到/);
  assert.equal(secondRec!.attemptsHistory![0].action, "wait_for_user");
});
