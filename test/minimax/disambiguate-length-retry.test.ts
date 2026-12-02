// 景点裁决：Flash 不能关思考，512 的预算常被思考吃光导致空参数；截断时必须扩大预算重试一次。
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import test from "node:test";
import { MiniMaxService } from "../../src/main/minimax/minimax.js";

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

async function serviceFor(t: test.TestContext, reply: (call: number, body: Record<string, any>) => Record<string, unknown>) {
  const budgets: number[] = [];
  const server = createServer(async (request, response) => {
    const body = JSON.parse(await readBody(request));
    budgets.push(body.max_completion_tokens);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(reply(budgets.length, body)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { service: new MiniMaxService({ apiKey: "k", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "m", provider: "minimax" }), budgets };
}

const truncated = { choices: [{ finish_reason: "length", message: { tool_calls: [] } }], usage: { prompt_tokens: 5, completion_tokens: 512, total_tokens: 517 } };
const picked = (text: string) => ({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ type: "function", function: { name: "submit_disambiguation", arguments: JSON.stringify({ pickedText: text, confidence: 0.93, reasoning: "ok" }) } }] } }], usage: { prompt_tokens: 5, completion_tokens: 50, total_tokens: 55 } });
const request = { kind: "spot" as const, desired: "冬宫博物馆", product: {}, candidates: [{ id: "80643", text: "冬宫 · 俄罗斯/圣彼得堡" }] };

test("被长度截断时用更大预算重试一次并采纳结果", async (t) => {
  const { service, budgets } = await serviceFor(t, (call) => (call === 1 ? truncated : picked("冬宫 · 俄罗斯/圣彼得堡")));
  const outcome = await service.disambiguateOption(request as never);
  assert.equal(outcome.pickedText, "冬宫 · 俄罗斯/圣彼得堡");
  assert.equal(budgets.length, 2);
  assert.ok(budgets[1]! > budgets[0]!);
});

test("第一次就正常时不重试", async (t) => {
  const { service, budgets } = await serviceFor(t, () => picked("冬宫 · 俄罗斯/圣彼得堡"));
  await service.disambiguateOption(request as never);
  assert.equal(budgets.length, 1);
});

test("重试后仍被截断时报错，只重试一次", async (t) => {
  const { service, budgets } = await serviceFor(t, () => truncated);
  await assert.rejects(service.disambiguateOption(request as never));
  assert.equal(budgets.length, 2);
});
