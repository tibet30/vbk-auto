// 验证行程检查点覆盖写入用车、含餐与接送站所用的运营信息。
import test from "node:test";
import assert from "node:assert/strict";
import { entryPhaseInputFingerprint } from "../../src/main/application/product-entry-phase-fingerprint.js";
import { staleCompletedEntryPhases } from "../../src/main/automation/automation.main/changed-plan-phase-recovery.js";
import type { ProductDetail } from "../../src/shared/contracts.js";

const operations = {
  transport: "charter", mealsIncluded: true, pickupCity: "成都",
  trafficLine: { availability: { endpointPlan: {
    arrivalCity: "成都", departureCity: "西安", resolvedAt: "before",
    train: { arrival: { name: "成都东", code: "CD", resourceKey: "old" }, departure: { name: "西安北", code: "XA" } },
  } } },
};
const product = { basicInfo: { days: 2 }, itinerary: [], operations };
const inputFingerprint = entryPhaseInputFingerprint(product, "itinerary");

function staleAfter(change: (ops: typeof operations) => void) {
  const data = structuredClone(product);
  change(data.operations);
  const current = { product: data, automation: {
    phases: [{ phase: "itinerary", status: "completed", inputFingerprint }],
  } } as ProductDetail;
  return staleCompletedEntryPhases(current, ["itinerary"], true);
}

test("用车、含早、接送城市及已核验站点更改必须重做行程", () => {
  assert.deepEqual(staleAfter(ops => { ops.transport = "none"; }), ["itinerary"]);
  assert.deepEqual(staleAfter(ops => { ops.mealsIncluded = false; }), ["itinerary"]);
  assert.deepEqual(staleAfter(ops => { ops.pickupCity = "乐山"; }), ["itinerary"]);
  assert.deepEqual(staleAfter(ops => { ops.trafficLine.availability.endpointPlan.departureCity = "汉中"; }), ["itinerary"]);
  assert.deepEqual(staleAfter(ops => { ops.trafficLine.availability.endpointPlan.train.arrival.code = "NEW"; }), ["itinerary"]);
});

test("相同接送站的核验时间和资源控件标识变化不重复录入行程", () => {
  assert.deepEqual(staleAfter(ops => {
    const plan = ops.trafficLine.availability.endpointPlan;
    plan.resolvedAt = "after";
    plan.train.arrival.resourceKey = "new";
  }), []);
});
