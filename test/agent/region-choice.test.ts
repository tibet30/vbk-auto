// 回放拉斯维加斯同名城市查询，验证生产探测、运营选择及隔离数据库回读。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { forbidNetwork } from "../../scripts/product-regression/isolation.js";
import { inputProbeDecision } from "../../src/main/agent/core-preparation-input-probe.js";
import { applyInputProbeAnswers, probeInputsForProduct } from "../../src/main/agent/integration-setup/input-probe.js";
import { ProductMutationService } from "../../src/main/application/product-mutation-service.js";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { inputProbeState } from "../../src/main/planning/input-probe/gaps.js";

function fixture(t: TestContext, userIdea = "第一天拉斯维加斯接机-住拉斯维加斯\n第二天拉斯维加斯返程") {
  const directory = mkdtempSync(path.join(tmpdir(), "vbk-geneva-"));
  const db = new VbkDatabase(directory);
  const network = forbidNetwork();
  t.after(() => {
    db.close();
    network.restore();
    rmSync(directory, { recursive: true, force: true });
    assert.deepEqual(network.attempts, []);
  });
  const { id } = db.createProduct({ destination: "拉斯维加斯", days: 2, productForm: "freeTravel", userIdea });
  const cities = [
    ["拉斯维加斯", "美国", "内华达州"],
    ["拉斯维加斯", "美国", "新墨西哥州"],
  ].map(([cityName, countryName, provinceName = ""], i) => ({ cityId: i + 1, cityName, countryName, provinceName }));
  const requests: string[] = [];
  const page = {
    nativeOnly: true,
    vbkSessionFetch: async ({ endpoint, body }: { endpoint: string; body: { keyword: string } }) => {
      assert.match(endpoint, /\/suggestDepartureCity$/u);
      requests.push(body.keyword);
      return {
        status: 200,
        payload: { ResponseStatus: { Ack: "Success" }, cities: cities.filter((city) => city.cityName === body.keyword) },
      };
    },
  };
  const context = {
    db,
    productMutations: new ProductMutationService(db),
    browser: { requestPage: async () => page },
    productWorkflows: { runVbkPageExclusive: (work: () => Promise<unknown>) => work() },
    emitProduct: () => undefined,
  } as never;
  const read = () => db.getProduct(id)!;
  const decision = () => inputProbeDecision({ probeInputs: async () => [] } as never, read(), { events: [] } as never);
  const answer = (selectedLabel: string) =>
    applyInputProbeAnswers(context, id, {
      selectedLabels: [selectedLabel],
      selectedQuestions: [{ id: "inputProbe:anchor", label: "", selectedLabel }],
    });
  return {
    db,
    directory,
    id,
    page,
    requests,
    cities,
    read,
    decision,
    answer,
    probe: () => probeInputsForProduct(context, id),
  };
}

test("境外同国同名必须选州，重开后复查 ID，平台身份变化不可静默改选", async (t) => {
  const f = fixture(t);
  await f.probe();
  const ask = f.decision();
  assert.ok(ask?.kind === "askInputProbe");
  const options = ask.questions[0]!.options!;
  assert.equal(options.filter((option) => option.label.includes("美国")).length, 2);
  const label = options.find((option) => option.label.includes("内华达州"))!.label;
  assert.ok(f.answer(label));
  await f.probe();
  const reader = new VbkDatabase(f.directory);
  t.after(() => reader.close());
  const saved = reader.getProduct(f.id)!.product;
  assert.deepEqual(saved.basicInfo?.selectedCities, [f.cities[0]]);
  assert.equal(inputProbeState(saved), "clean");
  const { resolveHotelRuleRouteCities } = await import("../../src/main/automation/ctrip/hotel-rule-cities.js");
  const { normalisePlatformHotelProduct } = await import("../../src/shared/platform-hotel-rules.js");
  const product = normalisePlatformHotelProduct({
    ...saved,
    itinerary: [
      { day: 1, hotelCity: "拉斯维加斯", hotel: "平台酒店", spots: [] },
      { day: 2, hotel: "无", spots: [] },
    ],
  });
  const lookup = () => resolveHotelRuleRouteCities(f.page as never, product);
  assert.equal((await lookup()).get("拉斯维加斯")?.cityId, 1);
  f.cities[0]!.cityId = 99;
  await assert.rejects(lookup(), /无法唯一匹配/);
});
