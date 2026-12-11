/**
 * VBK 新版结构化条款接口。
 *
 * 契约来源：真实 newResourceClause 页面与 tour-chrome-extension 的
 * saveClauses.ts。通过统一账号会话请求保存并回读，无需页面执行上下文。
 * 常量表见 clause-defaults.ts，此处经 re-export 保持调用方路径不变。
 */

import { vbkSessionRequest, type VbkSessionRequestBrowser } from "../../infrastructure/vbk-session-request.js";
import {
  ensureOptionalClause,
  ensureRequiredClause,
  formatSelectedClauseItems,
  resolveClauseIds,
  setClauseComponentValue,
} from "./structured-clause-items.js";
import { isSameDayOnlyFullPenalty } from "./unbooking-rules.js";
import {
  ADULT_TICKET_REMARKS_COMPONENT,
  AIRPORT_CHECK_IN_COMPONENT,
  AIRPORT_CHECK_IN_MINUTES,
  CHILD_TICKET_REMARKS_COMPONENT,
  CLAUSE_HEAD,
  DEFAULT_SELECTED_CLAUSE_IDS,
  FREE_TRAVEL_SELECTED_CLAUSE_IDS,
  HOLIDAY_PENALTY_RATE,
  HOLIDAY_UNBOOKING_RULE,
  LODGING_SELF_PAY_NOTE,
  OPTIONAL_NOTICE_CLAUSE_IDS,
  OUTBOUND_VISA_COUNTRY_COMPONENT,
  OVERSEAS_CLAUSE_ALTERNATIVES,
  REQUIRED_CLAUSE_IDS,
  SAME_DAY_UNBOOKING_RULE,
} from "./clause-defaults.js";

export {
  ensureOptionalClause,
  ensureRequiredClause,
  formatSelectedClauseItems,
  setClauseComponentValue,
} from "./structured-clause-items.js";
export {
  AIRPORT_CHECK_IN_MINUTES,
  DEFAULT_SELECTED_CLAUSE_IDS,
  FREE_TRAVEL_SELECTED_CLAUSE_IDS,
  HOLIDAY_PENALTY_PERCENT,
  HOLIDAY_PENALTY_RATE,
  OPTIONAL_NOTICE_CLAUSE_IDS,
  OVERSEAS_CLAUSE_ALTERNATIVES,
  REQUIRED_CLAUSE_IDS,
} from "./clause-defaults.js";

type ClauseRecord = Record<string, any>;

