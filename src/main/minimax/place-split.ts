// 把写成「国家名+州省名」、只写州名或别称的省份交给 AI 判断它属于哪个国家；判断是否可信由调用方用 VBK 的数据去核对。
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

export interface PlaceSplitInput {
  text: string;
  country: string;
  region: string;
  destination: string;
  userIdea: string;
  usage?: { localProductId: string; productName?: string; stage?: string; onEvent?: (event: AiUsageEvent) => void };
}

const outcomeSchema = z.object({ country: z.string(), region: z.string().optional(), reasoning: z.string().optional() });

const SYSTEM_PROMPT = "你是旅游产品运营助手。产品的「省份」字段按约定境外应只填国家名，但这里可能写成了「国家名+州名」、只写了州名或别称。"
  + "VBK 平台里目的地城市所在的国家是 expectedCountry，所在州或区域是 expectedRegion。请判断 text 指的是不是 expectedCountry 本身，或是它下面的州、省、区域。"
  + "是就把 country 填成 expectedCountry；text 指的是别的国家、国内省份，或无法确定时，country 返回空字符串，不要硬判。只能调用 submit_place_split 工具。";

export async function splitCountryFromPlace(config: MiniMaxConfig, input: PlaceSplitInput): Promise<string | undefined> {
  const label = providerLabel(config);
  if (!config.apiKey) throw new MiniMaxServiceError("provider_not_configured", `请先配置 ${label} API Key。`);
  const startedAt = Date.now();
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: JSON.stringify({ text: input.text, expectedCountry: input.country, expectedRegion: input.region, destination: input.destination, userIdea: input.userIdea }) },
  ];
  const stage = input.usage?.stage ?? "inputProbeProvinceSplit";
  try {
    logAIPrompt({ entry: "MiniMax.splitPlaceName", provider: config.provider ?? "minimax", model: config.model, messages });
    const client = createMiniMaxClient(config, disambiguationTimeout());
    const response = await createWithBudgetRetry(512, (budget) => client.chat.completions.create({
      model: config.model,
      messages,
      max_completion_tokens: budget,
      temperature: 0,
      tools: [{
        type: "function",
        function: {
          name: "submit_place_split",
          description: "提交拆分结果：国家部分与下级行政区部分；无法确定时 country 为空字符串。",
          parameters: {
            type: "object", required: ["country", "region"],
            properties: { country: { type: "string" }, region: { type: "string" }, reasoning: { type: "string" } },
          },
        },
      }],
      tool_choice: { type: "function", function: { name: "submit_place_split" } },
      thinking: { type: "disabled" },
      service_tier: miniMaxServiceTier(),
      ...gatewayAttributionFields(config.provider, {
        ...(input.usage?.localProductId ? { productId: input.usage.localProductId } : {}),
        ...(input.usage?.productName ? { productName: input.usage.productName } : {}),
        source: "planning",
      }),
    } as never));
    emitMiniMaxUsage(config, input.usage, "planning.resolveCity", stage, Date.now() - startedAt, response);
    const call = response.choices[0]?.message.tool_calls?.find((item) => "function" in item && item.function.name === "submit_place_split");
    if (!call || !("function" in call)) throw new MiniMaxServiceError("invalid_model_output", `${label} 未返回地名拆分结果。`);
    const parsed = outcomeSchema.safeParse(JSON.parse(call.function.arguments));
    if (!parsed.success) throw new MiniMaxServiceError("invalid_model_output", `${label} 返回的地名拆分结果不合法。`);
    return parsed.data.country.trim() || undefined;
  } catch (error) {
    const serviceError = miniMaxProviderError(config, error);
    emitMiniMaxUsage(config, input.usage, "planning.resolveCity", stage, Date.now() - startedAt, undefined, serviceError);
    throw serviceError;
  }
}
