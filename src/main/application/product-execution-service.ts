// 根据当前 Agent 和持久化的录入回执协调产品任务状态。
import type { AgentSnapshot, ProductDetail, ProductWorkflowTask } from '../../shared/contracts.js';
import type { ProductExecutionView } from '../../shared/contracts-product-architecture.js';
import { approvalForRun } from '../agent/integration-gates.js';
import { agentWorkflowPatch } from '../agent/integration-workflow.js';
import { completedEntryPhaseCheck, matchesHistoricalItinerary } from './product-entry-phase-fingerprint.js';
import { productSchema } from '../automation/schema/schema.js';
import { draftPhasesFor } from '../automation/automation.main/automation.main.phases.js';
import { failedAutomationResumePhase, approvedRecoveryStartPhase } from '../automation/automation.main/automation.main.resume-phase.js';
import { blockingTrafficVariants, isUnavailableTrafficResourceFailure, trafficChildSkipHandled } from '../../shared/traffic-resource-status.js';
import { trafficSummaryMessage } from './traffic-summary-message.js';
import type { TrafficLineConfig } from '../../shared/contracts-traffic-line.js';

export { trafficSummaryMessage };

export interface ProductExecutionStore {
  listWorkflowTasks?(): ProductWorkflowTask[];
  getProduct(id: string): ProductDetail | undefined;
  getAgentSnapshot(id: string): AgentSnapshot | undefined;
  latestWorkflowTaskForProduct(id: string): ProductWorkflowTask | undefined;
  createWorkflowTask(id: string, name: string): ProductWorkflowTask;
  updateWorkflowTask(id: string, patch: Partial<ProductWorkflowTask>): ProductWorkflowTask;
}

export function productExecutionView(product: ProductDetail, snapshot?: AgentSnapshot, task?: ProductWorkflowTask): ProductExecutionView {
  const verified = !motherTaskIssue(product, task, snapshot);
  const children = product.automation?.trafficLine?.children ?? [];
  const phase = product.automation?.currentPhase;
  const pendingTraffic = hasPendingTraffic(product, snapshot);
  const run = snapshot?.run;
  const nextAction: ProductExecutionView['nextAction'] = task?.status === 'abandoned' || run?.status === 'abandoned' ? 'none'
    : snapshot?.uncertainWrite ? 'verify_write'
    : run?.status === 'waiting_input' ? 'provide_input'
    : run?.status === 'waiting_approval' ? 'approve'
    : run?.status === 'queued' || run?.status === 'running' ? 'wait'
    : run?.status === 'paused' || run?.status === 'failed' || !verified || pendingTraffic ? 'resume' : 'none';
  return {
    stage: phase ?? task?.stage ?? 'planning',
    pauseReason: snapshot?.uncertainWrite?.message ?? run?.error ?? task?.error,
    nextAction,
    resumePhase: nextAction === 'resume' ? approvedRecoveryStartPhase(product, failedAutomationResumePhase(product.automation)) : undefined,
    mother: verified ? 'verified' : 'pending',
    children: children.map(child => ({ id: String(child.childProductId ?? child.variant),
      verified: child.verified === true && (child.completedStages ?? []).includes('finalReadback'), reason: child.failureReason })),
    task,
  };
}

const phaseNames: Record<string, string> = {
  basic: '基础信息', presentation: '产品展示', itinerary: '每日行程', package: '套餐',
  pricingInventory: '价格与库存', hotelResource: '住宿资源', vehicleResource: '用车资源',
  terms: '条款', preflight: '整体核验',
};

function motherTaskIssue(product: ProductDetail, task?: ProductWorkflowTask, snapshot?: AgentSnapshot): string | undefined {
  if (!product.productId) return '缺少携程产品编号，请核对草稿';
  if (!product.automation) return '缺少录入记录，请核对携程草稿';
  const parsed = productSchema.safeParse(product.product);
  if (!parsed.success) return '产品资料未通过格式检查，请在产品详情中核对';
  const current = completedEntryPhaseCheck(product);
  const issues: string[] = [];
  for (const phase of draftPhasesFor(parsed.data)) {
    if (phase === 'trafficLine' || current(phase) !== false) continue;
    const row = product.automation.phases.find(item => item.phase === phase);
    const name = phaseNames[phase] ?? phase;
    if (row?.status !== 'completed') {
      issues.push(name + '缺少完成记录');
      continue;
    }
    if (phase === 'itinerary' && row.inputFingerprint && task?.stage === 'completed'
      && (task.status === 'succeeded' || task.status === 'needs_attention')
      && product.status === 'draft_saved' && product.automation.status === 'succeeded'
      && (!snapshot?.run || snapshot.run.status === 'completed') && !snapshot?.uncertainWrite
      && current('preflight') === true
      && (matchesHistoricalItinerary(product.product, row.inputFingerprint)
        || matchesHistoricalItinerary(parsed.data, row.inputFingerprint))) continue;
    issues.push(name + '与录入时的资料不一致');
  }
  if (issues.length) return issues.join('、') + '，请核对携程草稿';
}

