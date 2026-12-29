// 按桌面会话协调私有记忆同步、自动复盘与团队经验读取。
import { ReviewOutbox } from "./review-outbox.js";
import Database from "better-sqlite3";
import type {
  CloudMemoryCommand, CloudMemoryView, ConflictChoice, MemoryTeam,
} from "../../shared/contracts-cloud-memory.js";
import { logWarn } from "../../shared/log-timestamp.js";
import type { AppAuthStore } from "../infrastructure/app-auth-store.js";
import type { VbkDatabase } from "../infrastructure/database/database.js";
import { connectMemory, type MemoryConnection } from "../infrastructure/tibet-memory.js";
import { CloudAccountError, CloudMemoryError } from "./cloud-error.js";
import { PrivateMemorySync } from "./private-sync.js";

interface ActiveSession {
  connection: MemoryConnection;
  personal: PrivateMemorySync;
  reviews: ReviewOutbox;
  active?: Promise<void>;
  error?: string;
  generation: number;
  teamRevision: number;
}

const syncKey = (id: number) => `memory:sync:${id}`;
const lastSyncKey = (id: number) => `memory:sync:last:${id}`;
const teamKey = (id: number) => `memory:team:reference:${id}`;
export class CloudMemoryService {
  private session?: ActiveSession;
  constructor(
    private readonly db: VbkDatabase,
    private readonly auth: Pick<AppAuthStore, "get">,
    private readonly options: { baseUrl?: string; fetchImpl?: typeof fetch } = {},
  ) {}

  private current(): ActiveSession {
    if (this.session?.connection.current()) return this.session;
    this.session = undefined;
    const connection: MemoryConnection = connectMemory(this.auth, {
      ...this.options, isCurrent: () => this.session?.connection === connection,
    });
    this.session = {
      connection, reviews: new ReviewOutbox(this.db, connection),
      personal: new PrivateMemorySync(this.db, connection.ownerUserId), generation: 0, teamRevision: 0,
    };
    return this.session;
  }

  private enabled(id: number) { return this.db.getSetting(syncKey(id))?.value === "1"; }
  private teamId(id: number) { return Number(this.db.getSetting(teamKey(id))?.value) || undefined; }

  private view(session: ActiveSession, team?: MemoryTeam | null): CloudMemoryView {
    const { connection, personal } = session;
    connection.assertActive();
    const { ownerUserId } = connection;
    const enabled = this.enabled(ownerUserId);
    let error = session.error;
    let status: ReturnType<PrivateMemorySync["status"]> = { pending: 0, conflicts: [] };
    if (enabled) {
      try {
        status = personal.status();
      } catch (reason) {
        if (reason instanceof CloudMemoryError) error = reason.message;
        else if (reason instanceof Database.SqliteError) error = "本机同步状态读取失败，请检查磁盘并重试。";
        else throw reason;
      }
    }
    return {
      ownerUserId, enabled, useTeam: !!this.teamId(ownerUserId),
      ...status, ...session.reviews.status(),
      lastSyncAt: this.db.getSetting(lastSyncKey(ownerUserId))?.value,
      ...(team === undefined ? {} : { team }),
      ...(error ? { error } : {}),
    };
  }

  async run(command: CloudMemoryCommand): Promise<CloudMemoryView> {
    const session = this.current();
    const { connection } = session;
    const id = connection.ownerUserId;
    if (command.action === "status") return this.view(session);
    if (command.ownerUserId !== id) throw new CloudAccountError("当前账号已变化，请重新打开记忆设置。");
    switch (command.action) {
      case "configure":
        this.db.setSetting(syncKey(id), command.enabled ? "1" : "0");
        session.error = undefined;
        if (!command.enabled) {
          session.generation++;
          return this.view(session);
        }
        await this.synchronize(session);
        break;
      case "resolve":
      case "sync":
        await this.synchronize(session, command.action === "resolve" ? command : undefined);
        break;
      case "refreshTeam":
        return this.view(session, await this.readTeam(connection));
      case "configureTeam": {
        const revision = ++session.teamRevision;
        if (!command.useTeam) {
          this.db.deleteSetting(teamKey(id));
          break;
        }
        const team = await this.readTeam(connection);
        connection.assertActive();
        if (revision !== session.teamRevision) throw new CloudMemoryError("团队参考设置已变化，请重新打开设置。");
        if (!team || team.id !== command.teamId) throw new CloudMemoryError("团队已变更，请先刷新团队成果。");
        this.db.setSetting(teamKey(id), String(team.id));
        return this.view(session, team);
      }
    }
    return this.view(session);
  }

