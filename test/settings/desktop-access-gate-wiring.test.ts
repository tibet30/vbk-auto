import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (file: string) => fs.readFileSync(file, "utf8");

const contracts = read("src/shared/contracts-api.ts");
const preload = read("src/main/preload.cts");
const mainIpc = read("src/main/main-ipc.ts");
const remoteProduct = read("src/main/ipc/remote-product-ipc.ts");
const planning = read("src/main/ipc/planning-v2-ipc.ts");
const agent = read("src/main/ipc/agent-ipc.ts");
const productAi = read("src/main/ipc/product-ai-ipc.ts");
const browserIpc = read("src/main/ipc/browser-automation-ipc.ts");
const gate = read("src/main/infrastructure/desktop-access.ts");
const appView = read("src/renderer/app/views/AppView.tsx");

test("renderer 通过 IPC 拿判定，不自己算授权", () => {
  assert.match(contracts, /desktopAccess:\s*{/);
  assert.match(contracts, /status\(\): Promise<import\("\.\/contracts-desktop-access\.js"\)\.DesktopAccessSnapshot>/);
  assert.match(preload, /ipcRenderer\.invoke\("desktopAccess:status"\)/);
  assert.match(preload, /ipcRenderer\.invoke\("desktopAccess:recheck"\)/);
  assert.match(preload, /"desktop-access:changed"/);
  assert.match(mainIpc, /registerDesktopAccessIpc\(context\)/);
});

test("写与 AI 入口在主进程统一过门禁，只读入口不拦", () => {
  assert.match(remoteProduct, /assertAllowed\("创建产品"\)/);
  assert.match(planning, /assertAllowed\(/);
  assert.match(agent, /assertAllowed\("与 AI 继续对话"\)/);
  assert.match(agent, /assertAllowed\("确认方案审批"\)/);
  assert.match(productAi, /assertAllowed\("使用 AI 重新生成字段"\)/);
  assert.match(productAi, /assertAllowed\("修改产品字段"\)/);
  // 列表与详情必须保持可读：只读 handler 里不允许出现门禁。
  const listBlock = productAi.slice(productAi.indexOf('ipcMain.handle("products:readiness"'));
  assert.doesNotMatch(listBlock.slice(0, 120), /assertAllowed/);
});

test("切换账号、新增登录、退出登录都会让旧判定失效", () => {
  assert.match(browserIpc, /context\.desktopAccess\.observe\(resolvedKey\)/);
  assert.match(browserIpc, /browser:addLogin[\s\S]{0,400}observe\(null\)/);
  assert.match(browserIpc, /browser:logout[\s\S]{0,400}observe\(null\)/);
});

test("判定只存内存：不写数据库、不落盘", () => {
  assert.doesNotMatch(gate, /setSetting|writeFileSync|createAppAuthStore/);
});

test("未授权提示条挂在内容区顶部，且不替代主进程门禁", () => {
  assert.match(appView, /<AccessBanner \/>/);
});

test("网关授权拒绝排在 403→鉴权失败之前，不会被报成 API Key 失效", () => {
  const transport = read("src/main/planning/adapters/openai-compatible-transport.ts");
  const denialAt = transport.indexOf("isDesktopAccessDenied(causeMessage)");
  const authAt = transport.indexOf("status === 401 || status === 403");
  assert.ok(denialAt > 0, "传输层必须识别授权拒绝");
  assert.ok(denialAt < authAt, "授权拒绝分支必须排在 403 归类为鉴权失败之前");
  assert.match(read("src/main/minimax/minimax-runtime.ts"), /provider_desktop_access_denied/);
});
