// 校验进入主进程业务处理器的 IPC 参数。
import { z } from "zod";
import type { CreateProductInput } from "../../shared/contracts.js";
import { PRODUCT_FORMS } from "../../shared/product-form.js";
import { cloudCommandSchema } from "../memory/cloud-schema.js";

const localProductIdSchema = z.string().trim().min(1).max(160)
  .regex(/^[A-Za-z0-9._:-]+$/, "产品 ID 含非法字符");
const shortTextSchema = z.string().trim().min(1).max(300);
const automationPhaseSchema = z.enum([
  "basic",
  "presentation",
  "itinerary",
  "package",
  "pricingInventory",
  "terms",
  "hotelResource",
  "vehicleResource",
  "trafficLine",
  "preflight",
  "saleControl",
]);
const planningMajorStageSchema = z.enum(["foundation", "itinerary", "completion"]);
const workflowTaskRetryModeSchema = z.enum(["from_error", "from_start"]);
const memoryScopeSchema = z.enum(["global", "product"]);
const memoryStatusSchema = z.enum(["active", "pending", "inactive", "archived", "superseded"]);
const memoryIdSchema = z.string().trim().min(1).max(120);
const memoryInputSchema = z.object({
  scopeType: memoryScopeSchema.optional(),
  scopeKey: z.string().trim().min(1).max(200).optional(),
  topic: z.string().trim().min(1).max(80),
  content: z.string().trim().min(1).max(1000),
  preferenceKey: z.string().trim().min(1).max(80).optional(),
  conditions: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
  status: memoryStatusSchema.optional(),
  sourceKind: z.string().trim().min(1).max(80).optional(),
  sourceEventId: z.string().trim().min(1).max(160).optional(),
  taskId: z.string().trim().min(1).max(160).optional(),
  rawExcerpt: z.string().trim().min(1).max(1200).optional(),
}).strict();
const memoryFilterSchema = z.object({
  status: z.array(memoryStatusSchema).max(5).optional(),
  scopeType: memoryScopeSchema.optional(),
  scopeKey: z.string().trim().min(1).max(200).optional(),
  includeInactive: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
  order: z.enum(["updated", "evidence"]).optional(),
}).strict();
const memoryPatchSchema = z.object({
  topic: z.string().trim().min(1).max(80).optional(),
  preferenceKey: z.string().trim().min(1).max(80).optional(),
  content: z.string().trim().min(1).max(1000).optional(),
  conditions: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
  status: memoryStatusSchema.optional(),
  supersededBy: z.string().trim().min(1).max(120).optional(),
}).strict();
const memorySettingsSchema = z.object({
  autoCapture: z.boolean().optional(),
  scopeKey: z.string().trim().min(1).max(200).nullable().optional(),
}).strict();
const productCreateShape = {
  destination: z.string().trim().min(1).max(100),
  days: z.number().int().min(2).max(60),
  productForm: z.enum(PRODUCT_FORMS),
  operatorSplitGroup: z.boolean().optional(),
  userIdea: z.string().max(1000).optional(),
  ideaSource: z.enum(["manual", "document"]).optional(),
  autoConfirm: z.boolean().optional(),
  ideaOptimization: z.object({
    optimizedIdea: z.string().trim().min(1).max(1000),
    originalIdea: z.string().trim().min(1).max(1000),
    preservedItems: z.array(z.string().trim().min(1).max(160)).max(20),
    changes: z.array(z.object({
      before: z.string().trim().min(1).max(240),
      after: z.string().trim().min(1).max(240),
      reason: z.string().trim().min(1).max(160),
    }).strict()).max(20),
    recommendations: z.array(z.string().trim().min(1).max(160)).max(20),
    warnings: z.array(z.string().trim().min(1).max(160)).max(20),
    sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    provider: z.string().trim().min(1).max(80),
    model: z.string().trim().min(1).max(160),
    optimizedAt: z.iso.datetime(),
  }).strict().optional(),
} satisfies Record<keyof CreateProductInput, z.ZodType>;
const productCreateSchema = z.object(productCreateShape).strict();

