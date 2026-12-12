// 验证境内外产品使用各自的条款模板与签证国家字段。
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
  const { client, saved } = noPageClauseClient(false, true, { overseasTemplate: true, visaInfos: ["申根国"] });
  await saveStructuredProductClauses(client, "83730911", { productForm: "groupTour", overseasCountry: "冰岛、挪威" });
  const visa = saved.get(2)?.find(item => item.clauseItemId === 613);
  assert.equal(visa?.elementDtos.find((element: any) => element.componentCode === "outboundvisacontent")?.value, "申根国");
});

test("visaInfos 只由 getClausePackage 回传时同样取到申根国", async () => {
  const { client, saved } = noPageClauseClient(false, true, { overseasTemplate: true, visaInfos: ["申根国"], visaInfosOn: "package" });
  await saveStructuredProductClauses(client, "83730911", { productForm: "groupTour", overseasCountry: "冰岛、挪威" });
  const visa = saved.get(2)?.find(item => item.clauseItemId === 613);
  assert.equal(visa?.elementDtos.find((element: any) => element.componentCode === "outboundvisacontent")?.value, "申根国");
});

test("境内产品不因平台回传 visaInfos 写入出境签证条款", async () => {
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

test("条款包 visaInfos 优先于列表的 visaCountries，并在两处都缺 visaInfos 时保留兜底", async () => {
  for (const visaInfos of [["申根国"], undefined]) {
    const { client, saved } = noPageClauseClient(false, true, { overseasTemplate: true, visaInfos, visaInfosOn: "package" });
    const fetch = client.vbkSessionFetch;
    client.vbkSessionFetch = async (request) => {
      const response = await fetch(request);
      if (request.endpoint.endsWith("listProductClauses")) {
        response.payload.centralDataDto.additionalInfoDto.visaCountries = { IS: "冰岛", NO: "挪威" };
      }
      return response;
    };
    await saveStructuredProductClauses(client, "83730911", { productForm: "groupTour", overseasCountry: "冰岛" });
    const visa = saved.get(2)?.find(item => item.clauseItemId === 613);
    assert.equal(visa?.elementDtos.find((element: any) => element.componentCode === "outboundvisacontent")?.value,
      visaInfos ? "申根国" : "冰岛、挪威");
  }
});
