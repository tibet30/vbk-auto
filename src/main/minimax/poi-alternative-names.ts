// 景点在 VBK 里按原名查不到时，让 AI 结合当天路线与产品目的地，给出同一地点的其他常用名称。
import { z } from "zod";
import { gatewayAttributionFields } from "../ai/product-attribution.js";
import { logAIPrompt } from "../ai/prompt-log.js";
import { logInfo, logWarn } from "../../shared/log-timestamp.js";
import type { AiUsageEvent } from "../../shared/contracts-ai-usage.js";
import { MiniMaxServiceError } from "./minimax-constants.js";
import { createWithBudgetRetry } from "./length-retry.js";
import {
  createMiniMaxClient,
  disambiguationTimeout,
  emitMiniMaxUsage,
  miniMaxProviderError,
  miniMaxServiceTier,
  providerLabel,
  type MiniMaxConfig,
} from "./minimax-runtime.js";

const MAX_NAMES = 3;

const outcomeSchema = z.object({ names: z.array(z.string()), reasoning: z.string().optional() });

const tool = {
  type: "function" as const,
  function: {
    name: "submit_poi_names",
    description: "提交同一地点在旅游平台里可能使用的其他名称；原名不是真实地点或没有把握时 names 为空数组。",
    parameters: {
      type: "object",
      required: ["names", "reasoning"],
      properties: {
        names: { type: "array", maxItems: MAX_NAMES, items: { type: "string" } },
        reasoning: { type: "string" },
      },
    },
  },
};

const SYSTEM_PROMPT = `你是旅游产品运营助手。用户行程里的一个景点在 VBK 景点库里按原名没有查到。请结合产品目的地、当天原路线和景点描述，判断它指的是哪一个真实地点，再给出同一个地点在中文旅游平台里可能登记的其他名称：官方中文名、不同译法或简称全称、更常用的叫法，必要时是它所在的更知名景区的名称。
硬性要求：
1. 只能是同一个地点：不得换成另一个景点，也不得因为主题相近或位置相邻就改选别的景点。
2. 名称必须是真实存在、能在平台里搜到的景点名；不要给酒店、车站、机场、集合点，也不要给带解释的句子。
3. 不要重复 tried 里已经搜过的名称，不要输出 POI 编号。
4. 原名看起来不是真实地点、或结合路线仍无法确定指的是哪里时，names 返回空数组并在 reasoning 里说明，不要硬凑。
最多 ${MAX_NAMES} 个，按最可能被平台收录的顺序排列。只能调用 submit_poi_names 工具。`;

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function spotDescription(product: Json, desired: string): string | null {
  for (const day of Array.isArray(product.itinerary) ? product.itinerary : []) {
    for (const spot of Array.isArray(record(day).spots) ? record(day).spots as unknown[] : []) {
      if (text(record(spot).name) === desired) return text(record(spot).description) || null;
    }
  }
  return null;
}

export async function proposePoiAlternativeNames(
  config: MiniMaxConfig,
  input: {
    desired: string;
    product: Json;
    context: Json;
    tried: string[];
    usage?: { localProductId: string; productName?: string; stage?: string; onEvent?: (event: AiUsageEvent) => void };
  },
): Promise<string[]> {
  const label = providerLabel(config);
  if (!config.apiKey) throw new MiniMaxServiceError("provider_not_configured", `请先配置 ${label} API Key。`);
  const startedAt = Date.now();
  const basic = record(input.product.basicInfo);
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: JSON.stringify({
      desired: input.desired,
      tried: input.tried,
      destination: basic.destination ?? basic.destinationCity ?? null,
      destinationCity: basic.destinationCity ?? null,
      province: basic.province ?? null,
      userIdea: text(basic.userIdea) || null,
      spotDescription: spotDescription(input.product, input.desired),
      ...input.context,
    }) },
  ];
  try {
    logAIPrompt({ entry: "MiniMax.proposePoiNames", provider: config.provider ?? "minimax", model: config.model, messages });
    const client = createMiniMaxClient(config, disambiguationTimeout());
    const response = await createWithBudgetRetry(512, (budget) => client.chat.completions.create({
      model: config.model,
      messages,
      max_completion_tokens: budget,
      temperature: 0.2,
      tools: [tool],
      tool_choice: { type: "function", function: { name: "submit_poi_names" } },
      thinking: { type: "disabled" },
      service_tier: miniMaxServiceTier(),
      ...gatewayAttributionFields(config.provider, {
        ...(input.usage?.localProductId ? { productId: input.usage.localProductId } : {}),
        ...(input.usage?.productName ? { productName: input.usage.productName } : {}),
        source: "planning",
      }),
    } as never));
    emitMiniMaxUsage(config, input.usage, "planning.resolvePoiName", input.usage?.stage ?? "poiNames", Date.now() - startedAt, response);
    const call = response.choices[0]?.message.tool_calls?.find((item) => "function" in item && item.function.name === "submit_poi_names");
    if (!call || !("function" in call)) throw new MiniMaxServiceError("invalid_model_output", `${label} 未返回景点名称。`);
    let value: unknown;
    try { value = JSON.parse(call.function.arguments); }
    catch { throw new MiniMaxServiceError("invalid_model_output", `${label} 返回的景点名称不是合法 JSON。`); }
    const parsed = outcomeSchema.safeParse(value);
    if (!parsed.success) throw new MiniMaxServiceError("invalid_model_output", `${label} 返回的景点名称不合法。`);
    const skip = new Set([input.desired, ...input.tried].map((name) => name.replace(/\s+/gu, "")));
    const names = [...new Set(parsed.data.names.map((name) => name.trim()).filter((name) => name && !skip.has(name.replace(/\s+/gu, ""))))].slice(0, MAX_NAMES);
    logInfo("[AI] poi alternative names", { desired: input.desired, names, reasoning: parsed.data.reasoning ?? null, elapsedMs: Date.now() - startedAt });
    return names;
  } catch (error) {
    const serviceError = miniMaxProviderError(config, error);
    emitMiniMaxUsage(config, input.usage, "planning.resolvePoiName", input.usage?.stage ?? "poiNames", Date.now() - startedAt, undefined, serviceError);
    logWarn("[AI] poi alternative names failed", { desired: input.desired, errorCode: serviceError.code, elapsedMs: Date.now() - startedAt });
    throw serviceError;
  }
}
