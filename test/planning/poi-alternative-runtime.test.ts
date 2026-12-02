// 运行时接线：境外景点原名查不到时，AI 给出其他名称、搜到后由 AI 裁决绑定；国内产品行为不变。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { buildPoiSuggestDetailResult } from "../../src/main/infrastructure/poi-suggest-detail.js";
import { DbOrchestratorRuntime } from "../../src/main/planning/runtime.js";
import type { VbkBrowser } from "../../src/main/infrastructure/vbk-browser.js";

const ru = (id: number, name: string, city: string) => ({ poiId: id, poiName: name, localName: "x", latitude: 59.94, longitude: 30.31,
  district: { districtName: city, districtType: "City", parents: [{ districtName: "俄罗斯", districtType: "Country" }] } });
const cn = (id: number, name: string) => ({ poiId: id, poiName: name, localName: name,
  district: { districtName: "成都", districtType: "City", parents: [{ districtName: "四川", districtType: "Province" }, { districtName: "中国", districtType: "Country" }] } });
const detailOf = (list: unknown[]) => buildPoiSuggestDetailResult({ httpStatus: 200, businessStatus: "Success", best: null, payload: {}, poiList: list });

function setup(options: { destination: string; province: string; route: string; spot: string }) {
  const db = new VbkDatabase(fs.mkdtempSync(path.join(os.tmpdir(), "vbk-poi-alt-")));
  const detail = db.createProduct({ destination: options.destination, days: 1, productForm: "privateTour", userIdea: options.route });
  db.updateProduct(detail.id, { ...detail.product, basicInfo: { ...detail.product.basicInfo, province: options.province, destinationCity: options.destination, meetingCity: options.destination, userIdea: options.route },
    itinerary: [{ day: 1, title: options.route, spots: [{ name: options.spot, kind: "attraction", poiId: null, poiName: null }] }] } as never);
  return { db, id: detail.id };
}

function runtimeOf(db: VbkDatabase, queries: string[], proposed: string[][], catalogue: Record<string, unknown[]>) {
  return new DbOrchestratorRuntime(db, {} as VbkBrowser, undefined, undefined, undefined,
    async ({ candidates }) => ({ pickedText: candidates.find((item) => /80643/.test(item.text))?.text ?? null, confidence: 0.93, reasoning: "冬宫即冬宫博物馆" }),
    { poi: async (keyword: string) => { queries.push(keyword); return detailOf(catalogue[keyword] ?? [cn(99, "成都博物馆")]); }, poiAvailability: async () => ({ status: "available" as const }) } as never,
    async (request) => { proposed.push(request.tried); return ["冬宫"]; });
}

test("境外产品：原名查不到时换名搜索，AI 裁决后绑定，并记录搜过的名称", async () => {
  const { db, id } = setup({ destination: "俄罗斯", province: "俄罗斯联邦", route: "Day1：圣彼得堡-冬宫博物馆", spot: "冬宫博物馆" });
  const queries: string[] = [], proposed: string[][] = [];
  const result = await runtimeOf(db, queries, proposed, { 冬宫: [ru(80643, "冬宫", "圣彼得堡")] })
    .resolvePoiSelection(id, "冬宫博物馆", { destinationCity: "俄罗斯", province: "俄罗斯联邦", itineraryDay: 1, spotName: "冬宫博物馆" } as never);
  assert.equal(result.status, "available");
  assert.equal(result.status === "available" && result.match?.poiId, 80643);
  assert.deepEqual(queries, ["冬宫博物馆", "冬宫"]);
  assert.deepEqual(proposed, [["冬宫博物馆"]]);
});

test("国内产品行为不变：同样查不到时既不问 AI 换名，也不发第二次搜索", async () => {
  const { db, id } = setup({ destination: "成都", province: "四川", route: "Day1：成都-杜甫草堂", spot: "杜甫草堂" });
  const queries: string[] = [], proposed: string[][] = [];
  const result = await runtimeOf(db, queries, proposed, {})
    .resolvePoiSelection(id, "杜甫草堂", { destinationCity: "成都", province: "四川", itineraryDay: 1, spotName: "杜甫草堂" } as never);
  assert.notEqual(result.status, "available");
  assert.deepEqual(queries, ["杜甫草堂"]);
  assert.deepEqual(proposed, []);
});

test("没有配置换名能力时境外产品也保持原行为", async () => {
  const { db, id } = setup({ destination: "俄罗斯", province: "俄罗斯联邦", route: "Day1：圣彼得堡-冬宫博物馆", spot: "冬宫博物馆" });
  const queries: string[] = [];
  const runtime = new DbOrchestratorRuntime(db, {} as VbkBrowser, undefined, undefined, undefined, undefined,
    { poi: async (keyword: string) => { queries.push(keyword); return detailOf([cn(99, "成都博物馆")]); } } as never);
  const result = await runtime.resolvePoiSelection(id, "冬宫博物馆", { destinationCity: "俄罗斯", province: "俄罗斯联邦", itineraryDay: 1, spotName: "冬宫博物馆" } as never);
  assert.notEqual(result.status, "available");
  assert.deepEqual(queries, ["冬宫博物馆"]);
});
