// 验证交通子产品的条款选择、保存、回读及激活门禁。
import test from "node:test";
import assert from "node:assert/strict";

import {
  buildTrafficLineClauseSaveRequest,
  clauseRequirementsByIds,
  desiredFirstTabClauses,
  ensureTrafficLineClauses,
  resolveChildTransportClauseRequirements,
  selectedClauseItems,
  waitForTrafficLineFirstTabReadiness,
  waitForTrafficLineClausePackage,
} from "../../src/main/automation/ctrip/traffic-line/clauses.js";
import {
  manualRequiredClauseIdsByTab,
  readManualRequiredClauses,
} from "../../src/main/automation/ctrip/traffic-line/clause-required.js";
import {
  TrafficLineClauseReadbackError,
  verifyTrafficLineClauses,
} from "../../src/main/automation/ctrip/traffic-line/clause-readback.js";
import { TrafficLineItineraryReadbackError, isTrafficLineClauseActivationError } from "../../src/main/automation/ctrip/traffic-line/readback.js";
import { record } from "../../src/main/automation/ctrip/traffic-line/client.js";
import { childClauseSchema, clauseApiMock } from "./traffic-line-clauses.fixtures.js";

test("飞机子产品沿用平台自动生成的去返程条款，不注入母产品 3035", () => {
  const schema = childClauseSchema("flightRoundTrip");
  const existing = [
    ...selectedClauseItems(schema),
    { clauseItemId: 10081, secondClassTypeId: 86, elementDtos: [] },
    { clauseItemId: 33006, secondClassTypeId: 316, elementDtos: [{ componentCode: "stale", value: "旧值" }] },
  ];
  const desired = desiredFirstTabClauses(schema, existing, "flightRoundTrip");
  assert.deepEqual(desired.map((item) => item.clauseItemId), [38725, 38739, 33006]);
  assert.equal(desired.some((item) => item.clauseItemId === 3035), false);
  assert.deepEqual(desired.find((item) => item.clauseItemId === 33006)?.elementDtos, [
    { componentCode: "live-transfer", value: "目的地接送" },
  ]);
});

test("火车子产品保留自动去返程与儿童票说明，并移除遗留飞机主条款", () => {
  const schema = childClauseSchema("trainRoundTrip");
  const existing = [
    ...selectedClauseItems(schema),
    { clauseItemId: 3035, secondClassTypeId: 86, elementDtos: [] },
  ];
  const once = desiredFirstTabClauses(schema, existing, "trainRoundTrip");
  const twice = desiredFirstTabClauses(schema, once, "trainRoundTrip");
  assert.deepEqual(twice, once);
  assert.deepEqual(once.map((item) => item.clauseItemId), [38725, 38739, 10071, 33006]);
  assert.equal(once.some((item) => item.clauseItemId === 10081), false);
});

test("平台未生成或重复生成交通方向条款时在保存前安全阻断", () => {
  assert.throws(
    () => resolveChildTransportClauseRequirements({ clauseTypeDtos: [] }, "flightRoundTrip"),
    /去程项（候选 0 项）/,
  );
  const duplicate = childClauseSchema("flightRoundTrip");
  duplicate.clauseTypeDtos[0]!.clauseItemDtos.push({
    clauseItemId: 40001,
    selected: "T",
    clauseComponentDtos: [{ componentCode: "duplicate", value: "去程补充机票" }],
  });
  assert.throws(
    () => resolveChildTransportClauseRequirements(duplicate, "flightRoundTrip"),
    /去程项（候选 2 项）/,
  );
});

test("交通方向条款使用容器 selectedClauseItemId 时仍能识别去返程", () => {
  const [traffic, ...others] = childClauseSchema("flightRoundTrip").clauseTypeDtos;
  const containers = traffic.clauseItemDtos.map(({ selected, ...item }) => ({
    selectedClauseItemId: item.clauseItemId,
    clauseItemDtos: [item],
  }));
  const schema = { clauseTypeDtos: [{ ...traffic, clauseItemDtos: [], containers }, ...others] };

  assert.deepEqual(
    resolveChildTransportClauseRequirements(schema, "flightRoundTrip").map((item) => item.clauseItemId),
    [38725, 38739],
  );
});

