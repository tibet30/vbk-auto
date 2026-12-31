// 使用原账号当前登录会话补传首次表单，只有匹配产品的成功回执才能清除待传正文。
import { logWarn } from "../../shared/log-timestamp.js";
import type { AppAuthStore } from "./app-auth-store.js";
import type { VbkDatabase } from "./database/database.js";
import { resolveTibetApiBaseUrl } from "./tibet-auth.js";

type Options = {
  store: Pick<AppAuthStore, "get">;
  db: Pick<VbkDatabase, "dueInitialInputs" | "settleInitialInput">;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  now?: () => number;
};

async function deliver(args: Options, item: { clientId: string; payload: string }, token: string) {
  const url = resolveTibetApiBaseUrl(args.baseUrl) + "/api/extension/desktop-initial-inputs";
  const response = await (args.fetchImpl ?? fetch)(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: item.payload,
  });
  if (response.status === 409) return "conflict";
  if (response.status !== 200) return "retry";
  const receipt = await response.json() as { code?: number; data?: { clientId?: string; stored?: boolean } } | null;
  return receipt?.code === 200 && receipt.data?.clientId === item.clientId && receipt.data.stored === true ? "sent" : "retry";
}

export function createInitialInputSync(args: Options) {
  const now = args.now ?? Date.now;
  let working: Promise<void> | undefined;
  let requested = false;
  async function drain() {
    do {
      requested = false;
      const owner = args.store.get()?.user.id;
      if (!owner) return;
      const batch = args.db.dueInitialInputs(owner, now());
      for (const item of batch) {
        const session = args.store.get();
        if (!session || session.user.id !== owner) break;
        const result = await deliver(args, item, session.token).catch((error: unknown) => {
          if (error instanceof TypeError || error instanceof SyntaxError || error instanceof DOMException) return "retry" as const;
          throw error;
        });
        if (result !== "sent") logWarn("[initial-input] 未获保存回执", { result });
        args.db.settleInitialInput(owner, item.clientId, result === "retry" ? now() + 60_000 : result);
      }
      if (batch.length === 25) requested = true;
    } while (requested);
  }
  return function flush(): Promise<void> {
    requested = true;
    working ??= drain().catch(() => logWarn("[initial-input] 首次输入同步中断，保留待传记录"))
      .finally(() => { working = undefined; });
    return working;
  };
}
