// 回读 Agent 运行快照并恢复阶段信息。
import type Database from "better-sqlite3";
import type { AgentSnapshot } from "../../../../shared/contracts.js";
import { hydrateAgentStages } from "../../../../shared/agent-stage-lifecycle.js";

export function getAgentSnapshot(db: Database.Database, localProductId: string): AgentSnapshot | undefined {
  const row = db.prepare("SELECT snapshot_json FROM agent_snapshots WHERE local_product_id = ?").get(localProductId) as { snapshot_json: string } | undefined;
  if (!row) return undefined;
  const snapshot = JSON.parse(row.snapshot_json) as AgentSnapshot;
  hydrateAgentStages(snapshot);
  return snapshot;
}
