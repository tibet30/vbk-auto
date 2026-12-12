// 将每日行程转换为携程写入数据与回读期望。

import { PLATFORM_HOTEL_DESCRIPTION } from "../../../../shared/platform-hotel-rules.js";
import { ITINERARY_DAY_TITLE_MAX_LENGTH, itineraryDayTitleLength } from "../../../../shared/itinerary-day-title.js";
import { orderItineraryMeals } from "./meal-order.js";
import { HOTEL_RESOURCE_CANDIDATE_COUNT, HOTEL_RESOURCE_MIN_CANDIDATE_COUNT, ITINERARY_HOTEL_CANDIDATE_COUNT } from "../../../../shared/hotel-candidate-counts.js";
import { hasItineraryHotelStay } from "../../../../shared/itinerary-hotel.js";
import { normaliseItinerarySupport, dayHasTransportArrangement } from "../../../../shared/itinerary-support-arrangements.js";
import { productFormAllowsSpotlessDays } from "../../../../shared/itinerary-content.js";
import { toVbkDailyUseCar } from "../../../../shared/product-form.js";
import { HOTEL_SELECTION_NOTE, dailyTransportDescription } from "../../../../shared/itinerary-service-copy.js";
import { dayTitleTransportCopy, isFreeActivityDayTitle } from "../../../../shared/day-title-grammar.js";
import { itineraryAttractions, effectiveItinerarySpotKind } from "../../../../shared/itinerary-activity-kind.js";
import { effectiveTimedSpots, dayOtherActivities, buildAttractionInfo, dayTimeline, otherDescriptionForActivity } from "./itinerary-timeline.js";
import type { ProductItineraryDay, ProductOperations, VbkTourDailyDescription, ResolvedStations, ReadbackDayExpectation, ReadbackExpectations } from "./itinerary-types.js";
export type { ProductItineraryDay, ProductOperations, VbkTourDailyDescription, ResolvedStations, ReadbackDayExpectation, ReadbackExpectations } from "./itinerary-types.js";
import {
  attractionTicketSuffix,
  buildDropoffInfo,
  buildDailyTransportInfo,
  buildHotelInfo,
  buildMealInfo,
  buildFreeInfo,
  buildOtherInfo,
  buildPickupInfo,
  hotelTierPresentation,
} from "./info-builders.js";

export const HOTEL_ROOM_BREAKFAST_NOTE = "是否含餐，以酒店房型为准。";

export function buildReadbackExpectations(args: {
  itinerary: ProductItineraryDay[];
  operations: ProductOperations;
  stations: ResolvedStations;
  privateTour?: boolean;
}): ReadbackExpectations {
  const { itinerary, operations, stations } = args;
  const days: ReadbackDayExpectation[] = itinerary.map((rawDay, index) => {
    const day = normaliseItinerarySupport(rawDay);
    const activities = dayOtherActivities(day);
    return {
      orderDay: day.day,
      title: day.title,
      pois: Array.isArray(day.spots)
        ? itineraryAttractions(day.spots).map((s) => ({
            poiId: typeof s?.poiId === "number" ? s.poiId : 0,
            poiName: s?.poiName || s?.name || "",
            ...(s?.description?.trim() ? { description: s.description.trim() } : {}),
            suffixKey: attractionTicketSuffix(s).key,
          }))
        : [],
      meals: (mealTypesForDay({ index, totalDays: itinerary.length })).map(({ key, index: mealIndex }) => ({
        key,
        description: mealDescription(day, key, mealIndex),
        mealsIncluded: key === "B" && operations.mealsIncluded === true,
      })),
      hotels: hotelNamesForDay(day).map((hotelName) => ({ hotelName, hotelTier: hotelRatingForDay(day, operations.hotelTier), selectionNote: HOTEL_SELECTION_NOTE })),
      transport: dailyTransportCopy(day, operations, args.privateTour),
      useCar: toVbkDailyUseCar(operations.transport),
      activities: activities.map((activity) => ({
        kind: activity.type === "free" ? "free" : "other",
        description: otherDescriptionForActivity(activity), time: activity.time, durationMinutes: activity.durationMinutes,
      })),
      timeline: dayTimeline(day),
      serviceTime: { startTime: "08:00", endTime: "20:00" },
    };
  });
  return {
    days,
    pickup: {
      airport: stations.pickupAir ? { code: stations.pickupAir.code, name: stations.pickupAir.name } : null,
      train: stations.pickupTrain ? { code: stations.pickupTrain.code, name: stations.pickupTrain.name } : null,
    },
    dropoff: {
      airport: stations.dropoffAir ? { code: stations.dropoffAir.code, name: stations.dropoffAir.name } : null,
      train: stations.dropoffTrain ? { code: stations.dropoffTrain.code, name: stations.dropoffTrain.name } : null,
    },
    requireHotels: itinerary.some((day) => hotelNamesForDay(day).length > 0),
  };
}

