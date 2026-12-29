// 按阶段展示方案或同步挂载原生浏览器面板。
import { deferView } from "../deferView";
import { AppWorkspaceVbk } from "./vbk";
import type { AppModel } from "../../app.main.model";
import styles from "./index.module.less";

const AppWorkspaceReview = deferView(() => import("./review").then(m => m.AppWorkspaceReview));

export function AppWorkspaceWorkflow({ model }: { model: AppModel }) {
  const { product, stage } = model;

  if (!product) return null;

  return <section className={styles.workspace} data-stage={stage}>
    <section className={styles.workflowStage} role="tabpanel" id={`stage-panel-${stage}`} aria-labelledby={`stage-${stage}`}>
      {stage === "review" ? <AppWorkspaceReview model={model} /> : <AppWorkspaceVbk model={model} />}
    </section>
  </section>;
}
