// 验证资源组查询回退、匹配回填及旧车辆字段清理。
import test from "node:test";
import assert from "node:assert/strict";
import { resolveVehicleResource } from "../../src/main/operations/vehicle-resource.js";

function resolveWithMockPage(
  page: { evaluate(fn: unknown, args: { body: { resourceGroupName: string } }): Promise<unknown> },
  product: Parameters<typeof resolveVehicleResource>[1],
): ReturnType<typeof resolveVehicleResource> {
  return Reflect.apply(resolveVehicleResource, undefined, [page, product]);
}

test("resolveVehicleResource 新接口只回填资源组 ID/Name 并清理旧车字段", async () => {
  const queries: string[] = [];
  const page = {
    evaluate: async (_fn: unknown, args: { body: { resourceGroupName: string } }) => {
      queries.push(args.body.resourceGroupName);
      return {
        status: 200,
        durationMs: 1,
        ctx: { hasCid: true, cookieNameCount: 1, hasGuidCookie: true, hasVbkLoginCidCookie: false },
        payload: { data: {
          list: [
            { resourceGroupId: 202, resourceGroupName: "5座经济500" },
          ],
        } },
      };
    },
  };
  const result = await resolveWithMockPage(page, {
    id: "p",
    name: "太原1天0晚私家团",
    status: "review",
    updatedAt: "2026-08-09T00:00:00.000Z",
    messages: [],
    researchTasks: [],
    product: {
      basicInfo: { days: 1, meetingCity: "太原", destinationCity: "太原" },
      operations: {
        pickupCity: "太原",
        vehicleResource: {
          requestedTotalCost: 498,
          resourceGroupId: 101,
          resourceGroupName: "旧资源组",
          resourceGroupMaxItemPrice: 888,
          vehicleId: 1,
          resourceId: 2,
          vehicleModel: "旧车型",
          resourceName: "旧车辆资源",
          supplierCode: "OLD",
        },
      },
    },
  });
  const vehicle = (result.product.operations as Record<string, unknown>).vehicleResource as Record<string, unknown>;
  assert.equal(vehicle.requestedTotalCost, 498);
  assert.equal(vehicle.resourceGroupId, 202);
  assert.equal(vehicle.resourceGroupName, "5座经济500");
  assert.equal(vehicle.resourceGroupMaxItemPrice, undefined);
  assert.equal(vehicle.vehicleId, undefined);
  assert.equal(vehicle.resourceId, undefined);
  assert.equal(vehicle.vehicleModel, undefined);
  assert.equal(vehicle.resourceName, undefined);
  assert.equal(vehicle.supplierCode, undefined);
  assert.deepEqual(queries, ["5座经济500"]);
  assert.equal(result.resolved?.totalCost, 500);
  assert.equal(result.resolved?.query, "5座经济500");
  assert.match(result.note, /5座经济500/);
  assert.equal((result.product as Record<string, unknown>).id, undefined);
  assert.equal((result.product as Record<string, unknown>).product, undefined);
});

test("多日产品按整段行程总价直接匹配资源组，不做日均换算", async () => {
  const queries: string[] = [];
  const page = {
    evaluate: async (_fn: unknown, args: { body: { resourceGroupName: string } }) => {
      queries.push(args.body.resourceGroupName);
      return {
        status: 200,
        durationMs: 1,
        ctx: { hasCid: true, cookieNameCount: 1, hasGuidCookie: true, hasVbkLoginCidCookie: false },
        payload: args.body.resourceGroupName === "5座经济1500"
          ? { data: { list: [{ resourceGroupId: 204, resourceGroupName: "5座经济1500" }] } }
          : { data: { list: [] } },
      };
    },
  };
  const result = await resolveWithMockPage(page, {
    id: "p-multi-day-total",
    name: "太原3天2晚私家团",
    status: "review",
    updatedAt: "2026-08-09T00:00:00.000Z",
    messages: [],
    researchTasks: [],
    product: {
      basicInfo: { days: 3, meetingCity: "太原", destinationCity: "太原" },
      operations: {
        pickupCity: "太原",
        vehicleResource: { requestedTotalCost: 1500 },
      },
    },
  });

  assert.deepEqual(queries, ["5座经济1500"]);
  assert.equal(result.resolved?.totalCost, 1500);
  assert.equal(result.resolved?.resourceGroupId, 204);
  assert.equal(result.resolved?.query, "5座经济1500");
});

test("resolveVehicleResource fallback 命中时记录实际查询词", async () => {
  const queries: string[] = [];
  const page = {
    evaluate: async (_fn: unknown, args: { body: { resourceGroupName: string } }) => {
      const query = args.body.resourceGroupName;
      queries.push(query);
      return {
        status: 200,
        durationMs: 1,
        ctx: { hasCid: true, cookieNameCount: 1, hasGuidCookie: true, hasVbkLoginCidCookie: false },
        payload: query === "5座500"
          ? { data: { list: [{ resourceGroupId: 303, resourceGroupName: "5座经济500" }] } }
          : { data: { list: [] } },
      };
    },
  };
  const result = await resolveWithMockPage(page, {
    id: "p",
    name: "太原1天0晚私家团",
    status: "review",
    updatedAt: "2026-08-09T00:00:00.000Z",
    messages: [],
    researchTasks: [],
    product: {
      basicInfo: { days: 1, meetingCity: "太原", destinationCity: "太原" },
      operations: { pickupCity: "太原", vehicleResource: { requestedTotalCost: 498 } },
    },
  });
  assert.deepEqual(queries, ["5座经济500", "5座500"]);
  assert.equal(result.resolved?.query, "5座500");
  assert.match(result.note, /5座500/);
});

test("resolveVehicleResource 未匹配时保留 requestedTotalCost/清除标记但清理旧匹配和旧车字段", async () => {
  const page = {
    evaluate: async () => ({
      status: 200,
      durationMs: 1,
      ctx: { hasCid: true, cookieNameCount: 1, hasGuidCookie: true, hasVbkLoginCidCookie: false },
      payload: { data: { list: [] } },
    }),
  };
  const originalProduct = {
    basicInfo: { days: 1, meetingCity: "太原", destinationCity: "太原" },
    operations: {
      pickupCity: "太原",
      vehicleResource: {
        requestedTotalCost: 1000,
        requestedTotalCostCleared: true,
        resourceGroupId: 101,
        resourceGroupName: "旧资源组",
        resourceGroupMaxItemPrice: 888,
        vehicleId: 1,
      },
    },
  };
  const result = await resolveWithMockPage(page, {
    id: "p",
    name: "太原1天0晚私家团",
    status: "review",
    updatedAt: "2026-08-09T00:00:00.000Z",
    messages: [],
    researchTasks: [],
    product: originalProduct,
  });
  assert.equal(result.resolved, undefined);
  const vehicle = (result.product.operations as Record<string, unknown>).vehicleResource as Record<string, unknown>;
  assert.equal(vehicle.requestedTotalCost, 1000);
  assert.equal(vehicle.requestedTotalCostCleared, true);
  assert.equal(vehicle.resourceGroupId, undefined);
  assert.equal(vehicle.resourceGroupName, undefined);
  assert.equal(vehicle.resourceGroupMaxItemPrice, undefined);
  assert.equal(vehicle.vehicleId, undefined);
});
