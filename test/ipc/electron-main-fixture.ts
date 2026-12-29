// 在 Node 测试进程内收集 Electron IPC 注册，保留主进程的来源与入参校验。
import { registerHooks } from "node:module";
import type { TestContext } from "node:test";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, Handler>();
const frame = { url: "file:///test/index.html" };
const sender = { mainFrame: frame };

export const app = { isPackaged: true, getPath: () => "/test" };
export const BrowserWindow = { fromWebContents: (source: unknown) => source === sender ? {} : null };
export const dialog = {};
export const shell = {};
export const Notification = {};
export const ipcMain = {
  handle(channel: string, handler: Handler) {
    if (handlers.has(channel)) throw new Error(`重复注册 IPC ${channel}`);
    handlers.set(channel, handler);
  },
};

export function installElectronFixture(t: TestContext) {
  const hooks = registerHooks({
    resolve(name, context, next) {
      return next(name === "electron" ? import.meta.url : name, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    handlers.clear();
  });
}

export function invoke(channel: string, ...args: unknown[]) {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`IPC 未注册 ${channel}`);
  return handler({ sender, senderFrame: frame }, ...args);
}
