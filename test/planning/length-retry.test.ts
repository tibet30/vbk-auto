// 规划阶段输出被长度上限截断时的重试回归：思考型模型的思考也计入输出预算，同预算重试必然再次截断。
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import test from "node:test";
import { OpenAICompatiblePlannerAdapter } from "../../src/main/planning/adapters/openai-compatible-adapter.js";
import { completeWithLengthRetry, PLANNING_OUTPUT_CEILING } from "../../src/main/planning/adapters/length-retry.js";
import type { PlannerRequest } from "../../src/shared/contracts-planning.js";

const done = { choices: [{ finish_reason: "tool_calls" }] };
const cut = { choices: [{ finish_reason: "length" }] };

test("首次被长度截断时用翻倍预算重试一次并返回重试结果", async () => {
  const budgets: number[] = [];
  const result = await completeWithLengthRetry(4096, "presentation", async (budget) => {
    budgets.push(budget);
    return budgets.length === 1 ? cut : done;
  });
  assert.deepEqual(budgets, [4096, 8192]);
  assert.equal(result, done);
});

test("重试后仍被截断时原样返回，不再继续放大预算", async () => {
  const budgets: number[] = [];
  const result = await completeWithLengthRetry(4096, "presentation", async (budget) => {
    budgets.push(budget);
    return cut;
  });
  assert.deepEqual(budgets, [4096, 8192]);
  assert.equal(result, cut);
});

test("没有被截断或预算已到网关上限时不重试", async () => {
  let calls = 0;
  await completeWithLengthRetry(4096, "basicInfo", async () => { calls += 1; return done; });
  await completeWithLengthRetry(PLANNING_OUTPUT_CEILING, "itinerary", async () => { calls += 1; return cut; });
  assert.equal(calls, 2);
});

function request(): PlannerRequest {
  return {
    stage: "basicInfo",
    context: {
      skeleton: { destination: "太原", days: 2, nights: 1, productForm: "privateTour", productType: "domesticShort", supplierProductCode: "SUP-1" },
      currentProduct: { basicInfo: { destination: "太原", days: 2 } },
      acceptedModules: [],
      existingResearchTasks: [],
      history: [],
      transport: { providerLabel: "MiniMax", model: "m" },
    },
  };
}

function readBody(incoming: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    incoming.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    incoming.on("error", reject);
  });
}

test("适配器：第一次被截断时第二次请求预算翻倍并成功写入", async (t) => {
  const budgets: number[] = [];
  const server = createServer(async (incoming, response) => {
    budgets.push(JSON.parse(await readBody(incoming)).max_completion_tokens);
    const finished = budgets.length > 1;
    const args = finished
      ? { reply: "ok", modules: [{ module: "basicInfo", status: "accepted", value: { subtitle: "太原精华", province: "山西", operationNotes: "待核查" } }] }
      : {};
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{ finish_reason: finished ? "tool_calls" : "length", message: { tool_calls: [{ type: "function", function: { name: "submit_basicInfo_module", arguments: JSON.stringify(args) } }] } }],
      usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const adapter = new OpenAICompatiblePlannerAdapter({ apiKey: "k", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "m" });

  await adapter.generateStage(request());

  assert.deepEqual(budgets, [4096, 8192]);
});

test("适配器：两次都被截断时报告真实原因，不诱导 agent 去改写产品内容", async (t) => {
  const budgets: number[] = [];
  const server = createServer(async (incoming, response) => {
    budgets.push(JSON.parse(await readBody(incoming)).max_completion_tokens);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{ finish_reason: "length", message: { tool_calls: [] } }],
      usage: { prompt_tokens: 11, completion_tokens: 4096, total_tokens: 4107 },
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const adapter = new OpenAICompatiblePlannerAdapter({ apiKey: "k", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "m" });

  await assert.rejects(adapter.generateStage(request()), (error: Error) => {
    assert.match(error.message, /输出长度限制/u);
    assert.match(error.message, /切换模型/u);
    assert.doesNotMatch(error.message, /精简每日描述/u);
    return true;
  });
  assert.deepEqual(budgets, [4096, 8192]);
});
