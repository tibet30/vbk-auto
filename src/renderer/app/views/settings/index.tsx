// 组装桌面工作台的设置区块。
import type { AppModel } from "../../app.main.model";
import { useAppAuth } from "../../auth/AppAuthContext.js";
import shared from "../shared.module.less";
import styles from "./index.module.less";
import { AgentToolsBlock } from "./agent-tools-block";
import { TibetServiceBlock } from "./tibet-service-block";
import { VbkLoginBlock } from "./vbk-login-block";
import { AppAccountBlock } from "./app-account-block";
import { NotificationBlock } from "./notification-block";
import { MemoryBlock } from "./memory-block";
import { UpdateBlock } from "./update-block";

export function AppSettingsPage({ model }: { model: AppModel }) {
  const { user } = useAppAuth();
  return <div className={styles.settingsPage}>
    <header className={styles.settingsPageHead}>
      <h1>设置</h1>
      <p className={shared.viewSub}>连接 VBK 服务，保证 AI 与浏览器可持续运行。</p>
    </header>
    <div className={styles.settingsStack}>
      <AppAccountBlock />
      <UpdateBlock />
      <NotificationBlock model={model} />
      <VbkLoginBlock model={model} />
      <MemoryBlock key={user.id} accountId={user.id} products={model.products} />
      <AgentToolsBlock />
      <TibetServiceBlock />
    </div>
  </div>;
}
