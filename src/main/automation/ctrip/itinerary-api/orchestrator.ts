// 编排携程行程接口写入、校验、关联与回读。

import { estimateDailyDrive, type DailyDrivingProduct } from "../../../../shared/daily-driving-estimate.js";
import { normalisePlatformHotelProduct } from "../../../../shared/platform-hotel-rules.js";
import {
  buildReadbackExpectations,
  type ProductItineraryDay,
  type ProductOperations,
  transformItinerary,
} from "./itinerary-transform.js";
import { verifyItineraryReadback } from "./readback.js";
import { readExistingItineraryDraft, saveAssociationBeforeReadback } from "./association-save.js";
import { enrichItineraryPoiMetadata } from "./poi-metadata.js";
import { resolveStationsForItinerary } from "./stations-resolver.js";
import { isExteriorOnlyVisit } from "./visit-semantics.js";
import { projectDraftWrite } from "./draft-write-projection.js";
import { assertCheckedDraftPayload, assertDraftWritePayload } from "./draft-write-guards.js";
import { logInfo } from "../../../../shared/log-timestamp.js";
import {
  checkTourDailyStep,
  fetchTourDailyDetail,
  fetchDailyTemplateDetail,
  DEFAULT_DAILY_TEMPLATE_ID,
  fetchTourInfoId,
  saveProductTourInfoStep,
  saveTourDailyDetailStep,
} from "./steps.js";
import type { ApiPage, ItineraryApiResult } from "./transport.js";
import { linkedVersionId, linkedVersionSummary, isUnsubmittedAuditStatus, writableTourInfoVersion, assertRetainedVersion } from "./versioning.js";
import { readProductForm } from "../../../../shared/product-form.js";
import { isPrivateTourProduct } from "../../../../shared/product-form.js";
import { approvedFormalDraftSource, assertCreatedDraftRelation } from "./draft-source.js";
import { AutomationCancelledError, NonAdvisableAutomationError, WriteNotDispatchedError } from "../../automation.main/automation.main.errors.js";
import { classifyPlatformFailure } from "../../../application/platform-operation-service.js";

function writeNotYetDispatched(error: unknown): boolean {
  if (error instanceof NonAdvisableAutomationError || error instanceof AutomationCancelledError) return false;
  if ((error as { uncertainWrite?: boolean })?.uncertainWrite) return false;
  const kind = classifyPlatformFailure(error instanceof Error ? error : new Error(String(error)));
  return kind === "network_failure" || kind === "protocol_failure";
}

export async function ensureItineraryApi(
  page: ApiPage,
  product: DailyDrivingProduct & { itinerary: ProductItineraryDay[]; operations?: ProductOperations; productId?: string | number; sales?: unknown },
  productId: string,
  options: { readOnlyBeforeWrite?: boolean } = {},
): Promise<ItineraryApiResult> {
  const dispatch = { wrote: false };
  try {
    return await ensureItineraryApiImpl(page, product, productId, options, dispatch);
  } catch (error) {
    if (!dispatch.wrote && !options.readOnlyBeforeWrite && writeNotYetDispatched(error)) {
      throw new WriteNotDispatchedError(`VBK 行程录入在发出任何写请求前失败（平台零写入，可安全重试）：${error instanceof Error ? error.message : String(error)}`);
    }
    throw error;
  }
}

