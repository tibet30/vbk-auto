/**
 * 网关授权拒绝的统一识别与文案。
 *
 * Tibet 的 AI 网关在 VBK 账号未获授权时返回 HTTP 403 + `code: 4030`，message 固定
 * 以「AI 调用已暂停」开头。桌面端的错误分类必须认出这句话，否则会被当成普通
 * provider_error 并提示「请检查连接后重试」——把不可重试的授权问题说成网络问题。
 */

export const DESKTOP_ACCESS_DENIAL_MARKER = "AI 调用已暂停";

export const DESKTOP_ACCESS_DENIED_MESSAGE =
  "AI 调用已暂停：当前 VBK 账号未获授权。请在应用内登录白名单内的 VBK 账号，或联系管理员开通后再试。";

const INSPECT_KEYS = ["message", "responseBody", "body", "reason", "details", "error", "data"] as const;

/** 从字符串 / Error / APIError 里识别网关的授权拒绝。 */
export function isDesktopAccessDenied(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "string") return value.includes(DESKTOP_ACCESS_DENIAL_MARKER);
  if (value instanceof Error) {
    if (value.message.includes(DESKTOP_ACCESS_DENIAL_MARKER)) return true;
    const body = (value as { responseBody?: unknown }).responseBody;
    return typeof body === "string" && body.includes(DESKTOP_ACCESS_DENIAL_MARKER);
  }
  if (typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return INSPECT_KEYS.some((key) => isDesktopAccessDenied(record[key]));
}
