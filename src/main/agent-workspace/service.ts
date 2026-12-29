// 编排通用智能体的任务、消息、运行和审批，限定账号与技能范围。
import type {
  AgentThread,
  AgentThreadDetail,
  CreateAgentThreadInput,
  UpdateAgentThreadInput,
} from "../../shared/contracts-agent-workspace.js";
import type {
  AgentApprovalScope,
  AgentArtifactPreview,
  AgentCapabilities,
  AgentRun,
  AgentThreadWorkspace,
} from "../../shared/contracts-agent-runtime.js";
import { toAgentFailureError } from "../agent/agent-failure.js";
import type { MainIpcContext } from "../ipc/context.js";
import { assembleThreadContext, buildThreadSummary } from "./context-compression.js";
import { buildAccountReadPort, buildProductReadPort } from "./ports.js";
import { buildVbkReadPortFromContext } from "./vbk-adapter.js";
import { buildVbkWritePortFromContext } from "./vbk-write-adapter.js";
import { buildTibetReadPortFromContext } from "./tibet-adapter.js";
import { ExternalToolRuntime } from "./external-tools.js";
import { ExternalToolSettings } from "./external-tools-settings.js";
import { createModelProvider } from "./model-context.js";
import { automaticTitle, threadStatusFor } from "./thread-state.js";
import { resolveTemporaryWorkspaceRoot, ThreadWorkspaceDirectory } from "./workspace-directory.js";
import { previewWorkspaceArtifact, resolveWorkspaceArtifact } from "./workspace-artifacts.js";
import { composeWorkspaceView } from "./workspace-view.js";
import {
  createAgentRuntime,
  registryForScope,
  type AgentSkill,
  type AgentRuntime,
  type ResolvedArtifact,
} from "../agent-runtime/index.js";

type ThreadCommand =
  | { kind: "send"; prompt: string }
  | { kind: "resume" }
  | { kind: "approve"; toolCallId: string; scope: AgentApprovalScope }
  | { kind: "reject"; toolCallId: string; reason?: string };

export class AgentWorkspaceService {
  private readonly running = new Set<string>();
  private readonly externalToolRuntime: ExternalToolRuntime;
  private readonly directories: ThreadWorkspaceDirectory;
  /** 设置页入口：与对话链路共用同一批 MCP 连接。 */
  readonly externalTools: ExternalToolSettings;
  private runtime: AgentRuntime;
  private runtimeOwner: number | null = null;
  private installedSkills: readonly AgentSkill[] = [];

  constructor(
    private readonly context: MainIpcContext,
    options: { temporaryWorkspaceRoot?: string } = {},
  ) {
    this.directories = new ThreadWorkspaceDirectory(resolveTemporaryWorkspaceRoot(options.temporaryWorkspaceRoot));
    this.externalToolRuntime = new ExternalToolRuntime(
      context.db,
      undefined,
      () => context.tibetServiceTokens?.get() ?? null,
    );
    this.externalTools = new ExternalToolSettings(this.externalToolRuntime, () => {
      this.runtime = this.buildRuntime();
    });
    this.runtime = this.buildRuntime();
  }

  /** 只读端口只投影本机事实；外部 MCP Skill 也在这里装配，仍走同一套审批与收据。 */
  private buildRuntime(owner = this.runtimeOwner): AgentRuntime {
    const skills = this.externalToolRuntime.currentSkills();
    const runtime = createAgentRuntime(this.context.db, {
      products: buildProductReadPort(this.context, owner),
      accounts: buildAccountReadPort(this.context),
      vbk: buildVbkReadPortFromContext(this.context),
      vbkWrite: buildVbkWritePortFromContext(this.context),
      tibet: buildTibetReadPortFromContext(this.context),
      extraSkills: skills,
    });
    this.runtimeOwner = owner;
    this.installedSkills = skills;
    return runtime;
  }

  private async reloadExternalTools(owner: number | null): Promise<void> {
    const { skills } = await this.externalToolRuntime.refresh();
    this.assertOwner(owner);
    if (this.runtimeOwner === owner && this.installedSkills.length === skills.length
      && skills.every((skill, i) => this.installedSkills[i] === skill)) return;
    this.runtime = this.buildRuntime(owner);
  }

  private assertOwner(owner: number | null): void {
    if (this.context.getExtensionUserId() !== owner) throw new Error("应用账号已变化，请重新打开任务。");
  }

  private owner(): number {
    const id = this.context.getExtensionUserId();
    if (!Number.isInteger(id) || id == null || id <= 0) throw new Error("请先登录应用账号。");
    return id;
  }