export async function saveStructuredProductClauses(
  page: VbkSessionRequestBrowser,
  productId: string | number,
  options: { productForm?: string; adultTicketInclusionText?: string; childBookable?: boolean; overseasCountry?: string } = {},
) {
  const isFreeTravel = options?.productForm === "freeTravel";
  const adultTicketInclusionText = String(options?.adultTicketInclusionText ?? "").trim();
  const head = CLAUSE_HEAD;
  const requiredIds = REQUIRED_CLAUSE_IDS;
  const childBookable = options?.childBookable !== false;
  const overseasCountry = String(options?.overseasCountry ?? "").trim();
  const defaultSelectedClauseIds: Record<number, readonly number[]> = isFreeTravel ? FREE_TRAVEL_SELECTED_CLAUSE_IDS : {
    ...DEFAULT_SELECTED_CLAUSE_IDS,
    1: DEFAULT_SELECTED_CLAUSE_IDS[1].filter((id) => childBookable || ![10091, 10087].includes(id)),
  };
  const lodgingSelfPayNote = LODGING_SELF_PAY_NOTE;
  const adultTicketRemarksComponent = ADULT_TICKET_REMARKS_COMPONENT;
  const childTicketRemarksComponent = CHILD_TICKET_REMARKS_COMPONENT;
  const helpers = {
    request: async (url: string, body: object, contentType = "application/json"): Promise<ClauseRecord> => {
      const response = await vbkSessionRequest(page, {
        endpoint: url, body, errorLabel: `VBK 条款 ${url.split("/").pop()}`,
        browserRequestTimeoutMs: 20_000, evaluateTimeoutMs: 25_000,
        headers: { "content-type": contentType, cookieorigin: "https://vbooking.ctrip.com" },
      });
      const data = response.payload as ClauseRecord;
      const ack = data?.ResponseStatus?.Ack;
      const errors = data?.ResponseStatus?.Errors;
      if (ack !== "Success" || (Array.isArray(errors) && errors.length)) {
        const detail = errors?.map((error: ClauseRecord) => error.Message ?? error.ErrorCode).join("；") || ack || "缺少成功确认";
        throw new Error(`${url.split("/").pop()} 失败：${detail}`);
      }
      return data;
    },
    format: formatSelectedClauseItems,
    ensure: ensureRequiredClause,
    setValue: setClauseComponentValue,
  };
  const savedTabs: Array<{ tabEnum: number; packageId: unknown; itemCount: number }> = [];
  // VBK 会在保存其它页签时做跨页校验；先落住宿费用页，避免“请勾选住宿条款”。
  for (const tabEnum of [2, 1, 3, 4]) {
    const productClause = await helpers.request(
      "https://online.ctrip.com/restapi/soa2/15638/listProductClauses",
      { contentType: "json", head, productId: String(productId), tabEnum },
    );
    const central = productClause.centralDataDto;
    if (!central?.additionalInfoDto?.firstClassTypeIds) {
      throw new Error(`条款页签 ${tabEnum} 缺少 centralDataDto`);
    }
    const getBody = {
      ...central,
      clauseFilterConditionDto: central.filterConditionDto,
      firstClassClauseTypeIds: central.additionalInfoDto.firstClassTypeIds,
      additionalInfoDto: { ...central.additionalInfoDto, isTra: "F", isChildrenToNew: "T" },
    };
    delete getBody.filterConditionDto;
    const clausePackage = await helpers.request(
      "https://online.ctrip.com/restapi/soa2/20046/getClausePackage",
      getBody,
      "text/plain;charset=UTF-8",
    );
    let items = helpers.format(clausePackage.clauseTypeDtos);
    // 出境签证的国家以 VBK 自己算出的 visaInfos 为准：申根多国会归并成「申根国」，
    // 而不是产品目的地国家。沿用省份推导出的国家名会被平台判为「途径国家签证未维护」。
    // 只有出境产品才写这条条款：境内产品的 additionalInfoDto 也可能带 visaInfos，
    // 按它写会把出境签证条款写进境内产品。
    const visaCountryText = tabEnum === 2 && overseasCountry ? outboundVisaCountryText([central, clausePackage], overseasCountry) : "";
    const outboundVisaIds = visaCountryText ? [requiredIds.outboundVisaExcluded] : [];
    const tabDefaultIds = [...(defaultSelectedClauseIds[tabEnum] ?? []), ...outboundVisaIds]
      .flatMap((id) => resolveClauseIds(clausePackage.clauseTypeDtos, id, OVERSEAS_CLAUSE_ALTERNATIVES));
    if (tabEnum === 1 && !isFreeTravel) {
      for (const guideId of resolveClauseIds(clausePackage.clauseTypeDtos, requiredIds.mandarinGuide, OVERSEAS_CLAUSE_ALTERNATIVES)) {
        items = helpers.ensure(items, clausePackage.clauseTypeDtos, guideId);
      }
      items = helpers.ensure(items, clausePackage.clauseTypeDtos, requiredIds.localExclusiveVehicle);
      items = helpers.ensure(items, clausePackage.clauseTypeDtos, requiredIds.itineraryHotelIncluded);
      items = helpers.ensure(items, clausePackage.clauseTypeDtos, requiredIds.hotelTwoPerRoom);
      if (childBookable) items = helpers.ensure(items, clausePackage.clauseTypeDtos, requiredIds.childNoBed);
    }
    if (tabEnum === 1 && adultTicketInclusionText) {
      items = helpers.ensure(items, clausePackage.clauseTypeDtos, requiredIds.adultTicketIncluded);
      items = helpers.setValue(items, requiredIds.adultTicketIncluded, adultTicketRemarksComponent, adultTicketInclusionText);
      if (childBookable) {
        items = helpers.ensure(items, clausePackage.clauseTypeDtos, requiredIds.childTicketIncluded);
        items = helpers.setValue(items, requiredIds.childTicketIncluded, childTicketRemarksComponent, adultTicketInclusionText);
      }
    }
    if (tabEnum === 2 && !isFreeTravel) {
      items = helpers.ensure(items, clausePackage.clauseTypeDtos, requiredIds.lodgingIncluded);
      items = helpers.setValue(items, requiredIds.lodgingIncluded, "otherfeewithout1", lodgingSelfPayNote);
    }
    if (tabEnum === 3 && !isFreeTravel) items = helpers.ensure(items, clausePackage.clauseTypeDtos, requiredIds.minorWithAdult);
    for (const clauseItemId of tabDefaultIds) {
      items = helpers.ensure(items, clausePackage.clauseTypeDtos, clauseItemId);
    }
    if (outboundVisaIds.length) {
      items = helpers.setValue(items, requiredIds.outboundVisaExcluded, OUTBOUND_VISA_COUNTRY_COMPONENT, visaCountryText);
    }
    if (tabEnum === 4) {
      for (const clauseItemId of OPTIONAL_NOTICE_CLAUSE_IDS) {
        items = ensureOptionalClause(items, clausePackage.clauseTypeDtos, clauseItemId);
      }
      if (items.some((item) => item.clauseItemId === requiredIds.airportCheckIn)) {
        items = helpers.setValue(items, requiredIds.airportCheckIn, AIRPORT_CHECK_IN_COMPONENT, AIRPORT_CHECK_IN_MINUTES);
      }
    }
    let savePackage;
    try {
      savePackage = await helpers.request(
        "https://online.ctrip.com/restapi/soa2/20046/saveClausePackage",
        {
          ...central,
          firstClassClauseTypeIds: central.additionalInfoDto.firstClassTypeIds,
          clausePackageItemDtos: items,
          requestBaseData: { locale: "zh-CN" },
          pICategoryId: central.filterConditionDto.pICategoryId,
        },
        "text/plain;charset=UTF-8",
      );
    } catch (error) {
      throw new Error(`条款页签 ${tabEnum} 保存失败：${error instanceof Error ? error.message : String(error)}`);
    }
    const packageId = savePackage.clausePackageId;
    if (!packageId) throw new Error(`条款页签 ${tabEnum} 保存成功但未返回条款包 ID`);
    await helpers.request(
      "https://online.ctrip.com/restapi/soa2/15638/saveProductClauses.json",
      {
        contentType: "json",
        head,
        packageId,
        saveType: 3,
        productId: String(productId),
        tabEnum,
        clauseEditDtos: [],
        unBookingRuleDtos: tabEnum === 3
          ? (isFreeTravel ? [SAME_DAY_UNBOOKING_RULE, HOLIDAY_UNBOOKING_RULE] : [HOLIDAY_UNBOOKING_RULE])
          : [],
      },
    );
    const persistedClauseData = await helpers.request(
      "https://online.ctrip.com/restapi/soa2/15638/listProductClauses",
      { contentType: "json", head, productId: String(productId), tabEnum },
    );
    const persistedCentral = persistedClauseData.centralDataDto;
    const persistedHolidayRule = persistedClauseData.unBookingContentDto?.holidayRuleDto;
    if (tabEnum === 3 && (
      Number(persistedHolidayRule?.lossValue) !== HOLIDAY_PENALTY_RATE
      || Number(persistedHolidayRule?.travelAgencyLossValue) !== HOLIDAY_PENALTY_RATE
    )) {
      throw new Error("条款页签 3 保存后回读的节假日违约费比例（旅行者与旅行社）不是 80%");
    }
    if (tabEnum === 3 && isFreeTravel && !isSameDayOnlyFullPenalty(persistedClauseData.unBookingContentDto)) {
      throw new Error("条款页签 3 保存后回读的标准条款不是仅「行程当日」收取总费用 100%");
    }
    const persistedBody = {
      ...persistedCentral,
      clauseFilterConditionDto: persistedCentral.filterConditionDto,
      firstClassClauseTypeIds: persistedCentral.additionalInfoDto.firstClassTypeIds,
      additionalInfoDto: { ...persistedCentral.additionalInfoDto, isTra: "F", isChildrenToNew: "T" },
    };
    delete persistedBody.filterConditionDto;
    const persistedPackage = await helpers.request(
      "https://online.ctrip.com/restapi/soa2/20046/getClausePackage",
      persistedBody,
      "text/plain;charset=UTF-8",
    );
    const persistedIds = new Set(helpers.format(persistedPackage.clauseTypeDtos).map((item) => item.clauseItemId));
    const sentIds = new Set(items.map((item) => item.clauseItemId));
    const missingIds = [
      ...tabDefaultIds,
      ...(tabEnum === 4 ? OPTIONAL_NOTICE_CLAUSE_IDS.filter((id) => sentIds.has(id)) : []),
    ].filter((id) => !persistedIds.has(id));
    if (missingIds.length > 0) {
      throw new Error(`条款页签 ${tabEnum} 保存后回读缺少条款：${missingIds.join(",")}`);
    }
    if (tabEnum === 4 && sentIds.has(requiredIds.airportCheckIn)) {
      const persistedAirport = helpers.format(persistedPackage.clauseTypeDtos).find(
        (item) => item.clauseItemId === requiredIds.airportCheckIn,
      );
      const persistedMinutes = persistedAirport?.elementDtos?.find(
        (element) => element.componentCode === AIRPORT_CHECK_IN_COMPONENT,
      )?.value;
      if (String(persistedMinutes ?? "") !== AIRPORT_CHECK_IN_MINUTES) {
        throw new Error(`条款页签 4 保存后回读的航班提前到达分钟数不是 ${AIRPORT_CHECK_IN_MINUTES}`);
      }
    }
    if (tabEnum === 1 && adultTicketInclusionText) {
      const persistedItems = helpers.format(persistedPackage.clauseTypeDtos);
      const persistedAdultTicket = persistedItems.find(
        (item) => item.clauseItemId === requiredIds.adultTicketIncluded,
      );
      if (!persistedAdultTicket) {
        throw new Error(`条款页签 1 保存后回读缺少成人门票条款：${requiredIds.adultTicketIncluded}`);
      }
      const persistedRemarks = (persistedAdultTicket.elementDtos ?? []).find(
        (element) => element.componentCode === adultTicketRemarksComponent,
      );
      if (persistedRemarks?.value !== adultTicketInclusionText) {
        throw new Error("条款页签 1 保存后回读的成人门票景点文本不一致");
      }
      const persistedChildTicket = persistedItems.find(
        (item) => item.clauseItemId === requiredIds.childTicketIncluded,
      );
      const persistedChildRemarks = (persistedChildTicket?.elementDtos ?? []).find(
        (element) => element.componentCode === childTicketRemarksComponent,
      );
      if (childBookable && persistedChildRemarks?.value !== adultTicketInclusionText) {
        throw new Error("条款页签 1 保存后回读的儿童门票景点文本不一致");
      }
    }
    savedTabs.push({ tabEnum, packageId, itemCount: items.length });
  }
  return { savedTabs };
}

