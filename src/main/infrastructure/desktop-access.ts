/**
 * 桌面端使用授权门禁：只放行 Tibet 后台白名单内的 VBK 登录账号。
 *
 * 口径（与产品约定一致）：
 *  - 全局放行：白名单不区分应用账号，认的就是当前 VBK 登录账号；
 *  - 离线即阻断：授权服务不可达时不沿用历史结论，只留一个很短的失败缓存；
 *  - 只拦写与 AI：产品列表、详情、只读查询保持可用。
 *
 * 判定结果缓存在内存里，不落盘：进程重启必须重新联网校验，否则「拔网线 +
 * 复用旧结论」就是一条绕过路径。
 */

import type { AppAuthStore } from "./app-auth-store.js";
import {
  isVbkAccountKey,
} from "./vbk-binding-sync.js";
import { resolveTibetApiBaseUrl } from "./tibet-auth.js";
import { logInfo, logWarn } from "../../shared/log-timestamp.js";
import type {
  DesktopAccessReason,
  DesktopAccessSnapshot,
} from "../../shared/contracts-desktop-access.js";

const ALLOWED_TTL_MS = 5 * 60_000;
const DENIED_TTL_MS = 60_000;
const OFFLINE_TTL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 8_000;
const ACCESS_PATH = "/api/extension/desktop-access";

const KNOWN_REASONS: DesktopAccessReason[] = [
  "no_vbk_account",
  "identity_unknown",
  "not_whitelisted",
  "unverified_offline",
  "no_app_session",
  "service_error",
];

type FetchLike = typeof fetch;

interface TibetEnvelope {
  code?: number;
  message?: string;
  data?: unknown;
}

export interface DesktopAccessGate {
  /** 记录当前 VBK 登录账号；账号变化会立刻作废旧结论并重新校验。 */
  observe(accountKey: string | null): void;
  currentAccountKey(): string | null;
  /** 最近一次判定，不联网。 */
  peek(): DesktopAccessSnapshot;
  /** 按 TTL 判定；force 跳过缓存。 */
  check(options?: { force?: boolean }): Promise<DesktopAccessSnapshot>;
  /** 写操作守卫；未授权时抛出中文错误，调用方无需自己判状态。 */
  assertAllowed(action: string): Promise<void>;
}

export interface DesktopAccessDeps {
  store: AppAuthStore;
  baseUrl?: string;
  fetchImpl?: FetchLike;
  now?: () => number;
  /** 判定结果变化时回调（主进程用它广播给 renderer）。 */
  onChange?: (snapshot: DesktopAccessSnapshot) => void;
}

const UNKNOWN_SNAPSHOT: DesktopAccessSnapshot = {
  state: "unknown",
  reason: null,
  vbkAccountKey: null,
  message: "尚未校验当前 VBK 账号的使用授权。",
  checkedAt: null,
};

