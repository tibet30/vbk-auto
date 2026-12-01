// 方案对话失败落点的回归：任务暂停原因必须是中文可操作文案，原始英文只进诊断日志。
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { NoOutputGeneratedError } from "ai";
import { AgentCore } from "../../src/main/agent/core.js";
import { AiSdkAgentModel } from "../../src/main/agent/ai-sdk-model.js";
import { describeAgentFailure } from "../../src/main/agent/agent-failure.js";
import type { AgentCoreDependencies } from "../../src/main/agent/types.js";
import type { AgentSnapshot } from "../../src/shared/contracts.js";

function harness(failure: unknown) {
  const saved = new Map<string, AgentSnapshot>();
  const deps: AgentCoreDependencies = {
    model: { complete: async () => { throw failure; } },
    tools: [],
    accountFor: async () => ({ accountKey: "account", productVersion: "version" }),
    id: (() => { let n = 0; return () => `id-${++n}`; })(),
    now: () => new Date("2026-12-01T08:04:53.000Z"),
  };
  const core = new AgentCore(deps, {
    getAgentSnapshot: (id) => saved.get(id),
    saveAgentSnapshot: (value) => { saved.set(value.localProductId, structuredClone(value)); },
  });
  return { core, saved };
}

test("模型空流失败时，运行错误与暂停原因都收敛成中文", async () => {
  const generic = new NoOutputGeneratedError({ message: "No output generated. Check the stream for errors." });
  const { core, saved } = harness(generic);

  await core.send("failure-text", "请读取刚创建的产品和用户要求，完成本地规划与资源核验。");
  await core.idle("failure-text");

  const snapshot = saved.get("failure-text");
  assert.ok(snapshot);
  assert.equal(snapshot.run?.status, "failed");
  assert.equal(snapshot.run?.error, describeAgentFailure(generic).message);
  assert.doesNotMatch(snapshot.run?.error ?? "", /No output generated|Check the stream/u);

  const pauseNotice = snapshot.events.filter((event) => event.type === "status" && event.data?.status === "failed").at(-1);
  assert.ok(pauseNotice, "失败必须留下一条 status 事件，界面据此显示任务暂停原因");
  assert.doesNotMatch(pauseNotice.content, /No output generated|Check the stream/u);
  assert.match(pauseNotice.content, /没有返回任何内容/u);
});

test("上游状态码可见时，暂停原因给出对应说明而不是笼统失败", async () => {
  const upstream = Object.assign(new Error("upstream overloaded"), { statusCode: 503, name: "AI_APICallError" });
  const { core, saved } = harness(upstream);

  await core.send("failure-status", "继续");
  await core.idle("failure-status");

  const snapshot = saved.get("failure-status");
  assert.equal(snapshot?.run?.status, "failed");
  assert.match(snapshot?.run?.error ?? "", /模型服务暂时不可用/u);
  assert.doesNotMatch(snapshot?.run?.error ?? "", /upstream overloaded/u);
});

test("网关对话接口返回 500 时，经真实流式链路后仍显示服务不可用而不是空响应", async () => {
  const server = http.createServer((_request, response) => { response.writeHead(500, { "content-type": "text/html" }); response.end("<h1>Server Error (500)</h1>"); });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as { port: number };
  const model = new AiSdkAgentModel({ apiKey: "key", baseUrl: `http://127.0.0.1:${port}/v1`, model: "gateway-model" });
  try {
    const failure = await model.complete({ messages: [{ role: "user", content: "继续" }], tools: [] } as never).catch((error: unknown) => error);
    assert.equal((failure as { statusCode?: number }).statusCode, 500);
    assert.match(describeAgentFailure(failure).message, /模型服务暂时不可用/u);
  } finally {
    server.close();
  }
});
