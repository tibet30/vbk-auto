// 脱敏复现 POI 查询中断、历史绑定、跨交通类型误判与审核回执丢失。
import assert from "node:assert/strict";
import test from "node:test";
import { requiredItineraryPoiSatisfaction } from "../../src/main/agent/core-preparation-poi-input.js";
import { nextPreparationLoopDecision } from "../../src/main/agent/core-preparation.js";
import { AgentSnapshotManager } from "../../src/main/agent/core-snapshot.js";
import { AgentToolRunner } from "../../src/main/agent/core-tools.js";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import { ReplayDataMissingError } from "../../src/main/infrastructure/replay-data-error.js";
import { enrichItineraryPois } from "../../src/main/planning/poi-enrichment.js";
import { trafficResourceStatus } from "../../src/shared/traffic-resource-status.js";

test("火车无资源不能掩盖飞机缺失或接口失败", () => {
  const config = { enabled: true, variants: ["flightRoundTrip", "trainRoundTrip"] } as const;
  const status = (progress: object) => trafficResourceStatus(config as never, progress as never).blockingVariants;
  const train = {
    variant: "trainRoundTrip",
    failureReason: "没有任何可用的多出发城市",
    completedStages: [],
    verified: false,
  };
  assert.deepEqual(status({ children: [train], failureReason: "trainRoundTrip=没有任何可用的多出发城市" }), [
    "flightRoundTrip",
  ]);
  assert.deepEqual(status({ children: [], failureReason: "当前无可售资源" }), []);
  assert.deepEqual(
    status({ children: [], unavailableVariants: { trainRoundTrip: "当前无可售资源" }, failureReason: "当前无可售资源" }),
    ["flightRoundTrip"]
  );
  assert.deepEqual(status({ children: [train], unavailableVariants: { flightRoundTrip: "当前无可售资源" } }), []);
});

function sample() {
  const p = buildProductSnapshot({ destination: "潮州", days: 2, productForm: "privateTour" });
  Object.assign(p.product.basicInfo!, {
    meetingCity: "潮州",
    province: "广东",
    subtitle: "潮州两日私家团",
    operationNotes: "按用户日程安排",
  });
  Object.assign(p.product.operations!, { pickupCity: "潮州", transport: "charter" });
  p.product.itinerary = ["广济桥", "南澳大桥"].map((name, i) => ({
    day: i + 1,
    title: name,
    description: "游览" + name,
    hotel: "无",
    meals: "自理",
    spots: [{ name, poiId: null, poiName: null }],
  }));
  return p;
}

test("部分查询失败时保存成功点位，失败点位可有界重试，不生成虚假未命中任务", async () => {
  const p = sample();
  let attempts = 0;
  const runtime = {
    loadCurrentProduct: async () => p.product,
    suggestPoi: async (name: string) => {
      if (name === "南澳大桥" && !attempts++) throw new Error("timeout");
      return { poiId: name === "广济桥" ? 1 : 2, poiName: name };
    },
    writeModule: async (_id: string, _module: string, _path: string, days: unknown[]) => {
      p.product.itinerary = days;
      return { ok: true };
    },
    addResearchTask: async () => assert.fail("查询失败不可伪造成无候选"),
  };
  const run = () =>
    enrichItineraryPois({
      runtime,
      localProductId: "p",
      destination: "潮州",
      persistedTaskKeys: new Set(),
      requireQueryReceipt: true,
    } as never);
  await assert.rejects(run(), /第2天「南澳大桥」/);
  assert.equal((p.product.itinerary as any)[0].spots[0].poiId, 1);
  await run();
  assert.equal((p.product.itinerary as any)[1].spots[0].poiId, 2);
});

test("缺少固定 POI 回放不能降级为普通查询失败", async () => {
  const runtime = {
    loadCurrentProduct: async () => sample().product,
    suggestPoi: async () => {
      throw new Error("wrapped", { cause: new ReplayDataMissingError("missing") });
    },
  };
  await assert.rejects(
    enrichItineraryPois({ runtime, localProductId: "p", destination: "潮州", persistedTaskKeys: new Set() } as never),
    /wrapped/
  );
});