async function ensureItineraryApiImpl(
  page: ApiPage,
  product: DailyDrivingProduct & { itinerary: ProductItineraryDay[]; operations?: ProductOperations; productId?: string | number; sales?: unknown },
  productId: string,
  options: { readOnlyBeforeWrite?: boolean },
  dispatch: { wrote: boolean },
): Promise<ItineraryApiResult> {
  if (!Array.isArray(product?.itinerary) || !product.itinerary.length) {
    throw new Error("行程数组为空，无法走接口保存。");
  }
  product = normalisePlatformHotelProduct(product) as typeof product;
  const operations: ProductOperations = product.operations ?? {};
  const privateTour = isPrivateTourProduct(product);

  const productForm = readProductForm(product);
  if (!operations.pickupCity) {
    throw new Error("operations.pickupCity 缺失，无法解析接送站。");
  }

  const trafficLine = (operations as Record<string, unknown>).trafficLine;
  const endpointPlan = trafficLine && typeof trafficLine === "object" && !Array.isArray(trafficLine)
    ? (trafficLine as { availability?: { endpointPlan?: unknown } }).availability?.endpointPlan
    : undefined;
  const stations = await resolveStationsForItinerary(page, { pickupCity: operations.pickupCity, endpointPlan });
  if ((!stations.pickupAir && !stations.pickupTrain) || (!stations.dropoffAir && !stations.dropoffTrain)) {
    throw new Error(`接送站搜索：城市「${operations.pickupCity}」无任何可用机场/火车站候选，或未返回完整接送站候选。`);
  }

  const itinerary = product.itinerary.map((day) => ({ ...day, drivingEstimate: estimateDailyDrive(product, day) }));
  const enrichedItinerary = await enrichItineraryPoiMetadata(page, itinerary);

  const { tourInfo, emptyAssociation, templateId: relationTemplateId } =
    await fetchTourInfoId(page, productId);
  const initialCreation = emptyAssociation === true;
  let templateId = relationTemplateId;
  const formalSource = approvedFormalDraftSource(tourInfo);
  const writableVersion = writableTourInfoVersion(tourInfo)
    ?? (formalSource ? { id: formalSource, field: "tourInfoId" as const } : undefined)
    ?? (initialCreation ? { id: 0, field: "tourInfoId" as const } : undefined);
  const writableTourInfoId = writableVersion?.id;
  const previewTourInfoId = linkedVersionId(tourInfo, "previewTourInfoId");
  const formalTourInfoId = linkedVersionId(tourInfo, "tourInfoId");
  const auditTourInfoId = linkedVersionId(tourInfo, "auditTourInfoId");
  if (!writableVersion) {
    throw new WriteNotDispatchedError(`VBK 行程关联未返回独立的 draftTourInfoId 或首建未提交 previewTourInfoId；没有当前平台写入协议证据，未发送任何写请求。关联版本=${linkedVersionSummary(tourInfo)}`);
  }

  if (options.readOnlyBeforeWrite && (formalSource || initialCreation)) throw new Error("VBK 尚无独立行程草稿，不能把正式稿或空模板作为写入恢复回读。");
  if (options.readOnlyBeforeWrite) return readExistingItineraryDraft(page, productId, writableVersion.id, auditTourInfoId ?? "", { itinerary: enrichedItinerary, operations, stations, privateTour });

  let detailTourInfo: Record<string, unknown> | null;
  if (initialCreation) {
    const initial = await fetchDailyTemplateDetail(page, templateId ?? DEFAULT_DAILY_TEMPLATE_ID);
    templateId = initial.templateId;
    detailTourInfo = { template: initial.template, templateId, isNew: true, fromTourInfoId: 0 };
  } else {
    detailTourInfo = (await fetchTourDailyDetail(page, writableVersion.id)).tourInfo;
  }

  const tourDailyDescriptions = transformItinerary({
    itinerary: enrichedItinerary,
    operations,
    stations,
    privateTour,
    productForm,
  });

  const newTourInfo: Record<string, unknown> = {
    ...(detailTourInfo ?? {}),
    templateId,
    productId: Number(productId) || productId,
    tourInfoId: writableTourInfoId,

    isModify: !initialCreation,
    days: tourDailyDescriptions.length,
    tourDailyDescriptions,
  };

  const productTourInfo: Record<string, unknown> = {
    ...tourInfo,
    productId: Number(productId) || productId,
    templateId,
    days: tourDailyDescriptions.length,
  };
  const initialText = JSON.stringify(newTourInfo);
  assertDraftWritePayload({
    descriptions: tourDailyDescriptions,
    serialized: initialText,
    pickupAir: stations.pickupAir,
    exteriorBridge: enrichedItinerary.some((day) => day.spots?.some((spot) => spot.poiId === 85862 && isExteriorOnlyVisit(spot.description))),
  });
  const initialProjection = projectDraftWrite(tourDailyDescriptions);
  logInfo("[vbk-itinerary-draft] before-check", { productId, projection: initialProjection });

  dispatch.wrote = true;
  let checkedRelation: Record<string, unknown> | undefined;
  const checkedDraft = await checkTourDailyStep(
    page,
    productTourInfo,
    initialText,
    2,
    "VBK 行程草稿校验(saveType=2)",
    (relation) => { checkedRelation = relation; },
  );
  assertCheckedDraftPayload(initialProjection, checkedDraft);
  logInfo("[vbk-itinerary-draft] checked", { productId, projection: projectDraftWrite(checkedDraft) });

  const checkedDraftId = linkedVersionId(checkedDraft, "tourInfoId");
  const checkedDraftAliases = [formalTourInfoId, auditTourInfoId].filter(Boolean);
  if (formalSource) assertCreatedDraftRelation(tourInfo, checkedRelation, checkedDraftId);
  const allowsCheckCreatedDraft = !formalSource && (initialCreation || writableVersion.field === "previewTourInfoId" || writableVersion.field === "tourInfoId")
    && checkedDraftId
    && !checkedDraftAliases.some((id) => id === checkedDraftId);
  const effectiveWritableTourInfoId = formalSource || allowsCheckCreatedDraft ? checkedDraftId! : writableTourInfoId;
  if (!checkedDraftId || (!formalSource && !allowsCheckCreatedDraft && checkedDraftId !== writableTourInfoId)) {
    throw new Error(`VBK 行程草稿校验未回读 ${writableVersion.field}：期望=${String(writableTourInfoId)}，实际=${String(checkedDraftId ?? "")}`);
  }
  const saveDetailResult = await saveTourDailyDetailStep(page, checkedDraft, "draft-v2");
  const savedDraftId = linkedVersionId(saveDetailResult, "tourInfoId");
  if (!savedDraftId || String(savedDraftId) !== String(effectiveWritableTourInfoId)) {
    throw new Error(`VBK 行程详情草稿保存未回读 ${writableVersion.field}：期望=${String(effectiveWritableTourInfoId)}，实际=${String(savedDraftId ?? "")}`);
  }

  const createsCurrentIdentity = initialCreation || writableVersion.field === "previewTourInfoId";
  const associationTourInfo = formalSource ? checkedRelation! : allowsCheckCreatedDraft
    ? createsCurrentIdentity
      ? {
          ...checkedDraft,
          productId: Number(productId) || productId,
          main: tourInfo.main ?? true,
          sort: tourInfo.sort ?? 0,
          tourInfoId: effectiveWritableTourInfoId,
          auditTourInfoId: effectiveWritableTourInfoId,
          auditTourInfoStatus: 1,
          auditStatus: tourInfo.auditStatus ?? { key: "N", value: "未提交" },
        }
      : {
          ...tourInfo,
          productId: Number(productId) || productId,
          main: tourInfo.main ?? true,
          sort: tourInfo.sort ?? 0,
          draftTourInfoId: effectiveWritableTourInfoId,
          draftTourInfoStatus: 1,
        }
    : {
        ...tourInfo,
        productId: Number(productId) || productId,
        main: tourInfo.main ?? true,
        sort: tourInfo.sort ?? 0,
      };

  logInfo("[vbk-itinerary-draft] before-association", { productId, projection: initialProjection });
  const associationText = allowsCheckCreatedDraft ? JSON.stringify(checkedDraft) : initialText;
  await saveAssociationBeforeReadback(() => saveProductTourInfoStep(page, associationTourInfo, associationText, "draft-v2"));

  const { tourInfo: savedRelation } = await fetchTourInfoId(page, productId);
  const retainedFields = formalSource || writableVersion.field === "draftTourInfoId"
    ? ["tourInfoId", "auditTourInfoId", "previewTourInfoId", "auditTourInfoStatus", "auditStatus"] as const
    : writableVersion.field === "previewTourInfoId" || writableVersion.field === "tourInfoId"
    ? writableVersion.field === "tourInfoId"
      ? ["auditStatus"] as const
      : ["auditTourInfoId", "auditTourInfoStatus", "auditStatus"] as const
    : ["auditStatus"] as const;
  for (const field of retainedFields) {
    assertRetainedVersion(tourInfo, savedRelation, field);
  }
  const savedDraftTourInfoId = linkedVersionId(savedRelation, "draftTourInfoId");
  const savedFormalTourInfoId = linkedVersionId(savedRelation, "tourInfoId");
  const savedAuditTourInfoId = linkedVersionId(savedRelation, "auditTourInfoId");
  const savedPreviewTourInfoId = linkedVersionId(savedRelation, "previewTourInfoId");
  const previewWritableTourInfoId = savedFormalTourInfoId ?? savedPreviewTourInfoId;
  const finalWritableTourInfoId = savedDraftTourInfoId
    ?? (writableVersion.field === "previewTourInfoId" ? previewWritableTourInfoId : undefined)
    ?? (writableVersion.field === "tourInfoId" ? savedFormalTourInfoId : undefined);
  const finalWritableField = savedDraftTourInfoId
    ? "draftTourInfoId"
    : savedFormalTourInfoId && writableVersion.field === "previewTourInfoId"
      ? "tourInfoId"
      : writableVersion.field;
  const finalAliases = finalWritableField === "draftTourInfoId"
    ? [savedFormalTourInfoId, savedAuditTourInfoId, savedPreviewTourInfoId].filter(Boolean)
    : finalWritableField === "previewTourInfoId"
      ? [savedFormalTourInfoId, savedAuditTourInfoId].filter(Boolean)
      : [];
  const finalStatusOk = finalWritableField === "draftTourInfoId"
    ? savedRelation.draftTourInfoStatus === 1 || savedRelation.draftTourInfoStatus === "1"
    : isUnsubmittedAuditStatus(savedRelation.auditStatus)
      && (!savedAuditTourInfoId || savedAuditTourInfoId === finalWritableTourInfoId);
  if (!finalWritableTourInfoId || !finalStatusOk || finalAliases.some((id) => id === finalWritableTourInfoId)) {
    throw new Error(`VBK 草稿关联保存后未返回独立的未提交 ${finalWritableField}，已停止回读验收。关联版本=${linkedVersionSummary(savedRelation)}`);
  }

  const readbackExpectations = buildReadbackExpectations({
    itinerary: enrichedItinerary,
    operations,
    stations,
    privateTour,
  });
  const verify = await verifyItineraryReadback(page, finalWritableTourInfoId, readbackExpectations);

  return {
    productId,
    tourInfoId: finalWritableTourInfoId,
    auditTourInfoId: savedAuditTourInfoId ?? auditTourInfoId ?? "",
    days: verify.days,
    savedSpots: verify.spots,
    savedMeals: verify.meals,
    savedHotels: verify.hotels,
    pickupAirport: stations.pickupAir?.code ?? "",
    pickupTrain: stations.pickupTrain?.code ?? "",
    dropoffAirport: stations.dropoffAir?.code ?? "",
    dropoffTrain: stations.dropoffTrain?.code ?? "",
  };
}

