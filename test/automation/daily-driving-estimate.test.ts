// 覆盖每日行车估算、交通卡录入及平台篡改里程耗时的拦截。

import assert from "node:assert/strict";
import test from "node:test";
import { estimateDailyDrive } from "../../src/shared/daily-driving-estimate.js";
import { fillItineraryDraftApi } from "../../src/main/automation/ctrip/itinerary/api-entry.js";
import {
  baseProduct, baseProductTitle, callLog, clearRouteHandlers, installFetchStub,
  makeFakePage, makeHandlers, resetCallLog, routeHandlers, uninstallFetchStub,
} from "./itinerary-api.test-helpers.js";

const transport = { transport: "shared" } as const;
const scenicDay = {
  day: 1,
  title: "景点甲-景点乙-景点丙",
  spots: [
    { name: "景点甲", poiName: "景点甲", poiId: 1, latitude: 30, longitude: 100 },
    { name: "景点乙", poiName: "景点乙", poiId: 2, latitude: 31, longitude: 100 },
    { name: "景点丙", poiName: "景点丙", poiId: 3, latitude: 30, longitude: 100 },
  ],
};

test("估算按当前景点顺序逐段相加，删除景点后重新计算", () => {
  const product = { operations: transport };
  assert.deepEqual(estimateDailyDrive(product, scenicDay), {
    distanceKm: 300, durationMinutes: 400, source: "coordinates",
  });
  assert.deepEqual(estimateDailyDrive(product, { ...scenicDay, spots: scenicDay.spots.slice(0, 2) }), {
    distanceKm: 150, durationMinutes: 200, source: "coordinates",
  });
});

test("路线不明确、坐标缺失或当天不用车时留空", () => {
  const product = { operations: transport };
  for (const spotChange of [{ latitude: null }, { relation: "or" }, { poiId: null }]) {
    assert.equal(estimateDailyDrive(product, {
      ...scenicDay, spots: [{ ...scenicDay.spots[0]!, ...spotChange }, ...scenicDay.spots.slice(1)],
    }), undefined);
  }
  assert.equal(estimateDailyDrive(product, { ...scenicDay, title: "丽江-全天自由活动" }), undefined);
  assert.equal(estimateDailyDrive(product, { ...scenicDay, title: "丽江-乘坐火车-昆明" }), undefined);
  assert.equal(estimateDailyDrive({ operations: { transport: "none" } }, scenicDay), undefined);
});

test("优先使用当前运营原文的里程与耗时，人工删点后重新估算", () => {
  const product = {
    operations: transport,
    basicInfo: { userIdea: "D1 景点甲-景点乙-景点丙，行车里程：200公里，车程：3小时15分钟" },
    diagnostics: { routeRequirementMessages: ["D1 景点甲-景点乙-景点丙，行车里程：220.5公里，车程：3小时30分钟"] },
  };
  assert.deepEqual(estimateDailyDrive(product, scenicDay), {
    distanceKm: 220.5, durationMinutes: 210, source: "operator",
  });
  assert.deepEqual(estimateDailyDrive({
    ...product, manualReview: { itinerarySpotRemovals: [{ day: 1, name: "景点丙", removedAt: "2026-12-12" }] },
  }, { ...scenicDay, spots: scenicDay.spots.slice(0, 2) }), {
    distanceKm: 150, durationMinutes: 200, source: "coordinates",
  });
});

type Card = { activeType: { key: number }; distance: number; driveTime: number; description: string };
type Details = { tourDailyDescriptions: Array<{ tourDailyInfos: Card[] }> };