test("相同进度两次查询失败就停在规划，不再交模型猜测", () => {
  const p = sample();
  const events: any[] = [{ type: "user", runId: "r", content: "继续本地规划" }];
  const decide = () =>
    nextPreparationLoopDecision(
      { preparationProduct: () => p } as never,
      { run: { id: "r", status: "running" }, events } as never
    );
  for (const toolCallId of ["a", "b"]) {
    const d = decide();
    assert.ok(d.kind === "execute" && d.action.node === "poiResolution");
    events.push(
      { type: "tool_call", runId: "r", data: { ...d.action, deterministicPreparation: true, toolCallId } },
      { type: "tool_result", runId: "r", data: { toolCallId, error: "第2天「南澳大桥」查询失败", poiQueryIncomplete: true } }
    );
  }
  const d = decide();
  assert.ok(d.kind === "pause");
  assert.match(d.reason, /南澳大桥/);
});

test("保留旧 POI 但当前核验未通过，不可判为人工已完成", () => {
  const p = sample();
  for (const day of p.product.itinerary as any[]) Object.assign(day.spots[0], { poiName: day.title, poiId: day.day });
  p.researchTasks = [
    {
      id: "poi",
      type: "vbk",
      label: "核查 南澳大桥 的 VBK POI 映射",
      gate: "current_poi_verification",
      state: "researching",
      status: "queued",
      evidence: [],
    },
  ];
  assert.equal(requiredItineraryPoiSatisfaction(p).satisfied, false);
  p.researchTasks[0]!.state = "confirmed";
  assert.equal(requiredItineraryPoiSatisfaction(p).satisfied, true);
});

test("工具抛出写入不确定时暂停且不发出重试指示", async () => {
  const saved = new Map();
  let i = 0;
  const manager = new AgentSnapshotManager(
    { getAgentSnapshot: (key) => saved.get(key), saveAgentSnapshot: (s) => saved.set(s.localProductId, structuredClone(s)) },
    () => new Date(),
    () => String(++i)
  );
  const runner = new AgentToolRunner(
    {
      accountFor: async () => ({ accountKey: "a", productVersion: "v" }),
      tools: [
        {
          name: "query_poi",
          description: "查询",
          parameters: {},
          execute: async () => {
            throw Object.assign(new Error("回执缺失"), { uncertainWrite: true });
          },
        },
      ],
    } as never,
    manager,
    () => new Date(),
    () => String(++i)
  );
  const s = manager.load("p");
  s.run = manager.newRun("running");
  manager.event(s, "tool_call", "query_poi", { name: "query_poi", toolCallId: "c", arguments: {} });
  manager.save(s);
  await runner.execute("p", { name: "query_poi", id: "c", arguments: {} }, manager.token(s));
  const after = manager.load("p");
  assert.equal(after.run?.status, "paused");
  assert.ok(after.uncertainWrite);
  const result = after.events.find((e) => e.type === "tool_result")!;
  assert.equal(result.data?.retryHint, undefined);
  assert.equal(result.data?.uncertainWrite, true);
  assert.match(result.content, /禁止.*重试/);
});

test("保留旧绑定且复查出现多个候选时直接请运营确认，不跑空修复", async () => {
  const p = sample();
  for (const day of p.product.itinerary as any[]) Object.assign(day.spots[0], { poiName: day.title, poiId: day.day });
  const { poiResearchFailure } = await import("../../src/shared/poi-research-outcome.js");
  const { resolvedProductQuestions } = await import("../../src/main/agent/pending-question-reconciliation.js");
  const task = poiResearchFailure({
    reason: "ambiguous",
    reviewingComplete: true,
    queryFailed: false,
    invalidLocation: false,
    invalidIdentity: false,
    suspended: false,
    travelNode: false,
  });
  p.researchTasks = [
    {
      id: "poi",
      type: "vbk",
      label: "核查 南澳大桥 的 VBK POI 映射",
      ...task,
      state: "researching",
      status: "queued",
      evidence: [],
    },
  ] as never;
  const question = { id: "manual-poi", label: "核验景点 POI", kind: "text", required: true } as const;
  assert.deepEqual(resolvedProductQuestions(p.product, [question], { researchTasks: p.researchTasks }), []);
  const events: any[] = [{ type: "user", runId: "r", content: "继续本地规划" }];
  const decide = () =>
    nextPreparationLoopDecision(
      { preparationProduct: () => p } as never,
      { run: { id: "r", status: "running" }, events } as never
    );
  const d = decide();
  assert.ok(d.kind === "execute" && d.action.node === "poiResolution");
  events.push(
    { type: "tool_call", runId: "r", data: { ...d.action, deterministicPreparation: true, toolCallId: "q" } },
    { type: "tool_result", runId: "r", data: { toolCallId: "q" }, content: '{"tasks":[]}' }
  );
  const after = decide();
  assert.ok(after.kind === "pause" && after.manualPoiBlocked);
  assert.match(after.reason, /南澳大桥/);
});
