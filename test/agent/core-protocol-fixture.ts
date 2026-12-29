// 为协议与历史消息测试提供统一的产品版本和隔离快照。
import { AgentCore } from "../../src/main/agent/core.js";
import type { AgentCoreDependencies, AgentModelMessage, AgentModelResult } from "../../src/main/agent/types.js";
import type { AgentSnapshot } from "../../src/shared/contracts.js";

export function protocolHarness(results: AgentModelResult[]) {
  const productVersion = "version";
  const saved = new Map<string, AgentSnapshot>();
  const inputs: AgentModelMessage[][] = [];
  const deps: AgentCoreDependencies = {
    model: { complete: async (input) => { inputs.push(structuredClone(input.messages)); return results.shift() ?? { content: "done" }; } },
    tools: [{ name: "read", description: "read", parameters: { type: "object" }, execute: async () => ({ content: "ok" }) }],
    accountFor: async () => ({ accountKey: "account", productVersion }),
    productFingerprint: async () => productVersion,
    id: (() => { let index = 0; return () => `id-${++index}`; })(),
    now: () => new Date("2026-09-05T00:00:00.000Z"),
  };
  const store = {
    getAgentSnapshot: (id: string) => saved.get(id),
    saveAgentSnapshot: (snapshot: AgentSnapshot) => { saved.set(snapshot.localProductId, structuredClone(snapshot)); },
  };
  return { core: new AgentCore(deps, store), deps, inputs, saved };
}
