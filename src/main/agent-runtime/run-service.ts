// 管理通用智能体的运行、审批、核查与恢复。
import type {
  AgentActionReceipt,
  AgentApprovalRequest,
  AgentApprovalScope,
  AgentRun,
  AgentRuntimeSnapshot,
  AgentToolCallRecord,
} from "../../shared/contracts-agent-runtime.js";
import type { AgentModelMessage } from "../agent/types.js";
import { describeAgentFailure } from "../agent/agent-failure.js";
import type { VbkDatabase } from "../infrastructure/database/database.js";
import { ActionExecutor } from "./action-executor.js";
import { isPathInside, resolveScopedPath } from "./path-scope.js";
import { advanceAgentRun, loadTranscript, saveTranscript, type AgentRunProvider } from "./run-loop.js";
import type { AgentSkillRegistry } from "./skill-registry.js";
import type { AgentSkillContext } from "./types.js";

/** 面板回看的最近运行条数。 */
const RECENT_RUN_LIMIT = 10;

/** 每次"继续运行"追加的步数预算。 */
const RESUME_STEP_BUDGET = 8;

export interface AgentRunServiceOptions {
  db: VbkDatabase;
  registry: AgentSkillRegistry;
  executor: ActionExecutor;
}

export interface AgentRunAdvanceInput {
  ownerUserId: number;
  threadId: string;
  history: AgentModelMessage[];
  workingDirectory?: string;
  provider: () => Promise<AgentRunProvider>;
  assertOwner?: () => void;
  /** 任务级作用域：默认使用装配时的全量注册表。 */
  registry?: AgentSkillRegistry;
}

function modelToolCallId(idempotencyKey: string, runId: string): string {
  return idempotencyKey.startsWith(`${runId}:`) ? idempotencyKey.slice(runId.length + 1) : "";
}

export class AgentRunService {
  constructor(private readonly options: AgentRunServiceOptions) {}

  private get db(): VbkDatabase {
    return this.options.db;
  }

  private get registry(): AgentSkillRegistry {
    return this.options.registry;
  }

  /** 每次运行的实际技能范围：任务禁用某些 Skill 时只暴露剩下的。 */
  private scopeOf(input: { registry?: AgentSkillRegistry }): AgentSkillRegistry {
    return input.registry ?? this.registry;
  }

  private get executor(): ActionExecutor {
    return this.options.executor;
  }

  private context(ownerUserId: number, threadId: string, runId: string, workingDirectory?: string): AgentSkillContext {
    return { ownerUserId, threadId, runId, ...(workingDirectory ? { workingDirectory } : {}) };
  }

  assertCanStart(ownerUserId: number, threadId: string): void {
    const active = this.db.findActiveAgentRun(ownerUserId, threadId);
    if (!active) return;
    if (active.status === "waiting_approval") throw new Error("当前任务有待审批动作，请先批准或拒绝。");
    if (active.status === "uncertain") throw new Error("动作结果不确定，请先核查结果再继续。");
    if (active.status === "needs_attention") throw new Error("当前任务还有未完成的运行，请先继续或取消本次运行。");
    throw new Error("当前任务仍在处理中，请稍候。");
  }

  async start(input: AgentRunAdvanceInput & { intent: string }): Promise<AgentRun> {
    this.assertCanStart(input.ownerUserId, input.threadId);
    const run = this.db.createAgentRun(input.ownerUserId, { threadId: input.threadId, intent: input.intent });
    return this.advance(input, run);
  }

