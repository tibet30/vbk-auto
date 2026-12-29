// 合并个人全局偏好，按云端版本提交变更并在独立回读后确认同步进度。
import { randomUUID } from "node:crypto";
import type {
  ConflictChoice, MemoryConflict, PrivateChange, PrivateFields, PrivateRecord,
} from "../../shared/contracts-cloud-memory.js";
import type { VbkDatabase } from "../infrastructure/database/database.js";
import { CloudConflictError, CloudMemoryError, CloudValidationError } from "./cloud-error.js";
import { digest, localFields, privateIndex, pullRemote, scanLocal, syncable, type Binding } from "./private-sync-state.js";

interface SyncInput {
  read(): Promise<PrivateRecord[]>;
  write(change: PrivateChange): Promise<void>;
  assertActive(): void;
  resolve?: ConflictChoice;
}

type Conflict = { view: MemoryConflict; localDigest: string | null; remoteDigest: string | null };
type Outgoing = { localId: string; change: PrivateChange };

function conflictView(remote: PrivateRecord, local: PrivateFields | null): Conflict {
  const cloud = remote.deleted ? null : remote;
  const describe = (fields: PrivateFields | null) => {
    if (!fields) return null;
    if (local?.content !== cloud?.content) return fields.content;
    return [fields.content, fields.topic, fields.enabled ? "已启用" : "已停用", ...fields.conditions].join(" · ");
  };
  return {
    view: { id: remote.id, version: remote.version, local: describe(local), remote: describe(cloud) },
    localDigest: digest(local), remoteDigest: digest(cloud),
  };
}

function collectRemote(rows: PrivateRecord[]) {
  const result = new Map<string, PrivateRecord>();
  for (const row of rows) {
    if (result.has(row.id) || !Number.isSafeInteger(row.version) || row.version < 1
      || (!row.deleted && !syncable(row))) {
      throw new CloudMemoryError("云端个人记忆记录不适用，已保留本机记忆。");
    }
    result.set(row.id, row);
  }
  return result;
}

function confirmed(link: Binding, remote: PrivateRecord) {
  link.version = remote.version;
  link.digest = digest(remote.deleted ? null : remote);
  delete link.sending;
}

function planWrite(link: Binding, local: PrivateFields | null, baseVersion: number): Outgoing {
  const { id, localId } = link;
  link.sending = { baseVersion, digest: digest(local) };
  return {
    localId, change: local ? { id, baseVersion, action: "save", ...local } : { id, baseVersion, action: "delete" },
  };
}

function duplicateError() {
  return new CloudMemoryError("已有另一条同主题、同正文的记忆，请先修改重复内容再同步。");
}

function sameContent(remote: Map<string, PrivateRecord>, fields: PrivateFields) {
  for (const row of remote.values()) {
    if (!row.deleted && row.topic === fields.topic && row.content === fields.content) return row;
  }
}

function verifyVersions(after: Map<string, PrivateRecord>, written: PrivateChange[], rejected: PrivateChange[]) {
  const aliases = new Map<string, string>();
  for (const change of rejected) {
    if (change.action !== "save") continue;
    const other = sameContent(after, change);
    if (!other || other.id === change.id) continue;
    if (change.baseVersion || after.has(change.id)) throw duplicateError();
    aliases.set(change.id, other.id);
  }
  for (const change of [...written, ...rejected]) {
    const receipt = after.get(aliases.get(change.id) ?? change.id);
    if (!receipt || receipt.version <= change.baseVersion) {
      throw new CloudMemoryError("云端尚未返回更新后的记忆版本，已保留本机变更，请重试。");
    }
  }
  return aliases;
}

// 两台设备同时新增同一偏好时，只有未获确认的新编号可改绑到另一台抢先保存的记录。
function bindFirstUpload(
  links: Map<string, Binding>, link: Binding, fields: PrivateFields | null,
  remote: Map<string, PrivateRecord>, aliases: Map<string, string>,
) {
  if (link.version || !link.sending || remote.has(link.id)) return;
  const winner = aliases.get(link.id) ?? (fields && sameContent(remote, fields)?.id);
  if (!winner) return;
  if (links.has(winner)) throw duplicateError();
  links.delete(link.id);
  link.id = winner;
  delete link.sending;
  links.set(winner, link);
}

export class PrivateMemorySync {
  private conflicts = new Map<string, Conflict>();
  private busy = false;

