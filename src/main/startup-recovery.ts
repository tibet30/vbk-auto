/**
 * 启动期状态修复：把上一次异常退出留下的中间态收敛掉。
 *
 * 从 main.ts 抽出来只为让 bootstrap 保持可读；行为与日志口径完全一致：
 * 每一步都只记录「恢复了多少」，失败由各 recover* 自行兜底，不影响启动。
 */

import { logWarn } from "../shared/log-timestamp.js";
import type { VbkDatabase } from "./infrastructure/database/database.js";

export function recoverInterruptedStartupState(db: VbkDatabase): void {
  db.recoverUnansweredMessages();

  const orphanProducts = db.recoverOrphanAutomationRuns();
  if (orphanProducts.length) {
    logWarn("[startup] recovered orphan automation runs", { count: orphanProducts.length });
  }

  const orphanPlanning = db.recoverOrphanPlanningStates();
  if (orphanPlanning.length) {
    logWarn("[startup] recovered orphan planning runs", { count: orphanPlanning.length });
  }

  const interruptedLogs = db.recoverOrphanOperationLog();
  if (interruptedLogs) {
    logWarn("[startup] recovered interrupted log entries", { count: interruptedLogs });
  }

  const completedWorkflowTasks = db.completeSavedProductWorkflowTasks();
  if (completedWorkflowTasks.length) {
    logWarn("[startup] reconciled completed product tasks", { count: completedWorkflowTasks.length });
  }

  const orphanWorkflowTasks = db.recoverOrphanWorkflowTasks();
  if (orphanWorkflowTasks.length) {
    logWarn("[startup] recovered interrupted product tasks", { count: orphanWorkflowTasks.length });
  }
}
