// 定义携程自动录入各阶段所需的字段与准备检查。

import { HOTEL_TIER_VALUES } from "../../../shared/hotel-tiers.js";
import { usesPlatformHotelRules, validPlatformHotelRules, platformHotelRulesRequired } from "../../../shared/platform-hotel-rules.js";
import { hasSatisfiedVehicleResource } from "../../../shared/research-task-satisfaction.js";
import { operatorSmallGroupChoice, smallGroupSettingsValid } from "../../../shared/operator-small-group.js";
import { productNeedsVehicleResource, requiresGuide } from "../../../shared/product-form.js";
import {
  hasBoundItineraryPoi,
  hasValidCoverPoMeta,
  hasValidItinerary,
  hasValidPresentationRecommendations,
  hasValidReleaseCeiling,
  textValue,
  asObject,
} from "../automation-contract.helpers.js";

export type FieldSource =
  | "ai-planning"
  | "ai-soft"
  | "account-fixed"
  | "vbk-runtime"
  | "manual-only";

export type AutomationPhase =
  | "basic"
  | "presentation"
  | "itinerary"
  | "package"
  | "pricingInventory"
  | "terms"
  | "hotelResource"
  | "vehicleResource"
  | "trafficLine"
  | "saleControl"
  | "preflight";

export interface VbkFieldContract {
  path: string;
  label: string;
  phase: AutomationPhase;
  source: FieldSource;
  detail: string;
  check: (product: Record<string, unknown>) => boolean;
}