test("交通方向条款由平台生成但未选中时仍会保存为必选项", () => {
  const schema = childClauseSchema("flightRoundTrip");
  schema.clauseTypeDtos[0]!.clauseItemDtos.forEach((item) => { item.selected = "F"; });
  assert.deepEqual(selectedClauseItems(schema).map((item) => item.clauseItemId), []);

  assert.deepEqual(
    resolveChildTransportClauseRequirements(schema, "flightRoundTrip").map((item) => item.clauseItemId),
    [38725, 38739],
  );
  assert.deepEqual(
    desiredFirstTabClauses(schema, [], "flightRoundTrip").map((item) => item.clauseItemId),
    [38725, 38739, 33006],
  );
});

test("资源提交后条款 schema 延迟物化时只读等待，不会提前保存不完整条款", async () => {
  const ready = childClauseSchema("flightRoundTrip");
  const responses = [{ clauseTypeDtos: [] }, { clauseTypeDtos: [] }, ready];
  let reads = 0;
  const result = await waitForTrafficLineClausePackage(async () => {
    const response = responses[Math.min(reads, responses.length - 1)]!;
    reads += 1;
    return response;
  }, "flightRoundTrip", { intervalMs: 0, sleep: async () => undefined });
  assert.equal(result, ready);
  assert.equal(reads, 3);
});

test("资源提交后页签资源标记延迟物化时只读等待，不会提前保存不完整条款", async () => {
  const ready = childClauseSchema("flightRoundTrip");
  let reads = 0;
  const result = await waitForTrafficLineFirstTabReadiness(
    async () => {
      reads += 1;
      return {
        clausePackageId: 9001,
        additionalInfoDto: { firstClassTypeIds: [1] },
        filterConditionDto: {
          resourceConfigDto: reads >= 3
            ? { isIncludeSystemFlight: "T", hasOutWardTraffic: "T", hasReturnTraffic: "T" }
            : { isIncludeSystemFlight: "F", hasOutWardTraffic: "F", hasReturnTraffic: "F" },
        },
      };
    },
    async () => ready,
    "flightRoundTrip",
    { intervalMs: 0, sleep: async () => undefined },
  );
  assert.equal(result.clausePackage, ready);
  assert.equal(reads, 3);
});

test("条款方向出现重复候选时不等待并立即阻断", async () => {
  const duplicate = childClauseSchema("flightRoundTrip");
  duplicate.clauseTypeDtos[0]!.clauseItemDtos.push({
    clauseItemId: 40001,
    selected: "T",
    clauseComponentDtos: [{ componentCode: "duplicate", value: "去程补充机票" }],
  });
  let reads = 0;
  await assert.rejects(() => waitForTrafficLineClausePackage(async () => {
    reads += 1;
    return duplicate;
  }, "flightRoundTrip", { intervalMs: 0, sleep: async () => undefined }), /候选 2 项/);
  assert.equal(reads, 1);
});

test("交通子产品条款保存请求使用页面实测的 isTra=T 上下文", () => {
  const request = buildTrafficLineClauseSaveRequest({
    clausePackageId: 202654973,
    additionalInfoDto: { firstClassTypeIds: [62], isTra: "F" },
    filterConditionDto: { productId: 77985621, pICategoryId: 1003 },
  }, [{ clauseItemId: 38725, secondClassTypeId: 86, elementDtos: [] }]);
  assert.equal(record(request.additionalInfoDto)?.isTra, "T");
  assert.equal(record(request.requestBaseData)?.locale, "zh-CN");
  assert.deepEqual(request.firstClassClauseTypeIds, [62]);
  assert.equal(request.pICategoryId, 1003);
  assert.deepEqual(JSON.parse(decodeURIComponent(String(request.businessData))), {
    productId: 77985621,
    from: "vbk",
  });
  assert.equal(record(request.head)?.cid, "");
});

test("平台返回的手动必选条款按页签去重，并从实时 schema 生成保存 DTO", () => {
  const required = manualRequiredClauseIdsByTab({ manualSaveClauseTipDtos: [
    { tabNum: 4, clauseItemIds: [1153, 1153] },
    { tabNum: 1, clauseItemIds: [33006] },
  ] });
  assert.deepEqual([...required], [[4, [1153]], [1, [33006]]]);
  const schema = {
    clauseTypeDtos: [{
      clauseTypeId: 21,
      containers: [{ clauseItemDtos: [{
        clauseItemId: 1153,
        selected: "F",
        clauseComponentDtos: [{ componentCode: "tourlimit9", value: "1" }],
      }] }],
    }],
  };
  assert.deepEqual(clauseRequirementsByIds(schema, [1153], 4), [{
    clauseItemId: 1153,
    secondClassTypeId: 21,
    elementDtos: [{ componentCode: "tourlimit9", value: "1" }],
  }]);
  assert.throws(() => clauseRequirementsByIds(schema, [999], 4), /无法唯一确认平台必选条款 999/);
});

