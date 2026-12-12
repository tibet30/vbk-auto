// 执行带结构化校验与重试的规划对话。
import type { AiResponse, AiUsageEvent, AiUsageSource } from "../../shared/contracts.js";
import { logError, logInfo, logWarn } from "../../shared/log-timestamp.js";
import { logAIPrompt } from "../ai/prompt-log.js";
import { MiniMaxServiceError, systemPrompt } from "./minimax-constants.js";
import { buildPlanningMessages, decideRetry, parsePlanningResponse, PLANNING_RETRY_LIMIT } from "./minimax-planning.js";
import { completePlanning, createMiniMaxClient, miniMaxProviderError, providerLabel, replyTimeout, type MiniMaxConfig } from "./minimax-runtime.js";

export interface PlanningReplyInput {
  message: string;
  product: Record<string, unknown>;
  history: Array<{ role: string; content: string }>;
  usage?: { localProductId: string; source: Extract<AiUsageSource, "chat.reply" | "chat.regenerate">; runId?: string; onEvent?: (event: AiUsageEvent) => void };
  signal?: AbortSignal;
}

export async function runPlanningReply(config: MiniMaxConfig, input: PlanningReplyInput): Promise<AiResponse> {
  if (!config.apiKey) throw new MiniMaxServiceError("provider_not_configured", `尚未配置 ${providerLabel(config)} API Key。`);
  const client = createMiniMaxClient(config, replyTimeout());
  const itinerary = input.product.itinerary;
  const hasExistingDraft = Array.isArray(itinerary) && itinerary.length > 0;
  const isInitialDraft = (!Array.isArray(itinerary) || itinerary.length === 0) && /生成|第一版|方案/.test(input.message);
  const requiresStructuredAction = input.message.includes("上一次返回未通过结构化校验");
  const isExplanationOnly = /说明|解释/.test(input.message);
  const requiresWritablePatch = isInitialDraft
    || requiresStructuredAction
    || (!isExplanationOnly && /继续|补齐|补充|调整|更新|继续生成|继续补充|再次生成|重试|重写|重新|优化|生成/.test(input.message));
  const requireActionHint = isInitialDraft
    || requiresStructuredAction
    || /继续|补齐|补充|调整|更新|修正|重新|优化|重写|重试|继续生成|继续补充|再次生成|生成/.test(input.message);
  const startedAt = Date.now();
  logInfo("[AI] planning request started", { provider: config.provider ?? "minimax", model: config.model, timeoutMs: replyTimeout() });
  let lastError: MiniMaxServiceError | undefined;
  let lastRetryReason = "";
  for (let attempt = 0; attempt <= PLANNING_RETRY_LIMIT; attempt += 1) {
    const attemptStartedAt = Date.now();
    const messages = buildPlanningMessages({ ...input, systemPrompt, hasExistingDraft, attempt, lastRetryReason });
    try {
      const isLastAttempt = attempt >= PLANNING_RETRY_LIMIT;
      logAIPrompt({
        entry: "MiniMax.reply",
        provider: config.provider ?? "minimax",
        model: config.model,
        attempt,
        messages,
      });
      const { message, traceId } = await completePlanning(config, client, messages, input.usage ? {
        source: input.usage.source,
        runId: input.usage.runId,
        attempt,
        onEvent: input.usage.onEvent,
      } : undefined, input.signal);
      const { response, isStructured, classification } = parsePlanningResponse(message);
      const hasActionHint = !!(response.patch?.length || response.questions?.length || response.researchTasks?.length);
      const hasWritablePatch = !!(response.patch?.length ?? 0);
      const isFallbackReply = classification.fallback;
      const hasRealActionHint = (response.patch?.length ?? 0) > 0
        || (!requiresWritablePatch && !isFallbackReply && ((response.questions?.length ?? 0) > 0
            || (response.researchTasks?.length ?? 0) > 0));
      const looksLikeTrivialReply = classification.trivial;
      const hasOfficialToolCall = Array.isArray(message.tool_calls)
        && message.tool_calls.some((call: any) => call.function?.name === "submit_product_update");
      const hasAnyToolCall = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
      const hasDirectContent = typeof message.content === "string" && message.content.trim().length > 0;
      const looksLikeNoise = typeof message.content === "string"
        && /(?:^|\n)\s*(?:event:|data:|\[DONE\]|keep-alive)/.test(message.content);
      const hasFallbackReply = hasRealActionHint
        || (!hasOfficialToolCall && !hasAnyToolCall && hasDirectContent && !looksLikeNoise
            && typeof response.reply === "string" && response.reply.trim().length > 0 && !isFallbackReply)
        || (!hasOfficialToolCall && hasAnyToolCall && hasRealActionHint && attempt > 0)
        || (hasOfficialToolCall && attempt > 0 && !looksLikeTrivialReply
            && typeof response.reply === "string" && response.reply.trim().length > 0 && !isFallbackReply);
      if (requiresWritablePatch && !hasWritablePatch && isFallbackReply) {
        throw new MiniMaxServiceError(
          "invalid_model_output",
          `${providerLabel(config)} 未返回可写入的产品方案，请重试。`,
          typeof response.reply === "string" ? response.reply : undefined,
        );
      }
      if (requiresWritablePatch || (hasOfficialToolCall && isStructured && !hasWritablePatch)) {
        const structuredEmptyDirectResponse = isInitialDraft
          && isStructured
          && !hasWritablePatch
          && !hasOfficialToolCall
          && !hasActionHint;
        if (structuredEmptyDirectResponse || (!hasFallbackReply && !isStructured)) {
          throw new MiniMaxServiceError(
            "invalid_model_output",
            `${providerLabel(config)} 未返回可写入的产品方案，请重试。`,
            typeof response.reply === "string" ? response.reply : undefined,
          );
        }
        if (hasOfficialToolCall && /截断|待补齐|抓包片段|先返回|先给|暂不可写|占位|未携带/.test(response.reply ?? "") && attempt < PLANNING_RETRY_LIMIT) {
          throw new MiniMaxServiceError(
            "invalid_model_output",
            `${providerLabel(config)} 当前返回尚未落库，正在重试。`,
            typeof response.reply === "string" ? response.reply : undefined,
          );
        }
        if (!hasOfficialToolCall && hasAnyToolCall && hasWritablePatch && attempt === 0) {
          throw new MiniMaxServiceError(
            "invalid_model_output",
            `${providerLabel(config)} 返回的工具签名异常，请重试。`,
            typeof response.reply === "string" ? response.reply : undefined,
          );
        }
        if (!hasOfficialToolCall && hasAnyToolCall && hasRealActionHint && isLastAttempt && attempt > 0) {
          throw new MiniMaxServiceError(
            "invalid_model_output",
            `${providerLabel(config)} 返回的工具签名异常，请重试。`,
            typeof response.reply === "string" ? response.reply : undefined,
          );
        }
        if (hasOfficialToolCall && !hasWritablePatch && /重试|暂缺|仍未/.test(response.reply ?? "") && attempt < PLANNING_RETRY_LIMIT) {
          throw new MiniMaxServiceError(
            "invalid_model_output",
            `${providerLabel(config)} 当前返回尚未落库，正在重试。`,
            typeof response.reply === "string" ? response.reply : undefined,
          );
        }
      }
      if (requireActionHint && !requiresWritablePatch && !isStructured) {
        if (!hasFallbackReply) {
          throw new MiniMaxServiceError(
            "invalid_model_output",
            `${providerLabel(config)} 未返回可写入的产品方案，请重试。`,
            typeof response.reply === "string" ? response.reply : undefined,
          );
        }
      }
      if (requireActionHint && !requiresWritablePatch && isStructured && !hasActionHint) {
        if (!isLastAttempt) {
          throw new MiniMaxServiceError(
            "invalid_model_output",
            `${providerLabel(config)} 未返回可写入的产品方案，请重试。`,
            typeof response.reply === "string" ? response.reply : undefined,
          );
        }
      }
      logInfo("[AI] planning request completed", {
        provider: config.provider ?? "minimax",
        model: config.model,
        elapsedMs: Date.now() - attemptStartedAt,
        attempt,
        traceId,
      });
      return response;
    } catch (error) {
      const serviceError = error instanceof MiniMaxServiceError ? error : miniMaxProviderError(config, error);
      lastError = serviceError;
      const canRetry = decideRetry(serviceError.code, attempt);
      logWarn("[AI] planning request attempt failed", {
        provider: config.provider ?? "minimax",
        model: config.model,
        attempt,
        canRetry,
        elapsedMs: Date.now() - attemptStartedAt,
        error: serviceError.message,
      });
      if (!canRetry) break;
      lastRetryReason = (serviceError.details ?? serviceError.message ?? "").trim().replace(/\s+/g, " ").slice(0, 180);
    }
  }
  logError("[AI] planning request failed", {
    provider: config.provider ?? "minimax",
    model: config.model,
    elapsedMs: Date.now() - startedAt,
    error: lastError instanceof Error ? lastError.message : "unknown",
  });
  throw lastError ?? new MiniMaxServiceError("invalid_model_output", `${providerLabel(config)} 未返回可写入的产品方案，请重试。`);
}
