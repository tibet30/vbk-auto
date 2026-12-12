// 回归：境外产品省份可跨多国（冰岛、挪威）。城市国家门禁按国家集合放行，跨国住宿城市给「把该国加进省份」建议，误解析地名不会被引到别国。
import assert from "node:assert/strict";
import test from "node:test";
import {
  countryNamesFromProvince, provinceIncludesCountry, provinceIsCountryNames, splitProvinceLabels,
} from "../../src/main/../shared/destination-region.js";
import { selectAdministrativeCity } from "../../src/main/automation/ctrip/basic-info/administrative-city.js";
import { routeLocationBlockers } from "../../src/shared/route-location-evidence.js";
import { applyInputProbePatch } from "../../src/main/planning/input-probe/patch.js";
import { probeFingerprint } from "../../src/main/planning/input-probe/inputs.js";
import { probeProductInputs } from "../../src/main/planning/input-probe/probe.js";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import { InputProbeMismatch, type InputProbeCity, type InputProbeRemote } from "../../src/main/planning/input-probe/types.js";

test("省份国家集合解析：拆分、国家归属、是否为公认国家、标签拆分", () => {
  assert.deepEqual(countryNamesFromProvince("冰岛、挪威"), ["冰岛", "挪威"]);
  assert.deepEqual(countryNamesFromProvince("俄罗斯联邦"), ["俄罗斯"]);
  assert.deepEqual(countryNamesFromProvince("四川"), ["中国"]);
  assert.equal(provinceIncludesCountry("挪威", "冰岛、挪威"), true);
  assert.equal(provinceIncludesCountry("瑞典", "冰岛、挪威"), false);
  assert.equal(provinceIsCountryNames("冰岛、挪威"), true);
  assert.equal(provinceIsCountryNames("伊尔库茨克州"), false, "州名不算国家集合");
  assert.deepEqual(splitProvinceLabels("冰岛、挪威"), ["冰岛", "挪威"]);
  assert.deepEqual(splitProvinceLabels("四川"), ["四川"]);
});

test("城市国家门禁按国家集合放行：多国产品接受别国城市，单国仍挡住", () => {
  const tromso = { cityId: 50001, cityName: "特罗姆瑟", provinceName: "特罗姆斯郡", countryName: "挪威" };
  assert.equal(selectAdministrativeCity([tromso], "特罗姆瑟", { province: "冰岛、挪威" }).cityId, 50001);
  assert.throws(() => selectAdministrativeCity([tromso], "特罗姆瑟", { province: "冰岛" }), /和要求.*|≠1|0个/u);
});

test("多国产品里常见同名城市（维克）按主国家解析，不被次国家同名拖成歧义", () => {
  const many = [
    { cityId: 9195, cityName: "维克", provinceName: "南部区", countryName: "冰岛" },
    { cityId: 7001, cityName: "维克", provinceName: "诺尔兰郡", countryName: "挪威" },
    { cityId: 7002, cityName: "维克", provinceName: "韦斯特兰郡", countryName: "挪威" },
    { cityId: 7003, cityName: "维克", provinceName: "罗加兰郡", countryName: "挪威" },
  ];
  assert.equal(selectAdministrativeCity(many, "维克", { province: "冰岛" }).cityId, 9195);
  assert.equal(selectAdministrativeCity(many, "维克", { province: "冰岛、挪威" }).cityId, 9195, "主国家冰岛内唯一");
});

test("主国家内也有多个同名时仍判歧义，不乱选", () => {
  const ambiguousInPrimary = [
    { cityId: 1, cityName: "维克", provinceName: "南部区", countryName: "冰岛" },
    { cityId: 2, cityName: "维克", provinceName: "北部区", countryName: "冰岛" },
    { cityId: 3, cityName: "维克", provinceName: "诺尔兰郡", countryName: "挪威" },
  ];
  assert.throws(() => selectAdministrativeCity(ambiguousInPrimary, "维克", { province: "冰岛、挪威" }), /无法唯一匹配/u);
});

const CITIES: InputProbeCity[] = [
  { cityId: 1001, cityName: "雷克雅未克", provinceName: "首都区", countryName: "冰岛" },
  { cityId: 9195, cityName: "维克", provinceName: "南部区", countryName: "冰岛" },
  { cityId: 50001, cityName: "特罗姆瑟", provinceName: "特罗姆斯郡", countryName: "挪威" },
  { cityId: 7372, cityName: "上岛", provinceName: "巴斯特尔岛", countryName: "瓜德罗普岛" },
];

