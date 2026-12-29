// 将产品偏好和设置页的账号记忆管理请求交给当前登录用户的记忆服务。
import type {
  MemoryFilter,
  MemoryInput,
  MemoryMaintenanceSettings,
  MemoryPatch,
} from "../../shared/contracts.js";
import { secureIpcMain as ipcMain } from "../infrastructure/ipc-sender.js";
import type { MainIpcContext } from "./context.js";
import type { CloudMemoryCommand } from "../../shared/contracts-cloud-memory.js";

function requireMemoryService(context: MainIpcContext) {
  if (!context.memoryService) throw new Error("记忆服务尚未就绪，请重启应用后重试。");
  return context.memoryService;
}

function productScope(localProductId: string, input: Omit<MemoryInput, "ownerUserId" | "kind">) {
  return {
    ...input,
    scopeType: input.scopeType ?? "product",
    scopeKey: input.scopeType === "global" ? "global" : localProductId,
  };
}

export function registerMemoryIpc(context: MainIpcContext): void {
  ipcMain.handle("memory:cloud", (_event, command: CloudMemoryCommand) =>
    requireMemoryService(context).cloudCommand(command));
  ipcMain.handle("memory:saveExplicit", (_event, localProductId: string, input: Omit<MemoryInput, "ownerUserId" | "kind">) =>
    requireMemoryService(context).saveExplicit(productScope(localProductId, input)));

  ipcMain.handle("memory:list", (_event, localProductId: string | null, filter: MemoryFilter = {}) =>
    requireMemoryService(context).list(localProductId === null ? filter : {
      ...filter,
      scopeType: filter.scopeType ?? "product",
      scopeKey: filter.scopeType === "global" ? "global" : localProductId,
    }));

  ipcMain.handle("memory:get", (_event, _localProductId: string, id: string) =>
    requireMemoryService(context).get(id));

  ipcMain.handle("memory:update", (_event, _localProductId: string | null, id: string, patch: MemoryPatch) =>
    requireMemoryService(context).update(id, patch));

  ipcMain.handle("memory:disable", (_event, _localProductId: string | null, id: string) =>
    requireMemoryService(context).disable(id));

  ipcMain.handle("memory:delete", (_event, _localProductId: string | null, id: string) =>
    requireMemoryService(context).delete(id));

  ipcMain.handle("memory:maintenance", (_event, _localProductId: string) =>
    requireMemoryService(context).maintenance());

  ipcMain.handle("memory:settings", (_event, _localProductId: string | null, settings?: MemoryMaintenanceSettings) =>
    requireMemoryService(context).settings(settings));
}