function hasPendingTraffic(product: ProductDetail, snapshot?: AgentSnapshot): boolean {
  const approval = approvalForRun(snapshot);
  if (approval && approval.generateTrafficChildren !== true) return false;
  const config = (product.product.operations as { trafficLine?: TrafficLineConfig } | undefined)?.trafficLine;
  const children = product.automation?.trafficLine?.children ?? [];
  return blockingTrafficVariants(config, product.automation?.trafficLine).length > 0
    || children.some(child => !(child.verified && (child.completedStages ?? []).includes('finalReadback')) && !trafficChildSkipHandled(child)
      && !isUnavailableTrafficResourceFailure(child.failureReason ?? '', child.variant));
}

/** The only application policy translating durable execution facts into task state. */
export class ProductExecutionService {
  constructor(private readonly store: ProductExecutionStore) {}
  read(id: string): ProductExecutionView {
    const product = this.store.getProduct(id);
    if (!product) throw new Error('产品不存在');
    return productExecutionView(product, this.store.getAgentSnapshot(id), this.store.latestWorkflowTaskForProduct(id));
  }
  recoverInterrupted(): ProductWorkflowTask[] {
    return (this.store.listWorkflowTasks?.() ?? []).filter(task => task.status === 'running'
      || (task.status === 'needs_attention' && task.error === '任务因应用退出而中断'))
      .map(task => this.store.updateWorkflowTask(task.id, { status: 'queued',
        message: '任务因应用退出而中断，将在启动后继续', error: undefined, completedAt: undefined }));
  }
  reconcile(id: string): ProductWorkflowTask | undefined {
    const product = this.store.getProduct(id);
    if (!product) return undefined;
    const snapshot = this.store.getAgentSnapshot(id);
    let task = this.store.latestWorkflowTaskForProduct(id);
    if (snapshot?.run && (!task || (['succeeded', 'failed', 'abandoned', 'cancelled'].includes(task.status)
      && snapshot.run.createdAt > task.updatedAt))) task = this.store.createWorkflowTask(id, product.name);
    if (!task || task.status === 'abandoned') return task;
    if (snapshot?.run?.status === 'abandoned') {
      return this.store.updateWorkflowTask(task.id, agentWorkflowPatch(snapshot, product));
    }
    const issue = motherTaskIssue(product, task, snapshot);
    let patch = snapshot?.run ? agentWorkflowPatch(snapshot, product) : {};
    const pending = hasPendingTraffic(product, snapshot);
    const activePlanning = snapshot?.run?.status === 'running' && !approvalForRun(snapshot)
      && (snapshot.run.intentVersion || task.stage !== 'automation' && !pending);
    if (snapshot?.uncertainWrite) {
      patch = { ...patch, stage: 'automation', status: 'needs_attention', progress: Math.min(task.progress, 99),
        message: '平台写入结果不明，请先核查回读', error: snapshot.uncertainWrite.message, completedAt: undefined };
    } else if (activePlanning || (snapshot?.run && ['queued', 'waiting_approval', 'waiting_input'].includes(snapshot.run.status))
      || (product.status === 'planning' && snapshot?.run?.status === 'paused')) {
      patch = { ...patch, completedAt: undefined };
    } else if (!issue && !pending) {
      patch = { ...patch, status: 'succeeded', stage: 'completed', progress: 100,
        message: trafficSummaryMessage(product, snapshot), error: undefined,
        completedAt: task.completedAt ?? snapshot?.run?.updatedAt ?? product.updatedAt };
    } else if (!issue) {
      patch = { ...patch, status: snapshot?.run?.status === 'running' ? 'running' : 'needs_attention',
        stage: 'automation', progress: Math.min(patch.progress ?? task.progress, 99),
        message: '母产品草稿已保存；交通套餐尚未通过最终回读，处理后继续', completedAt: undefined };
    } else if (patch.status === 'succeeded' || task.status === 'succeeded'
      || (task.stage === 'completed' && task.status === 'needs_attention' && !snapshot?.run)) {
      patch = { ...patch, stage: 'automation', status: 'needs_attention', progress: Math.min(task.progress, 99),
        message: issue, completedAt: undefined };
    }
    if (!Object.keys(patch).length || Object.entries(patch).every(([key, value]) => task![key as keyof ProductWorkflowTask] === value)) return task;
    return this.store.updateWorkflowTask(task.id, patch);
  }
}