function remote(): InputProbeRemote {
  return {
    async lookup(name, _subject, province) {
      const candidates = CITIES.filter((item) => item.cityName === name);
      if (!candidates.length) throw new InputProbeMismatch(`VBK 城市列表没有「${name}」`);
      try {
        return selectAdministrativeCity(candidates, name, { province }) as InputProbeCity;
      } catch (error) {
        throw new InputProbeMismatch((error as Error).message);
      }
    },
    async search(keyword) {
      return CITIES.filter((item) => item.cityName.includes(keyword));
    },
  };
}

function iceland(hotelCity: string, province = "冰岛") {
  const detail = buildProductSnapshot({ destination: "冰岛", days: 3, productForm: "privateTour" });
  const value = detail.product as Record<string, any>;
  Object.assign(value.basicInfo, {
    days: 3, nights: 2, meetingCity: "雷克雅未克", destinationCity: "雷克雅未克", province,
    userIdea: "D1：雷克雅未克接机\nD2：飞特罗姆瑟-入住特罗姆瑟\nD3：特罗姆瑟送机",
  });
  Object.assign(value.operations, { pickupCity: "雷克雅未克" });
  value.itinerary = [
    { day: 1, title: "接机", spots: [], hotel: "平台酒店", hotelCity: "雷克雅未克" },
    { day: 2, title: "特罗姆瑟", spots: [], hotel: "平台酒店", hotelCity },
    { day: 3, title: "送机", spots: [], hotel: "无" },
  ];
  return value;
}

test("跨国住宿城市：自动把挪威加进产品省份并重新核验通过，无需人工确认", async () => {
  const input = iceland("特罗姆瑟");
  const report = await probeProductInputs(remote(), input);
  assert.deepEqual(report.findings, [], "跨国城市不再卡成待决项");
  assert.deepEqual(report.autoFixes.map(({ id, to, via, patch }) => ({ id, to, via, patch })), [
    { id: "stay-2", to: "挪威", via: "crossCountry", patch: { kind: "addProvinceCountry", country: "挪威" } },
  ]);
  const repaired = report.autoFixes.reduce((value, fix) => applyInputProbePatch(value, fix.patch), input);
  assert.equal(repaired.basicInfo.province, "冰岛、挪威");
});

test("误解析地名（上岛恰好匹配瓜德罗普岛）不被当跨国：不给加国家建议，仍提示省份对不上", async () => {
  const input = iceland("上岛");
  const report = await probeProductInputs(remote(), input);
  const stay = report.findings.find((finding) => finding.id === "stay-2")!;
  assert.ok(stay.suggestions.every((item) => item.patch.kind !== "addProvinceCountry"), "不得建议加入瓜德罗普岛");
  assert.doesNotMatch(stay.problem, /把它加进产品省份/u);
});

const NORDIC: InputProbeCity[] = [
  ...CITIES,
  { cityId: 39195, cityName: "雷讷", provinceName: "诺尔兰郡", countryName: "挪威" },
  { cityId: 98642, cityName: "奥镇", provinceName: "诺尔兰郡", countryName: "挪威" },
];

function nordicRemote(): InputProbeRemote {
  return {
    async lookup(name, _subject, province) {
      const candidates = NORDIC.filter((item) => item.cityName === name);
      if (!candidates.length) throw new InputProbeMismatch(`VBK 城市列表没有「${name}」`);
      try {
        return selectAdministrativeCity(candidates, name, { province }) as InputProbeCity;
      } catch (error) {
        throw new InputProbeMismatch((error as Error).message);
      }
    },
    async search(keyword) {
      return NORDIC.filter((item) => item.cityName.includes(keyword));
    },
  };
}

