// 常驻工作台导航与提示，按当前视图加载业务页面。
import { useEffect } from "react";
import type { AppModel } from "../app.main.model";
import { AppWorkspaceWorkflow } from "./workspace";
import { AppWorkspaceHomePage } from "./workspace-home";
import { AppAccountEditor } from "./account-editor";
import { deferView } from "./deferView";
import { AppRail } from "./shell/Rail";
import { AppTopbar } from "./shell/Topbar";
import { AppStageNav } from "./stage-nav/StageNav";
import { MaybeNotice } from "./notice/Notice";
import { AccessBanner } from "../access/AccessBanner";
import styles from "./AppView.module.less";
import shared from "./shared.module.less";

const AppSettingsPage = deferView(() => import("./settings").then(m => m.AppSettingsPage));
const AppProductsPage = deferView(() => import("./products").then(m => m.AppProductsPage));
const AppTasksPage = deferView(() => import("./tasks").then(m => m.AppTasksPage));
const OperationLogRoute = deferView(() => import("./operation-log/OperationLogRoute").then(m => m.OperationLogRoute));

export function AppView(model: AppModel) {
  const { view, product, editingAccount, accountMenuOpen, setAccountMenuOpen } = model;

  // 账号浮层打开时，点击浮层与触发按钮之外的区域即关闭（点击外部关闭）。
  useEffect(() => {
    if (!accountMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && target.closest("[data-account-menu]")) return;
      setAccountMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [accountMenuOpen, setAccountMenuOpen]);

  return (
    <div className={styles.app}>
      <AppRail model={model} />
      <main className={styles.main}>
        <AppTopbar model={model} />
        <AccessBanner />
        {view === "workspace" && product && <AppStageNav model={model} />}
        <MaybeNotice model={model} />
        <ActiveRoute model={model} />
      </main>
      {editingAccount && <AppAccountEditor model={model} />}
    </div>
  );
}

function ActiveRoute({ model }: { model: AppModel }) {
  const { view, product, activeLocalProductId } = model;
  if (view === "settings" && !product) return <AppSettingsPage model={model} />;
  if (view === "products" && !product) return <AppProductsPage model={model} />;
  if (view === "tasks" && !product) return <AppTasksPage model={model} />;
  if (view === "operation-log") return <OperationLogRoute model={model} />;
  // 刷新后 product 还在异步拉取：先渲染一个轻量占位，避免闪现工作台首页
  // 再跳回详情。activeLocalProductId 会在拉取成功 / 失败后被清掉，此分支自动失效。
  if (view === "workspace" && !product && activeLocalProductId) return <RestoringProductPlaceholder />;
  if (view === "workspace" && !product) return <AppWorkspaceHomePage model={model} />;
  if (view === "workspace" && product) return <AppWorkspaceWorkflow model={model} />;
  return null;
}

/**
 * 刷新后的极简占位：避免在拉取最近打开的产品期间闪到工作台首页。
 * 不抢样式主权，沿用 shared.module.less 的 viewSub + dot 视觉。
 */
function RestoringProductPlaceholder() {
  return (
    <section className={styles.restoring} aria-live="polite" aria-busy="true">
      <span className={shared.dot} data-state="ai" />
      <span>正在恢复最近打开的产品…</span>
    </section>
  );
}