  /** 应用启动后调用一次：把中断的运行与动作收敛到可解释状态，并回收无主的临时工作区。 */
  recover(): { runs: number; toolCalls: number } {
    const db = this.context.db;
    this.directories.prune((ownerUserId, threadId) => db.getAgentThread(ownerUserId, threadId)?.workingDirectory);
    return this.runtime.runs.recoverInterrupted();
  }

  list() {
    return this.context.db.listAgentThreads(this.owner());
  }

  create(input: CreateAgentThreadInput = {}) {
    return this.context.db.createAgentThread(this.owner(), input);
  }

  get(id: string): AgentThreadWorkspace {
    const owner = this.owner();
    return this.compose(this.context.db.getAgentThreadDetail(owner, id));
  }

  /** 界面打开任务的唯一入口：读完即视为已读，运行结果不会在用户眼前反复标记未读。 */
  open(id: string): AgentThreadWorkspace {
    const owner = this.owner();
    const detail = this.context.db.getAgentThreadDetail(owner, id);
    if (detail.thread.unread) {
      this.context.db.markAgentThreadRead(owner, id);
      detail.thread = { ...detail.thread, unread: false };
    }
    return this.compose(detail);
  }

  update(id: string, patch: UpdateAgentThreadInput): AgentThread {
    const owner = this.owner();
    const current = this.context.db.getAgentThread(owner, id);
    if (current && patch.workingDirectory !== undefined
      && patch.workingDirectory !== current.workingDirectory) {
      // 目录一变，旧目录上的授权立即失效。
      this.context.db.revokeAgentPermissionGrants(owner, id, "working_directory_changed");
      if (patch.workingDirectory === null) this.directories.release(current);
    }
    if (patch.status === "archived") {
      this.context.db.revokeAgentPermissionGrants(owner, id, "thread_archived");
    }
    return this.context.db.updateAgentThread(owner, id, patch);
  }

  remove(id: string): void {
    const owner = this.owner();
    if (this.running.has(id)) throw new Error("当前任务仍在处理中，无法删除。");
    const thread = this.context.db.getAgentThread(owner, id);
    if (!thread) throw new Error(`智能体任务不存在：${id}`);
    const active = this.context.db.findActiveAgentRun(owner, id);
    const pending = active && ["queued", "running", "waiting_approval"].includes(active.status);
    if (pending) throw new Error("任务还有未结束的运行，请先取消后再删除。");
    this.context.db.deleteAgentThread(owner, id);
    this.directories.release(thread);
  }

  /** 缺目录时自动创建任务级临时工作区；用户选的目录保持不变。 */
  async prepareWorkingDirectory(id: string): Promise<string> {
    const owner = this.owner();
    const thread = this.context.db.getAgentThread(owner, id);
    if (!thread) throw new Error(`智能体任务不存在：${id}`);
    const directory = await this.directories.resolve(thread);
    this.assertOwner(owner);
    if (directory !== thread.workingDirectory) {
      this.context.db.updateAgentThread(owner, id, { workingDirectory: directory });
    }
    return directory;
  }

  async send(id: string, content: string): Promise<AgentThreadWorkspace> {
    const prompt = content.trim();
    if (!prompt) throw new Error("请输入任务内容。");
    return this.advance(id, { kind: "send", prompt });
  }

  async approve(threadId: string, toolCallId: string, scope: AgentApprovalScope): Promise<AgentThreadWorkspace> {
    return this.advance(threadId, { kind: "approve", toolCallId, scope });
  }

  async reject(threadId: string, toolCallId: string, reason?: string): Promise<AgentThreadWorkspace> {
    return this.advance(threadId, { kind: "reject", toolCallId, reason });
  }

  /** 不确定写入的核查入口：只读回读，收敛后任务回到"需要处理，可继续"。 */
  async reconcile(threadId: string, toolCallId: string): Promise<AgentThreadWorkspace> {
    const owner = this.owner();
    if (!this.context.db.getAgentThread(owner, threadId)) throw new Error(`智能体任务不存在：${threadId}`);
    await this.runtime.runs.reconcile({
      ownerUserId: owner,
      threadId,
      toolCallId,
      workingDirectory: await this.prepareWorkingDirectory(threadId),
    });
    this.context.db.updateAgentThread(owner, threadId, { runtimeStatus: "needs_attention" });
    return this.get(threadId);
  }

  /** 从中断处继续当前运行（只在 needs_attention 时可用）。 */
  async resume(threadId: string): Promise<AgentThreadWorkspace> {
    return this.advance(threadId, { kind: "resume" });
  }

  /** 校验并解析收据登记的产物；真正的系统打开动作留在 IPC 层。 */
  resolveArtifact(threadId: string, receiptId: string): Promise<ResolvedArtifact> {
    return resolveWorkspaceArtifact({ context: this.context, threadId, receiptId });
  }

