/**
 * MiniMax / Evolink 客户端封装（MiniMaxService）及其周边工具：
 *   - 调用聊天接口完成规划对话（reply），内置结构化输出解析与重试；
 *   - 调用诊断接口给出自动录入失败的下一步建议（diagnoseAutomationFailure）；
 *   - 在 VBK 下拉候选项本地无法精确匹配时调用消歧接口（disambiguateOption）。
 *
 * 任何 OpenAI SDK 抛出的异常都会被 providerError() 归一化为 MiniMaxServiceError，
 * 外层调用方按 errorCode 决定 retry / 回退 / 报错。
 */

import { rewritePresentationCopy } from "./presentation-copy-rewriter.js";
import { gatewayAttributionFields } from "../ai/product-attribution.js";
import { isReplayDataMissing } from "../infrastructure/replay-data-error.js";
import { rewriteItineraryCopy } from "./itinerary-copy-rewriter.js";
import { generateItineraryDayTitles as generateItineraryDayTitlesOperation } from "./itinerary-day-title-generator.js";
import { runDailyRouteStructure } from "./daily-route-structure-generator.js";
import type { ItineraryDayTitleRequest } from "../planning/itinerary-day-titles.js";
import type { ItineraryCopyRewriteRequest } from "../../shared/itinerary-copy-rewrite.js";
import type { AdvisorOutcome, AdvisorRequest, AiResponse, AiUsageEvent, DisambiguateOutcome, DisambiguateRequest } from "../../shared/contracts.js";
import { logAIPrompt } from "../ai/prompt-log.js";
import { MiniMaxServiceError } from "./minimax-constants.js";
import { runPlanningReply, type PlanningReplyInput } from "./minimax-reply.js";
import {
  createMiniMaxClient,
  emitMiniMaxUsage,
  isDeepSeek,
  miniMaxProviderError,
  providerLabel,
  replyTimeout,
  type MiniMaxConfig,
} from "./minimax-runtime.js";
import {
  diagnoseAutomationFailure as diagnoseAutomationFailureOperation,
  disambiguateOption as disambiguateOptionOperation,
  regenerateSubtitle as regenerateSubtitleOperation,
} from "./minimax-operations.js";

/**
 * MiniMax（及其兼容代理，provider="deepseek" 即 Evolink）客户端封装。
 * 负责三件事：连通性 ping、规划对话（reply）、自动化失败诊断（diagnoseAutomationFailure）、
 * 以及本地精确匹配失败时的下拉选项消歧（disambiguateOption）。每个公共方法都把 OpenAI 异常
 * 归一化为 MiniMaxServiceError 并由调用方按 code 决定下一步动作。
 */
export class MiniMaxService {
  /**
   * 构造 MiniMaxService。
   * @param config.apiKey 必须，否则调用任何方法都会抛 provider_not_configured
   * @param config.baseUrl OpenAI 兼容 baseURL
   * @param config.model 当前默认模型
   * @param config.provider "deepseek" 表示走 Evolink，否则走 MiniMax 默认参数
   */
  constructor(private readonly config: MiniMaxConfig) {}
  /** 当前 provider 是否为 DeepSeek/Evolink，用于切换 OpenAI 参数（thinking / reasoning_split 等不支持）。 */
  private get isDeepSeek() { return isDeepSeek(this.config); }
  // 错误消息中显示的 provider 名：provider 为 "deepseek" 时显示 "Evolink"，否则默认 "MiniMax"。
  private get providerLabel() { return providerLabel(this.config); }
  /**
   * 构造一个禁用自动重试的 OpenAI 客户端：单轮规划请求必须显式失败，
   * 而非被 SDK 默认重试拖到分钟级，便于上层按 code 决定续跑 / 终止。
   */
  private client(timeout: number) {
    return createMiniMaxClient(this.config, timeout);
  }

  /**
   * 用一句「ping」测试当前 apiKey / 模型是否可用；任何 OpenAI 异常都会被归一化抛出。
   * 仅用于设置页和诊断页的连接测试，不会进入主链路。
   */
  async testConnection(signal?: AbortSignal): Promise<void> {
    if (!this.config.apiKey) throw new MiniMaxServiceError("provider_not_configured", `请先填写 ${this.providerLabel} API Key。`);
    const client = this.client(20_000);
    const messages = [{ role: "user", content: "ping" }];
    try {
      logAIPrompt({
        entry: "MiniMax.testConnection",
        provider: this.config.provider ?? "minimax",
        model: this.config.model,
        messages,
      });
      const baseParams = {
        model: this.config.model,
        messages,
        max_completion_tokens: 1,
      };
      const providerParams = this.isDeepSeek ? {} : { thinking: { type: "disabled" as const } };
      await client.chat.completions.create({ ...baseParams, ...providerParams } as never, { signal });
    } catch (error) { throw miniMaxProviderError(this.config, error); }
  }

