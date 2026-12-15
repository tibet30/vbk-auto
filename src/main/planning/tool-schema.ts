// 定义规划阶段可写模块和模型工具参数约束。
import { PLATFORM_HOTEL_MODEL_TOKEN } from "../../shared/platform-hotel-rules.js";
import { ITINERARY_DAY_TITLE_FORMAT_GUIDE, ITINERARY_DAY_TITLE_MAX_LENGTH } from "../../shared/itinerary-day-title.js";
import type { PlanningStage, PlanningModule } from "../../shared/contracts-planning.js";
import { STAGE_ALLOWED_MODULES } from "./stage-contract.js";

const REASON_FIELD: Record<string, unknown> = {
  type: ["string", "null"],
  description: "状态原因（accepted 可为 null；missing / rejected 必填）",
};

const STATUS_FIELD: Record<string, unknown> = {
  type: "string",
  enum: ["accepted", "proposed", "missing", "rejected"],
};

function moduleValueJsonSchema(module: PlanningModule, recommendationCategories?: readonly string[]): Record<string, unknown> {
  switch (module) {
    case "basicInfo":
      return {
        type: "object", additionalProperties: false,
        required: ["subtitle", "province", "destinationCity", "meetingCity", "operationNotes"],
        properties: {
          subtitle: { type: "string", minLength: 2, maxLength: 40, description: "VBK 副标题，简洁中文，最多 40 个字符。" },
          province: { type: ["string", "null"], minLength: 1 },
          destinationCity: { type: ["string", "null"], description: "标准目的地城市名称；第一阶段必须填写，不得填写 POI ID" },
          meetingCity: { type: ["string", "null"], description: "接送/集合城市名称；如与目的地城市相同则填写相同城市" },
          operationNotes: { type: "string", minLength: 1 },
        },
      };
    case "presentation":
      if (!recommendationCategories?.length) throw new Error("presentation schema 缺少 VBK 实时推荐理由类别策略。");
      return {
        type: "object",
        additionalProperties: false,
        required: ["recommendationCategory", "recommendation", "recommendations", "features"],
        properties: {
          recommendationCategory: { type: "string", enum: [...recommendationCategories] },
          recommendation: { type: "string", minLength: 1 },
          recommendations: {
            type: "array", minItems: 3, maxItems: 3, description: "数组长度必须严格等于 3；只输出三条，禁止第四条或更多。",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["category", "text"],
              properties: {
                category: { type: "string", enum: [...recommendationCategories] },
                text: { type: "string", minLength: 1, description: "按平台中文2、英文1计数，30～84个平台字符；建议30～40个汉字（60～80个平台字符），写具体行程特色，不按UTF-8字节计数。" },
              },
            },
          },
          features: { type: "string", minLength: 1, description: "必须是 JSON 字符串，禁止对象、数组、AST 或 null。字符串内容为 VBK 产品特色富文本 HTML 片段：3～5 个亮点；仅允许 p/strong/em/ul/ol/li/br 标签且不得含任何属性、Markdown、链接或图片。" },
        },
      };
    case "itinerary":
      return {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["day", "title", "spots", "description", "hotel", "meals"],
          properties: {
            day: { type: "number", minimum: 1 },
            title: { type: "string", minLength: 1, maxLength: ITINERARY_DAY_TITLE_MAX_LENGTH, description: ITINERARY_DAY_TITLE_FORMAT_GUIDE },
            spots: { type: "array", minItems: 0, description: "按实际顺序排列。每个 spot.name 只能是一个可独立检索的可游览地点，组合地点必须拆分。景点 kind=attraction 必须是真实可检索 POI；明确独立自由活动用 free；航拍等独立体验用 other。机场、车站、码头、酒店、民宿、集合点和接送点不得进入 spots。接送用 activities 的 transport，餐食写 meals，住宿写 hotel。纯接送日 spots 为空，禁止凑站点；仅自由行没有景点安排的日期可 spots 为空且不写自由活动占位，其他产品形态仍需景点或接送/独立活动。free/other 不得带 POI，不能因搜索失败改类型。", items: { type: "object", additionalProperties: false, required: ["name", "kind", "poiName", "poiId"], properties: { name: { type: "string", minLength: 1 }, kind: { type: "string", enum: ["attraction", "free", "other"] }, description: { type: ["string", "null"] }, poiName: { type: ["string", "null"] }, poiId: { type: ["number", "null"], minimum: 1 }, timeOfDay: { type: "string", enum: ["morning", "afternoon"] }, relation: { type: "string", enum: ["and", "or"] } } } },
            activities: { type: "array", items: { type: "object", additionalProperties: false, required: ["time", "title", "detail", "type"], properties: { time: { type: "string" }, title: { type: "string" }, detail: { type: "string" }, type: { type: "string", enum: ["transport", "free", "other"] } } } },
            description: { type: "string", minLength: 1 },
            hotel: { type: "string", description: "住宿日填写使用携程平台酒店，自动匹配三钻、四钻、五钻酒店；无住宿日填写无当日住宿安排" },
            hotelCity: { type: "string", description: "当晚实际住宿的行政城市短名；跨城住宿逐日准确填写，不用酒店名称或民宿地点" },
            meals: { type: "string", minLength: 1 },
          },
        },
      };
    case "packageName":
      return { type: "string", minLength: 1 };
    case "pricing":
      return {
        type: "object",
        additionalProperties: false,
        required: ["currency", "adult", "child"],
        properties: {
          currency: { type: "string", enum: ["CNY"] },
          adult: { type: "number", exclusiveMinimum: 0 },
          child: { type: "number", minimum: 0 },
          cost: {
            type: "object",
            additionalProperties: false,
            required: ["adult", "child", "singleSupplement", "childBed"],
            properties: {
              adult: { type: "number", minimum: 0 },
              child: { type: "number", minimum: 0 },
              singleSupplement: { type: "number", minimum: 0 },
              childBed: { type: "number", minimum: 0 },
            },
          },
        },
      };
    case "inventory":
      return {
        type: "object",
        additionalProperties: false,
        required: ["startDate", "endDate", "dailyQuota"],
        properties: {
          startDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          endDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          dailyQuota: { type: "integer", minimum: 1 },
        },
      };
    case "terms":
      return {
        type: "object",
        additionalProperties: false,
        required: ["inclusions", "exclusions", "bookingNotes", "refundPolicy"],
        properties: {
          inclusions: { type: "string", minLength: 1 },
          exclusions: { type: "string", minLength: 1 },
          bookingNotes: { type: "string", minLength: 1 },
          refundPolicy: { type: "string", minLength: 1 },
        },
      };
    case "release":
      return {
        type: "object",
        additionalProperties: false,
        required: ["publicPriceCeiling", "publicAuditRetries"],
        properties: {
          publicPriceCeiling: { type: "number", exclusiveMinimum: 0 },
          publicAuditRetries: { type: "integer", minimum: 1, maximum: 10 },
        },
      };
    case "skeleton":
      return {
        type: "object",
        additionalProperties: false,
        required: ["hotelTier", "pickupCity", "transport", "reusePickupForDropoff", "mealsIncluded", "vehicleResource"],
        properties: {
          hotelTier: { type: "string", enum: [PLATFORM_HOTEL_MODEL_TOKEN], description: "仅返回平台自动匹配标记，逐晚城市和晚数放在行程中。" },
          pickupCity: { type: "string", minLength: 1 },
          transport: { type: "string", enum: ["charter", "shared", "none"] },
          reusePickupForDropoff: { type: "boolean" },
          mealsIncluded: { type: "boolean" },
          vehicleResource: {
            type: "object",
            additionalProperties: false,
            required: ["requestedTotalCost"],
            properties: {
              requestedTotalCost: { type: ["number", "null"], exclusiveMinimum: 0, description: "AI 估算整段行程的预计用车总成本：综合每天实际用车、跨区移动、接送和行程密度，仅供后续按总价查询 VBK 资源组；不要输出日均价，不要通过产品售价、成人价、毛利或起订人数倒推；不要填写任何资源组 ID 或供应商编码。" },
            },
          },
        },
      };
    case "researchTasks":
      return { type: "array", items: { type: "object" } };
  }
}

