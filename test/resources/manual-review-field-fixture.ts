// 提供手动复核各类字段共用的原始产品。

export const baseProduct = {
  sales: { productType: "domesticShort", productForm: "privateTour", splitGroup: false },
  basicInfo: {
    supplierProductName: "太原2天1晚私家团",
    supplierProductCode: "TY-1",
    subtitle: "太原经典私家团",
    days: 2,
    nights: 1,
    meetingCity: "太原",
    destinationCity: "太原",
    province: "山西",
    operationNotes: "无",
  },
  operations: {
    transport: "charter",
    pickupCity: "太原",
    reusePickupForDropoff: true,
    hotelSource: "nonPlatform",
    hotelTier: "当地3钻酒店/-3",
    mealsIncluded: false,
    bookingControls: { advanceBooking: { days: 1, time: "12:00" } },
    vehicleResource: {
      resourceGroupId: 88231,
      resourceGroupName: "太原用车组",
      serviceHoursPerDay: 8,
      serviceKilometersPerDay: 300,
    },
  },
  commercial: {
    packageName: "标准套餐",
    pricing: { currency: "CNY", adult: 1500, child: 1200, minimumTravelers: 2 },
  },
  itinerary: [
    { day: 1, title: "D1", description: "首日", hotel: "太原酒店", meals: "自理", spots: [{ name: "晋祠", poiName: null, poiId: null }, { name: "已有景点", poiName: "已有 POI", poiId: 100 }] },
    { day: 2, title: "D2", description: "次日", hotel: "", meals: "自理", spots: [{ name: "山西博物院", poiName: null, poiId: null }] },
  ],
  presentation: {
    recommendation: "云冈石窟外景横版是产品首图首选。",
    features: ["一日游", "私家团"],
  },
};
