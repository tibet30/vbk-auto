// 应用入口负责登录门禁与始终可用的更新外框。
import { AppAuthProvider, useAppAuthController } from "./auth/AppAuthContext";
import { deferView } from "./views/deferView";
import { AppLoginPage } from "./auth/LoginPage";
import { AppFrame } from "./views/shell/AppFrame";
import { AppUpdateProvider } from "./update/AppUpdateContext";

const AuthenticatedWorkspace = deferView(() => import("./AuthenticatedWorkspace").then(m => m.AuthenticatedWorkspace));

export function App() {
  const auth = useAppAuthController();
  // 更新状态挂在登录判断之外：未登录、登录中、登录失败时底部状态栏同样可用。
  return (
    <AppUpdateProvider>
      <AppFrame>
        {auth.phase === "authenticated" && auth.user ? (
          <AppAuthProvider controller={auth}>
            <AuthenticatedWorkspace key={auth.user.id} />
          </AppAuthProvider>
        ) : (
          <AppLoginPage controller={auth} />
        )}
      </AppFrame>
    </AppUpdateProvider>
  );
}
