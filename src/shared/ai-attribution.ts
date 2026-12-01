/** AI 请求的产品归因字段：随请求体上报网关，供后台按用户、产品、来源聚合用量。 */

export type AiAttributionSource =
  | "planning"
  | "chat"
  | "workspace"
  | "idea-optimize"
  | "document-chat"
  | "connection-test";

export interface AiAttribution {
  productId?: string;
  productName?: string;
  source?: AiAttributionSource;
}

export function attributionFields(attribution: AiAttribution | undefined): Record<string, string> {
  const fields: Record<string, string> = {};
  if (attribution?.productId) fields.productId = attribution.productId;
  if (attribution?.productName) fields.productName = attribution.productName;
  if (attribution?.source) fields.source = attribution.source;
  return fields;
}
