// 验证副标题、管家联系人与用车总成本的更新规则。
import test from "node:test";
import assert from "node:assert/strict";
import { applyManualReviewField } from "../../src/main/operations/manual-review-field.js";
import { baseProduct } from "./manual-review-field-fixture.js";

test("副标题写入保留其它基础信息字段", () => {
  const next = applyManualReviewField(baseProduct, { field: "basicInfoSubtitle", subtitle: "  太原精品两日游  " });
  const basic = (next.basicInfo as Record<string, unknown>);
  assert.equal(basic.subtitle, "太原精品两日游");
  assert.equal(basic.supplierProductName, "太原2天1晚私家团");
  assert.equal(basic.province, "山西");
  // 不污染原对象
  assert.equal((baseProduct.basicInfo as Record<string, unknown>).subtitle, "太原经典私家团");
});

test("副标题长度低于 2 字符会被拒绝", () => {
  assert.throws(() => applyManualReviewField(baseProduct, { field: "basicInfoSubtitle", subtitle: "x" }), /副标题/);
});

test("副标题长度超过 80 字符会被拒绝", () => {
  const longText = "x".repeat(81);
  assert.throws(() => applyManualReviewField(baseProduct, { field: "basicInfoSubtitle", subtitle: longText }), /副标题/);
});

test("管家联系人写入完整 ContactCardSelection 并保留 advanceBooking", () => {
  const next = applyManualReviewField(baseProduct, {
    field: "butlerContact",
    selection: { contactCardId: 1753732, displayName: "张三", providerId: 1279416 },
  });
  const ops = next.operations as Record<string, unknown>;
  const bc = ops.bookingControls as Record<string, unknown>;
  assert.deepEqual(bc.butler, { contactCardId: 1753732, displayName: "张三", providerId: 1279416 });
  // 提前预订字段不被覆盖
  assert.deepEqual(bc.advanceBooking, { days: 1, time: "12:00" });
});

test("管家联系人 selection=null 时清空但保留其它 bookingControls", () => {
  const next = applyManualReviewField(baseProduct, { field: "butlerContact", selection: null });
  const bc = (next.operations as Record<string, unknown>).bookingControls as Record<string, unknown>;
  assert.equal(bc.butler, undefined);
  assert.deepEqual(bc.advanceBooking, { days: 1, time: "12:00" });
});

test("管家联系人 selection 缺少 ID/姓名会被拒绝", () => {
  assert.throws(() => applyManualReviewField(baseProduct, {
    field: "butlerContact",
    selection: { contactCardId: 1, providerId: 1, displayName: "" },
  }), /管家联系人/);
  assert.throws(() => applyManualReviewField(baseProduct, {
    field: "butlerContact",
    selection: { contactCardId: -1, providerId: 1, displayName: "x" },
  }), /管家联系人/);
});

test("用车资源组只写 requestedTotalCost 时其它字段保持不变", () => {
  const next = applyManualReviewField(baseProduct, {
    field: "vehicleResource",
    requestedTotalCost: 380,
  });
  const vr = (next.operations as Record<string, unknown>).vehicleResource as Record<string, unknown>;
  assert.equal(vr.requestedTotalCost, 380);
  assert.equal(vr.resourceGroupId, 88231);
  assert.equal(vr.resourceGroupName, "太原用车组");
});

test("用车资源组 requestedTotalCost=null 表示清空全程预计用车总成本", () => {
  const productWithCost = { ...baseProduct, operations: { ...baseProduct.operations, vehicleResource: { ...baseProduct.operations.vehicleResource, requestedTotalCost: 500 } } };
  const next = applyManualReviewField(productWithCost, { field: "vehicleResource", requestedTotalCost: null });
  const vr = (next.operations as Record<string, unknown>).vehicleResource as Record<string, unknown>;
  assert.equal("requestedTotalCost" in vr, false);
});

test("手动复核不能写入 resourceGroupMaxItemPrice", () => {
  const input = {
    field: "vehicleResource" as const,
    resourceGroupMaxItemPrice: 600,
  };
  const next = applyManualReviewField(baseProduct, input);
  const vr = (next.operations as Record<string, unknown>).vehicleResource as Record<string, unknown>;
  assert.equal(vr.resourceGroupMaxItemPrice, undefined);
});

test("全程预计用车总成本必须大于 0 或传 null", () => {
  assert.throws(() => applyManualReviewField(baseProduct, {
    field: "vehicleResource",
    requestedTotalCost: 0,
  }), /全程预计用车总成本/);
});

test("车辆资源组空表也能独立写入 requestedTotalCost", () => {
  const product = {
    ...baseProduct,
    operations: {
      ...baseProduct.operations,
      vehicleResource: undefined,
    },
  };
  const next = applyManualReviewField(product, {
    field: "vehicleResource",
    requestedTotalCost: 420,
  });
  const vr = (next.operations as Record<string, unknown>).vehicleResource as Record<string, unknown>;
  assert.equal(vr.requestedTotalCost, 420);
  assert.equal(vr.resourceGroupId, undefined);
  assert.equal(vr.resourceGroupName, undefined);
});