for (const mode of ["正常", "校验丢里程", "回读丢耗时"] as const) {
  test(`拼车行程接口交通卡写入及回读 · ${mode}`, async () => {
    resetCallLog();
    installFetchStub();
    try {
      const handlers = makeHandlers({ readbackOverrides: { title: baseProductTitle, useCar: { key: "P", name: "拼车" } } });
      Object.assign(routeHandlers, handlers);
      const checkPath = "/restapi/soa2/15638/checkTourDaily";
      const detailPath = "/restapi/soa2/20049/getTourDailyDetail.json";
      const savePath = "/restapi/soa2/20049/saveTourDailyDetail.json";
      let card: Card | undefined;
      routeHandlers[checkPath] = (body) => {
        const response = handlers[checkPath](body);
        const draft = JSON.parse(response.tourDaily) as Details;
        const traffic = draft.tourDailyDescriptions[0]?.tourDailyInfos.find((info) => info.activeType.key === 8);
        if (mode === "校验丢里程" && traffic) traffic.distance = 0;
        return { ...response, tourDaily: JSON.stringify(draft) };
      };
      routeHandlers[savePath] = (body) => {
        const draft = body.tourInfo as Details;
        card = draft.tourDailyDescriptions[0]?.tourDailyInfos.find((info) => info.activeType.key === 8);
        return handlers[savePath]();
      };
      routeHandlers[detailPath] = () => {
        const response = handlers[detailPath]();
        const first = response.tourInfo?.tourDailyDescriptions[0] as Details["tourDailyDescriptions"][number] | undefined;
        if (card && first) {
          first.tourDailyInfos = first.tourDailyInfos.filter((info) => info.activeType.key !== 8);
          first.tourDailyInfos.splice(1, 0, { ...card, driveTime: mode === "回读丢耗时" ? 0 : card.driveTime });
        }
        return response;
      };
      const run = fillItineraryDraftApi(makeFakePage() as Parameters<typeof fillItineraryDraftApi>[0], {
        ...baseProduct,
        operations: { ...baseProduct.operations, ...transport },
        basicInfo: { userIdea: "D1 丽江-丽江古城\n行驶距离：123.4公里\n车程：2小时5分钟" },
      }, { productId: "77035928" });
      if (mode === "校验丢里程") {
        await assert.rejects(run, /交通卡片被改写或丢失/);
        assert.ok(!callLog.some((entry) => entry.endpoint === savePath));
      } else {
        if (mode === "回读丢耗时") await assert.rejects(run, /交通卡片行驶距离或行驶时间不一致/);
        else await run;
        assert.deepEqual([card?.distance, card?.driveTime], [123.4, 125]);
      }
    } finally {
      clearRouteHandlers();
      uninstallFetchStub();
    }
  });
}

test("禁止把飞行、高铁或轮渡两端的景点距离换算为公路里程", () => {
  for (const leg of ["飞往景点乙", "飞景点乙", "直飞景点乙", "高铁前往景点乙", "乘坐高铁前往景点乙", "乘轮渡到达景点乙"]) {
    const product = { operations: transport, basicInfo: { userIdea: `D1 景点甲-${leg}-景点丙` } };
    assert.equal(estimateDailyDrive(product, scenicDay), undefined, leg);
  }
  const roadOnly = { ...scenicDay, title: "景点甲-飞来寺-景点丙" };
  assert.equal(estimateDailyDrive({ operations: transport }, roadOnly)?.source, "coordinates");
});

test("车程区间不能被截成单值或被坐标估算替代", () => {
  for (const time of ["2小时30分到3小时", "2小时30分钟至3小时", "45分钟至1小时", "2–3小时"]) {
    const product = { operations: transport, basicInfo: { userIdea: `D1 景点甲-景点乙，行车里程：200公里，车程：${time}` } };
    assert.equal(estimateDailyDrive(product, scenicDay), undefined, time);
  }
});

test("里程区间不能被坐标估算替代，单一里程仍使用运营数据", () => {
  for (const distance of ["180–200公里", "180公里至200公里"]) {
    const product = { operations: transport, basicInfo: { userIdea: `D1 景点甲-景点乙，行车里程：${distance}，车程：3小时` } };
    assert.equal(estimateDailyDrive(product, scenicDay), undefined, distance);
  }
  const product = { operations: transport, basicInfo: { userIdea: "D1 景点甲-景点乙，行车里程：180公里，车程：3小时" } };
  assert.deepEqual(estimateDailyDrive(product, scenicDay), { distanceKm: 180, durationMinutes: 180, source: "operator" });
});