test("正式回读后才出现的必选条款会进入第二轮保存并最终收敛", async () => {
  const mock = clauseApiMock({ lateRequiredOnce: true });
  const result = await ensureTrafficLineClauses(mock.page, "77990001", "flightRoundTrip");
  assert.deepEqual(result, { tabs: 4, itemCount: 1 });
  assert.equal(mock.autoSaveCalls(), 5);
  assert.equal(mock.savedIds(4).includes(1153), true);
  assert.equal(mock.saveCalls(4), 2);
});

test("必选条款成功响应暂未物化提示数组时只做有界同步重读", async () => {
  const mock = clauseApiMock({ omitFirstAutoResponse: true });
  assert.deepEqual(await readManualRequiredClauses(mock.page, "77990001", {
    sleep: async () => {},
  }), new Map());
  assert.equal(mock.autoSaveCalls(), 2);
});

test("必选条款连续只返回成功状态时交由正式包与激活门继续判定", async () => {
  const mock = clauseApiMock({ omitEveryAutoResponse: true });
  assert.deepEqual(await readManualRequiredClauses(mock.page, "77990001", {
    sleep: async () => {},
  }), new Map());
  assert.equal(mock.autoSaveCalls(), 3);
});

test("第二轮正式回读后必选条款仍未收敛时拒绝完成", async () => {
  const mock = clauseApiMock({ persistentLateRequired: true });
  await assert.rejects(
    () => ensureTrafficLineClauses(mock.page, "77990001", "flightRoundTrip"),
    /两轮保存后仍未收敛.*1153/,
  );
  assert.equal(mock.saveCalls(4), 2);
});

test("最终条款回读拒绝仍有平台必选项的已有效子产品", async () => {
  const mock = clauseApiMock({ pendingOnEveryProbe: true, preloaded: true });
  await assert.rejects(
    () => verifyTrafficLineClauses(mock.page, "77990001", "flightRoundTrip"),
    (error: unknown) => error instanceof TrafficLineClauseReadbackError && /页签 4=1153/.test(error.message),
  );
});

test("最终条款回读同时核对四页绑定包与正式条款 ID", async () => {
  const mock = clauseApiMock({ preloaded: true });
  assert.deepEqual(
    await verifyTrafficLineClauses(mock.page, "77990001", "flightRoundTrip"),
    { formalClauseCount: 4, expectedClauseCount: 4 },
  );
});

test("必选条款响应缺字段或畸形提示时严格失败，不按空列表放行", () => {
  assert.throws(() => manualRequiredClauseIdsByTab({}), /缺少 manualSaveClauseTipDtos/);
  assert.throws(() => manualRequiredClauseIdsByTab({ manualSaveClauseTipDtos: [{}] }), /无法解析/);
  assert.throws(() => manualRequiredClauseIdsByTab({
    manualSaveClauseTipDtos: [{ tabNum: 4, clauseItemIds: [] }],
  }), /非法页签或条款 ID/);
});

test("只有明确条款业务拒绝才允许有界重试激活", () => {
  assert.equal(isTrafficLineClauseActivationError(new Error("Ack=Failure：20019014:必选条款有更新")), true);
  assert.equal(isTrafficLineClauseActivationError(new Error("必选条款未保存")), true);
  assert.equal(isTrafficLineClauseActivationError(new Error("BrowserView 执行超时")), false);
  assert.equal(isTrafficLineClauseActivationError(new Error("Ack=Failure：库存错误")), false);
});

test("行程回读缺交通节点使用独立错误类型，不会与条款或会话错误混淆", () => {
  const error = new TrafficLineItineraryReadbackError("缺少首末交通节点");
  assert.equal(error instanceof TrafficLineItineraryReadbackError, true);
  assert.equal(error instanceof TrafficLineClauseReadbackError, false);
  assert.equal(error.name, "TrafficLineItineraryReadbackError");
});
