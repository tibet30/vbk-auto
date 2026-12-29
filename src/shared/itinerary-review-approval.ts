// 核对当前录入授权是否包含行程审核解锁。
import { approvalForRun } from "./agent-approval.js";
import type { AgentApproval, AgentSnapshot } from "./contracts-agent.js";

export const ITINERARY_REVIEW_UNLOCK_SCOPE = "vbk.review_unlock:itinerary";

/** Only the current run's explicit approval may authorize the review protocol. */
export function itineraryReviewUnlockApproval(snapshot: AgentSnapshot | undefined): AgentApproval | undefined {
  const approval = approvalForRun(snapshot);
  if (!approval
    || approval.itineraryReviewUnlockAuthorized !== true
    || !approval.scope.includes(ITINERARY_REVIEW_UNLOCK_SCOPE)) return undefined;
  return approval;
}

export function itineraryReviewUnlockAuthorized(snapshot: AgentSnapshot | undefined): boolean {
  return Boolean(itineraryReviewUnlockApproval(snapshot));
}
