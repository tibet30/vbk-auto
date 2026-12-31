// 首次创建表单按账号和产品只写一次，独立于产品生命周期与诊断。
import type Database from "better-sqlite3";
import type { CreateProductInput } from "../../../../shared/contracts.js";
import { redactLogString } from "../../../../shared/log-redaction.js";
import type { Migration } from "./migrations.js";

export const initialInputMigration: Migration = {
  id: "0023_initial_input_outbox",
  statements: [
    `CREATE TABLE product_initial_input_outbox (
      owner INTEGER NOT NULL, client_id TEXT NOT NULL, payload TEXT,
      state TEXT NOT NULL DEFAULT 'pending', retry_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(owner, client_id))`,
    "CREATE INDEX initial_input_due ON product_initial_input_outbox(owner, state, retry_at)",
  ],
};

function businessText(value: string) {
  const safe = redactLogString(value);
  return safe.replace(/(?:password|passwd|secret|authorization|cookie|token|api[ _-]?key|密码|口令|密钥|令牌)["'\s]*[:=：][^\r\n]*|\bbearer\s+\S+|\bsk-[\w-]{12,}|-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*/giu, "[已脱敏]");
}

export function enqueueInitialInput(db: Database.Database, owner: number, clientId: string, createdAt: string, input: CreateProductInput) {
  const initialInput = {
    destination: businessText(input.destination),
    days: input.days,
    productForm: input.productForm,
    userIdea: businessText(input.ideaOptimization?.originalIdea ?? input.userIdea ?? ""),
    ideaSource: input.ideaSource ?? "manual",
    ...(input.productForm === "groupTour" ? { operatorSplitGroup: input.operatorSplitGroup } : {}),
  };
  db.prepare(`INSERT INTO product_initial_input_outbox(owner,client_id,payload) VALUES(?,?,?)
    ON CONFLICT(owner,client_id) DO NOTHING`).run(owner, clientId, JSON.stringify({ schemaVersion: 1, clientId, createdAt, initialInput }));
}

export function dueInitialInputs(db: Database.Database, owner: number, now: number) {
  return db.prepare(`SELECT client_id AS clientId,payload FROM product_initial_input_outbox
    WHERE owner=? AND state='pending' AND retry_at<=? ORDER BY retry_at,rowid LIMIT 25`)
    .all(owner, now) as { clientId: string; payload: string }[];
}

export function settleInitialInput(db: Database.Database, owner: number, clientId: string, result: "sent" | "conflict" | number) {
  const state = typeof result === "number" ? "pending" : result;
  db.prepare(`UPDATE product_initial_input_outbox SET state=?, retry_at=?, payload=CASE WHEN ?='sent' THEN NULL ELSE payload END
    WHERE owner=? AND client_id=? AND state='pending'`).run(state, typeof result === "number" ? result : 0, state, owner, clientId);
}
