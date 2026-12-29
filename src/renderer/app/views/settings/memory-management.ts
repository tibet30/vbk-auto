// 读取当前应用账号的记忆偏好和分页列表，写入后按数据库的最新排序回读。
import type { VbkApi } from "../../../../shared/contracts-api.js";
import type { UserMemory } from "../../../../shared/contracts-memory.js";

type MemoryApi = VbkApi["memory"];

export async function readCaptureSetting(memory: Pick<MemoryApi, "settings">, autoCapture?: boolean) {
  if (autoCapture !== undefined) await memory.settings(null, { autoCapture });
  const saved = await memory.settings(null);
  if (autoCapture !== undefined && saved.autoCapture !== autoCapture) {
    throw new Error("保存记忆的开关状态已变化，请刷新后重试。");
  }
  return saved.autoCapture;
}

export type MemoryAction = { type: "enable" | "disable" | "delete"; id: string };

export interface MemoryPage {
  index: number;
  memories: UserMemory[];
  hasMore: boolean;
}

const PAGE_SIZE = 5;

export async function readMemoryPage(
  memory: Pick<MemoryApi, "list" | "disable" | "update" | "delete">,
  index: number,
  action?: MemoryAction,
): Promise<MemoryPage> {
  if (action?.type === "delete") await memory.delete(null, action.id);
  if (action?.type === "disable") await memory.disable(null, action.id);
  if (action?.type === "enable") await memory.update(null, action.id, { status: "active" });

  const load = (page: number) => memory.list(null, {
    includeInactive: true,
    order: "updated",
    limit: PAGE_SIZE + 1,
    offset: page * PAGE_SIZE,
  });
  let page = action && action.type !== "delete" ? 0 : index;
  let rows = await load(page);
  if (page > 0 && rows.length === 0) {
    page -= 1;
    rows = await load(page);
  }
  if (action) {
    const current = rows.find((row) => row.id === action.id);
    const expected = { enable: "active", disable: "inactive", delete: undefined }[action.type];
    if (current && current.status !== expected) {
      throw new Error("记忆状态与操作结果不一致，请刷新后核对。");
    }
  }
  return { index: page, memories: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE };
}
