// 人工选点下拉的候选文案：境外候选靠「中文名（本地原名）+ 国家层 + 地址」区分同名 POI。
import test from "node:test";
import assert from "node:assert/strict";
import type { PoiSuggestCandidate } from "../../src/shared/contracts.js";
import {
  formatCandidateDetail,
  formatCandidateLocation,
  formatCandidateOptionLabel,
} from "../../src/renderer/app/views/workspace/review-summary-itinerary-poi-labels.js";

function candidate(overrides: Partial<PoiSuggestCandidate> = {}): PoiSuggestCandidate {
  return {
    index: 0,
    poiName: "卡累利阿共和国地方志博物馆",
    poiId: 80645,
    province: "卡累利阿共和国",
    city: "彼得罗扎沃茨克",
    district: null,
    country: "俄罗斯",
    selectable: true,
    textFields: [],
    ...overrides,
  };
}

test("境外候选：中文名带本地原名，补国家层与短地址", () => {
  const label = formatCandidateOptionLabel(candidate({
    localName: "Национальный музей Республики Карелия",
    address: "пл. Ленина, 1, Петрозаводск",
  }));
  assert.equal(
    label,
    "卡累利阿共和国地方志博物馆（Национальный музей Республики Карелия） · 俄罗斯/卡累利阿共和国/彼得罗扎沃茨克 · пл. Ленина, 1, Петрозаводск",
  );
});

test("本地原名与展示名相同不重复，境内候选不补国家层", () => {
  assert.equal(
    formatCandidateOptionLabel(candidate({
      poiName: "晋祠", localName: "晋祠", country: "中国",
      province: "山西", city: "太原", district: "晋源区", address: "晋源区晋祠镇",
    })),
    "晋祠 · 山西/太原/晋源区 · 晋源区晋祠镇",
  );
});

test("无本地原名、无地址时只留名称与地域，缺行政区才写地域未知", () => {
  assert.equal(formatCandidateOptionLabel(candidate({ localName: null, address: null })), "卡累利阿共和国地方志博物馆 · 俄罗斯/卡累利阿共和国/彼得罗扎沃茨克");
  assert.equal(formatCandidateLocation(candidate({ province: null, city: null, country: null })), "地域未知");
});

test("超长地址在选项里截断，详情行保留更长地址", () => {
  const address = "卡累利阿共和国彼得罗扎沃茨克市列宁广场一号地方志博物馆东侧入口旁";
  const label = formatCandidateOptionLabel(candidate({ address }));
  assert.match(label, /…$/u);
  assert.equal(label.split(" · ").at(-1)?.length, 31);
  assert.equal(formatCandidateDetail(candidate({ address })), `POI 80645 · 地址 ${address}`);
});

test("选中详情行给出 POI ID、完整地址与坐标，便于回平台对账", () => {
  assert.equal(
    formatCandidateDetail(candidate({ address: "пл. Ленина, 1", latitude: 61.7876, longitude: 34.3469 })),
    "POI 80645 · 地址 пл. Ленина, 1 · 坐标 61.7876, 34.3469",
  );
  assert.equal(formatCandidateDetail(candidate({ poiId: null })), null);
});
