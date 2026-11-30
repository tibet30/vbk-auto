import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { ExternalToolRuntime, MCP_SERVERS_SETTING_KEY } from "../../src/main/agent-workspace/external-tools.js";
import { parseMcpServers, validateMcpServersInput } from "../../src/main/agent-runtime/mcp/config.js";
import type { McpServerConfig } from "../../src/main/agent-runtime/mcp/client.js";
import type { McpSkillSource } from "../../src/main/agent-runtime/mcp/source.js";

function seededDb(): VbkDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vbk-mcp-http-"));
  return new VbkDatabase(path.join(dir, "data"));
}

function capturingSource(seen: McpServerConfig[][]): typeof import("../../src/main/agent-runtime/mcp/source.js").createMcpSkillSource {
  return ((options: { servers: readonly McpServerConfig[] }) => {
    seen.push([...options.servers]);
    const source: McpSkillSource = {
      async discover() { return { skills: [], diagnostics: [] }; },
      diagnostics() { return []; },
      async setEnabled() {},
      async closeAll() {},
    };
    return source;
  }) as typeof import("../../src/main/agent-runtime/mcp/source.js").createMcpSkillSource;
}

test("配置解析：url 服务不需要 command，tokenRef 只认已知来源", () => {
  const parsed = parseMcpServers(JSON.stringify([
    { id: "tibet-mcp", url: "https://www.atdtour.com/api/ai/mcp", tokenRef: "tibet-service-token", timeoutMs: 15000 },
    { id: "no-conn" },
  ]));
  assert.deepEqual(parsed.servers.map((server) => server.id), ["tibet-mcp"]);
  assert.equal(parsed.servers[0].command, "");
  assert.equal(parsed.servers[0].url, "https://www.atdtour.com/api/ai/mcp");
  assert.equal(parsed.servers[0].tokenRef, "tibet-service-token");
  assert.match(parsed.skipped[0], /连接方式/u);

  const unknownRef = parseMcpServers(JSON.stringify([
    { id: "weird", url: "https://example.com/mcp", tokenRef: "env" },
  ]));
  assert.equal(unknownRef.servers[0].tokenRef, undefined);
});

test("保存校验：连接方式二选一，远程地址必须 HTTPS", () => {
  assert.match(
    (validateMcpServersInput([{ id: "a" }]) as { error: string }).error,
    /缺少启动命令或服务地址/u,
  );
  assert.match(
    (validateMcpServersInput([{ id: "a", url: "http://www.atdtour.com/mcp" }]) as { error: string }).error,
    /必须使用 HTTPS/u,
  );
  const loopback = validateMcpServersInput([{ id: "a", url: "http://127.0.0.1:9103/mcp" }]);
  assert.equal(loopback.servers?.[0].url, "http://127.0.0.1:9103/mcp");
  const badRef = validateMcpServersInput([{ id: "a", url: "https://x.test/mcp", tokenRef: "env" }]);
  assert.match((badRef as { error: string }).error, /tokenRef/u);
  const https = validateMcpServersInput([{ id: "a", url: "https://www.atdtour.com/api/ai/mcp", tokenRef: "tibet-service-token" }]);
  assert.equal(https.servers?.[0].tokenRef, "tibet-service-token");
});

test("令牌只在运行时注入请求头，不落设置表也不进快照", async () => {
  const db = seededDb();
  db.setSetting(MCP_SERVERS_SETTING_KEY, JSON.stringify([
    { id: "tibet-mcp", url: "https://www.atdtour.com/api/ai/mcp", tokenRef: "tibet-service-token" },
  ]));
  const seen: McpServerConfig[][] = [];
  let token: string | null = "stk_testtokenvalue0000";
  const runtime = new ExternalToolRuntime(db, capturingSource(seen), () => token);

  await runtime.refresh();
  assert.equal(seen[0][0].headers?.Authorization, "Bearer stk_testtokenvalue0000");
  assert.equal(runtime.snapshot().servers[0].url, "https://www.atdtour.com/api/ai/mcp");
  assert.equal(runtime.snapshot().servers[0].tokenRef, "tibet-service-token");
  assert.equal(JSON.stringify(runtime.snapshot()).includes("stk_"), false, "快照不得包含明文令牌");
  assert.equal(String(db.getSetting(MCP_SERVERS_SETTING_KEY)?.value).includes("stk_"), false, "设置表不得包含明文令牌");

  token = null;
  seen.length = 0;
  await runtime.refresh();
  assert.equal(seen?.[seen.length - 1]?.[0]?.headers?.Authorization, undefined, "未配置令牌时不伪造鉴权头");
});
