// 将运营修改的拼小团选择应用到当前产品，保留显式用车设置。
import { defaultDailyTransport } from "../../shared/product-form.js";
import { operatorSmallGroupChoice, withOperatorSmallGroup } from "../../shared/operator-small-group.js";
import { record } from "../../shared/product-storage-projection.js";

export function applyOperatorSmallGroupEdit(product: Record<string, unknown>, splitGroup: boolean): Record<string, unknown> {
  const sales = record(product.sales);
  if (sales.productForm !== "groupTour" || typeof splitGroup !== "boolean") throw new Error("请选择是否拼小团。");
  const operations = record(product.operations);
  const previousDefault = defaultDailyTransport(sales.productForm, sales.splitGroup);
  return {
    ...product,
    sales: withOperatorSmallGroup(sales, splitGroup),
    operations: {
      ...operations,
      ...(operations.transport === previousDefault ? { transport: defaultDailyTransport(sales.productForm, splitGroup) } : {}),
    },
  };
}

export function preserveOperatorSmallGroup(current: Record<string, unknown>, incoming: Record<string, unknown>) {
  const before = record(current.sales);
  const after = record(incoming.sales);
  const choice = operatorSmallGroupChoice(before);
  if (choice !== undefined) return { ...incoming, sales: withOperatorSmallGroup({ ...before, ...after }, choice) };
  if (!Object.hasOwn(after, "operatorSplitGroup")) return incoming;
  const sales = { ...after };
  delete sales.operatorSplitGroup;
  return { ...incoming, sales };
}