  /**
   * 从上次中断处继续：只允许 `needs_attention`。
   * `uncertain` 必须先核查、`waiting_approval` 必须先批准或拒绝，否则协议会断。
   */
  async resume(input: AgentRunAdvanceInput): Promise<AgentRun> {
    const run = this.db.findActiveAgentRun(input.ownerUserId, input.threadId);
    if (!run) throw new Error("当前任务没有可继续的运行。");
    if (run.status === "uncertain") throw new Error("动作结果不确定，请先核查结果再继续。");
    if (run.status === "waiting_approval") throw new Error("当前有待审批动作，请先批准或拒绝。");
    if (run.status !== "needs_attention") throw new Error(`当前运行状态不能继续：${run.status}`);
    const transcript = loadTranscript(this.db, input.ownerUserId, run.id);
    const last = transcript[transcript.length - 1];
    if (last?.role === "assistant" && (last.toolCalls?.length ?? 0) > 0) {
      throw new Error("还有未完成的工具调用，请先处理审批或核查。");
    }
    // 补足步数预算，否则继续后会立刻再次撞到上限。
    this.db.updateAgentRun(input.ownerUserId, run.id, { maxSteps: run.step + RESUME_STEP_BUDGET });
    return this.advance(input, run);
  }

  async approve(input: AgentRunAdvanceInput & { toolCallId: string; scope: AgentApprovalScope }): Promise<AgentRun> {
    const pending = this.loadPending(input.ownerUserId, input.threadId, input.toolCallId);
    const { run, toolCall } = pending;
    const route = this.scopeOf(input).findAction(toolCall.toolName);
    if (!route || route.skill.id !== toolCall.skillId) throw new Error("审批工具已变化，请拒绝后重新发起。");
    const context = this.context(input.ownerUserId, input.threadId, run.id, input.workingDirectory);
    const target = await route.action.target(toolCall.arguments, context);
    if (target.targetKey !== toolCall.targetKey || target.accountKey !== toolCall.accountKey
      || target.risk !== toolCall.risk || route.action.kind !== toolCall.kind) {
      throw new Error("审批目标或账号已变化，请拒绝后重新发起。");
    }
    const targetKey = await this.grantTarget(input.scope, target.targetKey, input.workingDirectory);
    input.assertOwner?.();
    this.loadPending(input.ownerUserId, input.threadId, input.toolCallId);
    this.db.createAgentPermissionGrant(input.ownerUserId, {
      threadId: input.threadId,
      runId: pending.run.id,
      toolCallId: pending.toolCall.id,
      scope: input.scope,
      action: target.action, targetKey, accountKey: target.accountKey,
    });
    this.db.updateAgentRun(input.ownerUserId, run.id, { status: "running" });
    const executed = await this.executor.execute({
      ownerUserId: input.ownerUserId, threadId: input.threadId, runId: run.id,
      action: route.action, args: toolCall.arguments, target, context, toolCall,
    });
    this.recordResult(input.ownerUserId, toolCall, executed.content);
    if (executed.receipt.status === "uncertain") {
      return this.db.updateAgentRun(input.ownerUserId, run.id, { status: "uncertain", error: executed.content });
    }
    return this.advance(input, run);
  }

  async reject(input: {
    ownerUserId: number;
    threadId: string;
    toolCallId: string;
    reason?: string;
    workingDirectory?: string;
  }): Promise<AgentRun> {
    const pending = this.loadPending(input.ownerUserId, input.threadId, input.toolCallId);
    const reason = input.reason?.trim() || "运营拒绝该动作。";
    this.db.updateAgentToolCall(input.ownerUserId, pending.toolCall.id, { status: "denied", error: reason });
    const transcript = loadTranscript(this.db, input.ownerUserId, pending.run.id);
    transcript.push({
      role: "tool",
      toolCallId: modelToolCallId(pending.toolCall.idempotencyKey, pending.run.id),
      content: `运营拒绝了这个动作：${reason}。请改用不需要该写入的方案，或向运营说明理由。`,
    });
    saveTranscript(this.db, input.ownerUserId, pending.run.id, transcript);
    this.db.addAgentThreadMessage(input.ownerUserId, input.threadId, "system", `已拒绝动作：${pending.toolCall.summary}`);
    const rejected = this.db.updateAgentRun(input.ownerUserId, pending.run.id, {
      status: "rejected",
      error: reason,
      completedAt: new Date().toISOString(),
    });
    saveTranscript(this.db, input.ownerUserId, rejected.id, []);
    return rejected;
  }