/**
 * 出境签证条款的国家文案取平台条款接口回传的 visaInfos：
 * 申根多国（冰岛、挪威）会被平台归并成「申根国」，与产品单一目的地国家或省份集合都不同。
 * 平台在 listProductClauses 的 centralDataDto 与 getClausePackage 的回传里都可能带这份信息，
 * 两处都读，先取到的即为准；visaInfos 缺省时退回 visaCountries 的取值，
 * 仍缺省才用调用方按省份推导的国家名兜底。
 */
function outboundVisaCountryText(sources: ReadonlyArray<ClauseRecord | undefined>, fallbackCountry: string): string {
  for (const source of sources) {
    const info = source?.additionalInfoDto;
    if (!info || typeof info !== "object") continue;
    const fromInfos = Array.isArray(info.visaInfos)
      ? info.visaInfos.map((value: unknown) => String(value ?? "").trim()).filter(Boolean) : [];
    if (fromInfos.length) return [...new Set(fromInfos)].join("、");
    const fromCountries = info.visaCountries && typeof info.visaCountries === "object"
      ? Object.values(info.visaCountries).map((value) => String(value ?? "").trim()).filter(Boolean) : [];
    if (fromCountries.length) return [...new Set(fromCountries)].join("、");
  }
  return fallbackCountry.trim();
}
