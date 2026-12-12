// 将已授权的产品行程交给携程接口执行并返回录入结果。

import type { DailyDrivingProduct } from "../../../../shared/daily-driving-estimate.js";
import type { Page } from "playwright";
import { ensureItineraryApi } from "../itinerary-api.js";
import type { ProductItineraryDay, ProductOperations } from "../itinerary-api/itinerary-transform.js";

export interface FillItineraryDraftApiOptions {
  disambiguator?: unknown;
  readOnlyBeforeWrite?: boolean;
  productId?: string | number;
}

export interface FillItineraryDraftApiResult {
  savedWith: string;
  days: number;
  apiResult: unknown;
}

export interface ItineraryDraftProduct extends DailyDrivingProduct {
  itinerary?: ProductItineraryDay[];
  operations?: ProductOperations;
  productId?: string | number;
  sales?: unknown;
}

export async function fillItineraryDraftApi(
  page: Page,
  product: ItineraryDraftProduct,
  options: FillItineraryDraftApiOptions = {},
): Promise<FillItineraryDraftApiResult> {
  const productId = String(options?.productId || product?.productId || "");
  if (!productId) {
    throw new Error("行程阶段全量接口保存：产品 ID 缺失，无法继续。");
  }
  if (!Array.isArray(product?.itinerary) || product.itinerary.length === 0) {
    throw new Error("行程阶段全量接口保存：行程数组为空，无法继续。");
  }

  const apiResult = await ensureItineraryApi(page, {
    ...product,
    itinerary: product.itinerary,
  }, productId, { readOnlyBeforeWrite: options.readOnlyBeforeWrite });
  if (!apiResult?.tourInfoId) {
    throw new Error("行程阶段全量接口保存：ensureItineraryApi 未返回合法 tourInfoId。");
  }

  return {
    savedWith: "itinerary-api",
    days: product.itinerary.length,
    apiResult,
  };
}
