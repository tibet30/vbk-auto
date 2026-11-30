/**
 * 桌面端使用授权契约（Tibet 后台 VBK 白名单）。
 *
 * 语义固定为全局放行：白名单只回答「这个 VBK 账号能不能用」，与是哪个应用账号
 * 登录无关。未授权时只暂停写操作与 AI，产品列表与详情保持可读。
 */

export type DesktopAccessState = "allowed" | "blocked" | "unknown";

export type DesktopAccessReason =
  /** 还没登录 VBK，无法判定。 */
  | "no_vbk_account"
  /** 已登录但抓不到 vbk_* 登录账号（常见于只拿到页面展示名）。 */
  | "identity_unknown"
  /** 不在白名单、已停用或已过期。 */
  | "not_whitelisted"
  /** 连不上授权服务：离线一律阻断，不沿用历史结论。 */
  | "unverified_offline"
  /** 本机应用登录已失效。 */
  | "no_app_session"
  /** 授权服务返回了无法识别的数据。 */
  | "service_error";

export interface DesktopAccessSnapshot {
  state: DesktopAccessState;
  reason: DesktopAccessReason | null;
  /** 当前 VBK 登录账号键；未登录为 null。 */
  vbkAccountKey: string | null;
  /** 中文说明，可直接展示或拼进报错。 */
  message: string;
  checkedAt: string | null;
}
