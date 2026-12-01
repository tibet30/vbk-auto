/** 从本地产品库读取请求归因；产品不存在时只保留产品 id 与来源标记。 */

import { attributionFields, type AiAttribution, type AiAttributionSource } from "../../shared/ai-attribution.js";

export interface AttributionProductLookup {
  getProduct(id: string): { name?: string } | undefined;
}

export function productAttribution(
  db: AttributionProductLookup,
  localProductId: string,
  source: AiAttributionSource,
): AiAttribution {
  const name = db.getProduct(localProductId)?.name?.trim();
  return {
    productId: localProductId,
    ...(name ? { productName: name } : {}),
    source,
  };
}

export function gatewayAttributionFields(
  provider: string | undefined,
  attribution: AiAttribution | undefined,
): Record<string, string> {
  return provider === "minimax" ? attributionFields(attribution) : {};
}