test("端到端：冰岛→挪威 10 天行程，跨国城市自动加挪威，VBK 缺失的斯沃尔维尔保持待决且候选是挪威城市", async () => {
  const detail = buildProductSnapshot({ destination: "冰岛", days: 10, productForm: "groupTour" });
  const value = detail.product as Record<string, any>;
  Object.assign(value.basicInfo, {
    days: 10, nights: 9, meetingCity: "雷克雅未克", destinationCity: "雷克雅未克", province: "冰岛",
    userIdea: "D5：雷克雅未克-飞往特罗姆瑟-住特罗姆瑟\nD6：特罗姆瑟-住特罗姆瑟\nD7：特罗姆瑟-住特罗姆瑟\nD8：特罗姆瑟-罗弗敦-斯沃尔维尔-住斯沃尔维尔\nD9：斯沃尔维尔-雷讷-奥镇-住斯沃尔维尔",
  });
  Object.assign(value.operations, { pickupCity: "雷克雅未克" });
  value.itinerary = [
    { day: 1, title: "接机", spots: [], hotel: "平台酒店", hotelCity: "雷克雅未克" },
    { day: 2, title: "维克", spots: [], hotel: "平台酒店", hotelCity: "维克" },
    { day: 3, title: "维克", spots: [], hotel: "平台酒店", hotelCity: "维克" },
    { day: 4, title: "雷克雅未克", spots: [], hotel: "平台酒店", hotelCity: "雷克雅未克" },
    { day: 5, title: "特罗姆瑟", spots: [], hotel: "平台酒店", hotelCity: "特罗姆瑟" },
    { day: 6, title: "特罗姆瑟", spots: [], hotel: "平台酒店", hotelCity: "特罗姆瑟" },
    { day: 7, title: "特罗姆瑟", spots: [], hotel: "平台酒店", hotelCity: "特罗姆瑟" },
    { day: 8, title: "罗弗敦", spots: [], hotel: "平台酒店", hotelCity: "斯沃尔维尔" },
    { day: 9, title: "罗弗敦", spots: [], hotel: "平台酒店", hotelCity: "斯沃尔维尔" },
    { day: 10, title: "送机", spots: [], hotel: "无" },
  ];
  const report = await probeProductInputs(nordicRemote(), value);
  const addNorway = report.autoFixes.filter((fix) => fix.patch.kind === "addProvinceCountry");
  assert.equal(addNorway.length, 1, "挪威只加一次");
  assert.equal(addNorway[0]!.to, "挪威");
  assert.deepEqual(report.findings.map((finding) => finding.id).sort(), ["stay-8", "stay-9"], "只剩 VBK 缺失的斯沃尔维尔待决");
  for (const finding of report.findings) {
    assert.match(finding.problem, /VBK 城市库里没有这个城市/u);
    const stayCities = finding.suggestions.flatMap((item) => (item.patch.kind === "stayCity" ? [item.patch.city] : []));
    assert.ok(stayCities.some((city) => ["雷讷", "奥镇"].includes(city)), "加挪威后，候选里出现了同片区的挪威城市（此前省份只有冰岛时搜不到）");
  }
});

test("多国产品地域门：已绑定 POI 的国家落在产品国家集合内就不判跨省缺项，集合外仍判", () => {
  const product = {
    basicInfo: { province: "冰岛、挪威", destination: "冰岛" },
    itinerary: [
      { day: 2, title: "塞里雅兰瀑布-维克黑沙滩", spots: [
        { name: "塞里雅兰瀑布", poiId: 18093045, poiName: "塞利亚兰瀑布", province: "南部区", country: "冰岛", city: "" },
      ] },
      { day: 5, title: "特罗姆瑟", spots: [
        { name: "北极大教堂", poiId: 5001, poiName: "北极大教堂", province: "特罗姆斯郡", country: "挪威", city: "特罗姆瑟" },
      ] },
      { day: 6, title: "乱入景点", spots: [
        { name: "埃菲尔铁塔", poiId: 9001, poiName: "埃菲尔铁塔", province: "法兰西岛大区", country: "法国", city: "巴黎" },
      ] },
    ],
  };
  const labels = routeLocationBlockers(product).map((issue) => issue.label);
  assert.ok(!labels.some((label) => label.includes("塞里雅兰瀑布")), "冰岛景点在集合内，不判缺项");
  assert.ok(!labels.some((label) => label.includes("北极大教堂")), "挪威景点在集合内，不判缺项");
  assert.ok(labels.some((label) => label.includes("埃菲尔铁塔")), "法国景点在集合外，仍判地域缺项");
});

