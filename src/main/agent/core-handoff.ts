// 在当前审批范围内交接确定性录入，并在最终回读成功后保存完成凭据。
import type { AgentApproval, AgentSnapshot } from "../../shared/contracts.js";
import type { AgentSnapshotManager } from "./core-snapshot.js";
import type { AgentCoreDependencies } from "./types.js";
import { externalAgentActionsBlocked } from "./safe-startup-agent-guard.js";

type Command = <T>(id: string, operation: () => Promise<T>) => Promise<T>;

/** Deterministic VBK handoff lifecycle, kept off the model turn loop. */
export class AgentHandoff {
  private readonly ids = new Set<string>();

  constructor(
    private readonly deps: AgentCoreDependencies,
    private readonly snapshots: AgentSnapshotManager,
    private readonly command: Command,
  ) {}

  has(id: string): boolean {
    return this.ids.has(id);
  }

  isDeterministic(approval: AgentApproval | undefined): boolean {
    return Boolean(approval?.scope.some((scope) => scope.startsWith("vbk.write_phase:")));
  }

  tryStart(id: string, approval: AgentApproval): boolean {
    if (externalAgentActionsBlocked(this.deps.externalAgentActionsEnabled)) return false;
    if (!this.isDeterministic(approval)) return false;
    if (this.ids.has(id)) return true;
    const accepted = this.deps.handoffApprovedWorkflow?.(id, approval) === true;
    if (accepted) this.ids.add(id);
    return accepted;
  }

  async complete(id: string, approvalId: string): Promise<AgentSnapshot> {
    const identity = await this.deps.accountFor(id);
    return this.command(id, async () => {
      this.ids.delete(id);
      let snapshot = this.snapshots.load(id);
      const approval = this.snapshots.validApproval(snapshot);
      // Controlled writes already advanced the fingerprint transactionally.
      if (!approval || approval.id !== approvalId || approval.accountKey !== identity.accountKey
        || !snapshot.run || this.snapshots.terminal(snapshot.run.status)) return snapshot;
      if (approval.productVersion !== identity.productVersion) {
        this.snapshots.pause(snapshot, "方案已变化，请重新确认后录入。");
        return this.snapshots.save(snapshot);
      }
      if (approval.wizardStageRetry) {
        this.snapshots.event(snapshot, "status", `已按本次授权完成${approval.wizardStageRetry.phase === "basic" ? "产品信息" : "产品图文"}官方下一步并回读菜单。`, {
          deterministicWorkflow: true,
          wizardStageRetry: approval.wizardStageRetry,
        });
        this.snapshots.finish(snapshot, true);
        return this.snapshots.save(snapshot);
      }
      const runId = snapshot.run.id;
      if (this.deps.finishVerified) {
        const gate = await this.deps.finishVerified(id, {
          runId,
          hadWrites: true,
          hadRemoteWrites: true,
          deterministicWorkflow: true,
        });
        snapshot = this.snapshots.load(id);
        if (snapshot.run?.id !== runId || this.snapshots.validApproval(snapshot)?.id !== approvalId) return snapshot;
        if (!gate.verified) {
          this.snapshots.pause(snapshot, gate.message ?? "自动录入完成核对未通过，请继续处理。");
          return this.snapshots.save(snapshot);
        }
      }
      this.snapshots.event(snapshot, "status", "母产品已按本次授权录入并通过最终回读；交通套餐结果见各子产品记录。", { deterministicWorkflow: true });
      this.snapshots.finish(snapshot);
      return this.snapshots.save(snapshot, this.deps.finishVerified ? runId : undefined);
    });
  }

  async pause(id: string, approvalId: string, message: string): Promise<AgentSnapshot> {
    let identity: { accountKey: string; productVersion: string } | undefined;
    try {
      identity = await this.deps.accountFor(id);
    } catch {
      identity = undefined;
    }
    return this.command(id, async () => {
      this.ids.delete(id);
      const snapshot = this.snapshots.load(id);
      const approval = this.snapshots.validApproval(snapshot);
      if (!approval || approval.id !== approvalId || !snapshot.run || this.snapshots.terminal(snapshot.run.status)) {
        return snapshot;
      }
      // A pause preserves authority; it never adopts a changed business plan.
      const changed = identity && (approval.accountKey !== identity.accountKey || approval.productVersion !== identity.productVersion);
      this.snapshots.pause(snapshot, changed ? "方案或账号已变化，请重新确认后录入。" : `自动录入已暂停：${message}`);
      this.snapshots.event(snapshot, "status", changed ? "已保留检查点；方案或账号变化后需要重新确认。"
        : "已保留已完成阶段；恢复时将从失败阶段继续，不会重新请求授权。", {
        deterministicWorkflow: true,
      });
      return this.snapshots.save(snapshot);
    });
  }

  async refreshFingerprint(id: string, approval: AgentApproval): Promise<boolean> {
    try {
      const identity = await this.deps.accountFor(id);
      const snapshot = this.snapshots.load(id);
      const current = this.snapshots.validApproval(snapshot);
      if (!current || current.id !== approval.id || current.accountKey !== identity.accountKey) return false;
      // Fingerprints advance only with the controlled product transaction.
      // A resume action cannot authorize a newer business plan.
      return current.productVersion === identity.productVersion;
    } catch {
      return false;
    }
  }

  async recover(id: string, snapshot: AgentSnapshot): Promise<AgentApproval | undefined> {
    const current = this.snapshots.validApproval(snapshot);
    if (!this.deps.recoverApproval) return current;
    const recovered = await this.deps.recoverApproval(id, structuredClone(snapshot));
    if (!recovered) return current;
    const event = [...snapshot.events].reverse().find((item) =>
      item.type === "approval" && (item.data?.approval as AgentApproval | undefined)?.id === recovered.id);
    if (event && event.runId === snapshot.run?.id) {
      event.data = { ...(event.data ?? {}), approval: recovered, recoveredApproval: true };
    } else {
      this.snapshots.event(snapshot, "approval", "已复用未变更方案的既有授权", {
        approval: recovered, recoveredApproval: true,
      });
    }
    return recovered;
  }
}
