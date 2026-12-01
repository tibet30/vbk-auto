// 内嵌 VBK 视图的 UA 回归：应用名与 Electron 标记同时出现时携程登录页的 React 不挂载，复选框与显示密码点击无反应。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { standardChromeUserAgent } from "../../src/main/infrastructure/vbk-user-agent.js";

const electronUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) 三人同游/1.1.42 Chrome/150.0.7871.224 Electron/43.4.0 Safari/537.36";
const chromeUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.7871.224 Safari/537.36";

test("去掉应用名与 Electron 标记，保留标准 Chrome UA", () => {
  assert.equal(standardChromeUserAgent(electronUa), chromeUa);
});

test("开发版应用名带后缀或字母时同样去掉", () => {
  assert.equal(standardChromeUserAgent(electronUa.replace("三人同游/1.1.42", "三人同游-dev/1.1.42")), chromeUa);
  assert.equal(standardChromeUserAgent(electronUa.replace("三人同游/1.1.42", "vbk-auto/1.1.42")), chromeUa);
});

test("已是标准 Chrome UA 时原样返回", () => {
  assert.equal(standardChromeUserAgent(chromeUa), chromeUa);
});

test("每个 VBK 内嵌视图创建时都套用标准 UA", () => {
  const source = readFileSync(new URL("../../src/main/infrastructure/vbk-browser-view-manager.ts", import.meta.url), "utf8");
  const create = source.slice(source.indexOf("  createView("), source.indexOf("  ensureDefaultView("));
  assert.match(create, /setUserAgent\(standardChromeUserAgent\(/u);
});
