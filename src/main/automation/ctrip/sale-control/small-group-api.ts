// 生成销售控制拼小团参数，并在创建和恢复时核对平台回读。
import {
  operatorSmallGroupChoice, SMALL_GROUP_MAX_SIZE,
  smallGroupSettingsValid, usesSmallGroupSales,
} from "../../../../shared/operator-small-group.js";

type Sales = Record<string, unknown>;

export function saleControlSmallGroup(sales: Sales) {
  const choice = operatorSmallGroupChoice(sales);
  if (choice !== undefined && !smallGroupSettingsValid(sales)) {
    throw new Error("销售配置与运营确认的拼小团选择不一致。");
  }
  const enabled = usesSmallGroupSales(sales);
  const maxSmallGroupSize = choice === true
    ? SMALL_GROUP_MAX_SIZE : Math.min(Math.max(Number(sales.maxGroupSize) || SMALL_GROUP_MAX_SIZE, 1), 9);
  return {
    fields: enabled ? { joinPurchasePlaza: "T", maxSmallGroupSize } : { joinPurchasePlaza: "F" },
    matches(remote: Sales) {
      if (enabled) return remote.joinPurchasePlaza === "T" && Number(remote.maxSmallGroupSize) === maxSmallGroupSize;
      if (choice === false) return remote.joinPurchasePlaza === "F"
        && (remote.maxSmallGroupSize == null || Number(remote.maxSmallGroupSize) === 0);
      return true;
    },
  };
}
