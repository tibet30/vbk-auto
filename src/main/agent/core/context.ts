// 为产品命令提供按产品串行的执行队列、快照管理和录入交接。
import type { AgentSnapshot } from "../../../shared/contracts.js";
import { AgentHandoff } from "../core-handoff.js";
import { AgentTurnLoop } from "../core-loop.js";
import { AgentSnapshotManager } from "../core-snapshot.js";
import { AgentToolRunner } from "../core-tools.js";
import { refreshPendingInput } from "../core-pending-input.js";
import type { AgentCoreDependencies, AgentSnapshotStore } from "../types.js";

export class AgentCommandContext {
  readonly active = new Set<string>();
  readonly scheduled = new Set<string>();
  readonly snapshots: AgentSnapshotManager;
  readonly handoffs: AgentHandoff;
  readonly loop: AgentTurnLoop;
  private readonly commandTails = new Map<string, Promise<void>>();
  private readonly id: () => string;

  constructor(readonly deps: AgentCoreDependencies, store: AgentSnapshotStore) {
    const now = deps.now ?? (() => new Date());
    this.id = deps.id ?? (() => crypto.randomUUID());
    this.snapshots = new AgentSnapshotManager(store, now, this.id,
      deps.completeApprovalSummary && ((id, scope, summary) => deps.completeApprovalSummary!(id, scope, summary)));
    const tools = new AgentToolRunner(deps, this.snapshots, now, this.id);
    this.handoffs = new AgentHandoff(deps, this.snapshots, (id, operation) => this.command(id, operation));
    this.loop = new AgentTurnLoop(deps, this.snapshots, tools, this.id, this.active, this.scheduled);
  }

  async idle(id: string): Promise<void> {
    while (this.active.has(id) || this.scheduled.has(id) || this.commandTails.has(id)) {
      await new Promise((done) => setTimeout(done, 1));
    }
  }

  refreshPendingInput(id: string, snapshot: AgentSnapshot) {
    return refreshPendingInput({ id, snapshot, deps: this.deps, snapshots: this.snapshots });
  }

  async intent(id: string): Promise<string> {
    const product = await this.deps.productFingerprint?.(id) ?? "local";
    return `${product}:${this.id()}`;
  }

  async command<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.commandTails.get(id) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.commandTails.set(id, tail);
    await previous;
    try { return await operation(); }
    finally { release(); if (this.commandTails.get(id) === tail) this.commandTails.delete(id); }
  }
}
