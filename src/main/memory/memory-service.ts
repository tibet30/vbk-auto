// 按登录用户保存明确偏好，向通用智能体和产品规划提供受限的记忆上下文。
import Database from "better-sqlite3";
import type {
  MemoryFilter,
  MemoryInput,
  MemoryMaintenanceResult,
  MemoryMaintenanceSettings,
  MemoryMaintenanceState,
  MemoryPatch,
  MemoryPromptContext,
  MemorySaveResult,
  UserMemory,
  UserMemoryEvidence,
  UserMemoryScopeType,
} from "../../shared/contracts.js";
import { isProductForm, readProductForm } from "../../shared/product-form.js";
import { logWarn } from "../../shared/log-timestamp.js";
import type { VbkDatabase } from "../infrastructure/database/database.js";
import { memoryTopics, parseExplicitMemoryIntent, sensitiveMemoryText } from "./memory-parser.js";
import type { CloudMemoryCommand } from "../../shared/contracts-cloud-memory.js";
import type { CloudMemoryService } from "./cloud-service.js";
import { appendTeamContext } from "./team-context.js";
import { CloudAccountError } from "./cloud-error.js";

export interface MemoryServiceOptions {
  db: VbkDatabase;
  getOwnerUserId: () => number | null;
  cloud?: CloudMemoryService;
}

export interface CaptureMemoryOptions {
  localProductId?: string;
  sourceKind?: string;
  sourceEventId?: string;
  taskId?: string;
}

interface RecallOptions {
  localProductId?: string;
  query?: string;
  maxItems?: number;
  maxTokens?: number;
}

class MemoryOwnerError extends Error {}

function memoryUnavailable(error: unknown): error is Error {
  return error instanceof MemoryOwnerError || error instanceof Database.SqliteError;
}

function containsSensitiveData(input: MemoryPatch & { rawExcerpt?: string }): boolean {
  return [input.topic, input.preferenceKey, input.content, input.rawExcerpt, ...(input.conditions ?? [])]
    .some(value => value && sensitiveMemoryText(value));
}

function limits(input: Pick<RecallOptions, "maxItems" | "maxTokens">) {
  return {
    maxItems: Math.min(Math.max(input.maxItems ?? 8, 1), 20),
    maxTokens: Math.min(Math.max(input.maxTokens ?? 800, 100), 2000),
  };
}

function displayMemory(memory: UserMemory): UserMemory {
  return containsSensitiveData(memory) ? {
    ...memory, redacted: true, content: "已隐藏敏感内容", conditions: [], topic: "general", preferenceKey: undefined,
  } : memory;
}

export class MemoryService {
  constructor(private readonly options: MemoryServiceOptions) {}

  ownerUserId(): number {
    const owner = this.options.getOwnerUserId();
    if (!Number.isInteger(owner) || owner == null || owner <= 0) {
      throw new MemoryOwnerError("请先登录应用账号后再管理记忆。");
    }
    return owner;
  }

  captureExplicitFromUserMessage(
    content: string,
    options: CaptureMemoryOptions = {},
  ): MemorySaveResult | undefined {
    const intent = parseExplicitMemoryIntent(content);
    if (!intent.shouldCapture) return undefined;
    const productId = options.localProductId;
    if (intent.localOnly && !productId) return undefined;
    try {
      const owner = this.ownerUserId();
      if (productId) {
        const state = this.options.db.readLocalProductState(productId);
        if (state && state.ownerUserId !== owner) return undefined;
      }
      if (!this.options.db.getMemoryMaintenanceState(owner).autoCapture) return undefined;
      return this.saveExplicit({
        ...(intent.localOnly ? { scopeType: "product", scopeKey: productId } : {}),
        topic: intent.topic,
        preferenceKey: intent.preferenceKey,
        content: intent.content,
        conditions: intent.conditions,
        sourceKind: options.sourceKind ?? "user",
        sourceEventId: options.sourceEventId,
        taskId: options.taskId,
        rawExcerpt: intent.content,
      });
    } catch (error) {
      if (!memoryUnavailable(error)) throw error;
      logWarn("[memory] explicit capture skipped", {
        sourceKind: options.sourceKind,
        localProductId: options.localProductId,
        reason: error.name,
      });
      return undefined;
    }
  }