  private async synchronize(session: ActiveSession, resolve?: ConflictChoice) {
    const { connection, personal, generation } = session;
    const owner = connection.ownerUserId;
    if (!this.enabled(owner)) throw new CloudMemoryError("请先开启个人记忆同步。");
    if (session.active) {
      if (resolve) throw new CloudMemoryError("正在同步，请在完成后处理冲突。");
      return session.active;
    }
    const assertActive = () => {
      connection.assertActive();
      if (generation !== session.generation || !this.enabled(owner)) throw new CloudMemoryError("已暂停个人记忆同步。");
    };
    const perform = async () => {
      try {
        await personal.sync({
          assertActive, resolve,
          read: async () => { assertActive(); return (await connection.read("private")).privateMemories; },
          write: async change => { assertActive(); await connection.write(change); },
        });
        assertActive();
        this.db.setSetting(lastSyncKey(owner), new Date().toISOString());
        session.error = undefined;
      } catch (error) {
        if (error instanceof CloudAccountError) throw error;
        if (!(error instanceof CloudMemoryError || error instanceof Database.SqliteError)) throw error;
        if (generation === session.generation) {
          session.error = error instanceof CloudMemoryError ? error.message : "本地记忆保存失败，请检查磁盘并重试。";
        }
      }
    };
    session.active = perform().finally(() => { session.active = undefined; });
    return session.active;
  }

  private async readTeam(connection: MemoryConnection, timeoutMs?: number) {
    const revision = this.session?.teamRevision;
    const { team } = await connection.read("team", timeoutMs);
    connection.assertActive();
    if (revision !== this.session?.teamRevision) throw new CloudMemoryError("团队参考设置已变化，请刷新团队成果。");
    const id = connection.ownerUserId;
    const authorized = this.teamId(id);
    if (authorized && authorized !== team?.id) this.db.deleteSetting(teamKey(id));
    return team;
  }

  async teamForModel(owner: number, productPlanning = false): Promise<MemoryTeam | undefined> {
    const allowed = this.teamId(owner);
    if (!productPlanning && !allowed) return;
    const { connection, reviews } = this.current();
    if (connection.ownerUserId !== owner) throw new CloudAccountError("应用账号已变化，请重新打开任务。");
    try {
      if (productPlanning) await reviews.awaitRecentReview();
      const team = await this.readTeam(connection, 2500);
      connection.assertActive();
      if (team && (productPlanning || (allowed === this.teamId(owner) && team.id === allowed))) return team;
    } catch (error) {
      if (error instanceof CloudAccountError || !(error instanceof CloudMemoryError)) throw error;
      logWarn("[memory] team summary unavailable", { reason: error.name });
    }
  }

  private async syncActiveAccount() {
    const owner = this.auth.get()?.user.id;
    if (!this.session?.connection.current()) this.session = undefined;
    if (!owner) return;
    const session = this.current();
    await Promise.all([session.reviews.flush(), this.enabled(owner) ? this.synchronize(session) : undefined]);
  }

  async flushReviews() {
    if (this.auth.get()) await this.current().reviews.flush();
  }

  background() {
    void this.syncActiveAccount().catch((error: unknown) => {
      logWarn("[memory] sync interrupted", { reason: error instanceof Error ? error.name : "unknown" });
    });
  }

  start() {
    const timer = setInterval(() => this.background(), 60_000);
    timer.unref();
    return () => { clearInterval(timer); this.session = undefined; };
  }
}
