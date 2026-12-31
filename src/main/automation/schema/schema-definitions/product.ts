// 定义产品录入和运营复核数据的结构校验。

import { z } from "zod";
import { commercialSchema } from "./commercial.js";
import { itineraryDaySchema } from "./itinerary.js";
import { operationsSchema } from "./operations.js";
import { presentationSchema } from "./presentation.js";

export const manualReviewSchema = z.object({
  itinerarySpotRemovals: z.array(z.object({
    day: z.number().int().positive(),
    name: z.string().min(1),
    removedAt: z.string().min(1),
    groupKey: z.string().min(1).optional(),
    poiName: z.string().min(1).optional(),
    poiId: z.number().int().positive().optional(),
    spotId: z.string().regex(/^sp_[0-9a-f]{12}$/).optional(),
  }).strict()).default([]),
  itinerarySpotKinds: z.array(z.object({
    day: z.number().int().positive(),
    name: z.string().min(1),
    kind: z.enum(["attraction", "free", "other"]),
    setAt: z.string().min(1),
    spotId: z.string().regex(/^sp_[0-9a-f]{12}$/).optional(),
  }).strict()).default([]),
}).strict();

export const productSchema = z
  .object({
    sales: z.object({
      productType: z.enum(["domesticShort", "domesticLong"]),
      productForm: z.enum([
        "groupTour",
        "semiSelfGuided",
        "privateTour",
        "freeTravel",
      ]),
      operatorSplitGroup: z.boolean().optional(),
      splitGroup: z.boolean().default(false),
      squareGroup: z.boolean().default(false),
      maxGroupSize: z.number().int().min(2).max(50).optional(),
      guideIncluded: z.boolean().default(true),
    }),
    basicInfo: z.object({
      supplierProductName: z.string().min(2).max(400),
      supplierProductCode: z.string().max(100),
      subtitle: z.string().min(2).max(80),
      days: z.number().int().min(1).max(60),
      nights: z.number().int().min(0).max(59),
      meetingCity: z.string().min(1),
      destinationCity: z.string().min(1),
      province: z.string().min(1),
      selectedCities: z.array(z.object({
        cityId: z.number().int().positive(), cityName: z.string().min(1),
        provinceName: z.string().min(1), countryName: z.string().min(1),
      }).strict()).optional(),
      operationNotes: z.string().min(1),
      userIdea: z.string().max(1000).default(""),
      ideaOptimization: z.object({
        optimizedIdea: z.string().min(1).max(1000),
        originalIdea: z.string().min(1).max(1000),
        preservedItems: z.array(z.string().min(1).max(160)).max(20),
        changes: z.array(z.object({
          before: z.string().min(1).max(240), after: z.string().min(1).max(240),
          reason: z.string().min(1).max(160),
        }).strict()).max(20),
        recommendations: z.array(z.string().min(1).max(160)).max(20),
        warnings: z.array(z.string().min(1).max(160)).max(20),
        sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        provider: z.string().min(1).max(80),
        model: z.string().min(1).max(160),
        optimizedAt: z.string().min(1).max(60),
      }).strict().optional(),
    }),
    presentation: presentationSchema.optional(),
    operations: operationsSchema.optional(),
    commercial: commercialSchema.optional(),
    manualReview: manualReviewSchema.optional(),
    itinerary: z.array(itineraryDaySchema).min(1),
  })
  .superRefine((product, ctx) => {
    if (product.basicInfo.nights > product.basicInfo.days) {
      ctx.addIssue({
        code: "custom",
        path: ["basicInfo", "nights"],
        message: "晚数不能大于天数",
      });
    }
    if (product.itinerary.length !== product.basicInfo.days) {
      ctx.addIssue({
        code: "custom",
        path: ["itinerary"],
        message: "行程条目数必须与行程天数一致",
      });
    }
  });
