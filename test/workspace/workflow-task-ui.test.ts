// 核对任务中心、工作区与创建入口的状态展示及调度边界。
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

test("主菜单固定为智能体、产品、自动化运行", () => {
  const rail = read("src/renderer/app/views/shell/Rail.tsx");
  const workspace = rail.indexOf('aria-label="智能体"');
  const products = rail.indexOf('aria-label="产品"');
  const tasks = rail.indexOf('aria-label="自动化运行"');
  const logs = rail.indexOf('aria-label="运行日志"');
  assert.ok(workspace < products && products < tasks && tasks < logs);
});

test("任务中心和产品列表共用后台任务状态，详情由 Agent 展示执行状态", () => {
  const appView = read("src/renderer/app/views/AppView.tsx");
  const productList = read("src/renderer/app/helpers/components.tsx");
  const productListSub = read("src/renderer/app/helpers/components/product-list.tsx");
  const productListFull = productList + '\n' + productListSub;
  const workspace = read("src/renderer/app/views/workspace/index.tsx");
  const review = read("src/renderer/app/views/workspace/review.tsx");
  const details = read("src/renderer/app/views/stage-nav/StageTaskDetails.tsx");
  const agentConversation = read("src/renderer/app/views/workspace/agent-conversation.tsx");
  assert.match(appView, /view === "tasks"[\s\S]*<AppTasksPage/);
  assert.match(productListFull, /item\.workflowTask[\s\S]*productTaskTrack/);
  assert.doesNotMatch(workspace, /<WorkflowTaskStrip/);
  assert.match(details, /<WorkflowTaskStrip task=\{task\}/);
  assert.match(review, /<AgentConversation/);
  assert.match(agentConversation, /useAgentSession\(product\.id, client\)/);
});

test("产品详情优先展示实时任务更新，不被列表缓存覆盖", () => {
  const derived = read("src/renderer/app/state/derived.ts");
  assert.match(derived, /return product\.workflowTask\s*\?\? workflowTasks\.find/);
});

test("从任务进入详情时定位对应阶段并聚焦状态", () => {
  const action = read("src/renderer/app/actions/product.ts");
  const topbar = read("src/renderer/app/views/shell/Topbar.tsx");
  const details = read("src/renderer/app/views/stage-nav/StageTaskDetails.tsx");
  const stageNav = read("src/renderer/app/views/stage-nav/StageNav.tsx");
  assert.match(action, /task\.stage === "automation" \|\| task\.stage === "completed" \? "vbk" : "review"/);
  assert.match(action, /getElementById\("workflow-task-status"\)\?\.focus\(\)/);
  assert.match(topbar, /<StageTaskDetails[^>]*model=\{model\}>[\s\S]*<WorkflowTaskSummary task=\{currentTask\} compact/);
  assert.match(details, /summary id="workflow-task-status"/);
  assert.doesNotMatch(stageNav, /workflow-task-status|WorkflowTaskSummary/);
});

