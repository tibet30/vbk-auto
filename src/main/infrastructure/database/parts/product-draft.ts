// 构造创建产品所需的初始业务快照。
import { defaultPlatformHotelRules } from "../../../../shared/platform-hotel-rules.js";
import { randomUUID } from "node:crypto";
import type { CreateProductInput, ProductDetail } from "../../../../shared/contracts.js";
import { DEFAULT_HOTEL_TIER, inferHotelTierFromUserText } from "../../../../shared/hotel-tiers.js";
import { buildProductBriefMessageContent } from "../../../../shared/product-brief-message.js";
import { defaultCommercialInventory } from "../../../data/commercial-defaults.js";
import { creationDiagnostics } from "../../../application/product-diagnostics.js";
import { now } from "./types.js";
import { toPlatformShortLocationName } from "../../../../shared/location-short-name.js";
import { defaultDailyTransport, isProductForm, PRODUCT_FORM_LABELS } from "../../../../shared/product-form.js";
import { DEFAULT_TRAFFIC_LINE_CONFIG } from "../../../../shared/contracts-traffic-line.js";
import { operatorSmallGroupChoice, SMALL_GROUP_MAX_SIZE, withOperatorSmallGroup } from "../../../../shared/operator-small-group.js";
import { normaliseIdeaOptimizationReceipt } from "../../../../shared/product-idea-optimization.js";

export function buildProductSnapshot(input: CreateProductInput): ProductDetail {
  const id = randomUUID();
  const createdAt = now();
  const destination = toPlatformShortLocationName(input?.destination);
  if (!destination) throw new Error("请填写有效的目的地。");

  const days = Number(input.days);
  if (!Number.isInteger(days) || days < 1 || days > 60) throw new Error("天数需为 1 至 60 天的整数。");
  const productForm = input.productForm;
  if (!isProductForm(productForm)) throw new Error("请选择有效的产品形态。");
  const userIdea = typeof input.userIdea === "string" ? input.userIdea.trim() : "";
  if (userIdea.length > 1000) throw new Error("用户想法不能超过 1000 个字。");
  const ideaOptimization = normaliseIdeaOptimizationReceipt(input.ideaOptimization, userIdea);

  const formLabel = PRODUCT_FORM_LABELS[productForm];
  const nights = Math.max(0, days - 1);
  const destinationCity = destination;
  const province = "";
  const name = `${destination}${days}天${nights}晚${formLabel}`;
  const hotelTier = inferHotelTierFromUserText(userIdea) ?? DEFAULT_HOTEL_TIER;
  const choice = productForm === "groupTour" ? operatorSmallGroupChoice(input) : undefined;
  const splitGroup = choice ?? (productForm === "groupTour" || productForm === "semiSelfGuided");
  const sales = {
    productType: "domesticShort", productForm, splitGroup,
    ...(splitGroup ? { squareGroup: true, maxGroupSize: SMALL_GROUP_MAX_SIZE } : {}),
    ...(productForm === "groupTour" ? { guideIncluded: true } : {}),
  };
  const product = {
    sales: choice === undefined ? sales : withOperatorSmallGroup(sales, choice),
    basicInfo: {
      supplierProductName: name,
      supplierProductCode: "",
      destination,
      days,
      nights,
      meetingCity: destinationCity,
      destinationCity,
      subtitle: "",
      province,
      operationNotes: "",
      userIdea,
      ...(ideaOptimization ? { ideaOptimization } : {}),
    },
    operations: {
      hotelMatchingMode: "rules",
      hotelRules: defaultPlatformHotelRules(),
      hotelSource: "nonPlatform",
      hotelTier,
      mealsIncluded: false,
      pickupCity: "",
      transport: defaultDailyTransport(productForm, splitGroup),
      vehicleResource: {},
      trafficLine: structuredClone(DEFAULT_TRAFFIC_LINE_CONFIG),
    },
    commercial: { inventory: defaultCommercialInventory() },
    diagnostics: creationDiagnostics(input),
    itinerary: [],
  };
  return {
    id,
    name,
    status: "planning",
    updatedAt: createdAt,
    product,
    messages: [{
      id: randomUUID(),
      role: "user",
      content: buildProductBriefMessageContent({
        destination,
        productFormLabel: formLabel,
        days,
        nights,
        ...(userIdea ? { userIdea } : {}),
        ...(ideaOptimization ? { ideaOptimization } : {}),
      }),
      createdAt,
    }],
    researchTasks: [],
    basicInfoSaved: false,
  };
}
