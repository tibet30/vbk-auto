import test from "node:test";
import assert from "node:assert/strict";
import {
  DESKTOP_ACCESS_DENIED_MESSAGE,
  isDesktopAccessDenied,
} from "../../src/shared/desktop-access-denial.js";
import { classifyMiniMaxError, normalizeFailureMessage } from "../../src/main/minimax/minimax-error-handling.js";
import { miniMaxProviderError } from "../../src/main/minimax/minimax-runtime.js";
import { normaliseTransportError } from "../../src/main/planning/adapters/openai-compatible-transport.js";

const gatewayBody = JSON.stringify({
  code: 4030,
  message: "AI 调用已暂停：当前 VBK 账号 vbk_9999999 不在授权名单内。",
  data: { reason: "not_whitelisted", vbkAccountKey: "vbk_9999999" },
});

/** 模拟 OpenAI SDK 的 403：message 通用，真实原因在 responseBody。 */
function permissionDenied(): Error {
  const error = new Error("403 status code (no body)");
  Object.assign(error, { status: 403, name: "PermissionDeniedError", responseBody: gatewayBody });
  return error;
}

const config = { apiKey: "t", baseUrl: "https://example.test", model: "MiniMax-M3" };

test("识别网关的授权拒绝：字符串、Error、responseBody 三种形态都认", () => {
  assert.equal(isDesktopAccessDenied("AI 调用已暂停：尚未登录 VBK 账号。"), true);
  assert.equal(isDesktopAccessDenied(permissionDenied()), true);
  assert.equal(isDesktopAccessDenied({ responseBody: gatewayBody }), true);
  assert.equal(isDesktopAccessDenied(new Error("network down")), false);
  assert.equal(isDesktopAccessDenied(null), false);
});

test("403 授权拒绝归类为 provider_desktop_access_denied，而不是鉴权失败", () => {
  assert.equal(classifyMiniMaxError(permissionDenied()), "provider_desktop_access_denied");
  assert.equal(miniMaxProviderError(config, permissionDenied()).code, "provider_desktop_access_denied");
});

test("文案给「去开通」而不是「检查连接或配置后重试」", () => {
  const message = normalizeFailureMessage("provider_desktop_access_denied", "AI 调用已暂停：x");
  assert.equal(message, DESKTOP_ACCESS_DENIED_MESSAGE);
  assert.doesNotMatch(message, /检查连接|检查配置|API Key/);
  assert.match(message, /白名单|联系管理员/);
});

test("规划传输层不会把授权拒绝报成「API Key 无效」", () => {
  const error = normaliseTransportError(permissionDenied());
  assert.equal(error.code, "provider_desktop_access_denied");
  assert.match(error.message, /未获授权/);
});

test("普通 403（非授权拒绝）仍按鉴权失败处理", () => {
  const error = new Error("403 status code");
  Object.assign(error, { status: 403, name: "PermissionDeniedError" });
  assert.equal(normaliseTransportError(error).code, "provider_authentication");
});
