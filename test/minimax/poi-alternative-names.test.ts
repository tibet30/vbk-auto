// 境外景点换名搜索的 AI 操作：提示词带完整上下文，输出清洗，失败时抛错而不是猜。
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import test from "node:test";
import { proposePoiAlternativeNames } from "../../src/main/minimax/poi-alternative-names.js";

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

async function fakeAi(t: test.TestContext, reply: (body: Record<string, any>) => Record<string, unknown> | { status: number }) {
  let captured: Record<string, any> = {};
  const server = createServer(async (request, response) => {
    captured = JSON.parse(await readBody(request));
    const out = reply(captured);
    if ("status" in out) { response.statusCode = out.status as number; response.end("{}"); return; }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(out));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { config: { apiKey: "k", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "m", provider: "minimax" }, body: () => captured };
}

const toolReply = (args: unknown) => ({ choices: [{ message: { tool_calls: [{ type: "function", function: { name: "submit_poi_names", arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } });
const product = {
  basicInfo: { destination: "俄罗斯", destinationCity: "俄罗斯", province: "俄罗斯联邦", userIdea: "Day1：圣彼得堡-冬宫博物馆" },
  itinerary: [{ day: 1, title: "圣彼得堡-冬宫博物馆", description: "下午参观冬宫博物馆", spots: [{ name: "冬宫博物馆", kind: "attraction", description: "参观世界四大博物馆之一" }] }],
};
const input = { desired: "冬宫博物馆", product, context: { day: 1, originalRoute: "Day1：圣彼得堡-冬宫博物馆" }, tried: ["冬宫博物馆"] };

test("提示词带完整上下文：原名、目的地、当天路线、景点描述、已搜过的名称", async (t) => {
  const ai = await fakeAi(t, () => toolReply({ names: ["冬宫"], reasoning: "平台常用名" }));
  await proposePoiAlternativeNames(ai.config, input as never);
  const sent = ai.body();
  const user = JSON.parse(sent.messages.find((item: { role: string }) => item.role === "user").content);
  assert.equal(user.desired, "冬宫博物馆");
  assert.deepEqual(user.tried, ["冬宫博物馆"]);
  assert.equal(user.destination, "俄罗斯");
  assert.match(JSON.stringify(user), /圣彼得堡-冬宫博物馆/u);
  assert.match(JSON.stringify(user), /世界四大博物馆之一/u);
  assert.equal(sent.tool_choice.function.name, "submit_poi_names");
  assert.match(sent.messages.find((item: { role: string }) => item.role === "system").content, /同一个地点|同一地点/u);
});

test("输出清洗：去空白、去重、去掉与已搜过相同的、最多三个", async (t) => {
  const ai = await fakeAi(t, () => toolReply({ names: [" 冬宫 ", "冬宫", "冬宫博物馆", "艾尔米塔什博物馆", "埃尔米塔日", "第四个"], reasoning: "x" }));
  assert.deepEqual(await proposePoiAlternativeNames(ai.config, input as never), ["冬宫", "艾尔米塔什博物馆", "埃尔米塔日"]);
});

test("AI 判断原名不是真实地点时返回空列表，不硬凑", async (t) => {
  const ai = await fakeAi(t, () => toolReply({ names: [], reasoning: "无法确认为真实景点" }));
  assert.deepEqual(await proposePoiAlternativeNames(ai.config, input as never), []);
});

test("输出不合法或服务失败时抛错，由调用方跳过", async (t) => {
  const bad = await fakeAi(t, () => toolReply({ names: "冬宫" }));
  await assert.rejects(proposePoiAlternativeNames(bad.config, input as never));
  const down = await fakeAi(t, () => ({ status: 500 }));
  await assert.rejects(proposePoiAlternativeNames(down.config, input as never));
});

test("思考吃光输出预算被截断时，用更大的预算重试一次并拿到结果", async (t) => {
  const budgets: number[] = [];
  const ai = await fakeAi(t, (body) => {
    budgets.push(body.max_completion_tokens);
    return budgets.length === 1
      ? { choices: [{ finish_reason: "length", message: { tool_calls: [] } }], usage: { prompt_tokens: 5, completion_tokens: 512, total_tokens: 517 } }
      : toolReply({ names: ["卡累利阿国家公园"], reasoning: "x" });
  });
  assert.deepEqual(await proposePoiAlternativeNames(ai.config, input as never), ["卡累利阿国家公园"]);
  assert.equal(budgets.length, 2);
  assert.ok(budgets[1]! > budgets[0]!);
});

test("重试后仍被截断时抛错，不无限重试", async (t) => {
  let calls = 0;
  const ai = await fakeAi(t, () => { calls += 1; return { choices: [{ finish_reason: "length", message: { tool_calls: [] } }], usage: { prompt_tokens: 5, completion_tokens: 9, total_tokens: 14 } }; });
  await assert.rejects(proposePoiAlternativeNames(ai.config, input as never));
  assert.equal(calls, 2);
});