function blockedSnapshot(
  reason: DesktopAccessReason,
  message: string,
  vbkAccountKey: string | null,
  checkedAt: string,
): DesktopAccessSnapshot {
  return { state: "blocked", reason, vbkAccountKey, message, checkedAt };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function createDesktopAccessGate(deps: DesktopAccessDeps): DesktopAccessGate {
  const baseUrl = resolveTibetApiBaseUrl(deps.baseUrl);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => Date.now());

  let accountKey: string | null = null;
  let snapshot: DesktopAccessSnapshot = UNKNOWN_SNAPSHOT;
  let expiresAt = 0;
  let inFlight: Promise<DesktopAccessSnapshot> | null = null;

  const publish = (
    next: DesktopAccessSnapshot,
    ttlMs: number,
  ): DesktopAccessSnapshot => {
    const changed = next.state !== snapshot.state
      || next.reason !== snapshot.reason
      || next.vbkAccountKey !== snapshot.vbkAccountKey;
    snapshot = next;
    expiresAt = now() + ttlMs;
    if (changed) {
      logInfo("[desktop-access] verdict", {
        state: next.state,
        reason: next.reason,
        vbkAccountKey: next.vbkAccountKey,
      });
      deps.onChange?.(next);
    }
    return next;
  };

  const localVerdict = (key: string | null, checkedAt: string) => {
    if (!key) {
      return blockedSnapshot("no_vbk_account", "尚未登录 VBK 账号。", null, checkedAt);
    }
    if (!isVbkAccountKey(key)) {
      return blockedSnapshot(
        "identity_unknown",
        "无法识别当前 VBK 登录账号，请退出后重新登录 VBK。",
        key,
        checkedAt,
      );
    }
    return null;
  };

  const request = async (key: string): Promise<DesktopAccessSnapshot> => {
    const checkedAt = new Date(now()).toISOString();
    const session = deps.store.get();
    if (!session?.token) {
      // 不清本机登录态：登录失效由 tibet-auth 统一处理，这里只说明后果。
      return publish(
        blockedSnapshot("no_app_session", "应用登录状态已失效，请重新登录后再试。", key, checkedAt),
        OFFLINE_TTL_MS,
      );
    }
    let response: Response;
    try {
      response = await fetchImpl(
        `${baseUrl}${ACCESS_PATH}?vbkAccountKey=${encodeURIComponent(key)}`,
        {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          headers: { Accept: "application/json", Authorization: `Bearer ${session.token}` },
        },
      );
    } catch {
      return publish(
        blockedSnapshot(
          "unverified_offline",
          "无法连接授权服务，写操作与 AI 已暂停；联网后请点「重新检查」。",
          key,
          checkedAt,
        ),
        OFFLINE_TTL_MS,
      );
    }
    if (response.status === 401 || response.status === 403) {
      return publish(
        blockedSnapshot("no_app_session", "应用登录状态已失效，请重新登录后再试。", key, checkedAt),
        OFFLINE_TTL_MS,
      );
    }
    let envelope: TibetEnvelope | null = null;
    try {
      envelope = await response.json() as TibetEnvelope;
    } catch {
      envelope = null;
    }
    const data = record(envelope?.data);
    if (!response.ok || envelope?.code !== 200 || !data) {
      logWarn("[desktop-access] unexpected response", {
        status: response.status,
        message: text(envelope?.message),
      });
      return publish(
        blockedSnapshot(
          "service_error",
          "授权服务返回了无法识别的数据，请稍后重试。",
          key,
          checkedAt,
        ),
        OFFLINE_TTL_MS,
      );
    }
    if (data.allowed === true) {
      return publish(
        { state: "allowed", reason: null, vbkAccountKey: key, message: "", checkedAt },
        ALLOWED_TTL_MS,
      );
    }
    const rawReason = text(data.reason);
    const reason = (KNOWN_REASONS as string[]).includes(rawReason)
      ? rawReason as DesktopAccessReason
      : "not_whitelisted";
    return publish(
      blockedSnapshot(reason, text(data.message) || "当前 VBK 账号未获授权。", key, checkedAt),
      DENIED_TTL_MS,
    );
  };

  const gate: DesktopAccessGate = {
    observe(nextKey) {
      const normalized = typeof nextKey === "string" ? nextKey.trim() : nextKey;
      if (normalized === accountKey) return;
      accountKey = normalized;
      snapshot = UNKNOWN_SNAPSHOT;
      expiresAt = 0;
      inFlight = null;
      // 切换账号后立刻重查，避免沿用上一个账号的放行结论。
      void gate.check().catch(() => undefined);
    },
    currentAccountKey: () => accountKey,
    peek: () => snapshot,
    check(options) {
      const force = Boolean(options?.force);
      if (!force && snapshot.state !== "unknown" && expiresAt > now()) return Promise.resolve(snapshot);
      const local = localVerdict(accountKey, new Date(now()).toISOString());
      if (local) {
        // 本地可判定的情形不占网络开销，但仍按短 TTL 缓存以配合界面刷新。
        return Promise.resolve(publish(local, DENIED_TTL_MS));
      }
      if (inFlight) return inFlight;
      const key = accountKey as string;
      inFlight = request(key).finally(() => { inFlight = null; });
      return inFlight;
    },
    async assertAllowed(action) {
      const current = await gate.check();
      if (current.state === "allowed") return;
      throw new Error(`无法${action}：${current.message}`);
    },
  };

  return gate;
}