  constructor(private readonly db: VbkDatabase, private readonly ownerUserId: number) {
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId <= 0) throw new CloudMemoryError("请先登录应用账号。");
  }

  status(): { pending: number; conflicts: MemoryConflict[] } {
    return this.db.runProductTransaction(() => {
      const { links, localIds } = privateIndex(this.db, this.ownerUserId);
      const local = scanLocal(this.db, this.ownerUserId);
      const conflicts: MemoryConflict[] = [];
      let pending = 0;
      for (const link of links.values()) {
        const fields = local.read(link.localId);
        if (fields === undefined) continue;
        const conflict = this.conflicts.get(link.id);
        const current = digest(fields);
        if (conflict && conflict.localDigest === current) conflicts.push({ ...conflict.view });
        else if (current !== link.digest || (link.sending && (fields || link.version))) pending++;
      }
      for (const row of local.rows.values()) if (!localIds.has(row.id) && localFields(row)) pending++;
      return { pending, conflicts };
    });
  }

  async sync(input: SyncInput): Promise<void> {
    if (this.busy) throw new CloudMemoryError("个人记忆正在同步，请稍后重试。");
    this.busy = true;
    try {
      input.assertActive();
      privateIndex(this.db, this.ownerUserId);
      const before = collectRemote(await input.read());
      const changes = this.merge(input, before, true);
      const written: PrivateChange[] = [];
      const rejected: PrivateChange[] = [];
      let invalid: CloudValidationError | undefined;
      for (const { change, localId } of changes) {
        input.assertActive();
        const current = localFields(this.db.getUserMemory(this.ownerUserId, localId));
        if (current === undefined || digest(current) !== digest(change.action === "delete" ? null : change)) continue;
        try {
          await input.write(change);
          written.push(change);
        } catch (error) {
          if (error instanceof CloudValidationError) invalid ??= error;
          else if (error instanceof CloudConflictError) rejected.push(change);
          else throw error;
        }
      }
      if (!written.length && !rejected.length) {
        if (invalid) throw invalid;
        return;
      }
      input.assertActive();
      const after = collectRemote(await input.read());
      input.assertActive();
      const aliases = verifyVersions(after, written, rejected);
      this.merge(input, after, false, aliases);
      for (const change of written) {
        const receipt = after.get(change.id)!;
        if (digest(receipt.deleted ? null : receipt) !== digest(change.action === "delete" ? null : change)) {
          throw new CloudMemoryError("云端回读与提交的记忆不一致，请核对最新记录。");
        }
      }
      if (invalid) throw invalid;
    } finally { this.busy = false; }
  }

  private merge(input: SyncInput, remote: Map<string, PrivateRecord>, plan: boolean, aliases = new Map<string, string>()) {
    input.assertActive();
    const owner = this.ownerUserId;
    const resolve = plan ? input.resolve : undefined;
    const conflicts = new Map<string, Conflict>();
    const changes: Outgoing[] = [];
    this.db.runProductTransaction(() => {
      const index = privateIndex(this.db, owner);
      const local = scanLocal(this.db, owner);
      if (resolve) {
        const link = index.links.get(resolve.id);
        const row = remote.get(resolve.id);
        const shown = this.conflicts.get(resolve.id);
        const current = link && local.read(link.localId);
        if (!row || !shown || current === undefined || row.version !== resolve.version
          || shown.view.version !== resolve.version || shown.localDigest !== digest(current)
          || shown.remoteDigest !== digest(row.deleted ? null : row)) {
          throw new CloudMemoryError("记忆冲突已变化，请先重新同步并核对。");
        }
        if (row.deleted && resolve.choice !== "remote") {
          throw new CloudMemoryError("云端已删除此记忆，请确认云端删除。需要保留时可另行新增。");
        }
      }

      let pulled = false;
      for (const link of [...index.links.values()]) {
        const fields = local.read(link.localId);
        if (fields === undefined) continue;
        bindFirstUpload(index.links, link, fields, remote, aliases);
        const row = remote.get(link.id);
        if (!row) {
          if (link.version || !link.sending) throw new CloudMemoryError("云端缺少已同步的记录，已暂停合并，请重试。");
          if (plan && fields) changes.push(planWrite(link, fields, 0));
          continue;
        }
        const current = digest(fields);
        const incoming = digest(row.deleted ? null : row);
        if (row.version < link.version || (row.version === link.version && incoming !== link.digest)
          || (link.version > 0 && link.digest === null && !row.deleted)) {
          throw new CloudMemoryError("云端记忆版本异常，已保留本机状态，请重新同步。");
        }
        // 上次写入后断网或本机又有修改，只确认实际发出的内容。
        if (link.sending && row.version > link.sending.baseVersion && link.sending.digest === incoming) {
          confirmed(link, row);
        }
        if (incoming === current) {
          confirmed(link, row);
          continue;
        }
        const choice = resolve?.id === link.id ? resolve.choice : undefined;
        const retry = link.sending?.baseVersion === row.version && link.sending.digest === current;
        if (choice === "remote" || (link.version && current === link.digest && incoming !== link.digest && !link.sending)) {
          link.localId = pullRemote(this.db, owner, row, fields ? link.localId : undefined);
          index.localIds.add(link.localId);
          pulled = true;
          confirmed(link, row);
        } else if (!row.deleted && (choice === "local" || incoming === link.digest || retry)) {
          if (plan) changes.push(planWrite(link, fields, row.version));
        } else {
          conflicts.set(link.id, conflictView(row, fields));
        }
      }

      const unseen = [...remote.values()].filter(row => !row.deleted && !index.links.has(row.id));
      const updated = pulled && unseen.length ? scanLocal(this.db, owner) : local;
      for (const row of unseen) {
        if (row.deleted) continue;
        const existing = updated.find(row);
        const fields = localFields(existing);
        if (existing && (index.localIds.has(existing.id) || !fields)) continue;
        const localId = existing?.id ?? pullRemote(this.db, owner, row);
        const link: Binding = { id: row.id, localId, version: 0, digest: null };
        if (fields && digest(fields) !== digest(row)) {
          conflicts.set(row.id, conflictView(row, fields));
        } else confirmed(link, row);
        index.links.set(row.id, link);
        index.localIds.add(localId);
      }
      if (plan) for (const row of local.rows.values()) {
        if (index.localIds.has(row.id)) continue;
        const fields = localFields(row);
        if (!fields) continue;
        const link: Binding = { id: randomUUID(), localId: row.id, version: 0, digest: null };
        index.links.set(link.id, link);
        changes.push(planWrite(link, fields, 0));
      }
      input.assertActive();
      index.save();
    });
    this.conflicts = conflicts;
    return changes;
  }
}
