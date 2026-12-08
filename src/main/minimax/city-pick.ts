// 住宿城市在 VBK 城市库里查不到时，让 AI 结合原文只在 VBK 返回的候选城市里选一个；候选之外的答案一律当作没选。
import { z } from "zod";
import { gatewayAttributionFields } from "../ai/product-attribution.js";
import { logAIPrompt } from "../ai/prompt-log.js";
import type { AiUsageEvent } from "../../shared/contracts-ai-usage.js";
import { MiniMaxServiceError } from "./minimax-constants.js";
import { createWithBudgetRetry } from "./length-retry.js";
import {
  createMiniMaxClient, disambiguationTimeout, emitMiniMaxUsage, miniMaxProviderError, miniMaxServiceTier, providerLabel,
  type MiniMaxConfig,
} from "./minimax-runtime.js";

export interface CityPickCandidate {
  cityId: number;
  cityName: string;
  provinceName: string;
  countryName: string;
}

export interface CityPickInput {
  field: string;
  value: string;
  userIdea: string;
  candidates: CityPickCandidate[];
  usage?: { localProductId: string; productName?: string; stage?: string; onEvent?: (event: AiUsageEvent) => void };
}

const NONE = 0;
const outcomeSchema = z.object({ cityId: z.number().int(), reasoning: z.string().optional() });

const SYSTEM_PROMPT = "你是旅游产品运营助手。产品里的一个城市字段在 VBK 城市库里查不到，下面给出 VBK 里真实存在的候选城市。"
  + "请结合用户原文判断这个字段指的是哪一个候选城市，只能从 candidates 里选 cityId。"
  + "只有原文足以确定是同一座城市（例如只是多写了「市区」、简称、别称、同城的不同写法）才选；"
  + "原文没有指向哪个候选、候选之间有歧义、或字段其实是另一座城市时，cityId 填 0，不要硬选。只能调用 submit_city_pick 工具。";

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? value as Record<string, unknown> : {});

export async function pickVbkCity(config: MiniMaxConfig, input: CityPickInput): Promise<number | undefined> {
  const label = providerLabel(config);
  if (!config.apiKey) throw new MiniMaxServiceError("provider_not_configured", `请先配置 ${label} API Key。`);
  const startedAt = Date.now();
  const ids = input.candidates.map((item) => item.cityId);
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: JSON.stringify({ field: input.field, value: input.value, userIdea: input.userIdea, candidates: input.candidates }) },
  ];
  const stage = input.usage?.stage ?? "inputProbeCityPick";
  try {
    logAIPrompt({ entry: "MiniMax.pickVbkCity", provider: config.provider ?? "minimax", model: config.model, messages });
    const client = createMiniMaxClient(config, disambiguationTimeout());
    const response = await createWithBudgetRetry(512, (budget) => client.chat.completions.create({
      model: config.model,
      messages,
      max_completion_tokens: budget,
      temperature: 0,
      tools: [{
        type: "function",
        function: {
          name: "submit_city_pick",
          description: "提交选中的候选城市 cityId；无法确定时填 0。",
          parameters: {
            type: "object", required: ["cityId"],
            properties: { cityId: { type: "integer", enum: [NONE, ...ids] }, reasoning: { type: "string" } },
          },
        },
      }],
      tool_choice: { type: "function", function: { name: "submit_city_pick" } },
      thinking: { type: "disabled" },
      service_tier: miniMaxServiceTier(),
      ...gatewayAttributionFields(config.provider, {
        ...(input.usage?.localProductId ? { productId: input.usage.localProductId } : {}),
        ...(input.usage?.productName ? { productName: input.usage.productName } : {}),
        source: "planning",
      }),
    } as never));
    emitMiniMaxUsage(config, input.usage, "planning.resolveCity", stage, Date.now() - startedAt, response);
    const call = response.choices[0]?.message.tool_calls?.find((item) => "function" in item && item.function.name === "submit_city_pick");
    if (!call || !("function" in call)) throw new MiniMaxServiceError("invalid_model_output", `${label} 未返回城市选择。`);
    const parsed = outcomeSchema.safeParse(record(JSON.parse(call.function.arguments)));
    if (!parsed.success) throw new MiniMaxServiceError("invalid_model_output", `${label} 返回的城市选择不合法。`);
    return ids.includes(parsed.data.cityId) ? parsed.data.cityId : undefined;
  } catch (error) {
    const serviceError = miniMaxProviderError(config, error);
    emitMiniMaxUsage(config, input.usage, "planning.resolveCity", stage, Date.now() - startedAt, undefined, serviceError);
    throw serviceError;
  }
}