  /** 不确定写入的核查：只读回读后收敛收据，并把结论写回任务历史。 */
  async reconcile(input: {
    ownerUserId: number;
    threadId: string;
    toolCallId: string;
    workingDirectory?: string;
  }): Promise<{ toolCall: AgentToolCallRecord; receipt: AgentActionReceipt }> {
    const toolCall = this.db.getAgentToolCall(input.ownerUserId, input.toolCallId);
    if (!toolCall) throw new Error(`智能体工具调用不存在：${input.toolCallId}`);
    if (toolCall.threadId !== input.threadId) throw new Error("该动作不属于当前任务。");
    if (toolCall.status !== "uncertain") throw new Error("该动作不在待核查状态。");
    const outcome = await this.executor.reconcile({
      ownerUserId: input.ownerUserId,
      threadId: input.threadId,
      runId: toolCall.runId,
      toolCallId: toolCall.id,
      context: this.context(input.ownerUserId, input.threadId, toolCall.runId, input.workingDirectory),
    });
    const evidence = outcome.receipt.detail ?? outcome.receipt.result;
    const conclusion = outcome.receipt.status === "succeeded"
      ? `核查确认已落地：${evidence}` : `核查确认未落地：${evidence}`;
    this.db.addAgentThreadMessage(input.ownerUserId, input.threadId, "system", `不确定写入核查：${conclusion}`);
    const run = this.db.getAgentRun(input.ownerUserId, toolCall.runId);
    if (run?.status === "uncertain") {
      this.recordResult(input.ownerUserId, toolCall, conclusion);
      this.db.updateAgentRun(input.ownerUserId, run.id, { status: "needs_attention", error: conclusion });
    }
    return { toolCall: this.db.getAgentToolCall(input.ownerUserId, toolCall.id)!, receipt: outcome.receipt };
  }

  async cancel(input: { ownerUserId: number; threadId: string }): Promise<AgentRun | undefined> {
    const run = this.db.findActiveAgentRun(input.ownerUserId, input.threadId);
    if (!run) return undefined;
    for (const toolCall of this.db.listAgentToolCalls(input.ownerUserId, run.id)) {
      if (toolCall.status === "awaiting_approval") {
        this.db.updateAgentToolCall(input.ownerUserId, toolCall.id, { status: "denied", error: "运行已取消。" });
      }
    }
    const cancelled = this.db.updateAgentRun(input.ownerUserId, run.id, {
      status: "cancelled",
      error: "运营取消了本次运行。",
      completedAt: new Date().toISOString(),
    });
    saveTranscript(this.db, input.ownerUserId, cancelled.id, []);
    return cancelled;
  }

  /** 应用重启后的恢复：执行中的工具调用转 uncertain，运行退回可解释状态。 */
  recoverInterrupted(): { runs: number; toolCalls: number } {
    const toolCalls = this.db.markInterruptedAgentToolCallsUncertain("应用重启打断了执行，需回读核查。");
    const runs = this.db.recoverInterruptedAgentRuns("应用重启打断了本次运行，请继续发送消息或重新提出任务。");
    return { runs, toolCalls };
  }

  snapshot(input: {
    ownerUserId: number;
    threadId: string;
    workingDirectory?: string;
    enabledSkills?: string[];
  }): AgentRuntimeSnapshot {
    const active = this.db.findActiveAgentRun(input.ownerUserId, input.threadId);
    const recentRuns = this.db.listAgentRuns(input.ownerUserId, input.threadId, RECENT_RUN_LIMIT);
    const run = active ?? recentRuns[0];
    const toolCalls = this.db.listAgentToolCallsByThread(input.ownerUserId, input.threadId, 20);
    const approval = run?.status === "waiting_approval"
      ? this.buildApproval(run, toolCalls, input.workingDirectory)
      : undefined;
    return {
      ...(run ? { run } : {}),
      ...(approval ? { approval } : {}),
      toolCalls,
      receipts: this.db.listAgentActionReceipts(input.ownerUserId, input.threadId, 20),
      // 面板要能重新启用被停用的 Skill，因此这里给全量清单 + 当前启用范围。
      skills: this.registry.summaries(),
      ...(this.executor.queueStates().length ? { writeQueues: this.executor.queueStates() } : {}),
      ...(input.enabledSkills !== undefined ? { enabledSkills: [...input.enabledSkills] } : {}),
      ...(recentRuns.length ? { runs: recentRuns } : {}),
    };
  }

