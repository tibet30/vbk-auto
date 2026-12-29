// 事务性保存 Agent 快照并同步产品执行状态。
import type Database from "better-sqlite3";
import type { AgentSnapshot } from "../../../../shared/contracts.js";
import { sanitizeAgentSnapshot } from "../../../../shared/agent-snapshot-sanitize.js";
import { hydrateAgentStages } from "../../../../shared/agent-stage-lifecycle.js";
import { synchronizeProductExecution } from './product-execution-sync.js';

export { getAgentSnapshot } from "./agent-snapshot-reader.js";

export function saveAgentSnapshot(db: Database.Database, snapshot: AgentSnapshot): void {
  db.transaction(() => {
    hydrateAgentStages(snapshot);
    const safe = sanitizeAgentSnapshot(snapshot);
    db.prepare(`INSERT INTO agent_snapshots(local_product_id, snapshot_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(local_product_id) DO UPDATE SET snapshot_json = excluded.snapshot_json, updated_at = excluded.updated_at`)
      .run(safe.localProductId, JSON.stringify(safe), new Date().toISOString());
    synchronizeProductExecution(db, safe.localProductId);
  })();
}
