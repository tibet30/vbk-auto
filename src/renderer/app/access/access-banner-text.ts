import type { DesktopAccessSnapshot } from "../../../shared/contracts-desktop-access";

export type AccessBannerTone = "danger" | "warning";

export interface AccessBannerNotice {
  tone: AccessBannerTone;
  title: string;
  detail: string;
}

/**
 * 授权提示条文案。纯函数，便于逐条断言：每种未授权原因都必须给「怎么办」，
 * 而不是只报「不行」。
 */
export function accessBannerNotice(snapshot: DesktopAccessSnapshot | null): AccessBannerNotice | null {
  if (!snapshot || snapshot.state !== "blocked") return null;
  const key = snapshot.vbkAccountKey ? ` ${snapshot.vbkAccountKey}` : "";
  switch (snapshot.reason) {
    case "no_vbk_account":
      return {
        tone: "warning",
        title: "尚未登录 VBK 账号",
        detail: "登录 VBK 后才能创建产品、发起规划和使用 AI；已有产品仍可查看。",
      };
    case "identity_unknown":
      return {
        tone: "warning",
        title: "无法识别当前 VBK 登录账号",
        detail: "请在 VBK 面板退出后重新登录，识别到 vbk_ 开头的账号后再试。",
      };
    case "not_whitelisted":
      return {
        tone: "danger",
        title: `VBK 账号${key} 未获授权`,
        detail: "当前为只读：已有产品可查看，创建、修改、规划与 AI 均已暂停。如需开通请联系管理员。",
      };
    case "unverified_offline":
      return {
        tone: "danger",
        title: "无法校验使用授权（离线）",
        detail: "离线一律阻断：写操作与 AI 已暂停。联网后点「重新检查」即可恢复。",
      };
    case "no_app_session":
      return {
        tone: "danger",
        title: "应用登录已失效",
        detail: "请退出后重新登录应用账号，再重新检查使用授权。",
      };
    case "service_error":
      return {
        tone: "warning",
        title: "授权服务暂时异常",
        detail: snapshot.message
          ? `${snapshot.message}请稍后点「重新检查」重试。`
          : "请稍后点「重新检查」重试。",
      };
    default:
      return { tone: "warning", title: "当前账号暂不可用", detail: snapshot.message };
  }
}
