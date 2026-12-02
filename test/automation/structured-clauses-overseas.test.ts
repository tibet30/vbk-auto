import assert from "node:assert/strict";
import test from "node:test";
import { OVERSEAS_CLAUSE_ALTERNATIVES, saveStructuredProductClauses } from "../../src/main/automation/ctrip/clauses-api.js";
import { resolveClauseIds } from "../../src/main/automation/ctrip/structured-clause-items.js";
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
  const visa = saved.get(2)?.find(item => item.clauseItemId === 613);
  assert.equal(visa?.elementDtos.find((element: any) => element.componentCode === "outboundvisacontent")?.value, "俄罗斯");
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
