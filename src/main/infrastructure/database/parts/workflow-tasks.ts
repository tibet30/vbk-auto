// 依据产品执行事实更新任务，并在启动时恢复中断的工作流。
import { synchronizeProductExecution, recoverProductExecution } from "./product-execution-sync.js";
import type Database from "better-sqlite3";
import type { ProductSummary, ProductWorkflowTask } from "../../../../shared/contracts.js";
import { latestWorkflowTaskForProduct } from "./workflow-task-store.js";
export {
  createWorkflowTask, getWorkflowTask, latestWorkflowTaskForProduct, listWorkflowTasks, updateWorkflowTask, abandonWorkflowTask,
} from "./workflow-task-store.js";

/** 兼容恢复入口：由执行服务依据持久化阶段证据纠正任务投影。 */
export function completeWorkflowTaskForProduct(
  db: Database.Database,
  product: Pick<ProductSummary, "id" | "status" | "productId">,
): ProductWorkflowTask | undefined {
  const before = latestWorkflowTaskForProduct(db, product.id);
  const after = synchronizeProductExecution(db, product.id);
  return after && JSON.stringify(before) !== JSON.stringify(after) ? after : undefined;
}

/** 启动恢复时投影已保存草稿的耐久执行事实；列表查询不调用此入口。 */
export function completeSavedProductWorkflowTasks(db: Database.Database): ProductWorkflowTask[] {
  const products = db.prepare(`
    SELECT id,status,product_id AS productId FROM products
    WHERE status='draft_saved' AND product_id IS NOT NULL AND TRIM(product_id)<>''
  `).all() as Array<Pick<ProductSummary, "id" | "status" | "productId">>;
  return products.flatMap((product) => {
    const completed = completeWorkflowTaskForProduct(db, product);
    return completed ? [completed] : [];
  });
}

/** Deprecated compatibility facade: a different product cannot prove this task completed. */
export function reconcileSupersededWorkflowTasks(_db: Database.Database): ProductWorkflowTask[] {
  return [];
}

/**
 * 应用退出会丢失内存中的执行器与锁，因此上次留下的 running 不能
 * 继续伪装成正在运行。将它们重新放回持久化队列，待浏览器与登录态恢复后
 * 由 ProductTaskScheduler 通过幂等的规划/自动化入口续跑。
 */
export function recoverOrphanWorkflowTasks(db: Database.Database): ProductWorkflowTask[] {
  return recoverProductExecution(db);
}
