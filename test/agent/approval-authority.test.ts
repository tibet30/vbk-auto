// 核对产品审批在换意图、撤销、重新申请和恢复时的一致性。
import test from "node:test";
import assert from "node:assert/strict";
import type { AgentApproval, AgentSnapshot, ProductDetail } from "../../src/shared/contracts.js";
import { AgentCore, preservesApprovedIntent, isPendingApprovalStatusFollowup } from "../../src/main/agent/core.js";
import { approvalForRun, agentProductVersion, recoverEquivalentApproval } from "../../src/main/agent/integration-gates.js";
import { advanceAutomationApproval } from "../../src/main/application/product-approval-transition.js";
import { trafficRouteReviewAuthorized } from "../../src/shared/traffic-route-review-approval.js";
import { itineraryReviewUnlockAuthorized } from "../../src/shared/itinerary-review-approval.js";
import { evaluatePermission } from "../../src/main/agent-runtime/permission-policy.js";

const product = { id: "local", product: { basicInfo: { meetingCity: "成都" } } } as ProductDetail;
const version = agentProductVersion(product);
const approval: AgentApproval = {
  id: "first", status: "approved", scope: ["vbk.write_phase:trafficLine", "vbk.review_unlock:itinerary"],
  productVersion: version, accountKey: "account", intentVersion: "intent", summary: "确认", createdAt: "now",
  generateTrafficChildren: true, itineraryReviewUnlockAuthorized: true, trafficRouteReviewAuthorized: true,
};
function checkpoint(): AgentSnapshot {
  return { localProductId: "local",
    run: { id: "run", status: "running", intentVersion: "intent", createdAt: "now", updatedAt: "now" },
    events: [{ id: "decision", type: "approval", runId: "run", data: { approval: { ...approval } },
      createdAt: "now", content: "已授权" }] };
}

for (const reason of ["invalidated", "pending", "changedIntent"] as const) {
  test("审批失效后所有读取方都停止使用之前的确认 " + reason, () => {
    const snapshot = checkpoint();
    assert.equal(approvalForRun(snapshot)?.id, approval.id);
    assert.equal(itineraryReviewUnlockAuthorized(snapshot), true);
    assert.equal(trafficRouteReviewAuthorized(snapshot), true);
    const next = { ...approval, id: "next", status: reason === "changedIntent" ? "approved" : reason,
      intentVersion: reason === "changedIntent" ? "different" : "intent" };
    snapshot.events.push({ ...snapshot.events[0]!, id: "later", type: reason === "pending" ? "approval_request" : "approval",
      data: { approval: next } });
    assert.equal(approvalForRun(snapshot), undefined);
    assert.equal(recoverEquivalentApproval(product, snapshot), undefined);
    assert.equal(itineraryReviewUnlockAuthorized(snapshot), false);
    assert.equal(trafficRouteReviewAuthorized(snapshot), false);
    assert.equal(advanceAutomationApproval(snapshot, product.product, { ...product.product, presentation: { text: "变化" } }), false);
  });
}

test("已撤销的审批不能通过按钮恢复后再次交接", async () => {
  let snapshot = checkpoint();
  snapshot.run!.status = "paused";
  snapshot.events.push({ ...snapshot.events[0]!, id: "revoked", data: { approval: { ...approval, status: "invalidated" } } });
  let writes = 0;
  const core = new AgentCore({
    tools: [], model: { complete: async () => ({ content: "等待新确认" }) },
    accountFor: async () => ({ accountKey: approval.accountKey, productVersion: version }),
    recoverApproval: async (_, value) => recoverEquivalentApproval(product, value),
    handoffApprovedWorkflow: () => { writes++; return true; },
  }, { getAgentSnapshot: () => snapshot, saveAgentSnapshot: value => { snapshot = value; } });
  await core.resume("local");
  await core.idle("local");
  assert.equal(writes, 0);
});

test("混合业务修改指令不得当成续跑或待处理状态追问", () => {
  for (const message of [
    "保持原方案，不要修改行程，只调整成人价格到1999元后继续录入。",
    "不要修改酒店，保持当前方案，景点换成武侯祠后继续",
    "不要调整行程，按原方案继续，增加一晚住宿",
    "保持当前方案，不要改动行程，继续之前请取消用车",
  ]) assert.equal(preservesApprovedIntent(message), false, message);
  assert.equal(isPendingApprovalStatusFollowup("当前状态如何，成人价改成1999"), false);
  assert.equal(isPendingApprovalStatusFollowup("待处理事项，取消大交通"), false);
  assert.equal(preservesApprovedIntent("不要修改行程，保持当前产品方案，只从 hotelResource 阶段重试"), true);
});

test("执行许可必须匹配后台账号，远程目标不能按文件子路径扩展", () => {
  const target = { action: "write", targetKey: "vbk:product:123", accountKey: "A", risk: "high" as const };
  for (const scope of ["once", "thread"] as const) {
    const grant = { ...target, id: "g", threadId: "t", runId: "r", toolCallId: "call", scope, grantedAt: "now" };
    const check = (change: Partial<typeof target>) => evaluatePermission({ kind: "write", target: { ...target, ...change },
      toolCallId: "call", grants: [grant] }).requiresApproval;
    assert.equal(check({}), false);
    assert.equal(check({ accountKey: "B" }), true);
    assert.equal(check({ targetKey: target.targetKey + "/other" }), true);
  }
});

