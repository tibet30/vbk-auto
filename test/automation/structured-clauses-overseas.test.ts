import assert from "node:assert/strict";
import test from "node:test";
import { OVERSEAS_CLAUSE_ALTERNATIVES, saveStructuredProductClauses } from "../../src/main/automation/ctrip/clauses-api.js";
import { resolveClauseIds } from "../../src/main/automation/ctrip/structured-clause-items.js";
import { readFileSync } from "node:fs";
import { DEFAULT_SELECTED_CLAUSE_IDS } from "../../src/main/automation/ctrip/clauses-api.js";
import { noPageClauseClient } from "./structured-clauses.test-helpers.js";

const idsOf = (saved: Map<number, any[]>, tab: number) => (saved.get(tab) ?? []).map(item => item.clauseItemId);

test("境外条款包缺少境内必选条款时，改选出境模板的同语义条款，没有对应条款的直接不选", async () => {
  const { client, saved } = noPageClauseClient(false, true, { overseasTemplate: true });
  await saveStructuredProductClauses(client, "83238441", { productForm: "privateTour", overseasCountry: "俄罗斯" });
  assert.ok(idsOf(saved, 1).includes(3025));
  assert.ok(!idsOf(saved, 1).includes(3014));
  assert.ok(idsOf(saved, 2).includes(1121));
  assert.ok(!idsOf(saved, 2).includes(1120));
  assert.ok(!idsOf(saved, 4).includes(478));
  assert.ok(!idsOf(saved, 4).includes(642));
  const visa = saved.get(2)?.find(item => item.clauseItemId === 613);
  assert.equal(visa?.elementDtos.find((element: any) => element.componentCode === "outboundvisacontent")?.value, "俄罗斯");
});

test("出境签证国家取平台 visaInfos：申根多国归并成「申根国」，不写产品省份里的国家名", async () => {
  // 冰岛→挪威实跑：getClausePackage 的 additionalInfoDto.visaInfos=["申根国"]。
  // 旧逻辑按省份写「冰岛、挪威」被平台判「途径国家签证未维护」拒绝保存；必须用平台归并后的签证国家。
  const { client, saved } = noPageClauseClient(false, true, { overseasTemplate: true, visaInfos: ["申根国"] });
  await saveStructuredProductClauses(client, "83730911", { productForm: "groupTour", overseasCountry: "冰岛、挪威" });
  const visa = saved.get(2)?.find(item => item.clauseItemId === 613);
  assert.equal(visa?.elementDtos.find((element: any) => element.componentCode === "outboundvisacontent")?.value, "申根国");
});

test("visaInfos 只由 getClausePackage 回传时同样取到申根国", async () => {
  // 平台把签证国家放在哪个接口不确定：listProductClauses 的 centralDataDto 与 getClausePackage 的回传都要读。
  const { client, saved } = noPageClauseClient(false, true, { overseasTemplate: true, visaInfos: ["申根国"], visaInfosOn: "package" });
  await saveStructuredProductClauses(client, "83730911", { productForm: "groupTour", overseasCountry: "冰岛、挪威" });
  const visa = saved.get(2)?.find(item => item.clauseItemId === 613);
  assert.equal(visa?.elementDtos.find((element: any) => element.componentCode === "outboundvisacontent")?.value, "申根国");
});

test("境内产品不因平台回传 visaInfos 写入出境签证条款", async () => {
  // 境内产品的条款包里也可能带 visaInfos 与未勾选的出境签证条款；出境签证条款只对出境产品写，
  // 否则境内产品会多勾一条出境条款。
  const { client, saved } = noPageClauseClient(false, true, { visaClause: true, unselected: [613], visaInfos: ["申根国"] });
  await saveStructuredProductClauses(client, "79232466", { productForm: "privateTour" });
  assert.ok(!idsOf(saved, 2).includes(613));
});

test("境内条款包仍选原条款，不套用出境替代", async () => {
  const { client, saved } = noPageClauseClient();
  await saveStructuredProductClauses(client, "79232466", { productForm: "privateTour" });
  assert.ok(idsOf(saved, 1).includes(3014));
  assert.ok(idsOf(saved, 2).includes(1120));
  assert.ok(idsOf(saved, 4).includes(478));
  assert.ok(!idsOf(saved, 1).includes(3025));
  assert.ok(!idsOf(saved, 2).includes(613));
});

test("条款既不在条款包里也没有声明替代时仍报缺少必选条款", async () => {
  const types = [{ clauseTypeId: 2, clauseItemDtos: [{ clauseItemId: 1082 }], containers: [] }];
  assert.deepEqual(resolveClauseIds(types, 1120, OVERSEAS_CLAUSE_ALTERNATIVES), []);
  assert.deepEqual(resolveClauseIds(types, 999999, OVERSEAS_CLAUSE_ALTERNATIVES), [999999]);
  assert.deepEqual(resolveClauseIds(types, 1082, OVERSEAS_CLAUSE_ALTERNATIVES), [1082]);
});

test("真实出境条款包里，每个默认条款要么存在、要么有出境替代，没有登记的境内独有条款就失败", () => {
  const recorded = JSON.parse(readFileSync(new URL("../fixtures/overseas-clause-package-ids.json", import.meta.url), "utf8")) as { tabs: Record<string, number[]> };
  const unresolved: string[] = [];
  for (const [tab, defaults] of Object.entries(DEFAULT_SELECTED_CLAUSE_IDS)) {
    const types = [{ clauseTypeId: Number(tab), clauseItemDtos: recorded.tabs[tab]!.map((clauseItemId) => ({ clauseItemId })), containers: [] }];
    for (const id of defaults) {
      const resolved = resolveClauseIds(types, id, OVERSEAS_CLAUSE_ALTERNATIVES);
      if (resolved.some((candidate) => !recorded.tabs[tab]!.includes(candidate))) unresolved.push(`页签 ${tab} 条款 ${id}`);
    }
  }
  assert.deepEqual(unresolved, [], "这些默认条款在出境条款包里不存在且没有登记替代，保存时会报「VBK 条款包缺少必选条款」");
});