  /** 应用内预览：只支持目录型产物（网页工程），样式在主进程内联后返回。 */
  previewArtifact(threadId: string, receiptId: string): Promise<AgentArtifactPreview> {
    return previewWorkspaceArtifact({ context: this.context, threadId, receiptId });
  }

  /** 当前能力：只读注册表与外部工具状态，不触发模型调用。 */
  async capabilities(): Promise<AgentCapabilities> {
    await this.reloadExternalTools(this.context.getExtensionUserId());
    return {
      skills: this.runtime.registry.summaries(),
      externalTools: this.externalToolRuntime.currentStatus(),
    };
  }

  async cancel(threadId: string): Promise<AgentThreadWorkspace> {
    const owner = this.owner();
    if (this.running.has(threadId)) throw new Error("当前任务仍在处理中，请稍候。");
    const run = await this.runtime.runs.cancel({ ownerUserId: owner, threadId });
    this.context.db.updateAgentThread(owner, threadId, { runtimeStatus: threadStatusFor(run) });
    return this.get(threadId);
  }

  private async advance(id: string, command: ThreadCommand): Promise<AgentThreadWorkspace> {
    const owner = this.owner();
    const { db } = this.context;
    if (this.running.has(id)) throw new Error("当前任务仍在处理中，请稍候。");
    const thread = db.getAgentThread(owner, id);
    if (!thread) throw new Error(`智能体任务不存在：${id}`);
    if (command.kind === "send") {
      if (thread.status === "archived") throw new Error("已归档任务不能继续执行，请先恢复任务。");
      this.runtime.runs.assertCanStart(owner, id);
    }
    this.running.add(id);
    try {
      if (command.kind === "send") {
        const message = db.addAgentThreadMessage(owner, id, "user", command.prompt);
        this.context.memoryService?.captureExplicitFromUserMessage(command.prompt, {
          sourceKind: "agent-workspace:user", taskId: id, sourceEventId: message.id,
        });
        db.updateAgentThread(owner, id, {
          ...(thread.title === "新任务" ? { title: automaticTitle(command.prompt) } : {}),
          runtimeStatus: "running",
        });
      }
      const run = await this.executeCommand(thread, command);
      const result = db.getAgentThreadDetail(owner, id);
      const summary = buildThreadSummary(result.messages, result.thread.summary);
      result.thread = db.updateAgentThread(owner, id, {
        runtimeStatus: threadStatusFor(run),
        ...(summary ? { summary } : {}),
      });
      this.assertOwner(owner);
      return this.compose(result);
    } catch (error) {
      db.updateAgentThread(owner, id, { runtimeStatus: "needs_attention" });
      throw toAgentFailureError(error);
    } finally {
      this.running.delete(id);
    }
  }

  private async executeCommand(thread: AgentThread, command: ThreadCommand): Promise<AgentRun> {
    const { ownerUserId, id: threadId } = thread;
    const assertOwner = () => this.assertOwner(ownerUserId);
    const workingDirectory = await this.prepareWorkingDirectory(threadId);
    assertOwner();
    if (command.kind === "reject") {
      return this.runtime.runs.reject({
        ownerUserId, threadId, workingDirectory, toolCallId: command.toolCallId, reason: command.reason,
      });
    }

    await this.reloadExternalTools(ownerUserId);
    const { db } = this.context;
    const before = db.getAgentThreadDetail(ownerUserId, threadId);
    const registry = registryForScope(this.runtime.registry, before.thread.enabledSkills);
    const { messages: history, summary } = assembleThreadContext({ messages: before.messages, summary: before.thread.summary });
    const query = command.kind === "send" ? command.prompt : db.findActiveAgentRun(ownerUserId, threadId)?.intent;
    const input = {
      ownerUserId, threadId, registry, workingDirectory, history, assertOwner,
      provider: () => createModelProvider({ context: this.context, assertOwner, query, summary, skills: registry.summaries() }),
    };
    if (command.kind === "send") return this.runtime.runs.start({ ...input, intent: command.prompt });
    if (command.kind === "resume") return this.runtime.runs.resume(input);
    return this.runtime.runs.approve({ ...input, toolCallId: command.toolCallId, scope: command.scope });
  }

  private compose(detail: AgentThreadDetail): AgentThreadWorkspace {
    const runtime = this.runtime.runs.snapshot({
      ownerUserId: this.owner(),
      threadId: detail.thread.id,
      ...(detail.thread.enabledSkills !== undefined ? { enabledSkills: detail.thread.enabledSkills } : {}),
      ...(detail.thread.workingDirectory ? { workingDirectory: detail.thread.workingDirectory } : {}),
    });
    return composeWorkspaceView({
      detail,
      runtime,
      externalTools: this.externalToolRuntime.currentStatus(),
      workingDirectoryKind: this.directories.kind(detail.thread),
    });
  }
}
