// 验证私有同步的范围与版本选择、团队自动复盘、操作归属和异步回读。
import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  CloudMemoryCommand, CloudMemoryView, MemoryTeam,
} from "../../src/shared/contracts-cloud-memory.js";
import { requestCloudView } from "../../src/renderer/app/views/settings/memory-cloud-state.js";
import { MemorySync } from "../../src/renderer/app/views/settings/memory-sync.js";
import { TeamMemory, TeamResults } from "../../src/renderer/app/views/settings/memory-team.js";
import { MemoryRow } from "../../src/renderer/app/views/settings/memory-block.js";

const local: CloudMemoryView = { ownerUserId: 41, enabled: false, useTeam: false, pending: 0, pendingReviews: 0, conflicts: [] };
const team: MemoryTeam = {
  id: 9, name: "成都策划组", joinedAt: "2026-12-01T00:00:00.000Z", reviewCount: 12, contributors: 4,
  topics: [{
    productForm: "privateTour", topic: "itinerary", contributors: 3, summary: "多人行程要点",
    points: [
      { code: "spot", content: "核对景点营业时间", contributors: 3, products: 6 },
      { code: "route", content: "复核返程动线", contributors: 2, products: 3 },
    ],
  }, {
    productForm: "freeTravel", topic: "itinerary", contributors: 2, summary: "自由行复盘要点",
    points: [{ code: "route", content: "保留自由活动时段", contributors: 2, products: 2 }],
  }, {
    productForm: "groupTour", topic: "transport", contributors: 1, summary: "单人交通经验",
    points: [{ code: "transfer", content: "仅一位运营的接送安排", contributors: 1, products: 4 }],
  }],
};
const run = async (): Promise<boolean> => assert.fail("渲染时不能上传、同步或查询远端");

function sync(view: CloudMemoryView, busy = false) {
  return renderToStaticMarkup(React.createElement(MemorySync, { view, busy, run }));
}

test("默认仅本机，开启前说明上传范围并等待用户明确选择", () => {
  const html = sync(local);
  assert.match(html, /仅本机/);
  assert.match(html, /非敏感全局偏好及启停、删除/);
  assert.match(html, /不上传产品记忆、聊天或来源记录/);
  assert.match(html, /开启同步/);
  assert.doesNotMatch(html, /关闭同步|立即同步|确认开启/);
});

test("同步失败不改变开关事实，冲突展示可选版本，云端已删除不可复活", () => {
  const active = { ...local, enabled: true, pending: 2, error: "网络暂不可用" };
  const conflict = { id: "x", local: "本机文案", remote: "云端文案", version: 3 };
  const html = sync({ ...active, conflicts: [conflict] });
  assert.match(html, /已开启/);
  assert.match(html, /2 条待同步/);
  assert.match(html, /网络暂不可用/);
  assert.match(html, /本机文案.*保留本机版本.*云端文案.*采用云端版本/);
  const deleted = sync({ ...active, conflicts: [{ ...conflict, remote: null }] });
  assert.doesNotMatch(deleted, /保留本机版本|采用云端版本/);
  assert.match(deleted, /确认同步删除/);
  const buttons = sync({ ...active, conflicts: [conflict] }, true).match(/<button[^>]*>/gu) ?? [];
  assert.equal(buttons.length, 4);
  assert.ok(buttons.every(button => button.includes("disabled")));
});

test("删除全局偏好时会提示同步的影响，产品偏好不展示跨设备删除提示", () => {
  const scope = (scopeType: "product" | "global") => renderToStaticMarkup(React.createElement(MemoryRow, {
    syncEnabled: true, busy: false, confirming: true, onAction: run, onConfirm: run,
    memory: {
      id: "example", scopeType, scopeKey: scopeType === "global" ? "global" : "p", ownerUserId: 41, kind: "explicit",
      topic: "copywriting", revision: 1, createdAt: "", updatedAt: "", status: "active", content: "文案简洁", conditions: [],
    },
  }));
  assert.match(scope("global"), /其他设备也会删除/);
  assert.doesNotMatch(scope("product"), /其他设备也会删除/);
});

test("团队复盘和新产品参考自动执行，办公开关只控制通用办公对话", () => {
  const html = renderToStaticMarkup(React.createElement(TeamMemory, { view: { ...local, team }, busy: false, run }));
  assert.match(html, /查看团队复盘/);
  assert.match(html, /经审批录入并通过最终回读后，复盘仅上传产品形态、匿名去重标识和经验标签/);
  assert.match(html, /新建产品自动参考同形态的共同经验/);
  assert.doesNotMatch(html, /成都策划组|多人行程要点|手工|共享|<textarea|<select/);
  const reference = renderToStaticMarkup(React.createElement(TeamMemory, {
    view: { ...local, team, useTeam: true }, busy: false, run,
  }));
  assert.match(reference, /通用办公智能体参考团队经验/);
  assert.match(reference, /办公对话会将相关共同经验发送给 AI 模型/);
  assert.match(reference, /此开关不影响产品自动复盘和新产品参考共同经验/);
  assert.doesNotMatch(reference, /开启同步/);
});

test("复盘上传进度和重试独立于个人同步，不引入手动提交按钮", () => {
  const view = { ...local, pendingReviews: 3, reviewError: "网络连接中断" };
  const html = renderToStaticMarkup(React.createElement(TeamMemory, { view, busy: true, run }));
  assert.match(html, /3 条复盘待上传/);
  assert.match(html, /网络连接中断.*系统会自动重试/);
  assert.match(html, /<button[^>]+disabled=""/);
  assert.doesNotMatch(html, /手动|提交|立即上传|预览共享|确认共享|撤下/);
  assert.doesNotMatch(sync(view), /复盘待上传|网络连接中断/);
});

