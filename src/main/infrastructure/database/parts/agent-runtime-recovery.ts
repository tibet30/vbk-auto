// 重启时根据工具派发状态和同一次调用的持久化收据恢复审批或补齐模型结果。
import type Database from "better-sqlite3";
import type { AgentRun, AgentRunStatus, AgentToolCallRecord } from "../../../../shared/contracts-agent-runtime.js";
import type { AgentTranscriptEntry } from "./agent-runtime.js";
import { getAgentActionReceipt } from "./agent-runtime-approval.js";
import { now } from "./types.js";

interface Recovery {
  status: AgentRunStatus;
  error: string | null;
  transcript?: AgentTranscriptEntry[];
}

function modelCallId(last: AgentTranscriptEntry | undefined): string | undefined {
  if (last?.role === "tool" && typeof last.toolCallId === "string") return last.toolCallId;
  if (last?.role !== "assistant" || !Array.isArray(last.toolCalls) || last.toolCalls.length !== 1) return;
  const [call] = last.toolCalls;
  return typeof call?.id === "string" ? call.id : undefined;
}

export function recoverRunStep(
  db: Database.Database,
  run: AgentRun,
  calls: AgentToolCallRecord[],
  transcript: AgentTranscriptEntry[],
  detail: string,
): Recovery | undefined {
  if (calls.some(call => call.status === "uncertain")) {
    return run.status === "uncertain" ? undefined : { status: "uncertain", error: detail };
  }
  const last = transcript.at(-1);
  const toolCallId = modelCallId(last);
  const call = toolCallId && calls.find(item => item.threadId === run.threadId
    && item.idempotencyKey === `${run.id}:${toolCallId}`);
  if (call && last?.role === "assistant" && call.status === "awaiting_approval" && run.status !== "uncertain") {
    // 排队中断时授权已经落库，动作尚未派发。重新征求确认前只撤销这次调用的授权。
    db.prepare(`UPDATE agent_permission_grants SET revoked_at=?,revoked_reason=?
      WHERE owner_user_id=? AND thread_id=? AND run_id=? AND tool_call_id=? AND revoked_at IS NULL`)
      .run(now(), "应用重启，未派发的动作需重新确认。", run.ownerUserId, run.threadId, run.id, call.id);
    return run.status === "waiting_approval" ? undefined : { status: "waiting_approval", error: null };
  }
  if (call && call.receiptId && (last?.role === "assistant" || run.status === "uncertain")) {
    const receipt = getAgentActionReceipt(db, run.ownerUserId, call.receiptId);
    if (receipt && receipt.runId === run.id && receipt.threadId === run.threadId && receipt.toolCallId === call.id
      && receipt.idempotencyKey === call.idempotencyKey && receipt.status === call.status && receipt.status !== "uncertain") {
      const content = `动作${receipt.status === "succeeded" ? "成功" : "失败"}：${receipt.detail ?? receipt.result}`;
      const history = last?.role === "tool" ? transcript.slice(0, -1) : transcript;
      return { status: "needs_attention", error: detail, transcript: [...history, { role: "tool", toolCallId, content }] };
    }
  }
  if (run.status === "queued" || run.status === "running") return { status: "needs_attention", error: detail };
}
