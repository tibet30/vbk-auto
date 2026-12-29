// 控制主渲染进程的重试次数，并在页面失效或替换时收起原生视图。
import type { WebContents } from "electron";
import type { VbkBrowser } from "./infrastructure/vbk-browser.js";

const MAX_RENDERER_RECOVERY_ATTEMPTS = 1;

export function rendererRecoveryDelay(attempt: number): number {
  return 500 * Math.max(1, attempt);
}

export function shouldRecoverRenderer(reason: string, attempts: number): boolean {
  return attempts < MAX_RENDERER_RECOVERY_ATTEMPTS && (reason === "crashed" || reason === "oom");
}

export function bindVbkVisibilityToRenderer(contents: WebContents, browser: Pick<VbkBrowser, "setVisible">): void {
  // 原生子视图会跨页面存活，不能依赖新工作台的脚本成功加载后才隐藏。
  const hide = () => browser.setVisible(false);
  contents.on("render-process-gone", hide);
  contents.on("did-navigate", hide);
}
