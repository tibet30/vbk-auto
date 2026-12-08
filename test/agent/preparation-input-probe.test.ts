// AgentCore 级闭环回归：输入探测出问题先向用户提问，用户选建议后改输入并重新探测，通过后才进入后续准备。
import assert from "node:assert/strict";
import test from "node:test";
import { AgentCore } from "../../src/main/agent/core.js";
import { PRODUCT_PREPARATION_INSTRUCTION } from "../../src/main/agent/preparation-run.js";
import { applyInputProbeAnswers } from "../../src/main/agent/integration-setup/input-probe.js";
import { buildProductSnapshot } from "../../src/main/infrastructure/database/parts/product-draft.js";
import { probeProductInputs } from "../../src/main/planning/input-probe/probe.js";
import { InputProbeMismatch, type InputProbeCity, type InputProbeRemote } from "../../src/main/planning/input-probe/types.js";
import type { AgentCoreDependencies } from "../../src/main/agent/types.js";
import type { AgentSnapshot, ProductDetail } from "../../src/shared/contracts.js";

const irkutsk: InputProbeCity = { cityId: 672, cityName: "伊尔库茨克", provinceName: "伊尔库茨克州", countryName: "俄罗斯" };
const remote: InputProbeRemote = {
  async lookup(name) {
    if (name !== irkutsk.cityName) throw new InputProbeMismatch(`VBK 城市列表没有「${name}」`);
    return irkutsk;
  },
  async search(keyword) {
    return irkutsk.cityName.includes(keyword) ? [irkutsk] : [];
  },
};

function baikal(): ProductDetail {
  const value = buildProductSnapshot({ destination: "贝加尔湖", days: 2, productForm: "privateTour" });
  Object.assign(value.product.basicInfo!, {
    days: 2, nights: 1, meetingCity: "贝加尔湖", destinationCity: "贝加尔湖", province: "俄罗斯",
    userIdea: "D1：伊尔库茨克接机\nD2：伊尔库茨克送机",
  });
  Object.assign(value.product.operations!, { pickupCity: "贝加尔湖", transport: "charter" });
  value.product.itinerary = [];
  return value;
}

function harness(product: ProductDetail) {
  const snapshots = new Map<string, AgentSnapshot>();
  const probes: string[] = [];
  const modelCalls: number[] = [];
  const context = {
    db: { getProduct: () => product },
    emitProduct: () => undefined,
    productMutations: { commands: { mergeChanges: (_id: string, _base: unknown, next: ProductDetail["product"]) => {
      product.product = next;
      return product;
    } } },
  } as never;
  const deps: AgentCoreDependencies = {
    model: { complete: async () => { modelCalls.push(1); return { content: "本地规划继续。" }; } },
    tools: [],
    accountFor: async () => ({ accountKey: "local", productVersion: "v1" }),
    preparationProduct: () => product,
    probeInputs: async () => {
      probes.push(String(product.product.basicInfo?.meetingCity));
      const report = await probeProductInputs(remote, product.product as Record<string, unknown>);
      product.product = { ...product.product, diagnostics: { ...product.product.diagnostics, inputProbe: report } } as never;
      return [];
    },
    prepareUserInstruction: (id, _content, selection) => applyInputProbeAnswers(context, id, selection),
    requiresCompletionVerification: () => true,
    finishVerified: async () => ({ verified: true }),
  };
  const core = new AgentCore(deps, {
    getAgentSnapshot: (id) => snapshots.get(id),
    saveAgentSnapshot: (snapshot) => snapshots.set(snapshot.localProductId, structuredClone(snapshot)),
  });
  return { core, probes, modelCalls };
}

test("目的地不是 VBK 城市：先提问并给候选，不调用模型；用户选建议后改输入并重新探测", async () => {
  const product = baikal();
  const { core, probes, modelCalls } = harness(product);
  await core.send(product.id, PRODUCT_PREPARATION_INSTRUCTION);
  await core.idle(product.id);

  const asked = await core.get(product.id);
  assert.equal(asked.run?.status, "waiting_input");
  assert.equal(modelCalls.length, 0);
  assert.deepEqual(probes, ["贝加尔湖"]);
  const question = asked.pendingInput!.questions[0]!;
  assert.equal(question.id, "inputProbe:anchor");
  assert.match(question.label, /接团城市与目的地城市「贝加尔湖」不能用/);
  const suggestion = question.options!.find((option) => /伊尔库茨克/.test(option.label))!;

  await core.respond(product.id, { requestId: asked.pendingInput!.id, answers: { [question.id]: suggestion.id } });
  await core.idle(product.id);

  assert.deepEqual(probes, ["贝加尔湖", "伊尔库茨克"]);
  assert.equal(product.product.basicInfo?.meetingCity, "伊尔库茨克");
  assert.equal(product.product.operations?.pickupCity, "伊尔库茨克");
  const after = await core.get(product.id);
  assert.equal(after.pendingInput, undefined);
  assert.ok(modelCalls.length > 0);
});

test("用户选保持原样：输入没变不重复提问，任务暂停并说明要改什么", async () => {
  const product = baikal();
  const { core, probes } = harness(product);
  await core.send(product.id, PRODUCT_PREPARATION_INSTRUCTION);
  await core.idle(product.id);
  const asked = await core.get(product.id);
  const question = asked.pendingInput!.questions[0]!;
  const keep = question.options!.find((option) => option.id === "keep")!;

  await core.respond(product.id, { requestId: asked.pendingInput!.id, answers: { [question.id]: keep.id } });
  await core.idle(product.id);

  const after = await core.get(product.id);
  assert.equal(after.run?.status, "paused");
  assert.match(after.events.at(-1)?.content ?? "", /输入核验未通过，且当前输入没有变化/);
  assert.deepEqual(probes, ["贝加尔湖"]);
  assert.equal(product.product.basicInfo?.meetingCity, "贝加尔湖");
});
