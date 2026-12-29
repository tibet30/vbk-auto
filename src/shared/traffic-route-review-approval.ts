// 核对当前录入授权是否包含交通子产品玩法线路审核。
import { approvalForRun } from "./agent-approval.js";
import type { AgentSnapshot } from "./contracts-agent.js";

/** 只读取当前意图最后一次用户确认，不从文案、模型补丁或旧任务推断审核权限。 */
export function trafficRouteReviewAuthorized(snapshot: AgentSnapshot | undefined): boolean {
  const approval = approvalForRun(snapshot);
  return approval?.trafficRouteReviewAuthorized === true && approval.generateTrafficChildren === true
    && approval.scope.includes("vbk.write_phase:trafficLine");
}
