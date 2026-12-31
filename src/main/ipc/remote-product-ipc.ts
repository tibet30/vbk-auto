// 注册产品创建、读取和后台任务的 IPC 入口。
import { registerOperatorSmallGroupIpc } from "./operator-small-group-ipc.js";
import { logInfo } from "../../shared/log-timestamp.js";
import { constraintUserIdea } from "../../shared/product-idea-optimization.js";
import { fingerprint } from "../planning/product-idea-optimizer.js";
import type { CreateProductInput } from "../../shared/contracts.js";
import {
  createRemoteProduct,
  deleteRemoteProduct,
  getProductForRead,
  listRemoteProducts,
} from "../application/remote-product-workflows.js";
import { productNotFound } from "../infrastructure/db-errors.js";
import { secureIpcMain as ipcMain } from "../infrastructure/ipc-sender.js";
import { assertCreatePreconditions } from "../operations/product-create-guard.js";
import { withAgentUsage } from "../agent/integration-usage.js";
import type { MainIpcContext } from "./context.js";
import { readProductWorkspaceSnapshot } from '../application/product-workspace-snapshot.js';

export function registerRemoteProductIpc(context: MainIpcContext): void {
  registerOperatorSmallGroupIpc(context);
  const { db, broadcastProduct, remoteProducts } = context;
  ipcMain.handle('workspace:get', (_event, id: string) => {
    const owner = context.getExtensionUserId();
    if (!owner || db.readLocalProductState(id)?.ownerUserId !== owner) throw productNotFound(id);
    const snapshot = readProductWorkspaceSnapshot(db, id, context.readiness);
    return snapshot;
  });
  ipcMain.handle("products:list", async () => {
    const products = await listRemoteProducts(remoteProducts);
    const workflowTasks = products.map((product) => {
      return db.latestWorkflowTaskForProduct(product.id);
    });
    const executionTimes = db.getProductExecutionTimes(products.map((product) => product.id));
    return products.map((product, index) => {
      const workflowTask = workflowTasks[index];
      return {
        ...product,
        executionTime: executionTimes[product.id],
        ...(workflowTask ? {
          workflowTask,
          updatedAt: Date.parse(workflowTask.updatedAt) > Date.parse(product.updatedAt)
            ? workflowTask.updatedAt
            : product.updatedAt,
        } : {}),
      };
    });
  });
  ipcMain.handle("products:executionTimes", (_event, ids: string[]) => {
    if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== "string" || !id.trim())) {
      throw new Error("耗时查询必须提供不超过 100 个产品 ID。");
    }
    return db.getProductExecutionTimes(ids);
  });
  const ownedTask = (id: string) => {
    const owner = context.getExtensionUserId();
    const task = db.getWorkflowTask(id);
    const state = task && db.readLocalProductState(task.localProductId);
    if (!owner || !task || state?.ownerUserId !== owner) throw new Error(`后台任务不存在：${id}`);
    return { task, state };
  };
  ipcMain.handle("workflowTasks:list", () => {
    const owner = context.getExtensionUserId();
    if (!owner) return [];
    const ids = new Set(db.ownedLocalProductIds(owner));
    return db.listWorkflowTasks().filter(task => ids.has(task.localProductId));
  });
  ipcMain.handle("workflowTasks:get", (_event, id: string) => ownedTask(id).task);
  ipcMain.handle("workflowTasks:abandon", async (_event, id: string) => {
    if (!context.abandonProductTask) throw new Error("后台任务服务尚未就绪，请重启应用后重试。");
    const { state } = ownedTask(id);
    const abandoned = await context.abandonProductTask(id);
    if (context.getExtensionUserId() !== state.ownerUserId) throw new Error("账号已切换，请刷新任务列表。");
    return abandoned;
  });
  ipcMain.handle("workflowTasks:resume", async (_event, id: string, mode: "from_error" | "from_start") => {
    if (!context.resumeProductTask) throw new Error("后台任务服务尚未就绪，请重启应用后重试。");
    const owner = context.getExtensionUserId();
    await context.desktopAccess.assertAllowed("重新执行后台任务");
    const assertAccess = () => {
      if (context.getExtensionUserId() !== owner) throw new Error("账号已切换，请刷新任务列表。");
      const { state } = ownedTask(id);
      if (state.vbkAccount && state.vbkAccount !== context.desktopAccess.currentAccountKey()) {
        throw new Error("请切换到产品绑定的 VBK 账号后再继续。");
      }
    };
    assertAccess();
    const resumed = await context.resumeProductTask(id, mode, assertAccess);
    assertAccess();
    return resumed;
  });
  ipcMain.handle("products:create", async (_event, input: CreateProductInput) => {
    const owner = context.getExtensionUserId();
    if (!owner) throw new Error("请先登录应用账号后再创建产品。");
    if (input.ideaOptimization && input.ideaOptimization.sourceFingerprint !== fingerprint({
      ...input, userIdea: input.ideaOptimization.originalIdea,
    })) throw new Error("AI 优化记录与原始需求不一致，请重新优化或使用原版。");
    const draft = db.buildProductSnapshot(input);
    db.enqueueInitialInput(owner, draft, input);
    void remoteProducts.flushInitialInputs?.();
    if (!context.agentCore || !context.enqueueProductTask) throw new Error("Agent 服务尚未就绪，请重启应用后重试。");
    const login = await context.productWorkflows.runVbkPageExclusive(() => context.browser.status(true));
    if (!login.loggedIn) {
      throw new Error(login.message || "无法创建产品：请先登录 VBK。");
    }
    const accountName = login.accountName?.trim() || login.loginAccount?.trim() || null;
    if (!accountName) throw new Error("无法创建产品：未能识别当前 VBK 账号，请重新登录后再试。");
    const vbkAccount = login.loginAccount?.trim() || accountName;
    context.desktopAccess.observe(vbkAccount);
    await context.desktopAccess.assertAllowed("创建产品");
    if (context.getExtensionUserId() !== owner || context.desktopAccess.currentAccountKey() !== vbkAccount) {
      throw new Error("账号已切换，请重新核对产品后创建。");
    }
    assertCreatePreconditions(db, vbkAccount);
    db.setSetting("vbkAccountName", accountName);
    const created = await createRemoteProduct(db, remoteProducts, input, vbkAccount, vbkAccount, draft);
    if (created.injected) {
      logInfo("[createProduct] auto-injected butler from current account", {
        localProductId: created.product.id,
        accountName,
      });
    } else if (created.injectReason) {
      logInfo("[createProduct] butler not auto-injected", {
        localProductId: created.product.id,
        reason: created.injectReason,
      });
    }
    const { product } = created;
    if (context.getExtensionUserId() !== owner || db.readLocalProductState(product.id)?.ownerUserId !== owner) {
      throw new Error("账号已切换，产品已创建，请切回原账号查看。");
    }
    if (input.ideaSource === "manual") {
      context.memoryService?.captureExplicitFromUserMessage(constraintUserIdea(product.product.basicInfo), {
        localProductId: product.id, sourceKind: "product:create",
      });
    }
    const workflowTask = await context.enqueueProductTask(product);
    if (context.getExtensionUserId() !== owner) throw new Error("账号已切换，产品已创建，请切回原账号查看。");
    const latest = db.getProduct(product.id);
    if (!latest) throw productNotFound(product.id);
    const result = { ...latest, workflowTask };
    broadcastProduct(result);
    return result;
  });
  ipcMain.handle("products:get", async (_event, id: string) => {
    const agent = db.getAgentSnapshot(id);
    const agentOwnsLocalWorkingSet = Boolean(agent?.run && !["completed", "abandoned"].includes(agent.run.status));
    const product = withAgentUsage(await getProductForRead(
      db,
      remoteProducts,
      id,
      agentOwnsLocalWorkingSet ? "planning" : context.productWorkflows.activeWorkflow(id),
    ), agent);
    return {
      ...product,
      workflowTask: db.latestWorkflowTaskForProduct(id),
    };
  });
  ipcMain.handle("products:delete", async (_event, id: string) => {
    const removed = await deleteRemoteProduct(db, remoteProducts, id);
    if (!removed) throw productNotFound(id);
    return { deleted: true };
  });
}
