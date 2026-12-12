// 验证主进程 IPC 对前端合法入参和异常入参的运行时校验。
import assert from "node:assert/strict";
import test from "node:test";
import { validateIpcArguments } from "../../src/main/infrastructure/ipc-input.js";

test("产品写入与长流程通道拒绝空/超长/非法产品 ID", () => {
  for (const channel of ["ai:send", "planning:start", "planning:rerunMajorStage", "automation:start", "products:updateProductJson"]) {
    assert.throws(() => validateIpcArguments(channel, ["../bad id", "{}"]), /invalid arguments/);
    assert.throws(() => validateIpcArguments(channel, ["x".repeat(161), "{}"]), /invalid arguments/);
  }
});

test("AI 消息、自动化阶段和产品 JSON 有明确运行时上限", () => {
  assert.doesNotThrow(() => validateIpcArguments("workflowTasks:abandon", ["task-1"]));
  assert.throws(() => validateIpcArguments("workflowTasks:abandon", ["../bad task"]), /field=localProductId/);
  assert.doesNotThrow(() => validateIpcArguments("workflowTasks:resume", ["task-1", "from_error"]));
  assert.doesNotThrow(() => validateIpcArguments("workflowTasks:resume", ["task-1", "from_start"]));
  assert.throws(() => validateIpcArguments("workflowTasks:resume", ["../bad task", "from_error"]), /field=localProductId/);
  assert.throws(() => validateIpcArguments("workflowTasks:resume", ["task-1", "invalid"]), /field=mode/);
  assert.doesNotThrow(() => validateIpcArguments("ai:send", ["p-1", "继续补齐"]));
  assert.throws(() => validateIpcArguments("ai:send", ["p-1", "x".repeat(6001)]), /field=content/);
  assert.throws(() => validateIpcArguments("automation:retryPhase", ["p-1", "unknown"]), /field=phase/);
  assert.doesNotThrow(() => validateIpcArguments("planning:rerunMajorStage", ["p-1", "completion"]));
  assert.throws(() => validateIpcArguments("planning:rerunMajorStage", ["p-1", "unknown"]), /field=stage/);
  assert.throws(() => validateIpcArguments("products:updateProductJson", ["p-1", "x".repeat(2_000_001)]), /field=json/);
});

test("最终录入授权接受行程审核解锁标记，并拒绝畸形标记", () => {
  const approval = { approvalId: "approval-1", productVersion: "a".repeat(64), itineraryReviewUnlockAuthorized: true };
  assert.doesNotThrow(() => validateIpcArguments("agent:approve", ["product-1", approval]));
  assert.throws(() => validateIpcArguments("agent:approve", ["product-1", { ...approval, itineraryReviewUnlockAuthorized: "true" }]), /field=response/);
});

test("浏览器 bounds、导航 URL 与 providerId 拒绝错误类型", () => {
  assert.doesNotThrow(() => validateIpcArguments("browser:setBounds", [{ x: 0, y: 0, width: 1200, height: 800 }]));
  assert.throws(() => validateIpcArguments("browser:setBounds", [{ x: 0, y: 0, width: -1, height: 800 }]), /field=bounds/);
  assert.throws(() => validateIpcArguments("browser:navigate", ["not-a-url"]), /field=url/);
  assert.throws(() => validateIpcArguments("contacts:listProviderContactCards", [0]), /field=providerId/);
});

test("产品创建 payload 必须严格符合公开契约", () => {
  const ideaOptimization = {
    originalIdea: "带孩子去晋祠，慢一点。", optimizedIdea: "亲子慢游晋祠，下午保留休息时间。",
    preservedItems: ["晋祠"], changes: [], recommendations: [], warnings: [],
    sourceFingerprint: "a".repeat(64), provider: "minimax", model: "MiniMax-M3", optimizedAt: "2026-10-24T08:00:00.000Z",
  };
  assert.doesNotThrow(() => validateIpcArguments("products:create", [{ destination: "太原", days: 2, productForm: "privateTour" }]));
  assert.doesNotThrow(() => validateIpcArguments("products:create", [{ destination: "太原", days: 2, productForm: "privateTour", userIdea: ideaOptimization.optimizedIdea, ideaOptimization }]));
  assert.throws(() => validateIpcArguments("products:create", [{ destination: "太原", days: 2, productForm: "privateTour", userIdea: ideaOptimization.optimizedIdea, ideaOptimization: { ...ideaOptimization, finalIdea: ideaOptimization.optimizedIdea } }]), /field=input/);
  assert.doesNotThrow(() => validateIpcArguments("products:create", [{ destination: "太原", days: 2, productForm: "privateTour", userIdea: "字".repeat(1000) }]));
  assert.throws(() => validateIpcArguments("products:create", [{ destination: "太原", days: 2, productForm: "privateTour", userIdea: "字".repeat(1001) }]), /field=input/);
  assert.throws(() => validateIpcArguments("products:create", [{ destination: "太原", days: 1, productForm: "privateTour" }]), /field=input/);
  assert.throws(() => validateIpcArguments("products:create", [{ destination: "太原", days: 0, productForm: "privateTour" }]), /field=input/);
  assert.throws(() => validateIpcArguments("products:create", [{ destination: "太原", days: 2, productForm: "privateTour", injected: true }]), /field=input/);
});

