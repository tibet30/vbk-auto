import { secureIpcMain as ipcMain } from "../infrastructure/ipc-sender.js";
import type { MainIpcContext } from "./context.js";

/**
 * 桌面端使用授权 IPC。
 *
 * 只做判定与重新校验，不在这里拦业务；写入口的硬门禁由各业务 handler 调
 * `context.desktopAccess.assertAllowed(...)`，避免出现「界面拦了、IPC 没拦」。
 */
export function registerDesktopAccessIpc(context: MainIpcContext): void {
  ipcMain.handle("desktopAccess:status", () => context.desktopAccess.check());
  ipcMain.handle("desktopAccess:recheck", () => context.desktopAccess.check({ force: true }));
}
