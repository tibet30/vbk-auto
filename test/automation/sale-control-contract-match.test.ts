import test from "node:test";
import assert from "node:assert/strict";
import {
  isOverseasDestination,
  matchSaleControlContract,
  saleControlCategoryLabels,
} from "../../src/main/automation/ctrip/sale-control/contract-match.ts";

const domesticContract = {
  contractId: 5097849,
  saleMode: "P",
  categoryDtos: [
    { productCategoryId: 10, productCategoryName: "境内短途旅游" },
    { productCategoryId: 9, productCategoryName: "境内长途旅游" },
  ],
  patternDtos: [
    { productPatternId: 4, productPatternName: "私家团" },
    { productPatternId: 1, productPatternName: "跟团游" },
  ],
};

const overseasContract = {
  contractId: 4925635,
  saleMode: "P",
  categoryDtos: [
    { productCategoryId: 11, productCategoryName: "出境长途旅游" },
    { productCategoryId: 26, productCategoryName: "出境短途旅游" },
  ],
  patternDtos: [
    { productPatternId: 4, productPatternName: "私家团" },
    { productPatternId: 1, productPatternName: "跟团游" },
  ],
};

const visaContract = {
  contractId: 7723395,
  saleMode: "P",
  categoryDtos: [{ productCategoryId: 15, productCategoryName: "签证" }],
  patternDtos: [],
};

const russiaProduct = () => ({
  sales: { productType: "domesticShort", productForm: "privateTour" },
  basicInfo: { destination: "俄罗斯", meetingCity: "俄罗斯", province: "俄罗斯联邦" },
});

const chengduProduct = () => ({
  sales: { productType: "domesticShort", productForm: "privateTour" },
  basicInfo: { destination: "成都", meetingCity: "成都", province: "四川省" },
});

test("出境账号 + 境外产品选中出境短途合同", () => {
  const matched = matchSaleControlContract([visaContract, overseasContract], russiaProduct(), "privateTour");
  assert.equal(matched.contract.contractId, 4925635);
  assert.equal(matched.categoryName, "出境短途旅游");
  assert.equal(matched.category.productCategoryId, 26);
  assert.equal(matched.pattern.productPatternId, 4);
});

test("境内账号 + 境内产品选中境内短途合同", () => {
  const matched = matchSaleControlContract([domesticContract], chengduProduct(), "privateTour");
  assert.equal(matched.contract.contractId, 5097849);
  assert.equal(matched.categoryName, "境内短途旅游");
});

test("同时持有两类合同时按目的地选地域", () => {
  const contracts = [domesticContract, overseasContract];
  assert.equal(matchSaleControlContract(contracts, russiaProduct(), "privateTour").categoryName, "出境短途旅游");
  assert.equal(matchSaleControlContract(contracts, chengduProduct(), "privateTour").categoryName, "境内短途旅游");
});

test("境外产品只看出境类别，境内账号缺出境合同时报 0 候选", () => {
  assert.deepEqual(saleControlCategoryLabels(russiaProduct()), ["出境短途旅游"]);
  assert.throws(
    () => matchSaleControlContract([visaContract, domesticContract], russiaProduct(), "privateTour"),
    (error: Error) => error.message.includes("0 个候选")
      && error.message.includes("出境短途旅游")
      && error.message.includes("境内短途旅游"),
  );
});

test("境内产品在只有出境合同的账号上报 0 候选并列出账号实际类别", () => {
  assert.throws(
    () => matchSaleControlContract([overseasContract], chengduProduct(), "privateTour"),
    (error: Error) => error.message.includes("0 个候选")
      && error.message.includes("境内短途旅游")
      && error.message.includes("出境短途旅游"),
  );
});

test("地域无法判定时按境内 → 出境回退，仍要求唯一", () => {
  const unknown = { sales: { productType: "domesticShort", productForm: "privateTour" }, basicInfo: { destination: "圣彼得堡" } };
  assert.deepEqual(saleControlCategoryLabels(unknown), ["境内短途旅游", "出境短途旅游"]);
  assert.equal(matchSaleControlContract([overseasContract], unknown, "privateTour").categoryName, "出境短途旅游");
  assert.equal(matchSaleControlContract([domesticContract], unknown, "privateTour").categoryName, "境内短途旅游");
});

test("港澳台按出境短途处理", () => {
  const hongKong = { sales: { productType: "domesticShort", productForm: "privateTour" }, basicInfo: { province: "香港特别行政区" } };
  assert.equal(isOverseasDestination(hongKong), true);
  assert.equal(matchSaleControlContract([overseasContract], hongKong, "privateTour").categoryName, "出境短途旅游");
});

test("同类别多合同仍然判为歧义，不任选其一", () => {
  const duplicate = { ...domesticContract, contractId: 6000001 };
  assert.throws(
    () => matchSaleControlContract([domesticContract, duplicate], chengduProduct(), "privateTour"),
    /2 个候选/,
  );
});

test("长途产品在出境账号里选出境长途", () => {
  const product = russiaProduct();
  product.sales.productType = "domesticLong";
  const matched = matchSaleControlContract([overseasContract], product, "privateTour");
  assert.equal(matched.categoryName, "出境长途旅游");
});

test("目的地境外判定：省份非中国省级且无行政后缀才算境外", () => {
  assert.equal(isOverseasDestination(russiaProduct()), true);
  assert.equal(isOverseasDestination(chengduProduct()), false);
  assert.equal(isOverseasDestination({ basicInfo: { province: "成都市" } }), false);
  assert.equal(isOverseasDestination({ basicInfo: { province: "广西壮族自治区" } }), false);
  assert.equal(isOverseasDestination({ basicInfo: { destination: "日本" } }), true);
  assert.equal(isOverseasDestination({ basicInfo: { destination: "成都" } }), false);
});
