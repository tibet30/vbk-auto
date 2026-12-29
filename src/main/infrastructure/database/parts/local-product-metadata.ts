// 读取本地产品的归属、版本和规划元数据。
import type Database from "better-sqlite3";
import type { ProductDetail } from "../../../../shared/contracts.js";

export interface LocalProductState {
  ownerUserId: number;
  revision: number;
  planning?: ProductDetail["planning"];
  aiUsage?: ProductDetail["aiUsage"];
  vbkAccount?: string;
}

export function readLocalProductState(db: Database.Database, id: string): LocalProductState | undefined {
  const row = db.prepare("SELECT owner_user_id,revision,payload_json FROM local_product_state WHERE local_product_id=?")
    .get(id) as { owner_user_id: number; revision: number; payload_json: string } | undefined;
  return row ? { ...JSON.parse(row.payload_json), ownerUserId: row.owner_user_id, revision: row.revision } : undefined;
}