  /**
   * 主链路规划对话：以 systemPrompt + history + 用户本轮输入向 AI 请求一次结构化补全，
   * 解析得到 AiResponse（reply / patch / questions / researchTasks），期间对 invalid_model_output
   * / empty_model_output 等可重试错误最多重试 4 次；最终抛 MiniMaxServiceError。
   * 区分首版生成（强制携带 patch）与对话微调（patch 可选但仍要走结构化）。
   */
  async rewritePresentationCopy(input: { message: string; product: Record<string, unknown> }): Promise<AiResponse> {
    if (!this.config.apiKey) throw new MiniMaxServiceError("provider_not_configured", "尚未配置 AI API Key。");
    return rewritePresentationCopy(this.client(replyTimeout()), this.config.model, input);
  }

  /** 行程文案被平台判为非法关键词时的定点改写，只能返回调用方给出的命中路径。 */
  async rewriteItineraryCopy(input: ItineraryCopyRewriteRequest): Promise<AiResponse> {
    if (!this.config.apiKey) throw new MiniMaxServiceError("provider_not_configured", "尚未配置 AI API Key。");
    return rewriteItineraryCopy(this.client(replyTimeout()), this.config.model, input);
  }

  /** 为确定性投影的行程逐日生成天标题候选；采纳与否由调用方本地校验。 */
  async generateItineraryDayTitles(
    requests: ItineraryDayTitleRequest[],
    usage?: { localProductId: string; productName?: string; onEvent?: (event: AiUsageEvent) => void },
  ): Promise<Array<{ day: number; title: string }>> {
    if (!this.config.apiKey) throw new MiniMaxServiceError("provider_not_configured", "尚未配置 AI API Key。");
    const startedAt = Date.now();
    const extraParams = {
      ...(isDeepSeek(this.config) ? {} : { thinking: { type: "disabled" } }),
      ...gatewayAttributionFields(this.config.provider, {
        ...(usage?.localProductId ? { productId: usage.localProductId } : {}),
        ...(usage?.productName ? { productName: usage.productName } : {}),
        source: "planning",
      }),
    };
    try {
      logAIPrompt({ entry: "MiniMax.generateItineraryDayTitles", provider: this.config.provider ?? "minimax", model: this.config.model,
        messages: [{ role: "user", content: JSON.stringify(requests) }] });
      const result = await generateItineraryDayTitlesOperation(this.client(replyTimeout()), this.config.model, requests, { extraParams });
      emitMiniMaxUsage(this.config, usage, "planning.generateStage", "itineraryDayTitles", Date.now() - startedAt, result.response);
      return result.titles;
    } catch (error) {
      if (isReplayDataMissing(error)) throw error;
      const serviceError = miniMaxProviderError(this.config, error);
      emitMiniMaxUsage(this.config, usage, "planning.generateStage", "itineraryDayTitles", Date.now() - startedAt, undefined, serviceError);
      throw serviceError;
    }
  }

  async generateDailyRouteStructure(request: Parameters<typeof runDailyRouteStructure>[2], usage?: { localProductId: string; productName?: string; onEvent?: (event: AiUsageEvent) => void }) {
    if (!this.config.apiKey) throw new MiniMaxServiceError("provider_not_configured", "尚未配置 AI API Key。");
    return runDailyRouteStructure(this.config, this.client(replyTimeout()), request, usage);
  }
  async reply(input: PlanningReplyInput): Promise<AiResponse> {
    return runPlanningReply(this.config, input);
  }

  async diagnoseAutomationFailure(input: AdvisorRequest & {
    usage?: { localProductId: string; productName?: string; stage?: string; onEvent?: (event: AiUsageEvent) => void };
  }): Promise<AdvisorOutcome> {
    return diagnoseAutomationFailureOperation(this.config, input);
  }

  async disambiguateOption(input: DisambiguateRequest & {
    usage?: { localProductId: string; productName?: string; stage?: string; onEvent?: (event: AiUsageEvent) => void };
  }): Promise<DisambiguateOutcome> {
    return disambiguateOptionOperation(this.config, input);
  }

  async regenerateSubtitle(input: {
    product: Record<string, unknown>;
    usage?: { localProductId: string; productName?: string; onEvent?: (event: AiUsageEvent) => void };
    signal?: AbortSignal;
  }): Promise<string> {
    return regenerateSubtitleOperation(this.config, input);
  }

}
