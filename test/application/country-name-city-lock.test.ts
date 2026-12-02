// 回归：创建时存下的国家名城市不得被当成锁定城市，Agent 必须能改成具体城市。
import assert from "node:assert/strict";
import test from "node:test";
import { ProductMutationService } from "../../src/main/application/product-mutation-service.js";
import { extractLockedConstraints } from "../../src/main/agent/prompt-helpers.js";
import { agentPatchOperations } from "../../src/main/agent/integration-patch.js";
import { countryNameCityFields, isOverseasPlaceName } from "../../src/shared/destination-region.js";
import { foundationGaps } from "../../src/main/planning/preparation-checks/foundation.js";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import type { ProductDetail, ProductSummary } from "../../src/shared/contracts.js";

function detail(product: Record<string, unknown>): ProductDetail {
  return {
    id: "p-1",
    productId: null,
    status: "planning",
    createdAt: "2026-12-02T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    product: product as ProductDetail["product"],
    messages: [],
    researchTasks: [],
    automation: null,
    planning: null,
  };
}

function serviceFor(initial: Record<string, unknown>) {
  let saved = detail(initial);
  const store = {
    getProduct: () => saved,
    updateProduct: (_id: string, product: Record<string, unknown>, status?: ProductSummary["status"]) => {
      saved = { ...saved, product: product as ProductDetail["product"], status: status ?? saved.status };
    },
  };
  return { service: new ProductMutationService(store), basic: () => saved.product.basicInfo as Record<string, unknown> };
}

test("既有 meetingCity 是国家名时，Agent 写入具体城市不会被改回国家名", () => {
  const { service, basic } = serviceFor({
    basicInfo: { meetingCity: "俄罗斯", destinationCity: "俄罗斯", province: "俄罗斯" },
  });

  service.applyAiPatch("p-1", [
    { op: "replace", path: "/basicInfo/meetingCity", value: "圣彼得堡" },
    { op: "replace", path: "/basicInfo/destinationCity", value: "圣彼得堡" },
  ]);

  assert.equal(basic().meetingCity, "圣彼得堡");
  assert.equal(basic().destinationCity, "圣彼得堡");
});

test("既有 meetingCity 是具体城市时仍然锁定", () => {
  const { service, basic } = serviceFor({
    basicInfo: { meetingCity: "成都", destinationCity: "成都", province: "四川" },
  });

  service.applyAiPatch("p-1", [{ op: "replace", path: "/basicInfo/meetingCity", value: "西安市" }]);

  assert.equal(basic().meetingCity, "成都");
});

test("国家名城市不进入锁定约束，具体城市照常锁定", () => {
  const overseas = buildProductSnapshot({ destination: "俄罗斯", days: 8, productForm: "privateTour" });
  const domestic = buildProductSnapshot({ destination: "成都", days: 2, productForm: "privateTour" });

  const overseasLocked = extractLockedConstraints(overseas);
  const domesticLocked = extractLockedConstraints(domestic);

  assert.equal(overseasLocked.meetingCity, undefined);
  assert.equal(overseasLocked.destinationCity, undefined);
  assert.equal(domesticLocked.meetingCity, "成都");
});

test("集合城市是国家名时准备度报缺口，具体城市不报", () => {
  const overseas = foundationGaps({ basicInfo: { meetingCity: "俄罗斯", destinationCity: "俄罗斯", days: 8 } });
  const city = foundationGaps({ basicInfo: { meetingCity: "圣彼得堡", destinationCity: "圣彼得堡", days: 8 } });

  assert.ok(overseas.some((gap) => gap.label === "目的地" && gap.detail.includes("国家名")));
  assert.equal(city.some((gap) => gap.label === "目的地"), false);
});

test("patch_product 拒绝把城市字段写成国家名，写具体城市放行", () => {
  const product = buildProductSnapshot({ destination: "俄罗斯", days: 8, productForm: "privateTour" });

  assert.throws(() => agentPatchOperations(product, { operations: { pickupCity: "俄罗斯" } }), /不能写国家名/);
  assert.throws(() => agentPatchOperations(product, { basicInfo: { meetingCity: "日本" } }), /不能写国家名/);
  const ok = agentPatchOperations(product, { basicInfo: { meetingCity: "莫斯科", destinationCity: "莫斯科" }, operations: { pickupCity: "莫斯科" } });
  assert.deepEqual(ok.map((item) => item.path).sort(), ["/basicInfo/destinationCity", "/basicInfo/meetingCity", "/operations/pickupCity"]);
});

test("新加坡是城市国家，作为城市名合法，不被当成国家名拦截", () => {
  const product = buildProductSnapshot({ destination: "新加坡", days: 5, productForm: "privateTour" });

  assert.equal(countryNameCityFields({ basicInfo: { meetingCity: "新加坡", destinationCity: "新加坡" }, operations: { pickupCity: "新加坡" } }).length, 0);
  assert.equal(foundationGaps({ basicInfo: { meetingCity: "新加坡", destinationCity: "新加坡", days: 5 } }).some((gap) => gap.label === "目的地"), false);
  assert.doesNotThrow(() => agentPatchOperations(product, { operations: { pickupCity: "新加坡" }, basicInfo: { subtitle: "新加坡五日" } }));
  assert.equal(isOverseasPlaceName("新加坡"), true);
});
