// 使用当前桌面登录会话按范围读写 Tibet 记忆，逐次核对账号及服务器回执。
import type { PrivateChange, RemoteMemorySnapshot, ProductReview } from "../../shared/contracts-cloud-memory.js";
import { AlreadyReviewedError, CloudAccountError, CloudConflictError, CloudMemoryError, CloudValidationError } from "../memory/cloud-error.js";
import { cloudChangeSchema, cloudSnapshotSchema } from "../memory/cloud-schema.js";
import type { AppAuthStore } from "./app-auth-store.js";
import { resolveTibetApiBaseUrl } from "./tibet-auth.js";

type Change = PrivateChange | ProductReview;
type Scope = "team" | "private";

export interface MemoryConnection {
  ownerUserId: number;
  current(): boolean;
  assertActive(): void;
  read(scope: Scope, timeoutMs?: number): Promise<RemoteMemorySnapshot>;
  readReview(id: string): Promise<RemoteMemorySnapshot>;
  write(change: Change): Promise<RemoteMemorySnapshot>;
}

function responseError(status: number) {
  if (status === 409) return new CloudConflictError("远端记录已变化，请刷新后处理冲突。");
  if (status === 401) return new CloudMemoryError("登录已过期，请重新登录后再同步。");
  if (status === 403) return new CloudMemoryError("当前账号无法访问该团队，请刷新团队或联系管理员。");
  if (status === 400) return new CloudValidationError("记忆内容未通过校验，请检查长度或敏感信息。");
  if (status === 404) return new CloudMemoryError("当前服务器未提供记忆服务，本地记忆仍可使用。");
  return new CloudMemoryError(`记忆服务暂不可用（HTTP ${status}），请稍后重试。`);
}

export function connectMemory(
  store: Pick<AppAuthStore, "get">,
  options: { baseUrl?: string; fetchImpl?: typeof fetch; isCurrent?: () => boolean } = {},
): MemoryConnection {
  const session = store.get();
  if (!session?.token || !Number.isSafeInteger(session.user.id) || session.user.id <= 0) {
    throw new CloudAccountError("请先登录应用账号。");
  }
  const { user: { id: ownerUserId }, token } = session;
  const canonical = (value: string) => value.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ").replace(/[。.！!]+$/u, "");
  const ownerName = canonical(session.user.name ?? "");
  const endpoint = `${resolveTibetApiBaseUrl(options.baseUrl)}/api/extension/desktop-memory`;
  const current = () => {
    const active = store.get();
    return active?.user.id === ownerUserId && active.token === token && (options.isCurrent?.() ?? true);
  };
  function assertActive() {
    if (!current()) throw new CloudAccountError("登录账号已变化，请重新打开记忆设置。");
  }

  async function request(scope?: Scope, change?: Change, timeoutMs = 10_000, reviewId?: string): Promise<RemoteMemorySnapshot> {
    assertActive();
    const parsed = change && cloudChangeSchema.safeParse(change);
    if (parsed && !parsed.success) throw new CloudValidationError("请移除敏感信息并核对内容长度后重试。");
    if (change?.action === "save" && ownerName.length >= 2 &&
        [change.topic, change.content, ...change.conditions].some(value => canonical(value).includes(ownerName))) {
      throw new CloudValidationError("含本人姓名的偏好未同步，请移除姓名后重试。");
    }
    const url = new URL(endpoint);
    if (scope) url.searchParams.set("scope", scope);
    if (reviewId) url.searchParams.set("reviewId", reviewId);
    let envelope: { code?: unknown; data?: unknown } | null;
    try {
      const response = await (options.fetchImpl ?? fetch)(url.href, {
        method: change ? "POST" : "GET",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
        ...(parsed ? { body: JSON.stringify(parsed.data) } : {}),
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeoutMs),
      });
      assertActive();
      if (response.status === 409 && change?.action === "review") {
        const error = await response.json() as { code?: unknown; reason?: unknown } | null;
        assertActive();
        if (error?.code === 409 && error.reason === "already_reviewed") {
          throw new AlreadyReviewedError("该产品已有复盘，跳过重复登记。");
        }
      }
      if (!response.ok) throw responseError(response.status);
      envelope = await response.json() as typeof envelope;
    } catch (error) {
      assertActive();
      if (error instanceof SyntaxError) throw new CloudMemoryError("远端记忆响应格式错误，请稍后重试。");
      if (error instanceof TypeError || error instanceof DOMException) {
        throw new CloudMemoryError("未能确认远端结果，请检查网络后刷新。本地记忆仍可使用。");
      }
      throw error;
    }
    assertActive();
    if (typeof envelope?.code === "number" && envelope.code !== 200) throw responseError(envelope.code);
    const snapshot = cloudSnapshotSchema.safeParse(envelope?.data);
    if (envelope?.code !== 200 || !snapshot.success) throw new CloudMemoryError("远端记忆未通过完整性校验，未应用本次响应。");
    if (snapshot.data.ownerUserId !== ownerUserId) throw new CloudAccountError("远端记忆归属不一致，请重新登录。");
    const isPrivate = scope === "private" || change?.action === "save" || change?.action === "delete";
    if (isPrivate ? snapshot.data.team !== null : snapshot.data.privateMemories.length > 0) {
      throw new CloudMemoryError("远端记忆的响应范围不一致，未应用本次响应。");
    }
    const expectedId = change?.action === "review" ? change.id : reviewId;
    if (snapshot.data.reviewId !== expectedId || (expectedId && !snapshot.data.team)) {
      throw new CloudMemoryError("产品复盘未通过独立回读，将自动重试。");
    }
    return snapshot.data;
  }

  return {
    ownerUserId, current, assertActive,
    read: (scope, timeoutMs) => request(scope, undefined, timeoutMs),
    readReview: id => request("team", undefined, 5000, id),
    write: change => request(undefined, change),
  };
}
