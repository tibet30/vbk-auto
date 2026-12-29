// 为按需加载的页面提供局部等待状态和资源加载失败后的恢复入口。
import { lazy, Suspense, type ComponentType } from "react";
import styles from "./AppView.module.less";
import shared from "./shared.module.less";

function LoadFailure() {
  return (
    <section className={styles.restoring} role="alert">
      <span>页面加载失败，请重新加载应用。</span>
      <button type="button" className={shared.btn} onClick={() => window.location.reload()}>
        重新加载应用
      </button>
    </section>
  );
}

export function deferView<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  const View = lazy(async () => {
    try {
      return { default: await load() };
    } catch (error) {
      console.error("页面资源加载失败", error);
      return { default: LoadFailure };
    }
  });

  return function DeferredView(props: Props) {
    return (
      <Suspense fallback={<div className={styles.restoring} role="status">正在加载页面…</div>}>
        <View {...props} />
      </Suspense>
    );
  };
}