  private buildApproval(
    run: AgentRun,
    toolCalls: readonly AgentToolCallRecord[],
    workingDirectory?: string,
  ): AgentApprovalRequest | undefined {
    const pending = [...toolCalls].reverse()
      .find((toolCall) => toolCall.status === "awaiting_approval" && toolCall.runId === run.id);
    if (!pending) return undefined;
    const route = this.registry.findAction(pending.toolName);
    return {
      toolCallId: pending.id,
      runId: run.id,
      skillId: pending.skillId,
      skillLabel: route?.skill.label ?? pending.skillId,
      toolName: pending.toolName,
      actionLabel: route?.action.label ?? pending.toolName,
      kind: pending.kind,
      risk: pending.risk,
      accountKey: pending.accountKey ?? pending.skillId,
      ...(workingDirectory ? { directory: workingDirectory } : {}),
      targetKey: pending.targetKey ?? "",
      summary: pending.summary,
      ...(pending.diff ? { diff: pending.diff } : {}),
      scopes: ["once", "thread"],
    };
  }

  /**
   * thread 授权的作用域：文件系统目标以授权目录为范围（覆盖同目录同类动作）；
   * 非文件系统目标（例如外部 MCP 工具）没有目录概念，只覆盖这一个目标。
   */
  private async grantTarget(
    scope: AgentApprovalScope,
    targetKey: string,
    workingDirectory?: string,
  ): Promise<string> {
    if (scope !== "thread" || !workingDirectory) return targetKey;
    const root = await resolveScopedPath(workingDirectory, ".").catch(() => undefined);
    if (!root) return targetKey;
    return isPathInside(root.root, targetKey) ? root.root : targetKey;
  }

  private loadPending(ownerUserId: number, threadId: string, toolCallId: string) {
    const toolCall = this.db.getAgentToolCall(ownerUserId, toolCallId);
    if (!toolCall) throw new Error(`智能体工具调用不存在：${toolCallId}`);
    // 先判断动作本身，重复批准得到的是"已经处理过"而不是含糊的运行状态错误。
    if (toolCall.status !== "awaiting_approval") throw new Error("该动作已经处理过，无需重复批准。");
    const run = this.db.findActiveAgentRun(ownerUserId, threadId);
    if (!run) throw new Error("当前任务没有进行中的运行。");
    if (run.status !== "waiting_approval") throw new Error("当前运行不在待审批状态。");
    if (toolCall.runId !== run.id) throw new Error("该动作不属于当前运行。");
    return { run, toolCall };
  }

  private recordResult(owner: number, call: AgentToolCallRecord, content: string) {
    const transcript = loadTranscript(this.db, owner, call.runId);
    const toolCallId = modelToolCallId(call.idempotencyKey, call.runId);
    const last = transcript.at(-1);
    if (last?.role === "tool" && last.toolCallId === toolCallId) last.content = content;
    else if (last?.role === "assistant" && last.toolCalls?.some(item => item.id === toolCallId)) {
      transcript.push({ role: "tool", toolCallId, content });
    } else return;
    saveTranscript(this.db, owner, call.runId, transcript);
  }

  private async advance(input: AgentRunAdvanceInput, run: AgentRun): Promise<AgentRun> {
    const outcome = await advanceAgentRun({
      db: this.db,
      registry: this.scopeOf(input),
      executor: this.executor,
      ownerUserId: input.ownerUserId,
      threadId: input.threadId,
      runId: run.id,
      history: input.history,
      context: this.context(input.ownerUserId, input.threadId, run.id, input.workingDirectory),
      provider: async () => {
        try {
          return await input.provider();
        } catch (error) {
          this.db.updateAgentRun(input.ownerUserId, run.id, {
            status: "needs_attention",
            error: describeAgentFailure(error).message,
          });
          throw error;
        }
      },
    });
    return outcome.run;
  }
}
