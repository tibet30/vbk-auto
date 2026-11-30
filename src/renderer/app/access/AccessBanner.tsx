import { ShieldAlert } from "lucide-react";
import { accessBannerNotice } from "./access-banner-text";
import { useDesktopAccess } from "./use-desktop-access";
import shared from "../views/shared.module.less";
import styles from "./AccessBanner.module.less";

/**
 * VBK 账号授权提示条：横跨内容区顶部，只提示与触发重查，不做拦截判定。
 * 真正的门禁在主进程写入口，界面拦不住的时候仍然会被挡下。
 */
export function AccessBanner() {
  const { snapshot, checking, recheck } = useDesktopAccess();
  const notice = accessBannerNotice(snapshot);
  if (!notice) return null;
  return (
    <div className={styles.banner} data-tone={notice.tone} role="status">
      <ShieldAlert size={15} className={styles.icon} />
      <span className={styles.text}>
        <strong className={styles.title}>{notice.title}</strong>
        <span className={styles.detail}>{notice.detail}</span>
      </span>
      <button
        type="button"
        className={`${shared.btn} ${shared.btnSm}`}
        data-variant="ghost"
        onClick={() => void recheck()}
        disabled={checking}
      >
        {checking ? "检查中…" : "重新检查"}
      </button>
    </div>
  );
}