export async function ensureItinerarySpotsApi(
  page: ApiPage,
  product: { itinerary?: ProductItineraryDay[]; operations?: ProductOperations; productId?: string | number },
  productId: string,
) {
  if (!product.itinerary) throw new Error("行程数组为空。");
  return ensureItineraryApi(page, product as { itinerary: ProductItineraryDay[]; operations?: ProductOperations; productId?: string | number }, productId);
}

export function countItineraryApiSpots(detail: {
  tourInfo?: {
    tourDailyDescriptions?: Array<{
      tourDailyInfos?: Array<{ activeType?: { key?: number; name?: string }; tourDailyPois?: unknown[] }>;
    }>;
  };
}): number {
  const days = detail?.tourInfo?.tourDailyDescriptions ?? [];
  return days.reduce(
    (total: number, day: { tourDailyInfos?: Array<{ activeType?: { key?: number; name?: string }; tourDailyPois?: unknown[] }> }) => {
      const infos = Array.isArray(day.tourDailyInfos) ? day.tourDailyInfos : [];
      return total + infos
        .filter((info) => info?.activeType?.key === 3 || info?.activeType?.name === "景点")
        .reduce(
          (dayTotal: number, info: { tourDailyPois?: unknown[] }) =>
            dayTotal + (Array.isArray(info.tourDailyPois) ? info.tourDailyPois.length : 0),
          0,
        );
    },
    0,
  );
}
