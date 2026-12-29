// 注册产品 Agent 的对话、审批与运行控制入口，向界面投影脱敏快照。
import type { AgentApprovalResponse, AgentIllegalKeywordRepairInput, AgentInputResponse, AgentSnapshot } from "../../shared/contracts.js";
import { agentDisplaySnapshot, agentHistoryPage } from "../../shared/agent-display.js";
import { sanitizeAgentSnapshot } from "../../shared/agent-snapshot-sanitize.js";
import { secureIpcMain as ipcMain } from "../infrastructure/ipc-sender.js";
import type { MainIpcContext } from "./context.js";

/** Agent IPC projects durable snapshots for renderer transport; full state stays in main/SQLite. */
export function registerAgentIpc(context: MainIpcContext): void {
  const agent = () => {
    if (!context.agentCore) throw new Error("Agent 服务尚未就绪，请重启应用后重试。");
    return context.agentCore;
  };
  /**
   * AgentCore 的 send/pause/resume 拿到的 snapshot 是 in-memory 未脱敏的
   * （落库路径 saveAgentSnapshot 会 sanitize，但返回到 IPC handler 的引用
   * 不是 sanitized）。所以这里统一 sanitize 一次后再广播与返给 renderer。
   */
  const emit = (snapshot: AgentSnapshot) => {
    const safe = sanitizeAgentSnapshot(snapshot);
    context.emitAgentSnapshot?.(safe);
    return agentDisplaySnapshot(safe);
  };
  ipcMain.handle("agent:get", (_event, localProductId: string) => agent().get(localProductId).then(emit));
  ipcMain.handle("agent:getHistory", (_event, localProductId: string, page: number) => agent().get(localProductId)
    .then((snapshot) => sanitizeAgentSnapshot(snapshot))
    .then((snapshot) => agentHistoryPage(snapshot.events, page)));
  ipcMain.handle("agent:send", async (_event, localProductId: string, content: string) => {
    await context.desktopAccess.assertAllowed("与 AI 继续对话");
    context.memoryService?.captureExplicitFromUserMessage(content, {
      localProductId,
      sourceKind: "agent:user",
    });
    return agent().send(localProductId, content).then(emit);
  });
  ipcMain.handle("agent:repairIllegalKeywords", async (_event, localProductId: string, input: AgentIllegalKeywordRepairInput) => {
    await context.desktopAccess.assertAllowed("让 AI 修复违规词");
    const request = normaliseIllegalKeywordRepairInput(input);
    context.memoryService?.captureExplicitFromUserMessage(request.content, {
      localProductId,
      sourceKind: "agent:user",
    });
    return agent().repairIllegalKeywords(localProductId, request).then(emit);
  });
  ipcMain.handle("agent:respond", async (_event, localProductId: string, response: AgentInputResponse) => {
    await context.desktopAccess.assertAllowed("回复 AI 的补充提问");
    for (const value of Object.values(response.answers)) {
      const text = Array.isArray(value) ? value.join("\n") : value;
      context.memoryService?.captureExplicitFromUserMessage(text, {
        localProductId,
        sourceKind: "agent:response",
        sourceEventId: response.requestId,
      });
    }
    return agent().respond(localProductId, response).then(emit);
  });
  ipcMain.handle("agent:createTrafficChildren", async (_event, id: string, routeReviewAuthorized: boolean) => {
    await context.desktopAccess.assertAllowed("生成大交通子产品");
    return agent().createTrafficChildren(id, routeReviewAuthorized).then(emit);
  });
  ipcMain.handle("agent:approve", async (_event, localProductId: string, response: AgentApprovalResponse) => {
    // 审批会直接触发 VBK 写入，未授权的账号连这一步都不该走到。
    await context.desktopAccess.assertAllowed("确认方案审批");
    return agent().approve(localProductId, response).then(emit);
  });
  ipcMain.handle("agent:pause", (_event, localProductId: string) => agent().pause(localProductId).then(emit));
  ipcMain.handle("agent:resume", async (_event, localProductId: string) => {
    await context.desktopAccess.assertAllowed("继续产品任务");
    return agent().resume(localProductId).then(emit);
  });
  ipcMain.handle("agent:abandon", (_event, localProductId: string) => agent().abandon(localProductId).then(emit));
}

function normaliseIllegalKeywordRepairInput(input: AgentIllegalKeywordRepairInput): AgentIllegalKeywordRepairInput {
  const content = typeof input?.content === "string" ? input.content.trim() : "";
  if (!content) throw new Error("缺少非法关键词修复说明。");
  const keywords = Array.from(new Set((Array.isArray(input.keywords) ? input.keywords : [])
    .map((item) => String(item ?? "").trim())
    .filter(Boolean)));
  const affectedPaths = Array.from(new Set((Array.isArray(input.affectedPaths) ? input.affectedPaths : [])
    .map((item) => String(item ?? "").trim())
    .filter(Boolean)));
  return { content, keywords, affectedPaths };
}
