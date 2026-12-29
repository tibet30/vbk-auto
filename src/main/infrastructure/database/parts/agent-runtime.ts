// 持久化通用智能体的运行、工具调用与中断恢复记录。
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type {
  AgentActionKind,
  AgentActionRisk,
  AgentRun,
  AgentRunStatus,
  AgentToolCallRecord,
  AgentToolCallStatus,
} from "../../../../shared/contracts-agent-runtime.js";
import { saveAgentActionReceipt } from "./agent-runtime-approval.js";
import { recoverRunStep } from "./agent-runtime-recovery.js";
import { now } from "./types.js";

/** transcript 只保存工具往返，属于主进程内部结构，不外泄到 renderer。 */
export type AgentTranscriptEntry = Record<string, unknown>;

type RunRow = {
  id: string;
  thread_id: string;
  owner_user_id: number;
  status: AgentRunStatus;
  intent: string;
  step: number;
  max_steps: number;
  transcript_json: string;
  error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

type ToolCallRow = {
  id: string;
  run_id: string;
  thread_id: string;
  owner_user_id: number;
  skill_id: string;
  tool_name: string;
  arguments_json: string;
  status: AgentToolCallStatus;
  kind: AgentActionKind;
  risk: AgentActionRisk;
  idempotency_key: string;
  account_key: string | null;
  target_key: string | null;
  summary: string;
  diff: string | null;
  error: string | null;
  receipt_id: string | null;
  created_at: string;
  updated_at: string;
};

export const ACTIVE_RUN_STATUSES: AgentRunStatus[] = [
  "queued",
  "running",
  "waiting_approval",
  "needs_attention",
  "uncertain",
];

function fromRunRow(row: RunRow): AgentRun {
  return {
    id: row.id,
    threadId: row.thread_id,
    ownerUserId: row.owner_user_id,
    status: row.status,
    intent: row.intent,
    step: row.step,
    maxSteps: row.max_steps,
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  };
}

function fromToolCallRow(row: ToolCallRow): AgentToolCallRecord {
  return {
    id: row.id,
    runId: row.run_id,
    threadId: row.thread_id,
    skillId: row.skill_id,
    toolName: row.tool_name,
    arguments: safeParse(row.arguments_json),
    status: row.status,
    kind: row.kind,
    risk: row.risk,
    idempotencyKey: row.idempotency_key,
    ...(row.account_key ? { accountKey: row.account_key } : {}),
    ...(row.target_key ? { targetKey: row.target_key } : {}),
    summary: row.summary,
    ...(row.diff ? { diff: row.diff } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.receipt_id ? { receiptId: row.receipt_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function safeParse(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function createAgentRun(
  db: Database.Database,
  ownerUserId: number,
  input: { threadId: string; intent: string; maxSteps?: number },
): AgentRun {
  const timestamp = now();
  const id = randomUUID();
  db.prepare(`INSERT INTO agent_runs(
    id,thread_id,owner_user_id,status,intent,step,max_steps,transcript_json,created_at,updated_at
  ) VALUES(?,?,?,?,?,0,?,'[]',?,?)`).run(
    id, input.threadId, ownerUserId, "queued", input.intent,
    Math.max(1, input.maxSteps ?? 12), timestamp, timestamp,
  );
  return getAgentRun(db, ownerUserId, id)!;
}

export function getAgentRun(db: Database.Database, ownerUserId: number, id: string): AgentRun | undefined {
  const row = db.prepare("SELECT * FROM agent_runs WHERE owner_user_id=? AND id=?")
    .get(ownerUserId, id) as RunRow | undefined;
  return row ? fromRunRow(row) : undefined;
}

export function listAgentRuns(db: Database.Database, ownerUserId: number, threadId: string, limit = 20): AgentRun[] {
  return (db.prepare("SELECT * FROM agent_runs WHERE owner_user_id=? AND thread_id=? ORDER BY rowid DESC LIMIT ?")
    .all(ownerUserId, threadId, Math.max(1, limit)) as RunRow[]).map(fromRunRow);
}

/** 当前未终结的运行：面板只允许有一个"正在进行"的事实来源。 */
export function findActiveAgentRun(db: Database.Database, ownerUserId: number, threadId: string): AgentRun | undefined {
  const placeholders = ACTIVE_RUN_STATUSES.map(() => "?").join(",");
  const row = db.prepare(
    `SELECT * FROM agent_runs WHERE owner_user_id=? AND thread_id=? AND status IN (${placeholders})
     ORDER BY rowid DESC LIMIT 1`,
  ).get(ownerUserId, threadId, ...ACTIVE_RUN_STATUSES) as RunRow | undefined;
  return row ? fromRunRow(row) : undefined;
}

export function updateAgentRun(
  db: Database.Database,
  ownerUserId: number,
  id: string,
  patch: { status?: AgentRunStatus; step?: number; maxSteps?: number; error?: string | null; completedAt?: string | null },
): AgentRun {
  const current = getAgentRun(db, ownerUserId, id);
  if (!current) throw new Error(`智能体运行不存在：${id}`);
  db.prepare(`UPDATE agent_runs SET status=?,step=?,max_steps=?,error=?,completed_at=?,updated_at=?
    WHERE owner_user_id=? AND id=?`).run(
    patch.status ?? current.status,
    patch.step ?? current.step,
    patch.maxSteps ?? current.maxSteps,
    patch.error === null ? null : patch.error ?? current.error ?? null,
    patch.completedAt === null ? null : patch.completedAt ?? current.completedAt ?? null,
    now(), ownerUserId, id,
  );
  return getAgentRun(db, ownerUserId, id)!;
}

export function getAgentRunTranscript(
  db: Database.Database,
  ownerUserId: number,
  runId: string,
): AgentTranscriptEntry[] {
  const row = db.prepare("SELECT transcript_json FROM agent_runs WHERE owner_user_id=? AND id=?")
    .get(ownerUserId, runId) as { transcript_json: string } | undefined;
  return row ? parseTranscript(row.transcript_json) : [];
}

function parseTranscript(json: string): AgentTranscriptEntry[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as AgentTranscriptEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveAgentRunTranscript(
  db: Database.Database,
  ownerUserId: number,
  runId: string,
  transcript: readonly AgentTranscriptEntry[],
): void {
  db.prepare("UPDATE agent_runs SET transcript_json=?,updated_at=? WHERE owner_user_id=? AND id=?")
    .run(JSON.stringify(transcript), now(), ownerUserId, runId);
}

export function insertAgentToolCall(
  db: Database.Database,
  ownerUserId: number,
  input: {
    runId: string;
    threadId: string;
    skillId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    status: AgentToolCallStatus;
    kind: AgentActionKind;
    risk: AgentActionRisk;
    idempotencyKey: string;
    accountKey?: string;
    targetKey?: string;
    summary: string;
    diff?: string;
  },
): AgentToolCallRecord {
  const timestamp = now();
  const id = randomUUID();
  db.prepare(`INSERT INTO agent_tool_calls(
    id,run_id,thread_id,owner_user_id,skill_id,tool_name,arguments_json,status,kind,risk,
    idempotency_key,account_key,target_key,summary,diff,created_at,updated_at
  ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, input.runId, input.threadId, ownerUserId, input.skillId, input.toolName,
    JSON.stringify(input.arguments ?? {}), input.status, input.kind, input.risk,
    input.idempotencyKey, input.accountKey ?? null, input.targetKey ?? null,
    input.summary, input.diff ?? null, timestamp, timestamp,
  );
  return getAgentToolCall(db, ownerUserId, id)!;
}

export function getAgentToolCall(
  db: Database.Database,
  ownerUserId: number,
  id: string,
): AgentToolCallRecord | undefined {
  const row = db.prepare("SELECT * FROM agent_tool_calls WHERE owner_user_id=? AND id=?")
    .get(ownerUserId, id) as ToolCallRow | undefined;
  return row ? fromToolCallRow(row) : undefined;
}

export function findAgentToolCallByIdempotencyKey(
  db: Database.Database,
  idempotencyKey: string,
): AgentToolCallRecord | undefined {
  const row = db.prepare("SELECT * FROM agent_tool_calls WHERE idempotency_key=?")
    .get(idempotencyKey) as ToolCallRow | undefined;
  return row ? fromToolCallRow(row) : undefined;
}

export function updateAgentToolCall(
  db: Database.Database,
  ownerUserId: number,
  id: string,
  patch: {
    status?: AgentToolCallStatus;
    error?: string | null;
    receiptId?: string | null;
    targetKey?: string | null;
    summary?: string;
    diff?: string | null;
  },
): AgentToolCallRecord {
  const current = getAgentToolCall(db, ownerUserId, id);
  if (!current) throw new Error(`智能体工具调用不存在：${id}`);
  db.prepare(`UPDATE agent_tool_calls SET status=?,error=?,receipt_id=?,target_key=?,summary=?,diff=?,updated_at=?
    WHERE owner_user_id=? AND id=?`).run(
    patch.status ?? current.status,
    patch.error === null ? null : patch.error ?? current.error ?? null,
    patch.receiptId === null ? null : patch.receiptId ?? current.receiptId ?? null,
    patch.targetKey === null ? null : patch.targetKey ?? current.targetKey ?? null,
    patch.summary ?? current.summary,
    patch.diff === null ? null : patch.diff ?? current.diff ?? null,
    now(), ownerUserId, id,
  );
  return getAgentToolCall(db, ownerUserId, id)!;
}

export function listAgentToolCalls(db: Database.Database, ownerUserId: number, runId: string): AgentToolCallRecord[] {
  return (db.prepare("SELECT * FROM agent_tool_calls WHERE owner_user_id=? AND run_id=? ORDER BY rowid")
    .all(ownerUserId, runId) as ToolCallRow[]).map(fromToolCallRow);
}

export function listAgentToolCallsByThread(
  db: Database.Database,
  ownerUserId: number,
  threadId: string,
  limit = 20,
): AgentToolCallRecord[] {
  return (db.prepare(
    "SELECT * FROM agent_tool_calls WHERE owner_user_id=? AND thread_id=? ORDER BY rowid DESC LIMIT ?",
  ).all(ownerUserId, threadId, Math.max(1, limit)) as ToolCallRow[]).map(fromToolCallRow).reverse();
}

/** 执行中断先按原收据恢复，未取得确定结果的动作必须等待核查。 */
export function markInterruptedAgentToolCallsUncertain(db: Database.Database, detail: string): number {
  return db.transaction(() => {
    const rows = db.prepare(`SELECT t.* FROM agent_tool_calls t WHERE t.status='executing'
      OR (t.status='uncertain' AND EXISTS (
        SELECT 1 FROM agent_action_receipts r
        WHERE r.id=t.receipt_id AND r.tool_call_id=t.id AND r.idempotency_key=t.idempotency_key
          AND r.owner_user_id=t.owner_user_id AND r.thread_id=t.thread_id AND r.run_id=t.run_id
          AND r.status IN ('succeeded','failed')
      ))`).all() as ToolCallRow[];
    for (const row of rows) {
      const call = fromToolCallRow(row);
      const { receipt } = saveAgentActionReceipt(db, row.owner_user_id, {
        threadId: call.threadId, runId: call.runId, toolCallId: call.id, action: call.toolName,
        accountKey: call.accountKey ?? "", targetKey: call.targetKey ?? "",
        idempotencyKey: call.idempotencyKey, status: "uncertain", result: detail,
      });
      updateAgentToolCall(db, row.owner_user_id, call.id, {
        status: receipt.status, receiptId: receipt.id, error: receipt.status === "succeeded" ? null : receipt.detail ?? receipt.result,
      });
    }
    return rows.length;
  })();
}

export function recoverInterruptedAgentRuns(db: Database.Database, detail: string): number {
  return db.transaction(() => {
    const placeholders = ACTIVE_RUN_STATUSES.map(() => "?").join(",");
    const rows = db.prepare(`SELECT * FROM agent_runs WHERE status IN (${placeholders})`)
      .all(...ACTIVE_RUN_STATUSES) as RunRow[];
    let changed = 0;
    for (const row of rows) {
      const run = fromRunRow(row);
      const calls = listAgentToolCalls(db, run.ownerUserId, run.id);
      const recovery = recoverRunStep(db, run, calls, parseTranscript(row.transcript_json), detail);
      if (!recovery) continue;
      if (recovery.transcript) saveAgentRunTranscript(db, run.ownerUserId, run.id, recovery.transcript);
      updateAgentRun(db, run.ownerUserId, run.id, recovery);
      changed++;
    }
    return changed;
  })();
}
