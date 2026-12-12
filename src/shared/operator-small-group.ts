// 跟团游的人工拼小团选择与固定销售配置。
import { supportsSmallGroupSettings } from "./product-form.js";

export const SMALL_GROUP_MAX_SIZE = 8;
export const SMALL_GROUP_CHOICE_REQUIRED = "请选择是否拼小团。";

type Sales = Record<string, unknown>;

export function requiresOperatorSmallGroup(form: unknown): boolean {
  return form === "groupTour";
}

export function operatorSmallGroupChoice(sales: unknown): boolean | undefined {
  const choice = (sales as Sales | undefined)?.operatorSplitGroup;
  return typeof choice === "boolean" ? choice : undefined;
}

export function withOperatorSmallGroup(sales: Sales, choice: boolean): Sales {
  const next: Sales = { ...sales, productForm: "groupTour", operatorSplitGroup: choice, splitGroup: choice, squareGroup: choice };
  if (choice) next.maxGroupSize = SMALL_GROUP_MAX_SIZE;
  else delete next.maxGroupSize;
  return next;
}

export function smallGroupSettingsValid(sales: Sales): boolean {
  const choice = operatorSmallGroupChoice(sales);
  if (choice !== undefined) {
    return sales.productForm === "groupTour" && sales.splitGroup === choice
      && (choice
        ? sales.squareGroup === true && sales.maxGroupSize === SMALL_GROUP_MAX_SIZE
        : sales.squareGroup !== true && sales.maxGroupSize == null);
  }
  return !supportsSmallGroupSettings(sales.productForm)
    || (sales.splitGroup === true && sales.squareGroup === true && sales.maxGroupSize === SMALL_GROUP_MAX_SIZE);
}

export function usesSmallGroupSales(sales: Sales): boolean {
  return operatorSmallGroupChoice(sales) ?? supportsSmallGroupSettings(sales.productForm);
}
