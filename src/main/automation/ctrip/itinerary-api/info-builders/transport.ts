// 构建携程全天交通卡片及行驶里程、耗时字段。

import type { DailyDrivingEstimate } from "../../../../../shared/daily-driving-estimate.js";
import { commonInfoFields } from "./common.js";

export function buildDailyTransportInfo(description: string, sort: number, estimate?: DailyDrivingEstimate) {
  return { ...commonInfoFields({ activeType: { key: 8, name: "交通" }, sort,
    takeoffTime: { key: "D", name: "全天" }, description, costInclude: true }),
    ...(estimate ? { distance: estimate.distanceKm, driveTime: estimate.durationMinutes } : {}) };
}