export function buildDayDescription(args: {
  day: ProductItineraryDay;
  index: number;
  totalDays: number;
  operations: ProductOperations;
  stations: ResolvedStations;
  privateTour?: boolean;
  productForm?: unknown;
}): VbkTourDailyDescription {
  const { index, totalDays, operations, stations } = args;
  const day = normaliseItinerarySupport(args.day);
  if (!day.title || !day.title.trim()) {
    throw new Error(`第 ${day.day} 天 title 缺失（行程标题必填）。`);
  }

  if (itineraryDayTitleLength(day.title) > ITINERARY_DAY_TITLE_MAX_LENGTH) {
    throw new Error(`第 ${day.day} 天标题 ${itineraryDayTitleLength(day.title)} 字，超过 VBK 上限 ${ITINERARY_DAY_TITLE_MAX_LENGTH} 字，请重新生成每日行程标题。`);
  }
  const isFirst = index === 0;
  const isLast = index === totalDays - 1;
  const infos: Array<Record<string, unknown>> = [];
  let sort = 1;

  if (isFirst) {
    infos.push(buildPickupInfo({ stations, sort: sort++ }));
  }

  if (!isFirst) {
    infos.push(buildMealInfo({
      sort: sort++,
      mealKey: "B",
      customDescription: HOTEL_ROOM_BREAKFAST_NOTE,
      mealsIncluded: operations.mealsIncluded === true,
    }));
  }

  const transport = dailyTransportCopy(day, operations, args.privateTour);
  if (transport) infos.push(buildDailyTransportInfo(transport.description, sort++, transport.estimate));

  const sourceSpots = Array.isArray(day.spots) ? day.spots : [];
  const attractionSpots = itineraryAttractions(sourceSpots);
  const hasSpots = attractionSpots.length > 0;
  const otherActivities = dayOtherActivities(day);
  if (!hasSpots && !otherActivities.length && !dayHasTransportArrangement(day) && !productFormAllowsSpotlessDays(args.productForm)) {
    throw new Error(`第 ${day.day} 天缺少已验证景点或用户明确的其他活动。`);
  }
  let lunchAdded = false;
  const timedSpots = effectiveTimedSpots(sourceSpots);
  for (let position = 0; position < timedSpots.length;) {
    const entry = timedSpots[position];
    if (entry.timeOfDay === "afternoon" && !lunchAdded) {
      infos.push(buildMealInfo({ sort: sort++, mealKey: "L", customDescription: day.mealDescriptions?.[1], mealsIncluded: false }));
      lunchAdded = true;
    }
    if (entry.kind !== "attraction") {
      const activityTime = entry.timeOfDay === "morning" ? "上午" : "下午";
      const description = `${activityTime} ${entry.spot.name}：${entry.spot.description?.trim() || entry.spot.name}`;
      const args = { description, sort: sort++, serviceTime: { startTime: "08:00", endTime: "20:00" }, activityTime, durationMinutes: undefined };
      infos.push(entry.kind === "free" ? buildFreeInfo(args) : buildOtherInfo(args));
      position += 1;
      continue;
    }
    const run = [entry.spot]; position += 1;
    while (position < timedSpots.length && timedSpots[position].kind === "attraction" && timedSpots[position].timeOfDay === entry.timeOfDay) run.push(timedSpots[position++].spot);
    infos.push(buildAttractionInfo(run, entry.timeOfDay, sort++));
  }
  if (!lunchAdded) {
    infos.push(buildMealInfo({
      sort: sort++, mealKey: "L", customDescription: day.mealDescriptions?.[1], mealsIncluded: false,
    }));
  }

  if (otherActivities.length) {

    for (const activity of otherActivities.filter((activity) => !sourceSpots.some((spot) => spot.name === activity.title && effectiveItinerarySpotKind(spot) === activity.type))) {
      const args = {
        description: otherDescriptionForActivity(activity), sort: sort++, serviceTime: { startTime: "08:00", endTime: "20:00" },
        activityTime: activity.time, durationMinutes: activity.durationMinutes,
      };
      infos.push(activity.type === "free" ? buildFreeInfo(args) : buildOtherInfo(args));
    }
  }

  if (!isLast) {
    infos.push(buildMealInfo({
      sort: sort++, mealKey: "S", customDescription: day.mealDescriptions?.[2], mealsIncluded: false,
    }));
  }

  const hotelNames = hotelNamesForDay(day);
  if (hotelNames.length) {
    infos.push(
      buildHotelInfo({
        hotelName: hotelNames[0],
        hotelNames,
        hotelTier: hotelRatingForDay(day, operations.hotelTier),
        sort: sort++,
      }),
    );
  }

  if (isLast) {
    infos.push(buildDropoffInfo({ stations, sort: sort++ }));
  }

  return {
    tourDailyDescriptionId: null,
    orderDay: index + 1,
    dailyDescription: day.title,
    useCar: toVbkDailyUseCar(operations.transport),
    tourDailyLocations: [],
    tourDailyInfos: orderItineraryMeals(infos),
    seaCruise: false,
    subDesc: "",
    dailyHighlights: [],
  };
}

