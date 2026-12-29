// 验证车辆资源的协议约束和主动清除总成本的语义。
import test from "node:test";
import assert from "node:assert/strict";
import { firstResourceGroup, targetVehicleTotalCost } from "../../src/main/operations/vehicle-resource.js";
import { parseProduct } from "../../src/main/automation/schema/schema.js";

test("资源组接口缺少关键字段会被忽略", () => {
  const selected = firstResourceGroup({
    data: {
      list: [
        { resourceGroupName: "缺 ID" },
        { resourceGroupId: 999, resourceGroupName: "" },
      ],
    },
  });
  assert.equal(selected, undefined);
});

test("私家团可只带资源组核心字段通过产品协议", () => {
  const product = parseProduct({
    sales: { productType: "domesticShort", productForm: "privateTour" },
    basicInfo: {
      supplierProductName: "太原测试私家团",
      supplierProductCode: "TY-TEST-1",
      subtitle: "太原测试私家团",
      days: 1,
      nights: 0,
      meetingCity: "太原",
      destinationCity: "太原",
      province: "山西",
      operationNotes: "测试用车资源组核心字段。",
    },
    operations: {
      pickupCity: "太原",
      vehicleResource: {
        resourceGroupId: 101,
        resourceGroupName: "5座经济",
        requestedTotalCost: 400,
        serviceHoursPerDay: 8,
        serviceKilometersPerDay: 300,
      },
    },
    itinerary: [{ day: 1, title: "太原一日游" }],
  });
  assert.ok(product.operations?.vehicleResource);
  assert.equal(product.operations.vehicleResource.resourceGroupId, 101);
});

test("产品协议允许初始空 vehicleResource 且不默认伪造资源组价格", () => {
  const product = parseProduct({
    sales: { productType: "domesticShort", productForm: "privateTour" },
    basicInfo: {
      supplierProductName: "太原测试私家团",
      supplierProductCode: "TY-TEST-EMPTY",
      subtitle: "太原测试私家团",
      days: 1,
      nights: 0,
      meetingCity: "太原",
      destinationCity: "太原",
      province: "山西",
      operationNotes: "测试用车资源组初始空表。",
    },
    operations: {
      pickupCity: "太原",
      vehicleResource: {},
    },
    itinerary: [{ day: 1, title: "太原一日游" }],
  });
  assert.ok(product.operations);
  assert.deepEqual(product.operations.vehicleResource, {});

  const matchedWithoutPrice = parseProduct({
    sales: { productType: "domesticShort", productForm: "groupTour" },
    basicInfo: {
      supplierProductName: "太原测试跟团",
      supplierProductCode: "TY-TEST-GROUP",
      subtitle: "太原测试跟团",
      days: 1,
      nights: 0,
      meetingCity: "太原",
      destinationCity: "太原",
      province: "山西",
      operationNotes: "测试不默认资源组价格。",
    },
    operations: {
      pickupCity: "太原",
      vehicleResource: {
        resourceGroupId: 101,
        resourceGroupName: "5座经济",
      },
    },
    itinerary: [{ day: 1, title: "太原一日游" }],
  });
  assert.ok(matchedWithoutPrice.operations?.vehicleResource);
  assert.equal("resourceGroupMaxItemPrice" in matchedWithoutPrice.operations.vehicleResource, false);
});

test("targetVehicleTotalCost: 用户主动清除后不再自动生成目标总成本", () => {
  const product = {
    operations: {
      vehicleResource: {
        // 用户在 UI 上点过「清除」——sentinel 字段同步写入，target 应返回 undefined。
        requestedTotalCostCleared: true,
      },
    },
    basicInfo: { days: 2 },
    commercial: { pricing: { adult: 1500, minimumTravelers: 2 } },
  };
  assert.equal(targetVehicleTotalCost(product), undefined);
});

test("targetVehicleTotalCost: sentinel 标志会抑制任何回退路径", () => {
  // 「用户清除」是一个强意图：即便后续某个原子写入又送了 requestedTotalCost、
  // 写库的组合里如果还带着 sentinel，下游解析仍以 sentinel 为准。重新传入
  // 一个值时，applyManualReviewField 会主动撤销 sentinel，这个端到端测试
  // 覆盖的是另一条路径（manual-review-field.test.ts）。
  const dirty = {
    operations: {
      vehicleResource: {
        requestedTotalCostCleared: true,
        requestedTotalCost: 500,
      },
    },
    basicInfo: { days: 2 },
    commercial: { pricing: { adult: 1500, minimumTravelers: 2 } },
  };
  assert.equal(targetVehicleTotalCost(dirty), undefined);
});
