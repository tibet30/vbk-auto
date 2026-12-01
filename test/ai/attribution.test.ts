import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { OpenAICompatiblePlannerAdapter } from "../../src/main/planning/adapters/openai-compatible-adapter.js";
import { MiniMaxService } from "../../src/main/minimax/minimax-service.js";
import { attributionFields } from "../../src/shared/ai-attribution.js";
import { productAttribution } from "../../src/main/ai/product-attribution.js";
import type { PlannerRequest } from "../../src/shared/contracts-planning.js";

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

async function startServer(
  t: test.TestContext,
  handle: (body: Record<string, unknown>, res: ServerResponse) => void,
): Promise<string> {
  const server = createServer(async (request, response) => {
    const body = JSON.parse(await readBody(request)) as Record<string, unknown>;
    handle(body, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}/v1`;
}

function toolResponse(name: string, args: unknown): string {
  return JSON.stringify({
    choices: [{ message: { tool_calls: [{ type: "function", function: { name, arguments: JSON.stringify(args) } }] } }],
    usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
  });
}

function basicInfoRequest(): PlannerRequest {
  return {
    stage: "basicInfo",
    context: {
      skeleton: {
        destination: "太原",
        days: 2,
        nights: 1,
        productForm: "privateTour",
        productType: "domesticShort",
        supplierProductCode: "SUP-1",
      },
      currentProduct: { basicInfo: { destination: "太原", days: 2 } },
      acceptedModules: [],
      existingResearchTasks: [],
      history: [],
      transport: { providerLabel: "MiniMax", model: "m" },
    },
  };
}

test("attributionFields 只保留有值的字段", () => {
  assert.deepEqual(attributionFields(undefined), {});
  assert.deepEqual(attributionFields({ source: "planning" }), { source: "planning" });
  assert.deepEqual(
    attributionFields({ productId: "p1", productName: "日喀则 2 天 1 晚私家团", source: "chat" }),
    { productId: "p1", productName: "日喀则 2 天 1 晚私家团", source: "chat" },
  );
});

test("productAttribution 读取产品名；产品不存在时只保留 id 与来源", () => {
  const db = {
    getProduct: (id: string) => (id === "p1" ? { name: "日喀则 2 天 1 晚私家团" } : undefined),
  };
  assert.deepEqual(productAttribution(db, "p1", "planning"), {
    productId: "p1",
    productName: "日喀则 2 天 1 晚私家团",
    source: "planning",
  });
  assert.deepEqual(productAttribution(db, "missing", "chat"), { productId: "missing", source: "chat" });
});

test("规划请求体携带产品归因字段", async (t) => {
  let captured: Record<string, unknown> = {};
  const url = await startServer(t, (body, res) => {
    captured = body;
    res.setHeader("content-type", "application/json");
    res.end(toolResponse("submit_basicInfo_module", {
      reply: "ok",
      modules: [{ module: "basicInfo", status: "accepted", value: { subtitle: "太原精华", province: "山西", operationNotes: "待核查" } }],
    }));
  });
  const db = { getProduct: () => ({ name: "日喀则 2 天 1 晚私家团" }) };
  const transport = {
    thinking: { type: "disabled" },
    ...attributionFields(productAttribution(db, "local-product-1", "planning")),
  };
  const adapter = new OpenAICompatiblePlannerAdapter({
    apiKey: "k",
    baseUrl: url,
    model: "m",
    provider: "minimax",
    extraParams: transport,
  });

  await adapter.generateStage(basicInfoRequest());

  assert.equal(captured.productId, "local-product-1");
  assert.equal(captured.productName, "日喀则 2 天 1 晚私家团");
  assert.equal(captured.source, "planning");
  assert.deepEqual(captured.thinking, { type: "disabled" });
});

test("副标题重生成请求体携带产品归因字段", async (t) => {
  let captured: Record<string, unknown> = {};
  const url = await startServer(t, (body, res) => {
    captured = body;
    res.setHeader("content-type", "application/json");
    res.end(toolResponse("submit_subtitle", { subtitle: "日喀则 2 日私家团" }));
  });
  const service = new MiniMaxService({ apiKey: "k", baseUrl: url, model: "m", provider: "minimax" });

  const subtitle = await service.regenerateSubtitle({
    product: { basicInfo: { meetingCity: "日喀则", days: 2, nights: 1 }, sales: {}, presentation: {} },
    usage: { localProductId: "local-product-2", productName: "日喀则 2 天 1 晚私家团" },
  });

  assert.equal(subtitle, "日喀则 2 日私家团");
  assert.equal(captured.productId, "local-product-2");
  assert.equal(captured.productName, "日喀则 2 天 1 晚私家团");
  assert.equal(captured.source, "chat");
});
