import assert from "node:assert/strict";
import test from "node:test";
import { appendAiUsage } from "../../src/main/ai/ai-usage-merge.js";
import type { AiUsageEvent, ProductAiUsage } from "../../src/shared/contracts-ai-usage.js";

function event(partial: Partial<AiUsageEvent> & Pick<AiUsageEvent, "id">): AiUsageEvent {
  return {
    source: "planning.structureLocation",
    model: "m",
    provider: "minimax",
    status: "ok",
    startedAt: "2026-08-23T10:00:00.000Z",
    endedAt: "2026-08-23T10:00:01.000Z",
    durationMs: 1000,
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 15,
    ...partial,
  };
}

test("appendAiUsage 按 id 去重并累加 Token", () => {
  const first = appendAiUsage(undefined, [event({ id: "a", inputTokens: 10, outputTokens: 5, totalTokens: 15 })]);
  const next = appendAiUsage(first, [
    event({ id: "a", inputTokens: 99, outputTokens: 99, totalTokens: 198 }),
    event({ id: "b", inputTokens: 20, outputTokens: 10, totalTokens: 30, runId: "run-2", startedAt: "2026-08-23T11:00:00.000Z", endedAt: "2026-08-23T11:00:02.000Z", durationMs: 2000 }),
  ]);
  assert.equal(next.events.length, 2);
  assert.equal(next.lifetime.calls, 2);
  assert.equal(next.lifetime.inputTokens, 30);
  assert.equal(next.lifetime.outputTokens, 15);
  assert.equal(next.lifetime.totalTokens, 45);
  assert.equal(next.lifetime.durationMs, 3000);
  assert.equal(next.latestRun.runId, "run-2");
  assert.equal(next.latestRun.totalTokens, 30);
});

test("appendAiUsage 事件有费用时按事件合计，不再被旧 lifetime 锁死", () => {
  const existing: ProductAiUsage = {
    events: [event({ id: "a", estimatedCostCny: 1.25 })],
    lifetime: {
      calls: 1,
      durationMs: 1000,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      tokensIncomplete: false,
      estimatedCostCny: 1.25,
    },
    latestRun: {
      calls: 1,
      durationMs: 1000,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      tokensIncomplete: false,
      estimatedCostCny: 1.25,
    },
    byStage: [],
  };
  const next = appendAiUsage(existing, [
    event({ id: "b", inputTokens: 4, outputTokens: 1, totalTokens: 5, estimatedCostCny: 0.5 }),
  ]);
  assert.equal(next.events.find((item) => item.id === "a")?.estimatedCostCny, 1.25);
  assert.equal(next.lifetime.estimatedCostCny, 1.75);
});

test("appendAiUsage 事件无费用时保留 Tibet lifetime estimatedCostCny", () => {
  const existing: ProductAiUsage = {
    events: [event({ id: "a", estimatedCostCny: null })],
    lifetime: {
      calls: 1,
      durationMs: 1000,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      tokensIncomplete: false,
      estimatedCostCny: 9.99,
    },
    latestRun: {
      calls: 1,
      durationMs: 1000,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      tokensIncomplete: false,
      estimatedCostCny: 9.99,
    },
    byStage: [],
  };
  const next = appendAiUsage(existing, [
    event({ id: "b", inputTokens: 4, outputTokens: 1, totalTokens: 5, estimatedCostCny: null }),
  ]);
  assert.equal(next.lifetime.estimatedCostCny, 9.99);
});

test("appendAiUsage 为历史 MiniMax 事件补算缺失费用", () => {
  const next = appendAiUsage(undefined, [
    event({
      id: "agent-a",
      model: "MiniMax-M3",
      stage: "agent",
      inputTokens: 100_000,
      outputTokens: 20_000,
      totalTokens: 120_000,
      estimatedCostCny: undefined,
    }),
  ]);
  assert.equal(next.lifetime.estimatedCostCny, 0.378);
  assert.equal(next.byStage.find((row) => row.stage === "agent")?.totals.estimatedCostCny, 0.378);
});

test("appendAiUsage 成功调用任一 Token 缺失则 tokensIncomplete", () => {
  const next = appendAiUsage(undefined, [
    event({ id: "a", inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
    event({ id: "b", inputTokens: null, outputTokens: null, totalTokens: null }),
  ]);
  assert.equal(next.lifetime.tokensIncomplete, true);
  assert.equal(next.lifetime.inputTokens, null);
  assert.equal(next.lifetime.outputTokens, null);
  assert.equal(next.lifetime.totalTokens, null);
});

test("appendAiUsage 失败调用不计入 Token/费用，也不标记 tokensIncomplete", () => {
  const next = appendAiUsage(undefined, [
    event({ id: "a", inputTokens: 10, outputTokens: 5, totalTokens: 15, estimatedCostCny: 0.5 }),
    event({ id: "b", status: "error", errorCode: "provider_error", estimatedCostCny: 9, durationMs: 500 }),
  ]);
  assert.equal(next.lifetime.tokensIncomplete, false);
  assert.equal(next.lifetime.inputTokens, 10);
  assert.equal(next.lifetime.outputTokens, 5);
  assert.equal(next.lifetime.totalTokens, 15);
  assert.equal(next.lifetime.estimatedCostCny, 0.5);
  assert.equal(next.lifetime.calls, 2);
  assert.equal(next.lifetime.durationMs, 1500);
});

test("appendAiUsage 失败调用即使带 Token 也不计入成功汇总", () => {
  const next = appendAiUsage(undefined, [
    event({ id: "a", inputTokens: 10, outputTokens: 5, totalTokens: 15, estimatedCostCny: 0.5 }),
    event({ id: "b", status: "error", errorCode: "provider_error", inputTokens: 100, outputTokens: 100, totalTokens: 200, estimatedCostCny: 9 }),
  ]);
  assert.equal(next.lifetime.tokensIncomplete, false);
  assert.equal(next.lifetime.totalTokens, 15);
  assert.equal(next.lifetime.estimatedCostCny, 0.5);
});

test("appendAiUsage 全部调用失败时 tokensIncomplete", () => {
  const next = appendAiUsage(undefined, [
    event({ id: "a", status: "error", errorCode: "provider_error" }),
  ]);
  assert.equal(next.lifetime.tokensIncomplete, true);
  assert.equal(next.lifetime.inputTokens, null);
  assert.equal(next.lifetime.outputTokens, null);
  assert.equal(next.lifetime.totalTokens, null);
  assert.equal(next.lifetime.calls, 1);
});

test("appendAiUsage 超过 500 条丢最旧", () => {
  const many = Array.from({ length: 501 }, (_, index) => event({
    id: `e${index}`,
    startedAt: `2026-08-23T10:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`,
  }));
  const next = appendAiUsage(undefined, many);
  assert.equal(next.events.length, 500);
  assert.equal(next.events[0].id, "e1");
  assert.equal(next.events.at(-1)?.id, "e500");
});