function dailyTransportCopy(day: ProductItineraryDay, operations: ProductOperations, privateTour?: boolean) {
  const { title, drivingEstimate: estimate } = day;
  if (operations.transport !== "charter" && (operations.transport !== "shared" || !estimate)) return undefined;
  if (privateTour && isFreeActivityDayTitle(title)) return undefined;
  const content = privateTour ? dayTitleTransportCopy(title) : title;
  const description = dailyTransportDescription(content)
    + (estimate?.source === "coordinates" ? "（景点间里程与车程为估算）" : "");
  return { description, estimate };
}

type MealType = { key: "B" | "L" | "S"; index: 0 | 1 | 2 };

function mealDescription(day: ProductItineraryDay, key: MealType["key"], index: MealType["index"]): string {
  return key === "B" ? HOTEL_ROOM_BREAKFAST_NOTE : day.mealDescriptions?.[index] ?? "";
}

function hotelRatingForDay(day: ProductItineraryDay, targetTier?: string): string | undefined {
  return undefined;
}

function hotelNamesForDay(day: ProductItineraryDay): string[] {
  return hasItineraryHotelStay(day.hotel) ? [PLATFORM_HOTEL_DESCRIPTION] : [];
}

function mealTypesForDay(args: { index: number; totalDays: number }): MealType[] {
  const meals: MealType[] = [];
  if (args.index > 0) meals.push({ key: "B", index: 0 });
  meals.push({ key: "L", index: 1 });
  if (args.index < args.totalDays - 1) meals.push({ key: "S", index: 2 });
  return meals;
}

function splitSpotsByTimeOfDay(spots: NonNullable<ProductItineraryDay["spots"]>) {
  const explicitlyTimed = spots.some((spot) => spot.timeOfDay);
  const morning = explicitlyTimed
    ? spots.filter((spot) => spot.timeOfDay !== "afternoon")
    : spots.slice(0, Math.ceil(spots.length / 2));
  const afternoon = explicitlyTimed
    ? spots.filter((spot) => spot.timeOfDay === "afternoon")
    : spots.slice(Math.ceil(spots.length / 2));
  return [
    ...(morning.length ? [{ timeOfDay: "morning" as const, spots: morning }] : []),
    ...(afternoon.length ? [{ timeOfDay: "afternoon" as const, spots: afternoon }] : []),
  ];
}

export function transformItinerary(args: {
  itinerary: ProductItineraryDay[];
  operations: ProductOperations;
  stations: ResolvedStations;
  refIdSeed?: string;
  privateTour?: boolean;
  productForm?: unknown;
}): VbkTourDailyDescription[] {
  const { itinerary, operations, stations } = args;
  if (!Array.isArray(itinerary) || itinerary.length === 0) {
    throw new Error("行程数组为空，无法转换为 VBK tourDailyDescriptions。");
  }
  if (!operations.pickupCity || !operations.pickupCity.trim()) {
    throw new Error("operations.pickupCity 缺失：接送站搜索无法进行。");
  }

  const hasPickup = Boolean(stations.pickupAir || stations.pickupTrain);
  const hasDropoff = Boolean(stations.dropoffAir || stations.dropoffTrain);
  if (!hasPickup || !hasDropoff) {
    throw new Error(
      `接送站搜索未返回任何可用候选：pickup=${hasPickup}, dropoff=${hasDropoff}`,
    );
  }
  return itinerary.map((day, index) =>
    buildDayDescription({
      day,
      index,
      totalDays: itinerary.length,
      operations,
      stations,
      privateTour: args.privateTour,
      productForm: args.productForm,
    }),
  );
}
