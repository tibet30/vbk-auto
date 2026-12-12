// 定义行程转换、携程协议和回读校验的类型。

import type { DailyDrivingEstimate } from "../../../../shared/daily-driving-estimate.js";
import type { DailyTransport, VbkDailyUseCar } from "../../../../shared/product-form.js";
import type { StationCandidate } from "./station-search.js";
import type { HotelStayRequirement, HotelRatingType } from "../../../../shared/hotel-stay-requirement.js";

export interface ProductItineraryDay {
  day: number;
  title: string;
  drivingEstimate?: DailyDrivingEstimate;
  spots?: Array<{
    name: string;
    poiName?: string | null;
    poiId?: number | null;
    province?: string | null;
    city?: string | null;
    district?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    poiType?: { key: number; name: string } | null;
    ticketType?: { key: number; name: string } | null;
    poiData?: Record<string, unknown>;
    kind?: "attraction" | "free" | "other";
    description?: string;
    timeOfDay?: "morning" | "afternoon";
    relation?: "and" | "or";
  }>;
  description: string;
  hotel: string;
  hotelCity?: string;
  hotelCandidates?: Array<{ hotelName: string; diamond?: number; ratingType?: HotelRatingType }>;
  hotelRequirement?: HotelStayRequirement;
  meals: string;
  mealDescriptions?: string[];
  activities?: Array<{
    time: string;
    title: string;
    detail: string;
    type?: "transport" | "visit" | "meal" | "hotel" | "free" | "other";
    durationMinutes?: number;
    source?: "user" | "ai";
  }>;
}

export interface ProductOperations {
  hotelTier?: string;
  pickupCity?: string;
  transport?: DailyTransport;
  reusePickupForDropoff?: boolean;
  mealsIncluded?: boolean;
}

export interface VbkTourDailyDescription {
  tourDailyDescriptionId: number | null;
  orderDay: number;
  dailyDescription: string;
  useCar: VbkDailyUseCar;
  tourDailyLocations: Array<Record<string, unknown>>;
  tourDailyInfos: Array<Record<string, unknown>>;
  seaCruise: boolean;
  subDesc: string;
  dailyHighlights: unknown[];
}

export interface ResolvedStations {
  pickupAir?: StationCandidate | null;
  pickupTrain?: StationCandidate | null;
  dropoffAir?: StationCandidate | null;
  dropoffTrain?: StationCandidate | null;
  source?: "exact" | "single" | "fallback-first" | "primary-airport" | "ai";
}

export interface ReadbackDayExpectation {
  orderDay: number;
  title: string;
  pois: Array<{ poiId: number; poiName: string; description?: string; suffixKey?: number }>;
  meals: Array<{
    key: "B" | "L" | "S";
    description: string;
    mealsIncluded: boolean;
  }>;
  hotels: Array<{ hotelName: string; hotelTier?: string; selectionNote?: string }>;
  transport?: { description: string; estimate?: DailyDrivingEstimate };
  useCar: VbkDailyUseCar;
  activities: Array<{ kind: "free" | "other"; description: string; time: string; durationMinutes?: number }>;
  timeline: Array<{ kind: "attraction"; pois: Array<{ poiId: number; poiName: string }> } | { kind: "free" | "other"; description: string; time: string; durationMinutes?: number }>;
  serviceTime: { startTime: string; endTime: string };
}

export interface ReadbackExpectations {
  days: ReadbackDayExpectation[];
  pickup: { airport?: { code: string; name: string } | null; train?: { code: string; name: string } | null };
  dropoff: { airport?: { code: string; name: string } | null; train?: { code: string; name: string } | null };
  requireHotels: boolean;
}