test("方案对话展示自动录入 recovery 中的完整报错详情", () => {
  const conversation = read("src/renderer/app/views/workspace/agent-conversation.tsx");
  const styles = read("src/renderer/app/views/workspace/agent-conversation.module.less");
  assert.match(conversation, /latestAutomationFailure\(product\)/);
  assert.match(conversation, /automation\?\.recovery\?\.phases/);
  assert.match(conversation, /product\.status === "draft_saved" \|\| product\.automation\?\.status === "succeeded"[\s\S]*return null/);
  assert.match(conversation, /\{automationFailure \? <FailureNotice/);
  assert.match(conversation, /录入受阻/);
  assert.match(conversation, /\{failure\.message\}/);
  assert.match(styles, /\.failureNotice p[\s\S]*white-space: pre-wrap/);
});

test("自动录入报错固定显示在聊天区末尾，并为非法关键词提供 AI 重写按钮", () => {
  const conversation = read("src/renderer/app/views/workspace/agent-conversation.tsx");
  const styles = read("src/renderer/app/views/workspace/agent-conversation.module.less");
  assert.match(conversation, /\{error &&[\s\S]*\{automationFailure \? <FailureNotice/);
  assert.match(conversation, /重写受影响的图文/);
  assert.match(conversation, /buildIllegalKeywordRepairPrompt/);
  assert.match(conversation, /非法关键词\[：:\]/);
  assert.match(conversation, /findAffectedPresentationPaths\(product\.product, keywords\)/);
  assert.match(conversation, /repairingKeywords/);
  assert.match(conversation, /illegalKeywordRepairRequested/);
  assert.match(conversation, /illegalKeywordRepairSubmitted/);
  assert.match(conversation, /presentation\.cover\.description/);
  assert.match(conversation, /正在处理…/);
  assert.match(conversation, /已提交重写/);
  assert.match(conversation, /agent\.repairIllegalKeywords\(product\.id/);
  assert.match(styles, /\.failureNotice \{[\s\S]*align-self: flex-start/);
  assert.match(styles, /\.repairAction/);
});

test("任务筛选和三处进度均暴露可访问状态", () => {
  const taskPage = read("src/renderer/app/views/tasks/index.tsx");
  const productList = read("src/renderer/app/helpers/components.tsx");
  const productListSub = read("src/renderer/app/helpers/components/product-list.tsx");
  const productListFull = productList + '\n' + productListSub;
  const taskStrip = read("src/renderer/app/views/workflow-task/TaskStrip.tsx");
  assert.match(taskPage, /aria-pressed=\{filter === item\.key\}/);
  for (const source of [taskPage, productListFull, taskStrip]) {
    assert.match(source, /role="progressbar"[\s\S]*aria-valuenow=/);
  }
});

test("一键创建进入 Agent 工作区，并先建任务记录再启动 Agent", () => {
  const action = read("src/renderer/app/actions/product.ts");
  const ipc = read("src/main/ipc/remote-product-ipc.ts");
  assert.match(action, /setStage\("review"\)/);
  assert.match(action, /setView\("workspace"\)/);
  assert.match(ipc, /await context\.enqueueProductTask\(product\)/);
  const storage = read("src/main/infrastructure/local-product-service.ts");
  assert.match(storage, /runProductTransaction\([\s\S]*?createWorkflowTask\(draft\.id, draft\.name\)/);
  const scheduler = read("src/main/application/product-task-scheduler.ts");
  const readTask = scheduler.indexOf("db.latestWorkflowTaskForProduct(product.id)");
  const startAgent = scheduler.indexOf("agent.send(product.id, PRODUCT_PREPARATION_INSTRUCTION)");
  assert.ok(readTask >= 0 && startAgent > readTask, "必须先回读建档事务中的任务，再启动 Agent");
  assert.doesNotMatch(scheduler, /db\.createWorkflowTask\(/);
  assert.doesNotMatch(ipc, /await runAutoConfirmedCreation/);
});

test("任务中心续跑委托 Agent 调度外观，不再使用一键创建循环", () => {
  const ipc = read("src/main/ipc/remote-product-ipc.ts");
  const scheduler = read("src/main/application/product-task-scheduler.ts");
  const handler = ipc.slice(ipc.indexOf('ipcMain.handle("workflowTasks:resume"'), ipc.indexOf('ipcMain.handle("products:create"'));
  assert.match(handler, /context\.resumeProductTask\(id, mode, assertAccess\)/);
  assert.match(scheduler, /deps\.agent\.resume\(task\.localProductId\)/);
  assert.match(scheduler, /deps\.agent\.send\(/);
  assert.doesNotMatch(scheduler, /runAutoConfirmedCreation/);
  assert.match(scheduler, /if \(!product\) throw[\s\S]*mode === 'from_start' && product\.productId/);
  assert.match(scheduler, /产品已进入 VBK 录入，不能从头重新规划/);
});

test("Agent 未终止时 products:get 保留本地规划工作集", () => {
  const ipc = read("src/main/ipc/remote-product-ipc.ts");
  assert.match(ipc, /db\.getAgentSnapshot\(id\)/);
  assert.match(ipc, /!\["completed", "abandoned"\]\.includes\(agent\.run\.status\)/);
  assert.match(ipc, /agentOwnsLocalWorkingSet \? "planning" : context\.productWorkflows\.activeWorkflow\(id\)/);
  assert.match(ipc, /withAgentUsage\(await getProductForRead\([\s\S]*\), agent\)/);
});

test("任务中心提供带二次确认的永久废弃入口且明确保留产品", () => {
  const taskPage = read("src/renderer/app/views/tasks/index.tsx");
  const api = read("src/shared/contracts-api.ts");
  assert.match(taskPage, /永久废弃任务/);
  assert.match(taskPage, /确认永久废弃/);
  assert.match(taskPage, /关联产品、携程草稿和历史执行记录不会删除/);
  assert.match(taskPage, /filter === "abandoned"/);
  assert.match(api, /abandon\(id: string\): Promise<ProductWorkflowTask>/);
});

test("已跳过子产品不再作为录入失败提示，VBK 面板写明跳过数量", () => {
  const conversation = read("src/renderer/app/views/workspace/agent-conversation.tsx");
  const vbkReview = read("src/renderer/app/views/workspace/vbk/review.tsx");
  assert.match(conversation, /const incomplete = blockingTrafficVariants\(config, product\.automation\?\.trafficLine\)/);
  assert.doesNotMatch(conversation, /incompleteTrafficVariants/);
  assert.match(vbkReview, /trafficChildOutcomes\(trafficConfig, product\.automation\?\.trafficLine\)\.skipped\.length/);
  assert.match(vbkReview, /已跳过 \$\{skippedChildren\} 个子产品/);
});
