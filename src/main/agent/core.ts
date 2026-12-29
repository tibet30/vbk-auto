// 提供产品 Agent 的命令入口和已授权工作流回调。
import type {
  AgentApprovalResponse, AgentIllegalKeywordRepairInput, AgentInputResponse, AgentSnapshot,
} from "../../shared/contracts.js";
import { AgentCommandContext } from "./core/context.js";
export { hasSyntheticNoopApproval } from "./core-snapshot.js";
import type { AgentCoreDependencies, AgentSnapshotStore } from "./types.js";
export type { AgentSnapshotStore } from "./types.js";
export { isPendingApprovalStatusFollowup, preservesApprovedIntent } from "./approval-intent.js";

import { createTrafficChildrenCommand } from "./core/traffic-children.js";
import { getSnapshot, reconcilePendingInput } from "./core/get.js";
import { sendCommand } from "./core/send.js";
import {
  approveCommand,
  repairIllegalKeywordsCommand,
  respondCommand,
} from "./core/approval.js";
import {
  abandonCommand,
  pauseCommand,
  resumeCommand,
} from "./core/lifecycle.js";

export class AgentCore {
  private readonly context: AgentCommandContext;

  constructor(private readonly deps: AgentCoreDependencies, store: AgentSnapshotStore) {
    this.context = new AgentCommandContext(this.deps, store);
  }

  get(id: string): Promise<AgentSnapshot> { return getSnapshot(this.context, id); }
  reconcilePendingInput(id: string): Promise<AgentSnapshot> { return reconcilePendingInput(this.context, id); }
  send(id: string, content: string): Promise<AgentSnapshot> { return sendCommand(this.context, id, content); }
  repairIllegalKeywords(id: string, input: AgentIllegalKeywordRepairInput): Promise<AgentSnapshot> {
    return repairIllegalKeywordsCommand(this.context, id, input);
  }
  respond(id: string, response: AgentInputResponse): Promise<AgentSnapshot> { return respondCommand(this.context, id, response); }
  approve(id: string, response: AgentApprovalResponse): Promise<AgentSnapshot> { return approveCommand(this.context, id, response); }
  createTrafficChildren(id: string, routeReviewAuthorized: boolean): Promise<AgentSnapshot> {
    return createTrafficChildrenCommand(this.context, id, routeReviewAuthorized);
  }
  pause(id: string): Promise<AgentSnapshot> { return pauseCommand(this.context, id); }
  resume(id: string): Promise<AgentSnapshot> { return resumeCommand(this.context, id); }
  abandon(id: string): Promise<AgentSnapshot> { return abandonCommand(this.context, id); }

  async completeApprovedWorkflow(id: string, approvalId: string): Promise<AgentSnapshot> {
    return this.context.handoffs.complete(id, approvalId);
  }

  async pauseApprovedWorkflow(id: string, approvalId: string, message: string): Promise<AgentSnapshot> {
    return this.context.handoffs.pause(id, approvalId, message);
  }

  idle(id: string): Promise<void> { return this.context.idle(id); }
}
