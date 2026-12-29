// 创建桌面主窗口，并初始化渲染进程和窗口依赖的服务。
import path from "node:path";
import { BrowserWindow, shell } from "electron";
import { isModelInputModerationMessage } from "../shared/ai-input-moderation.js";
import { logWarn } from "../shared/log-timestamp.js";
import { APP_NAME } from "../shared/brand.js";
import type { ProductDetail, Settings } from "../shared/contracts.js";
import { DraftAutomation } from "./automation/automation.js";
import type { VbkDatabase } from "./infrastructure/database/database.js";
import type { LocalVbkCookieStore } from "./infrastructure/vbk-cookie-store.js";
import { VbkBrowser } from "./infrastructure/vbk-browser.js";
import { installContentSecurityPolicy } from "./infrastructure/csp.js";
import { openExternalUrl } from "./infrastructure/external-url.js";
import { safeRendererSend } from "./infrastructure/renderer-send.js";
import type { MiniMaxService } from "./minimax/minimax.js";
import { bindVbkVisibilityToRenderer, rendererRecoveryDelay, shouldRecoverRenderer } from "./renderer-recovery.js";

interface CreateMainWindowArgs {
  db: VbkDatabase;
  cookieStore: LocalVbkCookieStore;
  root: string;
  isDev: boolean;
  initialiseVbkBrowser?: boolean;
  debuggingPort: string;
  getSettings: () => Settings;
  aiService: (snapshot?: Settings) => Promise<MiniMaxService>;
  emitProduct: (product: ProductDetail) => void;
  onWindowCreated?: (window: BrowserWindow) => void;
  onServicesCreated?: (services: MainWindowServices) => void;
}

const devRendererUrl = process.env.VBK_RENDERER_URL?.trim() || "http://127.0.0.1:5173";

function actionableAiFailure(error: unknown): unknown {
  if (!isModelInputModerationMessage(error)) return error;
  return new Error("AI 内容审核拒绝了本次请求的输入文本（含平台敏感词清单），已自动尝试规避措辞仍未通过；请更改文案、去掉敏感表述后再继续。");
}

function diagnosticUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return "<unavailable>";
  }
}

function installRendererStartupDiagnostics(window: BrowserWindow): void {
  let recoveryAttempts = 0;
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (!isMainFrame) return;
    logWarn("[startup] renderer load failed", {
      errorCode,
      errorDescription,
      url: diagnosticUrl(validatedUrl),
    });
  });
  window.webContents.on("preload-error", (_event, preloadPath, error) => {
    logWarn("[startup] renderer preload failed", {
      preloadPath: path.basename(preloadPath),
      message: error.message,
    });
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    logWarn("[startup] renderer process gone", {
      reason: details.reason,
      exitCode: details.exitCode,
    });
    if (!shouldRecoverRenderer(details.reason, recoveryAttempts)) return;
    recoveryAttempts += 1;
    const delay = rendererRecoveryDelay(recoveryAttempts);
    logWarn("[startup] scheduling one local renderer recovery", { reason: details.reason, delay });
    setTimeout(() => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) return;
      logWarn("[startup] reloading local renderer after crash", { attempt: recoveryAttempts });
      window.webContents.reload();
    }, delay);
  });
}

function installExternalLinkGuard(window: BrowserWindow): void {
  const openExternally = (url: string) => {
    void openExternalUrl(url, (value) => shell.openExternal(value)).catch((error: unknown) => {
      logWarn("[link] external open rejected", {
        reason: error instanceof Error ? error.message : String(error),
      });
    });
  };
  window.webContents.setWindowOpenHandler(({ url }) => { openExternally(url); return { action: "deny" }; });
  window.webContents.on("will-navigate", (event, url) => {
    if (url === window.webContents.getURL()) return;
    event.preventDefault();
    openExternally(url);
  });
}

export interface MainWindowServices {
  window: BrowserWindow;
  browser: VbkBrowser;
  automation: DraftAutomation;
}

export async function createMainWindow(args: CreateMainWindowArgs): Promise<MainWindowServices> {
  const window = new BrowserWindow({
    width: 1512,
    height: 982,
    minWidth: 768,
    minHeight: 760,
    title: APP_NAME,
    backgroundColor: "#fafafa",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(args.root, "dist-electron", "main", "preload.cjs"),
    },
  });
  installRendererStartupDiagnostics(window);
  installExternalLinkGuard(window);
  args.onWindowCreated?.(window);
  installContentSecurityPolicy(window.webContents.session);

  const sessions = args.cookieStore;
  const browser = new VbkBrowser(window, args.debuggingPort, {
    saveSession: (key, name, cookiesJson) => { sessions.saveSession(key, name, cookiesJson); },
    loadSession: (key) => sessions.loadSession(key),
    listSessions: () => sessions.listSessions(),
    deleteSession: (key) => { sessions.deleteSession(key); },
    getActiveAccountKey: () => args.db.getSetting("vbkActiveAccountKey")?.value,
    setActiveAccountKey: (key) => args.db.setSetting("vbkActiveAccountKey", key),
    clearActiveAccountKey: () => args.db.deleteSetting("vbkActiveAccountKey"),
  }, args.initialiseVbkBrowser !== false);
  bindVbkVisibilityToRenderer(window.webContents, browser);
  const automation = new DraftAutomation(
    args.db,
    browser,
    args.emitProduct,
    async (request) => {
      args.getSettings();
      try {
        return await (await args.aiService()).diagnoseAutomationFailure(request);
      } catch (error) {
        logWarn("[recovery] advisor failed", {
          phase: request.phase,
          attempt: request.attempt,
          errorCode: (error as { code?: string }).code,
        });
        throw error;
      }
    },
    async (request) => {
      args.getSettings();
      try {
        return await (await args.aiService()).disambiguateOption(request);
      } catch (error) {
        logWarn("[disambiguator] failed", {
          kind: request.kind,
          desired: request.desired,
          errorCode: (error as { code?: string }).code,
        });
        throw error;
      }
    },
    async (request) => {
      args.getSettings();
      try {
        return await (await args.aiService()).rewritePresentationCopy(request);
      } catch (error) {
        throw actionableAiFailure(error);
      }
    },
    async (request) => {
      args.getSettings();
      try {
        return await (await args.aiService()).rewriteItineraryCopy(request);
      } catch (error) {
        throw actionableAiFailure(error);
      }
    },
  );
  const services = { window, browser, automation };
  args.onServicesCreated?.(services);

  const rendererReady = args.isDev
    ? window.loadURL(devRendererUrl)
    : window.loadFile(path.join(args.root, "dist", "index.html"));
  if (args.initialiseVbkBrowser !== false) {
    const browserReady = browser.initialise();
    void Promise.all([rendererReady, browserReady])
      .then(() => browser.waitUntilReady())
      .then((ready) => {
        if (ready) safeRendererSend(window, "vbk:page-ready");
      })
      .catch((error) => {
        logWarn("[startup] VBK browser initialisation failed; local workspace remains available", {
          message: error instanceof Error ? error.message : String(error),
        });
      });
  }
  await rendererReady;
  return services;
}