function moduleBranch(module: PlanningModule, recommendationCategories?: readonly string[]): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["module", "status", "value", "reason"],
    properties: {
      module: { type: "string", const: module },
      status: STATUS_FIELD,
      value: moduleValueJsonSchema(module, recommendationCategories),
      reason: REASON_FIELD,
    },
  };
}

function modulesItemsSchema(allowed: readonly PlanningModule[], recommendationCategories?: readonly string[]): Record<string, unknown> {
  const branches = allowed.map((module) => moduleBranch(module, recommendationCategories));
  if (branches.length === 1) return branches[0];
  return { oneOf: branches };
}

export function buildStageToolSchema(stage: PlanningStage, options: {
  recommendationCategories?: readonly string[];
} = {}): {
  type: "function";
  function: {
    name: string;
    description: string;
    strict: true;
    parameters: Record<string, unknown>;
  };
} {
  if (stage === "research") {
    return {
      type: "function",
      function: {
        name: `submit_${stage}_module`,
        description: `research 阶段由本地 deterministic 生成，AI 不应主动返回结构化产物。`,
        strict: true,
        parameters: {
          type: "object",
          additionalProperties: false,
          required: ["reply"],
          properties: {
            reply: { type: ["string", "null"], description: "可选的回复文本（不强制模型产出）" },
          },
        },
      },
    };
  }
  const allowed = STAGE_ALLOWED_MODULES[stage] as readonly PlanningModule[];
  const moduleValue = modulesItemsSchema(allowed, options.recommendationCategories);
  return {
    type: "function",
    function: {
      name: `submit_${stage}_module`,
      description: `返回 ${stage} 阶段的模块结构化 JSON；本地系统会用此 JSON 写入产品草稿。`,
      strict: true,
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["reply", "modules"],
        properties: {
          reply: { type: "string", minLength: 1, description: "给运营的中文一句话" },
          modules: {
            type: "array",
            description: "本阶段产出的模块列表",
            items: moduleValue,
          },
        },
      },
    },
  };
}
