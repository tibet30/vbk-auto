// 统一判定最新审批决定、当前意图的录入授权和等待确认状态。
import type { AgentApproval, AgentSnapshot } from "./contracts-agent.js";

export function latestApprovedDecision(snapshot: AgentSnapshot): { approval: AgentApproval; index: number } | undefined {
  if (!snapshot.run || snapshot.pendingApproval || snapshot.run.status === "abandoned") return undefined;
  for (let index = snapshot.events.length - 1; index >= 0; index--) {
    const event = snapshot.events[index]!;
    if (event.type === "approval_request" || (event.type === "status" && event.data?.status === "abandoned")) return undefined;
    if (event.type !== "approval") continue;
    const approval = event.data?.approval as AgentApproval | undefined;
    return approval?.status === "approved" ? { approval, index } : undefined;
  }
}

export function approvalForRun(snapshot?: AgentSnapshot): AgentApproval | undefined {
  if (!snapshot?.run) return undefined;
  const decision = latestApprovedDecision(snapshot);
  if (!decision || snapshot.events[decision.index]!.runId !== snapshot.run.id) return undefined;
  return decision.approval.intentVersion === snapshot.run.intentVersion ? decision.approval : undefined;
}

export function hasActiveApproval(snapshot?: AgentSnapshot): boolean {
  return snapshot?.pendingApproval?.status === "pending" || Boolean(approvalForRun(snapshot));
}