test("手动和文档创建允许传入人工拼小团选择", () => {
  const input = { destination: "成都", days: 4, productForm: "groupTour", userIdea: "当地跟团游", autoConfirm: false };
  for (const operatorSplitGroup of [true, false]) {
    assert.doesNotThrow(() => validateIpcArguments("products:create", [{ ...input, operatorSplitGroup }]));
  }
  assert.doesNotThrow(() => validateIpcArguments("products:create", [{ ...input, productForm: "privateTour", operatorSplitGroup: undefined }]));
});

test("创建拒绝非布尔拼小团选择和前端额外销售参数", () => {
  const input = { destination: "成都", days: 4, productForm: "groupTour", operatorSplitGroup: true };
  for (const operatorSplitGroup of ["false", 0, null]) {
    assert.throws(() => validateIpcArguments("products:create", [{ ...input, operatorSplitGroup }]), /field=input/);
  }
  assert.throws(() => validateIpcArguments("products:create", [{ ...input, maxGroupSize: 99 }]), /field=input/);
});

test("创建前 AI 优化只接受完整且有界的产品想法", () => {
  const input = { destination: "太原", days: 2, productForm: "privateTour", userIdea: "亲子慢游晋祠" };
  assert.doesNotThrow(() => validateIpcArguments("ai:optimizeProductIdea", [input]));
  assert.throws(() => validateIpcArguments("ai:optimizeProductIdea", [{ ...input, userIdea: "" }]), /field=input/);
  assert.throws(() => validateIpcArguments("ai:optimizeProductIdea", [{ ...input, days: 1 }]), /field=input/);
  assert.throws(() => validateIpcArguments("ai:optimizeProductIdea", [{ ...input, extra: true }]), /field=input/);
});

test("应用账号切换只接受正整数用户 ID", () => {
  assert.doesNotThrow(() => validateIpcArguments("appAuth:switchAccount", [12]));
  for (const value of [0, -1, 1.5, "12", { id: 12 }]) {
    assert.throws(() => validateIpcArguments("appAuth:switchAccount", [value]), /field=userId/);
  }
});

test("记忆 IPC 校验产品 ID、正文和维护设置", () => {
  assert.doesNotThrow(() => validateIpcArguments("memory:saveExplicit", ["p-1", {
    topic: "copywriting",
    content: "以后文案风格克制一些",
  }]));
  assert.doesNotThrow(() => validateIpcArguments("memory:list", ["p-1", { limit: 8, order: "updated" }]));
  assert.doesNotThrow(() => validateIpcArguments("memory:update", ["p-1", "m-1", { status: "inactive" }]));
  assert.doesNotThrow(() => validateIpcArguments("memory:settings", ["p-1", { autoCapture: true }]));
  assert.throws(() => validateIpcArguments("memory:saveExplicit", ["../bad", { topic: "x", content: "y" }]), /field=localProductId/);
  assert.throws(() => validateIpcArguments("memory:saveExplicit", ["p-1", { topic: "", content: "y" }]), /field=input/);
  assert.throws(() => validateIpcArguments("memory:list", ["p-1", { limit: 1000 }]), /field=filter/);
  assert.throws(() => validateIpcArguments("memory:update", ["p-1", "", { status: "inactive" }]), /field=id/);
});


test("AI 封面生成接受产品 ID 并在供应商调用前拒绝无效参数", () => {
  assert.doesNotThrow(() => validateIpcArguments("cover:generate", ["fc9e5303-1ec5-40da-800a-7cc516df093e"]));
  for (const value of [undefined, "", {}, "../secret"]) {
    assert.throws(() => validateIpcArguments("cover:generate", [value]), /field=localProductId/);
  }
});