const MEMORY_MANAGEMENT_CHANNELS = new Set([
  "memory:list", "memory:update", "memory:disable", "memory:delete", "memory:settings",
]);

const PRODUCT_ID_FIRST_CHANNELS = new Set([
  'workspace:get',
  "products:get", "products:delete", "products:readiness", "products:updateReviewField", "products:updateProductJson",
  "ai:send", "ai:regenerate",
  "research:accept", "research:refreshIssues", "research:vehicleResource", "research:hotelResource",
  "automation:start", "automation:stop", "automation:retry", "automation:retryPhase", "automation:retryOnePhase",
  "planning:start", "planning:resume", "planning:state", "planning:rerunMajorStage", "planning:acceptItineraryAndRerunCompletion",
  "workflowTasks:get", "workflowTasks:abandon", "workflowTasks:resume",
  "agent:get", "agent:send", "agent:repairIllegalKeywords", "agent:respond", "agent:approve", "agent:createTrafficChildren", "agent:pause", "agent:resume", "agent:abandon",
  "memory:saveExplicit", "memory:get", "memory:maintenance",
]);

function parse<T>(channel: string, label: string, schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(`[ipc] invalid arguments: channel=${channel} field=${label}`);
  }
  return result.data;
}

function assertPlainObject(channel: string, label: string, value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`[ipc] invalid arguments: channel=${channel} field=${label}`);
  }
}