  saveExplicit(input: Omit<MemoryInput, "ownerUserId" | "kind">): MemorySaveResult {
    const ownerUserId = this.ownerUserId();
    if (containsSensitiveData(input)) throw new Error("记忆包含敏感信息，请移除后再保存。");
    if (input.scopeType === "product" && !input.scopeKey?.trim()) throw new Error("产品记忆缺少产品编号。");
    return this.options.db.saveUserMemory({
      ...input,
      ownerUserId,
      kind: "explicit",
      scopeType: input.scopeType ?? "global",
      scopeKey: input.scopeType === "product" ? input.scopeKey : "global",
      status: input.status ?? "active",
    });
  }

  list(filter: MemoryFilter = {}): UserMemory[] {
    return this.options.db.listUserMemories(this.ownerUserId(), filter).map(displayMemory);
  }

  get(id: string): UserMemory | undefined {
    const memory = this.options.db.getUserMemory(this.ownerUserId(), id);
    return memory && displayMemory(memory);
  }

  update(id: string, patch: MemoryPatch): UserMemory {
    if (containsSensitiveData(patch)) throw new Error("记忆包含敏感信息，请移除后再保存。");
    if (patch.status === "active" && this.get(id)?.redacted) throw new Error("含敏感信息的记忆不能启用。");
    return displayMemory(this.options.db.updateUserMemory(this.ownerUserId(), id, patch));
  }

  disable(id: string): UserMemory {
    return displayMemory(this.options.db.disableUserMemory(this.ownerUserId(), id));
  }

  delete(id: string): void {
    this.options.db.deleteUserMemory(this.ownerUserId(), id);
  }

  evidence(memoryId: string): UserMemoryEvidence[] {
    return this.options.db.listMemoryEvidence(this.ownerUserId(), memoryId);
  }

  settings(settings?: MemoryMaintenanceSettings): MemoryMaintenanceState {
    const ownerUserId = this.ownerUserId();
    if (settings) {
      this.options.db.createOrUpdateMemoryState(ownerUserId, {
        ...(settings.autoCapture !== undefined ? { auto_capture: settings.autoCapture ? 1 : 0 } : {}),
        ...(settings.scopeKey !== undefined ? { scope_key: settings.scopeKey } : {}),
      });
    }
    return this.options.db.getMemoryMaintenanceState(ownerUserId);
  }

  maintenance(): MemoryMaintenanceResult {
    const ownerUserId = this.ownerUserId();
    const total = this.options.db.listUserMemories(ownerUserId, {
      includeInactive: true,
      limit: 200,
    }).length;
    this.options.db.markMemorySuccess(ownerUserId);
    return {
      ran: true,
      archivedCount: 0,
      prunedCount: 0,
      promotedCount: 0,
      total,
      truncated: total >= 200,
    };
  }

  flushProductReviews() {
    void this.options.cloud?.flushReviews().catch((error: unknown) => {
      logWarn("[memory] automatic review interrupted", { reason: error instanceof Error ? error.name : "unknown" });
    });
  }

  async cloudCommand(command: CloudMemoryCommand) {
    const owner = this.ownerUserId();
    if (!this.options.cloud) throw new Error("当前环境未启用云端记忆，本机记忆仍可使用。");
    if ("ownerUserId" in command && command.ownerUserId !== owner) throw new CloudAccountError("账号已切换，请重新打开设置。");
    const result = await this.options.cloud.run(command);
    if (result.ownerUserId !== owner || this.options.getOwnerUserId() !== owner) {
      throw new CloudAccountError("账号已切换，请重新打开设置。");
    }
    return result;
  }

