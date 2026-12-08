/**
 * 结构化条款的常量表：必选条款 ID、境外替代表、默认勾选与违约规则。
 * 保存/回读流程见 clauses-api.ts。
 */

export const REQUIRED_CLAUSE_IDS = {
  // 当前产品 operations.mealsIncluded / 导游文案均明确为持证中文导游。
  mandarinGuide: 3014,
  // 私家团/拼小团均提供目的地当地专属用车，特殊路段可按当地规定换用小型车。
  localExclusiveVehicle: 134,
  // 服务标准页的住宿为必选：行程所列酒店费用 + 2 人/间。
  itineraryHotelIncluded: 10095,
  hotelTwoPerRoom: 7,
  // 当前产品儿童价不含床位，平台新版仍要求明确选择儿童住宿口径。
  childNoBed: 10091,
  // 当前产品明确包含酒店住宿，费用包含页必须勾选住宿条款。
  lodgingIncluded: 1079,
  // 产品包含儿童价，因此采用允许未成年人、但必须由成人陪同的规则。
  minorWithAdult: 46,
  outboundTransportExcluded: 1082,
  excessBaggageAndPersonalExpenses: 1120,
  // 出境产品费用页必须维护签证；包含签证需关联签证资源，这里只声明「不含」。
  outboundVisaExcluded: 613,
  pregnancyBookingRestriction: 1095,
  flightForceMajeureNotice: 98,
  complimentaryActivityNotice: 383,
  // 费用包含页：成人行程所列景点/场馆首道大门票。
  adultTicketIncluded: 13,
  // 费用包含页：儿童行程所列景点/场馆首道大门票。
  childTicketIncluded: 10087,
  // 交通须知：航班起飞前 [ ] 分钟到达机场办理登机手续。
  airportCheckIn: 491,
} as const;

/**
 * 境外（出境）条款模板与境内不同：境内必选条款在平台条款包里不存在时，
 * 按此表改用同语义的出境条款；空数组表示该模板没有对应条款，直接不选。
 *   3014 持证中文导游 → 3025 当地普通话导游服务
 *   1120 个人消费及超重行李 → 1121 出入境个人物品、超重行李与个人消费
 *   478、642 境内须知，出境模板无对应条款
 */
export const OVERSEAS_CLAUSE_ALTERNATIVES: Readonly<Record<number, readonly number[]>> = {
  [REQUIRED_CLAUSE_IDS.mandarinGuide]: [3025],
  [REQUIRED_CLAUSE_IDS.excessBaggageAndPersonalExpenses]: [1121],
  478: [],
  642: [],
};

/**
 * 说明&须知页（tab 4）追加勾选的须知条款：游船不可抗力、自费活动、娱乐场所、
 * 交通/证件/车辆/火车票/儿童票、长江码头、当地经济条件、旺季早餐。
 * 平台条款包按模板下发，缺失的条款静默跳过，不做失败条件；自由行同样勾选。
 */
export const OPTIONAL_NOTICE_CLAUSE_IDS = [
  400, 41672, 538, 485, 371, 467, 486, 526, 552, 479, REQUIRED_CLAUSE_IDS.airportCheckIn, 1174, 439, 473,
] as const;

export const CLAUSE_HEAD = {
  cid: "",
  ctok: "",
  cver: "1.0",
  lang: "01",
  sid: "8888",
  syscode: "09",
  auth: "",
  extension: [],
};

export const OUTBOUND_VISA_COUNTRY_COMPONENT = "outboundvisacontent";
export const AIRPORT_CHECK_IN_COMPONENT = "tripnoticeinput1";
export const AIRPORT_CHECK_IN_MINUTES = "120";
export const ADULT_TICKET_REMARKS_COMPONENT = "landticketremarks";
export const CHILD_TICKET_REMARKS_COMPONENT = "landticket2";

export const LODGING_SELF_PAY_NOTE = "单房差及儿童占床费用（如产生），具体金额以出行前实际确认为准";
export const HOLIDAY_PENALTY_RATE = 0.8;
export const HOLIDAY_PENALTY_PERCENT = 80;

export const HOLIDAY_UNBOOKING_RULE = {
  isHoliday: "T",
  // saveProductClauses 接收 0-100 的百分数，listProductClauses 回读 0-1 的比例。
  lossValue: HOLIDAY_PENALTY_PERCENT,
  travelAgencyLossValue: HOLIDAY_PENALTY_PERCENT,
  nonGroupLossValue: 0,
  nonGroupTravelAgencyLossValue: 0,
  minAdvanceDays: 0,
  maxAdvanceDays: 0,
} as const;

// 仅自由行可自定义标准条款（私家团的 isUnBookingInput 为 "F"，平台固定默认梯度）。
// 标准条款只录「行程当日」一行：旅行者与旅行社均收取总费用 100%，其余天数留空按 0 损失处理。
export const SAME_DAY_UNBOOKING_RULE = {
  isHoliday: "F",
  lossValue: 100,
  travelAgencyLossValue: 100,
  nonGroupLossValue: 0,
  nonGroupTravelAgencyLossValue: 0,
  minAdvanceDays: 0,
  maxAdvanceDays: 0,
  key: 0,
} as const;

// Saved platform clause IDs. The page-context payload is kept ID-only as well.
export const DEFAULT_SELECTED_CLAUSE_IDS = {
  1: [38536, 134, 10095, 7, 10091, 13, 10087, 3014],
  2: [REQUIRED_CLAUSE_IDS.outboundTransportExcluded, 1079, REQUIRED_CLAUSE_IDS.excessBaggageAndPersonalExpenses],
  3: [3031, 46, REQUIRED_CLAUSE_IDS.pregnancyBookingRestriction],
  4: [
    3011,
    REQUIRED_CLAUSE_IDS.flightForceMajeureNotice,
    REQUIRED_CLAUSE_IDS.complimentaryActivityNotice,
    478,
    37682,
    642,
    32716,
    563,
  ],
} as const;

// 自由行不套用私家团默认条款，但孕妇预订限制与航班不可抗力须知同样必选。
export const FREE_TRAVEL_SELECTED_CLAUSE_IDS: Record<number, readonly number[]> = {
  3: [REQUIRED_CLAUSE_IDS.pregnancyBookingRestriction],
  4: [REQUIRED_CLAUSE_IDS.flightForceMajeureNotice],
};