export function validateIpcArguments(channel: string, args: unknown[]): void {
  if (channel === "memory:cloud") parse(channel, "command", z.tuple([cloudCommandSchema]), args);
  if (MEMORY_MANAGEMENT_CHANNELS.has(channel)) {
    parse(channel, "localProductId", localProductIdSchema.nullable(), args[0]);
  }
  if (PRODUCT_ID_FIRST_CHANNELS.has(channel) || channel === "cover:generate") {
    parse(channel, "localProductId", localProductIdSchema, args[0]);
  }

  if (channel === "document:extract") {
    parse(channel, "name", z.string().min(1).max(255), args[0]);
    parse(channel, "bytes", z.instanceof(Uint8Array).refine(bytes => bytes.byteLength > 0 && bytes.byteLength <= 10 * 1024 * 1024), args[1]);
  }
  if (channel === "document:discuss") {
    parse(channel, "input", z.object({
      documentText: z.string().trim().min(1).max(60000),
      messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) }).strict()).max(60),
      brief: z.object({ destination: z.string().max(100), productForm: z.union([z.enum(PRODUCT_FORMS), z.literal("")]), days: z.number().int().min(2).max(60).nullable(), userIdea: z.string().max(1000) }).strict(),
    }).strict(), args[0]);
  }

  if (channel === "products:create") {
    parse(channel, "input", productCreateSchema, args[0]);
  }
  if (channel === "ai:optimizeProductIdea") {
    parse(channel, "input", z.object({
      destination: z.string().trim().min(1).max(100),
      days: z.number().int().min(2).max(60),
      productForm: z.enum(PRODUCT_FORMS),
      userIdea: z.string().trim().min(1).max(1000),
    }).strict(), args[0]);
  }
  if (channel === "products:updateProductJson") {
    parse(channel, "json", z.string().min(2).max(2_000_000), args[1]);
  }
  if (channel === "ai:send") parse(channel, "content", z.string().trim().min(1).max(6000), args[1]);
  if (channel === "agent:send") parse(channel, "content", z.string().trim().min(1).max(6000), args[1]);
  if (channel === "agent:repairIllegalKeywords") {
    parse(channel, "input", z.object({
      content: z.string().trim().min(1).max(6000),
      keywords: z.array(shortTextSchema).max(50),
      affectedPaths: z.array(shortTextSchema).max(80),
    }).strict(), args[1]);
  }
  if (channel === "agent:respond") parse(channel, "response", z.object({ requestId: shortTextSchema, answers: z.record(z.string(), z.union([z.string().max(3000), z.array(z.string().max(1000)).max(20)])).refine((value) => Object.keys(value).length <= 20) }).strict(), args[1]);
  if (channel === "agent:approve") parse(channel, "response", z.object({ approvalId: shortTextSchema, productVersion: z.string().regex(/^[a-f0-9]{64}$/), trafficRouteReviewAuthorized: z.boolean().optional(), generateTrafficChildren: z.boolean().optional(), itineraryReviewUnlockAuthorized: z.boolean().optional() }).strict(), args[1]);
  if (channel === "agent:createTrafficChildren") parse(channel, "routeReviewAuthorized", z.boolean(), args[1]);
  if (channel === "ai:regenerate") parse(channel, "field", shortTextSchema, args[1]);
  if (channel === "workflowTasks:resume") parse(channel, "mode", workflowTaskRetryModeSchema, args[1]);
  if (channel === "memory:saveExplicit") parse(channel, "input", memoryInputSchema, args[1]);
  if (channel === "memory:list" && args[1] !== undefined) parse(channel, "filter", memoryFilterSchema, args[1]);
  if (["memory:get", "memory:disable", "memory:delete"].includes(channel)) parse(channel, "id", memoryIdSchema, args[1]);
  if (channel === "memory:update") {
    parse(channel, "id", memoryIdSchema, args[1]);
    parse(channel, "patch", memoryPatchSchema, args[2]);
  }
  if (channel === "memory:settings" && args[1] !== undefined) parse(channel, "settings", memorySettingsSchema, args[1]);

  if (channel === "automation:retryPhase" || channel === "automation:retryOnePhase") {
    parse(channel, "phase", automationPhaseSchema, args[1]);
  }
  if (channel === "planning:rerunMajorStage") parse(channel, "stage", planningMajorStageSchema, args[1]);
  if (channel === "browser:status" && args[0] !== undefined) parse(channel, "refresh", z.boolean(), args[0]);
  if (channel === "browser:setVisible") parse(channel, "visible", z.boolean(), args[0]);
  if (channel === "browser:setBounds") {
    parse(channel, "bounds", z.object({
      x: z.number().int().min(-10_000).max(20_000),
      y: z.number().int().min(-10_000).max(20_000),
      width: z.number().int().min(0).max(20_000),
      height: z.number().int().min(0).max(20_000),
    }).strict(), args[0]);
  }
  if (channel === "browser:navigate") parse(channel, "url", z.url().max(2048), args[0]);

  if (["poi:suggest", "poi:suggestDetail", "poi:suggestDemo", "contacts:suggestPoi"].includes(channel)) {
    parse(channel, "keyword", z.string().trim().max(200), args[0]);
  }
  if (["browser:switchAccount", "browser:forgetAccount"].includes(channel)) {
    parse(channel, "accountKey", shortTextSchema, args[0]);
  }
  if (["accounts:getFixedInfo", "accounts:saveFixedInfo", "accounts:providerIdFor"].includes(channel)) {
    parse(channel, "accountName", shortTextSchema, args[0]);
  }
  if (channel === "contacts:listProviderContactCards") {
    parse(channel, "providerId", z.number().int().positive(), args[0]);
    if (args[1] !== undefined) parse(channel, "searchKeyword", z.string().max(200), args[1]);
  }

  if (["settings:listModels", "settings:save", "settings:test", "products:updateReviewField"].includes(channel)) {
    assertPlainObject(channel, "input", channel === "products:updateReviewField" ? args[1] : args[0]);
  }
  if (channel === "appAuth:login") {
    parse(channel, "input", z.object({
      phone: z.string().regex(/^1\d{10}$/),
      password: z.string().min(1).max(256),
      captchaId: z.string().trim().min(1).max(128),
      captchaCode: z.string().trim().min(1).max(8),
    }).strict(), args[0]);
  }
  if (channel === "appAuth:switchAccount") {
    parse(channel, "userId", z.number().int().positive(), args[0]);
  }
  if (channel.startsWith("cover:")) {
    if (!new Set(["cover:listManualCovers", "cover:generate"]).has(channel)) assertPlainObject(channel, "input", args[0]);
  }
}
