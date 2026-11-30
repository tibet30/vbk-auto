import test from "node:test";
import assert from "node:assert/strict";
import { accessBannerNotice } from "../../src/renderer/app/access/access-banner-text.js";
import type { DesktopAccessSnapshot } from "../../src/shared/contracts-desktop-access.js";

function blocked(reason: DesktopAccessSnapshot["reason"], key: string | null = "vbk_9999999"): DesktopAccessSnapshot {
  return { state: "blocked", reason, vbkAccountKey: key, message: "服务端文案", checkedAt: "2026-11-30T10:00:00+08:00" };
}

test("已授权或尚未判定时不显示提示条", () => {
  assert.equal(accessBannerNotice(null), null);
  assert.equal(accessBannerNotice({ ...blocked(null), state: "allowed", reason: null }), null);
  assert.equal(accessBannerNotice({ ...blocked(null), state: "unknown", reason: null }), null);
});

test("未授权提示条带上 vbk 账号，并说明只读范围", () => {
  const notice = accessBannerNotice(blocked("not_whitelisted"));
  assert.ok(notice);
  assert.equal(notice.tone, "danger");
  assert.match(notice.title, /vbk_9999999/);
  assert.match(notice.detail, /只读/);
  assert.match(notice.detail, /联系管理员/);
});

test("每种原因都给处置建议，不只报错", () => {
  const cases: { reason: DesktopAccessSnapshot["reason"]; expect: RegExp }[] = [
    { reason: "no_vbk_account", expect: /登录 VBK/ },
    { reason: "identity_unknown", expect: /重新登录/ },
    { reason: "unverified_offline", expect: /联网后/ },
    { reason: "no_app_session", expect: /重新登录应用账号/ },
    { reason: "service_error", expect: /重新检查/ },
  ];
  for (const item of cases) {
    const notice = accessBannerNotice(blocked(item.reason, null));
    assert.ok(notice, `${item.reason} 必须有提示`);
    assert.match(`${notice.title}${notice.detail}`, item.expect);
  }
});
