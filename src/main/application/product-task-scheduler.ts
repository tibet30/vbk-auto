// 依据持久化的规划任务启动、恢复或停止产品 Agent。
import type { AgentSnapshot, ProductDetail, ProductWorkflowTask, WorkflowTaskRetryMode } from '../../shared/contracts.js';
import type { ProductExecutionStore } from './product-execution-service.js';
import { PRODUCT_PREPARATION_INSTRUCTION } from '../agent/preparation-run.js';
import { redactLogString } from '../../shared/log-redaction.js';
import { logError } from '../../shared/log-timestamp.js';

export interface ProductTaskSchedulerDependencies {
  db: ProductExecutionStore & {
    getWorkflowTask(id: string): ProductWorkflowTask | undefined;
    listWorkflowTasks(): ProductWorkflowTask[];
    abandonWorkflowTask(id: string): ProductWorkflowTask;
  };
  agent: {
    get(id: string): Promise<AgentSnapshot>;
    send(id: string, content: string): Promise<AgentSnapshot>;
    resume(id: string): Promise<AgentSnapshot>;
    abandon(id: string): Promise<AgentSnapshot>;
  };
  emitTask(task: ProductWorkflowTask): void;
  emitProduct(product: ProductDetail): void;
}

/** Task management facade. All execution belongs to the durable Agent loop. */
export class ProductTaskScheduler {
  private readonly retrying = new Set<string>();
  constructor(private readonly deps: ProductTaskSchedulerDependencies) {}
  async enqueue(product: ProductDetail): Promise<ProductWorkflowTask> {
    const task = this.deps.db.latestWorkflowTaskForProduct(product.id);
    if (!task || task.id !== product.workflowTask?.id || task.status !== 'queued') {
      throw new Error('产品的初始规划任务不存在或状态已变化，请刷新产品列表。');
    }
    this.deps.emitTask(task);
    try {
      await this.deps.agent.send(product.id, PRODUCT_PREPARATION_INSTRUCTION);
    } catch (error) {
      this.fail(task.id, error);
    }
    return this.requireTask(task.id);
  }
  async resume(taskId: string, mode: WorkflowTaskRetryMode, assertAccess?: () => void): Promise<ProductWorkflowTask> {
    if (this.retrying.has(taskId)) throw new Error('任务正在重试，请稍候。');
    const { task } = this.requireRetryable(taskId, mode);
    this.retrying.add(taskId);
    try {
      const snapshot = await this.deps.agent.get(task.localProductId);
      assertAccess?.();
      const { product } = this.requireRetryable(taskId, mode);
      const active = snapshot.run && !['completed', 'abandoned'].includes(snapshot.run.status);
      if (mode === 'from_start' && active) throw new Error('当前产品由 Agent 管理，请在对话中明确要求从头重新规划。');
      this.deps.db.updateWorkflowTask(taskId, { retryMode: mode });
      if (active) await this.deps.agent.resume(task.localProductId);
      else if (!snapshot.run && product.status === 'planning' && !product.productId) {
        await this.deps.agent.send(task.localProductId, PRODUCT_PREPARATION_INSTRUCTION);
      } else await this.deps.agent.send(task.localProductId, mode === 'from_start'
        ? '请基于当前产品从头重新规划。先读取产品和必要资源；有写入前请求明确审批。' : '继续');
      return this.requireTask(taskId);
    } finally {
      this.retrying.delete(taskId);
    }
  }
  private requireRetryable(taskId: string, mode: WorkflowTaskRetryMode) {
    const task = this.requireTask(taskId);
    if (!['needs_attention', 'failed'].includes(task.status)) throw new Error('只有需要处理或执行失败的任务可以重新执行。');
    if (this.deps.db.latestWorkflowTaskForProduct(task.localProductId)?.id !== taskId) {
      throw new Error('当前产品已有其他任务，请刷新后查看最新任务。');
    }
    const product = this.deps.db.getProduct(task.localProductId);
    if (!product) throw new Error('产品不存在，请刷新产品列表。');
    if (mode === 'from_start' && product.productId) throw new Error('产品已进入 VBK 录入，不能从头重新规划。');
    return { task, product };
  }
  async abandon(taskId: string): Promise<ProductWorkflowTask> {
    const current = this.requireTask(taskId);
    if (current.status === 'abandoned') return current;
    const task = this.deps.db.abandonWorkflowTask(taskId);
    this.deps.emitTask(task);
    if (this.deps.db.latestWorkflowTaskForProduct(current.localProductId)?.id === taskId) {
      await this.deps.agent.abandon(current.localProductId);
    }
    return task;
  }
  resumeQueued(): void {
    for (const task of this.deps.db.listWorkflowTasks()) {
      if (task.status !== 'queued') continue;
      void this.deps.agent.get(task.localProductId).then(async snapshot => {
        const latest = this.deps.db.latestWorkflowTaskForProduct(task.localProductId);
        if (latest?.id !== task.id || latest.status !== 'queued') return;
        if (snapshot.run && ['queued', 'running'].includes(snapshot.run.status)) await this.deps.agent.resume(task.localProductId);
        else this.fail(task.id, new Error('请在方案协作中继续当前任务。'));
      }).catch(error => this.fail(task.id, error));
    }
  }
  private requireTask(id: string): ProductWorkflowTask {
    const task = this.deps.db.getWorkflowTask(id);
    if (!task) throw new Error(`后台任务不存在：${id}`);
    return task;
  }
  private fail(id: string, error: unknown): void {
    const current = this.deps.db.getWorkflowTask(id);
    if (!current || !['queued', 'running'].includes(current.status)) return;
    const message = redactLogString(error instanceof Error ? error.message : String(error));
    this.deps.emitTask(this.deps.db.updateWorkflowTask(id, {
      status: 'needs_attention', error: message, message: '任务已暂停，请打开产品继续处理',
    }));
    logError('[product-task] Agent dispatch failed', { taskId: id, message });
  }
}
