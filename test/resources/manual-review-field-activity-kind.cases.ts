// 验证手动切换活动类型时清理景点绑定和拒绝非法类型。
import test from "node:test";
import assert from "node:assert/strict";
import { applyManualReviewField } from "../../src/main/operations/manual-review-field.js";
import { baseProduct } from "./manual-review-field-fixture.js";

test("手动切换活动类型清理 POI 且拒绝未知类型而不改原产品", () => {
  const product = structuredClone(baseProduct);
  const free = applyManualReviewField(product, { field: "itinerarySpotKind", dayIndex: 0, spotIndex: 1, kind: "free", description: "自行安排" });
  const spot = ((free.itinerary as Array<Record<string, unknown>>)[0].spots as Array<Record<string, unknown>>)[1];
  assert.deepEqual({ kind: spot.kind, poiId: spot.poiId, poiName: spot.poiName, description: spot.description }, { kind: "free", poiId: null, poiName: null, description: "自行安排" });
  assert.throws(() => Reflect.apply(applyManualReviewField, undefined, [
    product, { field: "itinerarySpotKind", dayIndex: 0, spotIndex: 1, kind: "bad" },
  ]), /行程类型/);
  assert.equal((((product.itinerary[0].spots[1]) as Record<string, unknown>).poiId), 100);
});
