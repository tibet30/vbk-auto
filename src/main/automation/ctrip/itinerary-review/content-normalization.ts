const GENERATED_REFERENCE_FIELDS = new Set([
  "tourDailyDescriptionId", "tourDailyInfoId", "tourDailyPackageGatherId", "tourDailyDinnerId",
  "tourDailyPoiId", "tourDailyHotelId", "tourDailyPackageHotelId", "tourDailyPackageDismissId",
  "parentId", "refId",
]);

const PLATFORM_EMPTY_FIELDS = new Set([
  "directionType", "fixedProductsOnSale", "pkgDepartureDate", "sightRecommend",
  "tourDailyCar", "tourDailyDinner", "tourDailyDismiss", "tourDailyGather", "transportation",
  "location", "poi", "rangeTemplateIds", "arriveDate", "arriveTime", "departureDate",
  "departureTime", "stationNo", "telCode", "costInclude", "groupType",
  "suggestPoiList", "themeSelectCount", "foodType", "basicRooms", "cruiseCompany",
  "hotelType", "ships",
]);

const TIME_FIELDS = new Set(["takeoffTime", "takeoffEndTime"]);

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function isEmptyPlatformValue(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  const source = record(value);
  return source !== undefined && Object.values(source).every(isEmptyPlatformValue);
}

function poiIdentity(source: Record<string, unknown>): Record<string, unknown> {
  const ticket = record(source.relateSystemTicket);
  return {
    poiId: source.poiId,
    poiName: source.poiName,
    ...(ticket ? { relateSystemTicket: { key: ticket.key } } : {}),
  };
}

function hotelIdentity(source: Record<string, unknown>): Record<string, unknown> {
  return {
    hotelId: source.hotelId,
    hotelName: source.hotelName,
    hotelNameEn: source.hotelNameEn,
    grade: source.grade,
  };
}

/**
 * VBK's validation endpoint adds/removes reference IDs and empty UI scaffolding.
 * They carry no itinerary intent; non-empty or unknown fields remain protected.
 */
export function canonicalItineraryContent(value: unknown, parentKey = "", path = "$"): unknown {
  if (Array.isArray(value)) return value.map((item, index) => canonicalItineraryContent(item, '', `${path}[${index}]`));
  const source = record(value);
  if (!source) return value;
  if (parentKey === "poi" && ("poiId" in source || "poiName" in source)) {
    return canonicalItineraryContent(poiIdentity(source), '', path);
  }
  if (parentKey === "hotel" && ("hotelId" in source || "hotelName" in source)) {
    return canonicalItineraryContent(hotelIdentity(source), '', path);
  }
  const activeType = record(source.activeType);
  return Object.fromEntries(Object.entries(source)
    .filter(([key, item]) => {
      // checkTourDaily adds provenance flags and advisory suggestions. They
      // cannot change the sibling title, bound POI, order, relation or terms.
      // Match exact structural positions: the same keys elsewhere stay signed.
      if (/^\$\[\d+\]$/u.test(path) && ['isAiRcmdTitle', 'isEditAfterAi'].includes(key)) return false;
      if (/^\$\[\d+\]\.tourDailyInfos\[\d+\]\.tourDailyPois\[\d+\]$/u.test(path)
        && key === 'aiAdjustPoiDetailInfo') return false;
      // checkTourDaily 会给每条 tourDailyInfo 注入平台推算的接驳信息 transportationShuttle；
      // 我们从不写入该字段（保存回读里恒为空），它不改标题/绑定 POI/顺序/关系，排除出摘要。
      if (/^\$\[\d+\]\.tourDailyInfos\[\d+\]$/u.test(path) && key === 'transportationShuttle') return false;
      if (GENERATED_REFERENCE_FIELDS.has(key)) return false;
      if (key === "useSegmentConfig" && Number(activeType?.key) !== 1) return false;
      if (PLATFORM_EMPTY_FIELDS.has(key) && isEmptyPlatformValue(item)) return false;
      if (TIME_FIELDS.has(parentKey) && key === "key" && isEmptyPlatformValue(item)) return false;
      return true;
    })
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => [key, canonicalItineraryContent(item, key, `${path}.${key}`)]));
}