  async modelContext(input: RecallOptions = {}): Promise<MemoryPromptContext | undefined> {
    const cloud = this.options.cloud;
    if (!cloud) return this.promptContext(input);
    try {
      const owner = this.ownerUserId();
      if (input.localProductId && this.options.db.readLocalProductState(input.localProductId)?.ownerUserId !== owner) return;
      const form = input.localProductId ? readProductForm(this.options.db.getProduct(input.localProductId)?.product) : undefined;
      if (input.localProductId && !isProductForm(form)) return this.promptContext(input);
      const team = await cloud.teamForModel(owner, !!input.localProductId);
      if (this.options.getOwnerUserId() !== owner) throw new CloudAccountError("应用账号已变化，请重新打开任务。");
      const base = this.promptContext(input);
      return base && team ? appendTeamContext(base, team, input.query ?? "", isProductForm(form) ? form : undefined) : base;
    } catch (error) {
      if (!memoryUnavailable(error)) throw error;
      logWarn("[memory] context unavailable", { reason: error.name });
      return undefined;
    }
  }

  promptContext(input: RecallOptions = {}): MemoryPromptContext | undefined {
    try {
      if (input.localProductId && this.options.db.readLocalProductState(input.localProductId)?.ownerUserId !== this.ownerUserId()) {
        return undefined;
      }
      return this.loadContextMemories(input);
    } catch (error) {
      if (!memoryUnavailable(error)) throw error;
      logWarn("[memory] context unavailable", { reason: error.name });
      return undefined;
    }
  }

  loadContextMemories(input: RecallOptions = {}): MemoryPromptContext {
    const ownerUserId = this.ownerUserId();
    const { maxItems, maxTokens } = limits(input);
    const preferredTopics = memoryTopics(input.query ?? "");
    const recall = (scopeType: UserMemoryScopeType, scopeKey: string) =>
      this.options.db.listUserMemories(ownerUserId, {
        scopeType, scopeKey, status: ["active"], kind: "explicit",
        preferredTopics, limit: maxItems * 3,
      });
    const productMemories = input.localProductId ? recall("product", input.localProductId) : [];
    const globalMemories = recall("global", "global");
    return buildMemoryPromptContext({
      scope: input.localProductId ? "product" : "global",
      scopeKey: input.localProductId ?? null,
      memories: [...productMemories, ...globalMemories],
      maxItems,
      maxTokens,
    });
  }
}

export function buildMemoryPromptContext(input: {
  scope: UserMemoryScopeType;
  scopeKey: string | null;
  memories: UserMemory[];
  maxItems?: number;
  maxTokens?: number;
}): MemoryPromptContext {
  const { maxItems, maxTokens } = limits(input);
  const seen = new Set<string>();
  const lines: string[] = [];
  let usedTokens = 0;

  for (const memory of input.memories) {
    if (lines.length >= maxItems) break;
    if (memory.status !== "active" || memory.kind !== "explicit" || memory.redacted) continue;
    if (memory.scopeType === "product"
      ? input.scope !== "product" || memory.scopeKey !== input.scopeKey
      : memory.scopeKey !== "global") continue;
    if (containsSensitiveData(memory)) continue;
    const identity = JSON.stringify([memory.content, memory.conditions]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const prefix = memory.scopeType === "product" ? "产品偏好" : "全局偏好";
    const conditions = memory.conditions.length ? `（条件：${memory.conditions.join("；")}）` : "";
    const line = `- ${prefix}：${memory.content}${conditions}`.replace(/\s+/gu, " ");
    const estimatedTokens = Math.ceil(line.length / 2);
    if (usedTokens + estimatedTokens > maxTokens) continue;
    lines.push(line);
    usedTokens += estimatedTokens;
  }

  return {
    scope: input.scope,
    scopeKey: input.scopeKey,
    maxItems,
    maxTokens,
    skipped: Math.max(0, input.memories.length - lines.length),
    lines,
    budgets: { usedTokens, budgetTokens: maxTokens },
  };
}
