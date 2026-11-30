import { useCallback, useEffect, useState } from "react";
import type { DesktopAccessSnapshot } from "../../../shared/contracts-desktop-access";
import { api } from "../helpers";

export interface DesktopAccessView {
  /** null = 还没拿到判定结果。 */
  snapshot: DesktopAccessSnapshot | null;
  checking: boolean;
  recheck(): Promise<void>;
}

/**
 * 桌面端使用授权：只读呈现主进程的判定，不在 renderer 复算。
 * 主进程会在切换账号、退出登录、授权变化时广播事件，这里只订阅。
 */
export function useDesktopAccess(): DesktopAccessView {
  const [snapshot, setSnapshot] = useState<DesktopAccessSnapshot | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let alive = true;
    bridge.desktopAccess.status()
      .then((next) => { if (alive) setSnapshot(next); })
      .catch(() => undefined);
    const off = bridge.events.onDesktopAccessChanged((next) => {
      if (alive) setSnapshot(next);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const recheck = useCallback(async () => {
    const bridge = api();
    if (!bridge) return;
    setChecking(true);
    try {
      setSnapshot(await bridge.desktopAccess.recheck());
    } catch {
      // 主进程已把失败翻译成快照；这里只兜 network/IPC 异常，不额外造文案。
    } finally {
      setChecking(false);
    }
  }, []);

  return { snapshot, checking, recheck };
}
