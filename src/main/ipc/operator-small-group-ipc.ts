// 保存运营修改的拼小团选择并启动新的规划与确认循环。
import type { MainIpcContext } from "./context.js";
import { secureIpcMain as ipcMain } from "../infrastructure/ipc-sender.js";
import { productNotFound } from "../infrastructure/db-errors.js";
import { applyOperatorSmallGroupEdit } from "../operations/operator-small-group-edit.js";
import { operatorSmallGroupChoice, requiresOperatorSmallGroup } from "../../shared/operator-small-group.js";
import { record } from "../../shared/product-storage-projection.js";

export function registerOperatorSmallGroupIpc(context: MainIpcContext): void {
  ipcMain.handle("products:updateOperatorSmallGroup", async (_event, id: string, value: boolean, version: number) => {
    await context.desktopAccess.assertAllowed("修改拼小团选择");
    context.productWorkflows.assertIdle(id, "manual");
    const owner = context.getExtensionUserId();
    const product = context.db.getProduct(id);
    if (!owner || context.db.readLocalProductState(id)?.ownerUserId !== owner || !product) throw productNotFound(id);
    const sales = record(product.product.sales);
    if (!requiresOperatorSmallGroup(sales.productForm)) throw new Error("当前产品不适用人工拼小团选择。");
    if (product.productId || product.automation || product.status === "automating") throw new Error("录入已开始，无法修改拼小团选择。");
    if (typeof value !== "boolean" || version !== (product.productJsonVersion ?? 0)) throw new Error("请选择是否拼小团，或刷新当前方案后重试。");
    if (value === operatorSmallGroupChoice(sales)) return product;
    const agent = context.agentCore;
    if (!agent) throw new Error("Agent 服务尚未就绪，请稍后重试。");
    const saved = context.productMutations.replace(id, applyOperatorSmallGroupEdit(product.product, value), {
      status: "planning", source: "user", expectedVersion: version, operatorSmallGroupEdit: true,
    });
    const snapshot = await agent.send(id, `运营已修改「是否拼小团」为「${value ? "是" : "否"}」。请按当前已保存的销售配置继续本地规划，重新完成程序检查并请求新的运营确认。确认前禁止任何 VBK 写入。`);
    context.emitAgentSnapshot?.(snapshot);
    return saved;
  });
}
