// 回归：VBK 基本信息的国家景区至少需要 1 个已绑定 POI，行程里没有任何已绑定 POI 时准备阶段必须拦住，不能等授权后在录入第一步才失败（e9df7445）。
import assert from "node:assert/strict";
import test from "node:test";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import { evaluateAutomationContract } from "../../src/main/automation/automation-contract.js";
import { classifyReadinessIssue } from "../../src/main/planning/preparation-checks.js";

const LABEL = "国家景区（景点 POI）";

function product(spots: Array<Record<string, unknown>>) {
  const value = buildProductSnapshot({ destination: "贝加尔湖", days: 2, productForm: "privateTour" }).product as Record<string, any>;
  value.itinerary = [{ day: 1, title: "奥尔洪岛", description: "游览", meals: "自理", hotel: "平台酒店", spots }, { day: 2, title: "送机", description: "送机", meals: "自理", hotel: "无", spots: [] }];
  return value;
}

const failures = (value: Record<string, any>) => evaluateAutomationContract(value).failures.map((failure) => failure.field.label);

test("行程里没有任何已绑定 POI（景点被改成其他活动或未绑定）时，契约报「国家景区（景点 POI）」并归到 POI 节点", () => {
  const unbound = product([{ name: "奥尔洪岛北线", kind: "other", poiId: null, poiName: null }]);
  assert.ok(failures(unbound).includes(LABEL));
  const detail = evaluateAutomationContract(unbound).failures.find((failure) => failure.field.label === LABEL)!.reason;
  assert.deepEqual(classifyReadinessIssue(LABEL, detail), { code: "poi", stage: "itinerary", node: "poiResolution" });
});

test("任意一天有一个已绑定 POI 就满足；行程还没有任何景点时不报这一项", () => {
  assert.ok(!failures(product([{ name: "奥尔洪岛", kind: "attraction", poiId: 22864579, poiName: "奥尔洪岛" }])).includes(LABEL));
  const empty = product([]);
  empty.itinerary = [];
  assert.ok(!failures(empty).includes(LABEL));
  const noSpots = product([]);
  assert.ok(!failures(noSpots).includes(LABEL), "还没有生成景点时不重复要求，由每日行程缺项继续拦");
});
