// 管理产品工作流任务的持久化和终态保护。
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type {
  ProductWorkflowTask,
  ProductWorkflowTaskStage,
  ProductWorkflowTaskStatus,
} from "../../../../shared/contracts.js";
import { now } from "./types.js";

type WorkflowTaskRow = {
  retry_mode?: 'from_error' | 'from_start' | null;
  id: string;
  local_product_id: string;
  product_name: string;
  status: ProductWorkflowTaskStatus;
  stage: ProductWorkflowTaskStage;
  progress: number;
  message: string;
  error: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
};

function fromRow(row: WorkflowTaskRow): ProductWorkflowTask {
  return {
    ...(row.retry_mode ? { retryMode: row.retry_mode } : {}),
    id: row.id,
    localProductId: row.local_product_id,
    productName: row.product_name,
    status: row.status,
    stage: row.stage,
    progress: row.progress,
    message: row.message,
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  };
}

export function createWorkflowTask(
  db: Database.Database,
  localProductId: string,
  productName: string,
): ProductWorkflowTask {
  const timestamp = now();
  const task: ProductWorkflowTask = {
    id: randomUUID(),
    localProductId,
    productName,
    status: "queued",
    stage: "queued",
    progress: 0,
    message: "任务已创建，等待开始",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  db.prepare(`
    INSERT INTO workflow_tasks(
      id,local_product_id,product_name,status,stage,progress,message,error,
      created_at,updated_at,started_at,completed_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    task.id, task.localProductId, task.productName, task.status, task.stage,
    task.progress, task.message, null, task.createdAt, task.updatedAt, null, null,
  );
  return task;
}

export function getWorkflowTask(db: Database.Database, id: string): ProductWorkflowTask | undefined {
  const row = db.prepare("SELECT * FROM workflow_tasks WHERE id=?").get(id) as WorkflowTaskRow | undefined;
  return row ? fromRow(row) : undefined;
}

export function latestWorkflowTaskForProduct(
  db: Database.Database,
  localProductId: string,
): ProductWorkflowTask | undefined {
  const row = db.prepare(`
    SELECT * FROM workflow_tasks WHERE local_product_id=?
    ORDER BY created_at DESC, id DESC LIMIT 1
  `).get(localProductId) as WorkflowTaskRow | undefined;
  return row ? fromRow(row) : undefined;
}

export function listWorkflowTasks(db: Database.Database): ProductWorkflowTask[] {
  return (db.prepare("SELECT * FROM workflow_tasks ORDER BY created_at DESC, id DESC").all() as WorkflowTaskRow[])
    .map(fromRow);
}

export function updateWorkflowTask(
  db: Database.Database,
  id: string,
  patch: Partial<Pick<ProductWorkflowTask,
    "status" | "stage" | "progress" | "message" | "error" | "startedAt" | "completedAt" | "retryMode">>,
  verifiedProjection = false,
): ProductWorkflowTask {
  const current = getWorkflowTask(db, id);
  if (!current) throw new Error(`后台任务不存在：${id}`);
  // 永久废弃不可逆；成功也不能被迟到回调回退，但仍允许用户显式把已完成的
  // 历史任务永久废弃。
  if (
    (current.status === "abandoned" && patch.status !== "abandoned")
    || (!verifiedProjection && current.status === "succeeded" && patch.status !== "succeeded" && patch.status !== "abandoned")
  ) return current;
  const next: ProductWorkflowTask = {
    ...current,
    ...patch,
    progress: Math.max(0, Math.min(100, Math.round(patch.progress ?? current.progress))),
    updatedAt: now(),
  };
  db.prepare(`
    UPDATE workflow_tasks SET
      status=?, stage=?, progress=?, message=?, error=?, updated_at=?, started_at=?, completed_at=?, retry_mode=?
    WHERE id=?
  `).run(
    next.status, next.stage, next.progress, next.message, next.error ?? null,
    next.updatedAt, next.startedAt ?? null, next.completedAt ?? null, next.retryMode ?? null, id,
  );
  return next;
}

/** 永久封存任务。幂等调用保持首个废弃终态，不删除关联产品或执行记录。 */
export function abandonWorkflowTask(
  db: Database.Database,
  id: string,
): ProductWorkflowTask {
  const current = getWorkflowTask(db, id);
  if (!current) throw new Error(`后台任务不存在：${id}`);
  if (current.status === "abandoned") return current;
  return updateWorkflowTask(db, id, {
    status: "abandoned",
    message: "任务已永久废弃",
    error: undefined,
    completedAt: now(),
  });
}
