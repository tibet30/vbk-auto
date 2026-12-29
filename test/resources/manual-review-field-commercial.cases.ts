// 验证手动修改价格、起订人数与班期库存的规则。
import test from "node:test";
import assert from "node:assert/strict";
import { applyManualReviewField } from "../../src/main/operations/manual-review-field.js";

test("手动调整成人儿童估价与起订人数时保留 cost", () => {
  const product = {
    commercial: {
      pricing: {
        currency: "CNY",
        adult: 1500,
        child: 1200,
        minimumTravelers: 2,
        cost: { adult: 1100, child: 800, singleSupplement: 300, childBed: 200 },
      },
    },
  };
  const next = applyManualReviewField(product, { field: "pricing", adult: 1680, child: 980, minimumTravelers: 3 });
  assert.deepEqual((next.commercial as Record<string, unknown>).pricing, {
    currency: "CNY",
    adult: 1680,
    child: 980,
    minimumTravelers: 3,
    cost: { adult: 1100, child: 800, singleSupplement: 300, childBed: 200 },
  });
  assert.equal(((product.commercial.pricing) as { adult: number }).adult, 1500);
});

test("手动调整会拒绝无效价格", () => {
  assert.throws(() => applyManualReviewField({}, { field: "pricing", adult: 0, child: 100, minimumTravelers: 2 }), /成人价/);
  assert.throws(() => applyManualReviewField({}, { field: "pricing", adult: 1000, child: -1, minimumTravelers: 2 }), /儿童价/);
  assert.throws(() => applyManualReviewField({}, { field: "pricing", adult: Number.NaN, child: 0, minimumTravelers: 2 }), /成人价/);
});

test("起订人数必须是正整数，否则拒绝", () => {
  assert.throws(() => applyManualReviewField({}, { field: "pricing", adult: 1000, child: 0, minimumTravelers: 0 }), /起订人数/);
  assert.throws(() => applyManualReviewField({}, { field: "pricing", adult: 1000, child: 0, minimumTravelers: -1 }), /起订人数/);
  assert.throws(() => applyManualReviewField({}, { field: "pricing", adult: 1000, child: 0, minimumTravelers: 1.5 }), /起订人数/);
  assert.throws(() => applyManualReviewField({}, { field: "pricing", adult: 1000, child: 0, minimumTravelers: Number.NaN }), /起订人数/);
});

test("旧产品 pricing 缺少 minimumTravelers 时不自动补默认，仅在手动三字段保存后才写入", () => {
  // 模拟历史遗留 pricing：只有 adult / child，没有 minimumTravelers。
  const product = { commercial: { pricing: { currency: "CNY", adult: 1500, child: 1200 } } };
  // 直接套 applyManualReviewField 不传 minimumTravelers 会被类型系统拒绝。
  // 运行时等价入口（验证不会默认填补）也仍然以抛错拒绝非法输。
  assert.throws(
    () => applyManualReviewField(product, { field: "pricing", adult: 1500, child: 1200, minimumTravelers: Number.NaN }),
    /起订人数/,
  );
  // 手动三字段保存后，pricing 才进入合法状态。
  const next = applyManualReviewField(product, { field: "pricing", adult: 1680, child: 980, minimumTravelers: 2 });
  const pricing = (next.commercial as Record<string, unknown>).pricing as Record<string, unknown>;
  assert.equal(pricing.adult, 1680);
  assert.equal(pricing.child, 980);
  assert.equal(pricing.minimumTravelers, 2);
  // 原 product 未被修改
  assert.equal(((product.commercial.pricing) as Record<string, unknown>).minimumTravelers, undefined);
});

test("手动写入班期库存时写入 commercial.inventory 且不覆盖 pricing / packageName", () => {
  const product = {
    commercial: {
      packageName: "标准套餐",
      pricing: { currency: "CNY", adult: 1680, child: 980, minimumTravelers: 2 },
    },
  };
  const next = applyManualReviewField(product, {
    field: "inventory",
    startDate: "2026-09-01",
    endDate: "2026-09-30",
    dailyQuota: 10,
  });
  const commercial = next.commercial as Record<string, unknown>;
  assert.deepEqual(commercial.inventory, { startDate: "2026-09-01", endDate: "2026-09-30", dailyQuota: 10 });
  assert.equal(commercial.packageName, "标准套餐");
  assert.deepEqual(commercial.pricing, product.commercial.pricing);
  assert.equal((product.commercial as Record<string, unknown>).inventory, undefined);
});

test("手动更新班期库存时只替换 inventory，保留 commercial.pricing", () => {
  const product = {
    commercial: {
      pricing: { currency: "CNY", adult: 1680, child: 980, minimumTravelers: 2 },
      inventory: { startDate: "2026-09-01", endDate: "2026-09-30", dailyQuota: 10 },
    },
  };
  const next = applyManualReviewField(product, {
    field: "inventory",
    startDate: "2026-10-01",
    endDate: "2026-10-31",
    dailyQuota: 6,
  });
  const commercial = next.commercial as Record<string, unknown>;
  assert.deepEqual(commercial.inventory, { startDate: "2026-10-01", endDate: "2026-10-31", dailyQuota: 6 });
  assert.deepEqual(commercial.pricing, product.commercial.pricing);
});

test("手动班期库存拒绝非法日期与配额", () => {
  assert.throws(() => applyManualReviewField({}, {
    field: "inventory",
    startDate: "2026/09/01",
    endDate: "2026-09-30",
    dailyQuota: 10,
  }), /开始日期/);
  assert.throws(() => applyManualReviewField({}, {
    field: "inventory",
    startDate: "2026-09-01",
    endDate: "2026-02-30",
    dailyQuota: 10,
  }), /结束日期/);
  assert.throws(() => applyManualReviewField({}, {
    field: "inventory",
    startDate: "2026-10-01",
    endDate: "2026-09-30",
    dailyQuota: 10,
  }), /不能晚于/);
  assert.throws(() => applyManualReviewField({}, {
    field: "inventory",
    startDate: "2026-09-01",
    endDate: "2026-09-30",
    dailyQuota: 0,
  }), /每日配额/);
  assert.throws(() => applyManualReviewField({}, {
    field: "inventory",
    startDate: "2026-09-01",
    endDate: "2026-09-30",
    dailyQuota: 1.5,
  }), /每日配额/);
});
