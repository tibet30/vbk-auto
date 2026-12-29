// 验证车型查询、资源组价格解析与目标总成本匹配。
import test from "node:test";
import assert from "node:assert/strict";
import { bestResourceGroup, buildVehicleResourceQuery, firstResourceGroup, parseVehicleResourceGroupNamePrice, targetVehicleTotalCost } from "../../src/main/operations/vehicle-resource.js";

test("任意城市都不再硬编码 dailyCost / totalCost", () => {
  const query = buildVehicleResourceQuery({ city: "太原", days: 2, seats: 5, tier: "经济", serviceHoursPerDay: 8 });
  assert.equal(query.city, "太原");
  assert.equal(query.query, "5座经济");
  // 关键回归点：不能再产出任何 dailyCost / totalCost；价格完全由 VBK 接口提供。
  assert.equal((query as unknown as Record<string, unknown>).dailyCost, undefined);
  assert.equal((query as unknown as Record<string, unknown>).totalCost, undefined);
});

test("缺城市时抛错，避免静默默认", () => {
  assert.throws(() => buildVehicleResourceQuery({ days: 1, seats: 5, tier: "经济" }), /城市/);
});

test("资源组接口返回后按顺序取第一条", () => {
  const selected = firstResourceGroup({
    data: {
      list: [
        { resourceGroupId: 101, resourceGroupName: "5座经济", maxItemPrice: 400 },
        { resourceGroupId: 102, resourceGroupName: "5座经济", maxItemPrice: 450 },
      ],
    },
  });
  assert.equal(selected?.resourceGroupId, 101);
  assert.equal(selected?.resourceGroupName, "5座经济");
});

test("资源组按 resourceGroupName 里的车型价格选择最接近总成本", () => {
  const selected = bestResourceGroup({
    data: {
      list: [
        { resourceGroupId: 101, resourceGroupName: "5座经济1000" },
        { resourceGroupId: 102, resourceGroupName: "5座经济2000" },
      ],
    },
  }, 1900, "5座经济");
  assert.equal(selected?.resourceGroupId, 102);
});

test("资源组名称有价格但都偏离目标时不误选第一条", () => {
  const selected = bestResourceGroup({
    data: {
      list: [
        { resourceGroupId: 101, resourceGroupName: "5座经济2000" },
        { resourceGroupId: 102, resourceGroupName: "5座经济2200" },
      ],
    },
  }, 1000, "5座经济");
  assert.equal(selected, undefined);
});

test("资源组仍可按接口价格字段选择最接近总成本", () => {
  const selected = bestResourceGroup({
    data: {
      list: [
        { resourceGroupId: 101, resourceGroupName: "5座经济A", maxItemPrice: 500 },
        { resourceGroupId: 102, resourceGroupName: "5座经济B", maxItemPrice: 550 },
      ],
    },
  }, 540, "5座经济");
  assert.equal(selected?.resourceGroupId, 102);
});

test("资源组名称价格解析按目标车型取对应价格", () => {
  assert.equal(parseVehicleResourceGroupNamePrice("5座经济1000+5座舒适1100", "5座经济"), 1000);
  assert.equal(parseVehicleResourceGroupNamePrice("5座经济1000+5座舒适1100", "5座舒适"), 1100);
  assert.equal(parseVehicleResourceGroupNamePrice("5座舒适1000", "5座舒适"), 1000);
});

test("targetVehicleTotalCost 优先使用 requestedTotalCost，缺失时不从 commercial.pricing 回退", () => {
  assert.equal(targetVehicleTotalCost({
    basicInfo: { days: 2 },
    operations: { vehicleResource: { requestedTotalCost: 1000 } },
    commercial: { pricing: { adult: 9999, minimumTravelers: 2 } },
  }), 1000);
  assert.equal(targetVehicleTotalCost({
    basicInfo: { days: 2 },
    operations: {},
    commercial: { pricing: { adult: 2000, minimumTravelers: 2 } },
  }), undefined);
});

test("targetVehicleTotalCost 按 50 元档位向上取整", () => {
  assert.equal(targetVehicleTotalCost({
    operations: { vehicleResource: { requestedTotalCost: 498 } },
  }), 500);
  assert.equal(targetVehicleTotalCost({
    operations: { vehicleResource: { requestedTotalCost: 500 } },
  }), 500);
  assert.equal(targetVehicleTotalCost({
    operations: { vehicleResource: { requestedTotalCost: 501 } },
  }), 550);
  assert.equal(targetVehicleTotalCost({
    operations: { vehicleResource: { requestedTotalCost: 560 } },
  }), 600);
  assert.equal(targetVehicleTotalCost({
    operations: { vehicleResource: { requestedTotalCost: 497.5 } },
  }), 500);
  assert.equal(targetVehicleTotalCost({
    operations: { vehicleResource: { requestedTotalCost: 500.1 } },
  }), 550);
});

test("targetVehicleTotalCost 忽略 0、负数和非数字输入", () => {
  assert.equal(targetVehicleTotalCost({
    operations: { vehicleResource: { requestedTotalCost: 0 } },
  }), undefined);
  assert.equal(targetVehicleTotalCost({
    operations: { vehicleResource: { requestedTotalCost: -1 } },
  }), undefined);
  assert.equal(targetVehicleTotalCost({
    operations: { vehicleResource: { requestedTotalCost: "abc" } },
  }), undefined);
});

test("接口只有 ID/Name 时仍可按名称价格匹配且不暴露解析价", () => {
  const selected = bestResourceGroup({
    data: {
      list: [
        { resourceGroupId: 101, resourceGroupName: "5座经济1000" },
      ],
    },
  }, 1000, "5座经济");
  assert.equal(selected?.resourceGroupId, 101);
  assert.equal("resourceGroupMaxItemPrice" in (selected ?? {}), false);
});
