// 读取个人记忆同步范围，持久化账号独立的映射、版本和未确认写入摘要。
import { createHash } from "node:crypto";
import { z } from "zod";
import type { UserMemory } from "../../shared/contracts.js";
import type { PrivateFields, PrivateRecord } from "../../shared/contracts-cloud-memory.js";
import type { VbkDatabase } from "../infrastructure/database/database.js";
import { CloudMemoryError } from "./cloud-error.js";
import { sensitiveCloudText as sensitiveMemoryText } from "./cloud-schema.js";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/).nullable();
const indexSchema = z.array(z.object({
  id: z.uuid(),
  localId: z.string().min(1),
  version: z.int().nonnegative(),
  digest: digestSchema,
  sending: z.object({ baseVersion: z.int().nonnegative(), digest: digestSchema }).strict().optional(),
}).strict());
export type Binding = z.infer<typeof indexSchema>[number];

export function digest(fields: PrivateFields | null): string | null {
  if (!fields) return null;
  const serialized = JSON.stringify([fields.topic, fields.content, fields.conditions, fields.enabled]);
  return createHash("sha256").update(serialized).digest("hex");
}

export function syncable(fields: PrivateFields): boolean {
  const safe = (value: string, max: number, min = 1) => value.length >= min && value.length <= max
    && value.trim() === value && !sensitiveMemoryText(value);
  return safe(fields.topic, 64) && safe(fields.content, 1000, 2)
    && fields.conditions.length <= 10 && fields.conditions.every(condition => safe(condition, 120));
}

export function localFields(row: UserMemory | undefined): PrivateFields | null | undefined {
  if (!row) return null;
  if (row.kind !== "explicit" || row.scopeType !== "global" || row.scopeKey !== "global"
    || !["active", "inactive"].includes(row.status) || row.redacted
    || (row.preferenceKey && sensitiveMemoryText(row.preferenceKey))) return undefined;
  const fields = { topic: row.topic, content: row.content, conditions: row.conditions, enabled: row.status === "active" };
  return syncable(fields) ? fields : undefined;
}

export function privateIndex(db: VbkDatabase, owner: number) {
  const key = `privateMemorySync:v1:${owner}`;
  const stored = db.getSetting(key)?.value;
  const links = new Map<string, Binding>();
  const localIds = new Set<string>();
  const invalid = () => new CloudMemoryError("本机记忆同步索引异常，已暂停同步以保护现有记录。");
  if (stored !== undefined) {
    let data: unknown;
    try { data = JSON.parse(stored); }
    catch (error) {
      if (error instanceof SyntaxError) throw invalid();
      throw error;
    }
    const parsed = indexSchema.safeParse(data);
    if (!parsed.success) throw invalid();
    for (const link of parsed.data) {
      if (links.has(link.id) || localIds.has(link.localId)) throw invalid();
      links.set(link.id, link);
      localIds.add(link.localId);
    }
  }
  return {
    links, localIds,
    save() {
      const value = JSON.stringify([...links.values()]);
      if (value !== (stored ?? "[]")) db.setSetting(key, value);
    },
  };
}

export function scanLocal(db: VbkDatabase, owner: number) {
  const rows = new Map<string, UserMemory>();
  const byContent = new Map<string, UserMemory>();
  const key = (row: Pick<UserMemory, "topic" | "content">) => JSON.stringify([row.topic, row.content]);
  const limit = 200;
  for (let offset = 0; ; offset += limit) {
    const page = db.listUserMemories(owner, {
      scopeType: "global", scopeKey: "global", kind: "explicit", includeInactive: true, limit, offset,
    });
    for (const row of page) {
      rows.set(row.id, row);
      byContent.set(key(row), row);
    }
    if (page.length < limit) break;
  }
  return {
    rows,
    find(fields: PrivateFields) { return byContent.get(key(fields)); },
    // 不符合范围的记录不是用户主动删除，不能据此向云端发送墓碑。
    read(id: string) { return localFields(rows.get(id) ?? db.getUserMemory(owner, id)); },
  };
}

export function pullRemote(db: VbkDatabase, owner: number, remote: PrivateRecord, localId?: string): string {
  if (remote.deleted) {
    if (!localId) throw new CloudMemoryError("找不到云端删除记录对应的本机记忆。");
    db.deleteUserMemory(owner, localId);
    return localId;
  }
  const fields = {
    topic: remote.topic, content: remote.content, conditions: remote.conditions,
    status: remote.enabled ? "active" as const : "inactive" as const,
  };
  if (localId) return db.updateUserMemory(owner, localId, fields).id;
  const result = db.saveUserMemory({
    ownerUserId: owner, kind: "explicit", scopeType: "global", scopeKey: "global", ...fields,
  });
  if (!result.inserted) throw new CloudMemoryError("本机已存在同名偏好，请先核对重复记忆。");
  return result.memory.id;
}