export const VBK_PRODUCT_FIELDS: readonly VbkFieldContract[] = [
  {
    path: "basicInfo.subtitle",
    label: "副标题",
    phase: "basic",
    source: "ai-planning",
    detail: "需由 AI 规划生成，写入 VBK 基本信息。",
    check: (product) => textValue(asObject(product.basicInfo)?.subtitle).length > 0,
  },
  {
    path: "basicInfo.province",
    label: "国家景区（省份）",
    phase: "basic",
    source: "ai-planning",
    detail: "需由 AI 规划写入，用于匹配 VBK 省份下拉。",
    check: (product) => textValue(asObject(product.basicInfo)?.province).length > 0,
  },
  {
    path: "basicInfo.operationNotes",
    label: "运营备注",
    phase: "basic",
    source: "ai-planning",
    detail: "需由 AI 规划写入，填入 VBK 运营备注。",
    check: (product) => textValue(asObject(product.basicInfo)?.operationNotes).length > 0,
  },
  {
    path: "operations.butlerContact",
    label: "管家联系人",
    phase: "basic",
    source: "account-fixed",
    detail: "需先配置账号固定信息，创建产品时注入 VBK 联系人。",
    check: (product) => {
      const operations = asObject(product.operations);
      const bookingControls = asObject(operations?.bookingControls);
      const butler = asObject(bookingControls?.butler);
      if (!butler) return false;
      return Number.isInteger(butler.contactCardId)
        && Number.isInteger(butler.providerId)
        && textValue(butler.displayName).length > 0;
    },
  },
  {
    path: "presentation.recommendation",
    label: "推荐语",
    phase: "presentation",
    source: "ai-planning",
    detail: "需由 AI 规划写入，填入 VBK 推荐语。",
    check: (product) => textValue(asObject(product.presentation)?.recommendation).length > 0,
  },
  {
    path: "presentation.features",
    label: "产品特点",
    phase: "presentation",
    source: "ai-planning",
    detail: "需由 AI 规划写入，填入 VBK 富文本。",
    check: (product) => textValue(asObject(product.presentation)?.features).length > 0,
  },
  {
    path: "presentation.recommendations",
    label: "推荐理由",
    phase: "presentation",
    source: "ai-planning",
    detail: "需 3 条；分类在白名单且不重复，文本非空。",
    check: hasValidPresentationRecommendations,
  },
  {
    path: "presentation.cover",
    label: "封面图",
    phase: "presentation",
    source: "ai-planning",
    detail: "需保存有效图库封面或人工封面；运营占位图仅可用于未提审草稿。",
    check: hasValidCoverPoMeta,
  },
  {
    path: "itinerary",
    label: "国家景区（景点 POI）",
    phase: "basic",
    source: "ai-planning",
    detail: "VBK 基本信息的国家景区与产品主标题至少需要 1 个已绑定 POI 的景点；当前行程没有任何已绑定 POI，请手动绑定一个景点 POI，或把行程里的景点改为 VBK 里能查到的真实景点。",
    check: hasBoundItineraryPoi,
  },
  {
    path: "itinerary",
    label: "每日行程",
    phase: "itinerary",
    source: "ai-planning",
    detail: "需由 AI 规划写入，包含可回读的 VBK POI。",
    check: hasValidItinerary,
  },
  {
    path: "commercial.packageName",
    label: "套餐名称",
    phase: "package",
    source: "vbk-runtime",
    detail: "套餐名称在 VBK 套餐页由自动化阶段直接写入；缺不会阻断 readiness。",
    check: () => true,
  },
  {
    path: "commercial.pricing",
    label: "套餐定价",
    phase: "pricingInventory",
    source: "vbk-runtime",
    detail: "套餐定价在 VBK 价格库存页由自动化阶段直接写入；缺不会阻断 readiness。",
    check: () => true,
  },
  {
    path: "commercial.inventory",
    label: "库存",
    phase: "pricingInventory",
    source: "vbk-runtime",
    detail: "库存由 VBK 价格库存页直接写入；缺不会阻断 readiness。",
    check: () => true,
  },
  {
    path: "commercial.terms",
    label: "条款",
    phase: "terms",
    source: "vbk-runtime",
    detail: "条款由 VBK 条款页直接写入；缺不会阻断 readiness。",
    check: () => true,
  },
  {
    path: "operations.trafficLine",
    label: "线路及交通子产品",
    phase: "trafficLine",
    source: "vbk-runtime",
    detail: "母产品条款完成后，系统按已选交通方式、已核验行程及 VBK 站点候选创建往返子产品。",
    check: (product) => {
      const trafficLine = asObject(asObject(product.operations)?.trafficLine);
      if (!trafficLine || trafficLine.enabled === false) return true;
      const variants = trafficLine.variants;
      return Array.isArray(variants)
        && variants.length > 0
        && variants.every((variant) => variant === "flightRoundTrip" || variant === "trainRoundTrip");
    },
  },
  {
    path: "commercial.release",
    label: "发布控制（publicPriceCeiling）",
    phase: "preflight",
    source: "ai-soft",
    detail: "publicPriceCeiling 由 AI 规划阶段写入；缺则按草稿态安全处理。",
    check: hasValidReleaseCeiling,
  },
  {
    path: "operations.hotelTier",
    label: "AI 规划：hotelTier 字段",
    phase: "basic",
    source: "ai-planning",
    detail: "需 AI 写入白名单 hotelTier，用于匹配 VBK 酒店档次。",
    check: (product) => {
      if (usesPlatformHotelRules(product)) return true;
      const tier = textValue(asObject(product.operations)?.hotelTier);
      return (HOTEL_TIER_VALUES as readonly string[]).includes(tier);
    },
  },
  {
    path: "operations.hotelRules", label: "平台酒店规则", phase: "hotelResource", source: "ai-planning",
    detail: "酒店规则缺失或无效：必须自动匹配三钻、四钻、五钻。住宿使用平台资源，无需准备酒店。",
    check: product => !usesPlatformHotelRules(product) || !platformHotelRulesRequired(product) || validPlatformHotelRules(asObject(product.operations)?.hotelRules),
  },
  {
    path: "operations.vehicleResource",
    label: "用车资源组",
    phase: "vehicleResource",
    source: "vbk-runtime",
    detail: "已配置用车的产品需先匹配并回填 VBK 资源组。",
    check: (product) => productNeedsVehicleResource(product) ? hasSatisfiedVehicleResource(product) : true,
  },
  {
    path: "sales.guideIncluded",
    label: "随团导游",
    phase: "basic",
    source: "manual-only",
    detail: "跟团游必须确认包含随团导游。",
    check: (product) => {
      const sales = asObject(product.sales);
      return !requiresGuide(sales?.productForm) || sales?.guideIncluded !== false;
    },
  },
  {
    path: "sales.smallGroupSettings",
    label: "拼小团配置",
    phase: "saleControl",
    source: "vbk-runtime",
    detail: "销售配置须与运营选择一致。拼小团须参加拼单广场，最大人数为 8。",
    check: product => {
      const sales = asObject(product.sales) ?? {};
      return operatorSmallGroupChoice(sales) !== undefined || smallGroupSettingsValid(sales);
    },
  },
  {
    path: "sales.operatorSplitGroup",
    label: "是否拼小团",
    phase: "saleControl",
    source: "ai-planning",
    detail: "请在规划中保存人工拼小团选择及对应的销售配置。",
    check: product => {
      const sales = asObject(product.sales) ?? {};
      return !Object.hasOwn(sales, "operatorSplitGroup")
        || (operatorSmallGroupChoice(sales) !== undefined && smallGroupSettingsValid(sales));
    },
  },
];