test("境外景点在当天有路线证据收据时也不被省级行政门误判（境外无省级节点）", () => {
  const product = {
    basicInfo: { province: "冰岛、挪威", destination: "冰岛" },
    itinerary: [
      { day: 5, title: "雷克雅未克-哈帕音乐厅-飞特罗姆瑟", spots: [
        { name: "哈帕音乐厅", poiId: 24651446, poiName: "哈帕音乐厅和会议中心", province: "首都区", country: "冰岛", city: "雷克雅未克" },
      ] },
    ],
    diagnostics: { routeLocations: [
      { day: 5, name: "雷克雅未克", province: "", city: "雷克雅未克", districtId: 1, position: 0, sourceRoute: "雷克雅未克-哈帕音乐厅-飞特罗姆瑟", routeKey: "k5" },
    ] },
  };
  const labels = routeLocationBlockers(product).map((issue) => issue.label);
  assert.ok(!labels.some((label) => label.includes("哈帕音乐厅")), "境外景点国家在集合内，有路线收据也不误判");
});

test("addProvinceCountry 去重：已含该国家时省份不变", () => {
  const base = { basicInfo: { province: "冰岛、挪威" } };
  assert.equal(applyInputProbePatch(base, { kind: "addProvinceCountry", country: "挪威" }).basicInfo.province, "冰岛、挪威");
  assert.equal(applyInputProbePatch({ basicInfo: { province: "冰岛" } }, { kind: "addProvinceCountry", country: "挪威" }).basicInfo.province, "冰岛、挪威");
});

const SWEDEN_CITIES: InputProbeCity[] = [
  ...CITIES,
  { cityId: 27502, cityName: "斯德哥尔摩", provinceName: "斯德哥尔摩省", countryName: "瑞典" },
];

function swedenRemote(): InputProbeRemote {
  return {
    async lookup(name, _subject, province) {
      const candidates = SWEDEN_CITIES.filter((item) => item.cityName === name);
      if (!candidates.length) throw new InputProbeMismatch(`VBK 城市列表没有「${name}」`);
      try {
        return selectAdministrativeCity(candidates, name, { province }) as InputProbeCity;
      } catch (error) {
        throw new InputProbeMismatch((error as Error).message);
      }
    },
    async search(keyword) {
      return SWEDEN_CITIES.filter((item) => item.cityName.includes(keyword));
    },
  };
}

test("接团城市跨国补齐后，后续城市的国家不符不再被当成省份写错压掉", async () => {
  const detail = buildProductSnapshot({ destination: "冰岛", days: 2, productForm: "privateTour" });
  const value = detail.product as Record<string, any>;
  Object.assign(value.basicInfo, {
    days: 2, nights: 1, meetingCity: "特罗姆瑟", destinationCity: "特罗姆瑟", province: "冰岛",
    userIdea: "D1：特罗姆瑟接机-住宿斯德哥尔摩\nD2：斯德哥尔摩-送机",
  });
  Object.assign(value.operations, { pickupCity: "特罗姆瑟" });
  value.itinerary = [
    { day: 1, title: "接机-斯德哥尔摩", spots: [], hotel: "平台酒店", hotelCity: "斯德哥尔摩" },
    { day: 2, title: "送机", spots: [], hotel: "无", hotelCity: "" },
  ];
  const report = await probeProductInputs(swedenRemote(), value);
  assert.deepEqual(report.findings, [], "两个城市都归一到可核验的国家");
  const countries = report.autoFixes.filter((fix) => fix.patch.kind === "addProvinceCountry").map((fix) => fix.to);
  assert.deepEqual(countries, ["挪威", "瑞典"], "接团城市补挪威后，住宿城市的瑞典也要被补上");
});

test("当晚原文与住宿城市冲突时，不追加错填城市的国家", async () => {
  const input = iceland("斯德哥尔摩");
  const report = await probeProductInputs(swedenRemote(), input);
  assert.equal(report.autoFixes.some((fix) => fix.patch.kind === "addProvinceCountry"), false);
  const stay = report.findings.find((finding) => finding.id === "stay-2");
  assert.ok(stay);
  assert.ok(stay.suggestions.every((suggestion) => suggestion.patch.kind !== "addProvinceCountry"));
  const revised = structuredClone(input);
  revised.basicInfo.userIdea = input.basicInfo.userIdea.replace("入住特罗姆瑟", "入住斯德哥尔摩");
  assert.notEqual(probeFingerprint(input), probeFingerprint(revised));
  const verified = await probeProductInputs(swedenRemote(), revised);
  assert.ok(verified.autoFixes.some((fix) => fix.patch.kind === "addProvinceCountry" && fix.to === "瑞典"));
});