test("撤销或写入待核查期间收到迟到的确认响应，不产生批准事件及交接", async () => {
  for (const status of ["invalidated", "pending"] as const) {
    let snapshot = checkpoint();
    snapshot.run!.status = "waiting_approval";
    snapshot.pendingApproval = { ...approval, status };
    if (status === "pending") snapshot.uncertainWrite = { toolCallId: "prior", message: "待核查", createdAt: "now" };
    snapshot.events = [];
    let handoffs = 0;
    const core = new AgentCore({
      tools: [], model: { complete: async () => ({ content: "等待" }) },
      accountFor: async () => ({ accountKey: approval.accountKey, productVersion: version }),
      handoffApprovedWorkflow: () => { handoffs++; return true; },
    }, { getAgentSnapshot: () => snapshot, saveAgentSnapshot: value => { snapshot = value; } });
    await core.approve("local", { approvalId: approval.id, productVersion: version });
    assert.equal(handoffs, 0);
    assert.equal(approvalForRun(snapshot), undefined);
  }
});

test("内容变化后即使准备检查仍通过，读取、追问与继续都不能保留旧卡", async () => {
  for (const operation of ["get", "resume", "send"] as const) {
    let snapshot = checkpoint();
    snapshot.run!.status = "waiting_approval";
    snapshot.pendingApproval = { ...approval, status: "pending" };
    snapshot.events = [];
    const core = new AgentCore({
      tools: [], model: { complete: async () => ({ content: "等待新确认" }) },
      approvalPrecondition: async () => undefined,
      productFingerprint: async () => "changed",
      accountFor: async () => ({ accountKey: approval.accountKey, productVersion: "changed" }),
    }, { getAgentSnapshot: () => snapshot, saveAgentSnapshot: value => { snapshot = value; } });
    if (operation === "send") await core.send("local", "当前状态如何");
    else await core[operation]("local");
    await core.idle("local");
    assert.equal(snapshot.pendingApproval, undefined, operation);
    assert.equal(snapshot.events.some(event => event.data?.pendingApprovalRetained), false);
  }
});

test("已授权的行程不能通过自动化回填变更实际住宿城市、晚数或交通决策", () => {
  const before = { basicInfo: { meetingCity: "成都", nights: 1 }, itinerary: [{ day: 1, hotelCity: "成都" }],
    operations: { trafficLine: { enabled: true, variants: ["trainRoundTrip"] } } };
  const initial = checkpoint();
  const beforeVersion = agentProductVersion({ product: before });
  approvalForRun(initial)!.productVersion = beforeVersion;
  for (const after of [
    { ...before, itinerary: [{ ...before.itinerary[0], hotelCity: "乐山" }] },
    { ...before, basicInfo: { ...before.basicInfo, nights: 2 } },
    { ...before, operations: { trafficLine: { enabled: true, variants: ["flightRoundTrip"] } } },
  ]) {
    const snapshot = structuredClone(initial);
    assert.equal(advanceAutomationApproval(snapshot, before, after), false);
    assert.equal(approvalForRun(snapshot)?.productVersion, beforeVersion);
  }
});

test("不确定的写入不能由普通关键词修复清空", async () => {
  let snapshot = checkpoint();
  snapshot.run!.status = "paused";

  const core = new AgentCore({
    tools: [], model: { complete: async () => ({ content: "等待" }) },
    accountFor: async () => ({ accountKey: approval.accountKey, productVersion: version }),
  }, { getAgentSnapshot: () => snapshot, saveAgentSnapshot: value => { snapshot = value; } });
  for (const [toolCallId, message] of [
    ["phase:itinerary", "请求超时"],
    ["phase:itinerary", "提交结果未知，非法关键词：违规"],
    ["phase:presentation", "产品图文接口保存失败：Ack=Warning：非法关键词：其他词"],
    ["phase:presentation", "保存请求超时，提交结果未知，非法关键词：违规"],
  ]) {
    snapshot.uncertainWrite = { toolCallId, message, createdAt: "now" };
    await assert.rejects(core.repairIllegalKeywords("local", {
      content: "修改关键词", keywords: ["违规"], affectedPaths: ["presentation.features"],
    }), /写入结果尚未核对/);
    assert.equal(snapshot.uncertainWrite?.toolCallId, toolCallId);
  }
});

test("无桌面使用权时后台续跑不能发起模型调用，恢复授权可重试", async () => {
  let snapshot = checkpoint();
  snapshot.events = [];
  snapshot.run!.status = "paused";
  let allowed = false;
  let calls = 0;
  const core = new AgentCore({
    desktopAccess: { assertAllowed: async () => { if (!allowed) throw new Error("当前账号未授权"); } },
    tools: [], model: { complete: async () => { calls++; return { content: "已处理" }; } },
    accountFor: async () => ({ accountKey: approval.accountKey, productVersion: version }),
  }, { getAgentSnapshot: () => snapshot, saveAgentSnapshot: value => { snapshot = value; } });
  await core.resume("local");
  await core.idle("local");
  assert.equal(calls, 0);
  assert.match(snapshot.run?.error ?? "", /未授权/);
  allowed = true;
  await core.resume("local");
  await core.idle("local");
  assert.equal(calls, 1);
});
