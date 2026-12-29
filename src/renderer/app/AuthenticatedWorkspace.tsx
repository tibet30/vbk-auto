// 在认证通过后按当前用户挂载工作台模型与快照。
import { useEffect } from "react";
import { useAppAuth } from "./auth/AppAuthContext";
import { useAppModel } from "./app.main.model";
import { workspaceSnapshots } from "./state/workspace-snapshot-store";
import { AppView } from "./views/AppView";

export function AuthenticatedWorkspace() {
  const { user } = useAppAuth();
  workspaceSnapshots.changeOwner(user.id);
  useEffect(() => {
    workspaceSnapshots.changeOwner(user.id);
    return () => workspaceSnapshots.clearOwner(user.id);
  }, [user.id]);
  return <AppView {...useAppModel()} />;
}