test("按产品形态和主题展开共同经验，展示参与人数和产品数，界面只读", () => {
  const html = renderToStaticMarkup(React.createElement(TeamResults, { team }));
  assert.match(html, /成都策划组.*已复盘 12 个产品 · 4 名运营参与/);
  assert.equal(html.match(/<details/g)?.length, 2);
  assert.match(html, /私家团.*行程.*2 条经验 · 3 名运营.*多人行程要点/);
  assert.match(html, /核对景点营业时间.*3 名运营 · 6 个产品/);
  assert.match(html, /复核返程动线.*2 名运营 · 3 个产品/);
  assert.match(html, /自由行.*行程.*保留自由活动时段.*2 名运营 · 2 个产品/);
  assert.doesNotMatch(html, /跟团游|单人交通经验|仅一位运营的接送安排|<button|<textarea|<input|<select/);
});

test("同主题中只有一人积累的要点及其混合摘要都不展示，即便来自多个产品", () => {
  const source = team.topics[0]!;
  const individual = { code: "one", content: "单人内容", contributors: 1, products: 4 };
  const mixed = { ...source, summary: "含单人内容的摘要", points: [...source.points, individual] };
  const show = (value: MemoryTeam) => renderToStaticMarkup(React.createElement(TeamResults, { team: value }));
  const html = show({ ...team, topics: [mixed] });
  assert.match(html, /核对景点营业时间/);
  assert.doesNotMatch(html, /单人内容/);
  for (const value of [
    { ...team, topics: [{ ...mixed, points: [individual] }] },
    { ...team, contributors: 1 },
    { ...team, topics: [], contributors: 0, reviewCount: 0 },
  ]) {
    const empty = show(value);
    assert.match(empty, /暂时没有两名以上运营共同积累的同类经验/);
    assert.doesNotMatch(empty, /<details|单人内容|多人行程要点/);
  }
});

test("读取状态只发送 status，其他操作必须绑定原账号，跨账号返回直接拒绝", async () => {
  const calls: CloudMemoryCommand[] = [];
  const invoke = async (action: CloudMemoryCommand) => {
    calls.push(action);
    return local;
  };
  const view = await requestCloudView(invoke, { action: "status" });
  await assert.rejects(requestCloudView(invoke, { action: "sync" }), /先读取/);
  assert.deepEqual(calls, [{ action: "status" }]);
  const resolve = { action: "resolve", version: 4, id: "conflict", choice: "remote" } as const;
  await requestCloudView(invoke, resolve, view);
  assert.deepEqual(calls[1], { ...resolve, ownerUserId: 41 });
  await assert.rejects(requestCloudView(invoke, { action: "sync" }, { ownerUserId: 42 }), /账号已切换/);
  await assert.rejects(requestCloudView(invoke, { action: "status" }, { ownerUserId: 42 }), /账号已切换/);
});

test("查看团队复盘只发起读取，办公授权必须绑定最近查看的团队，拒绝跨组回读", async () => {
  const read = { action: "refreshTeam" } as const;
  const enable = { action: "configureTeam", teamId: team.id, useTeam: true } as const;
  const calls: CloudMemoryCommand[] = [];
  const call = async (action: CloudMemoryCommand) => {
    calls.push(action);
    return { ...local, team, useTeam: action.action === "configureTeam" };
  };
  await assert.rejects(requestCloudView(call, enable, local), /先刷新/);
  const loaded = await requestCloudView(call, read, local);
  assert.deepEqual(calls, [{ action: "refreshTeam", ownerUserId: 41 }]);
  const office = await requestCloudView(call, enable, loaded);
  assert.deepEqual(calls[1], { ...enable, ownerUserId: 41 });
  assert.equal(office.useTeam, true);
  assert.equal(office.enabled, false);
  const ungrouped = await requestCloudView(async () => ({ ...local, team: null }), read, local);
  assert.equal(ungrouped.team, null);
  await assert.rejects(requestCloudView(async () => local, read, local), /检查网络连接/);
  await assert.rejects(requestCloudView(async () => { throw new Error("连接不可用"); }, read, local), /连接不可用/);
  const mismatch = async () => ({ ...local, team: { ...team, id: 10 } });
  await assert.rejects(requestCloudView(mismatch, enable, loaded), /团队发生变化/);
});

test("离线关闭团队参考保留本账号刚读取的团队，服务返回未分组则移除，换账号不继承", async () => {
  const current = { ...local, team, useTeam: true };
  const disable = { action: "configureTeam", useTeam: false } as const;
  const calls: CloudMemoryCommand[] = [];
  const disabled = await requestCloudView(async command => {
    calls.push(command);
    return local;
  }, disable, current);
  assert.deepEqual(calls, [{ action: "configureTeam", useTeam: false, ownerUserId: 41 }]);
  assert.equal(disabled.useTeam, false);
  assert.equal(disabled.team, team);
  const ungrouped = await requestCloudView(async () => ({ ...local, team: null }), { action: "status" }, disabled);
  assert.equal(ungrouped.team, null);
  await assert.rejects(requestCloudView(async () => ({ ...local, ownerUserId: 42 }), disable, current), /账号已切换/);
  await assert.rejects(requestCloudView(async () => local, { action: "configureTeam", useTeam: true }, current), /先刷新/);
  await assert.rejects(requestCloudView(async () => local, { action: "refreshTeam" }, current), /检查网络连接/);
});
