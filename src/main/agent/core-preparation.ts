// 按当前准备门禁选择生成、查询或人工决策步骤。
import { hasActiveApproval } from "../../shared/agent-approval.js";
import type { AgentQuestion, AgentSnapshot } from "../../shared/contracts.js";
import type { AgentCoreDependencies } from "./types.js";
import { isPreparationRun } from "./preparation-run.js";
import { decidePreparationAction, type PreparationDirectedAction } from "./preparation-director.js";
import { preparationActionRepeatsOnNoProgress } from "../planning/preparation/policy.js";
import { evaluatePreparationCompletion } from "../planning/preparation-completion.js";
import { unverifiedIdentitySlots, manualPoiInput, unmatchedCanonicalPoiSlots, type ManualPoiSlot } from "./core-preparation-poi-input.js";
import { inputProbeDecision, type InputProbeDecision } from "./core-preparation-input-probe.js";

export type PreparationLoopDecision =
  | Exclude<InputProbeDecision, { kind: "pause" }>
  | { kind: "execute"; action: PreparationDirectedAction }
  | { kind: "askPoiInput"; action: PreparationDirectedAction; input: NonNullable<ReturnType<typeof manualPoiInput>> }
  | { kind: "askHotelInput"; action: PreparationDirectedAction; questions: AgentQuestion[] }
  | { kind: "model"; action?: PreparationDirectedAction; modelRepairWindow?: true; manualPoiModelWindow?: true; hotelInputModelWindow?: true; poiSlotKey?: string; manualPoiAnswerSlotKey?: string }
  | { kind: "pause"; reason: string; manualPoiBlocked?: true; poiSlotKey?: string; manualPoiAnswerSlotKey?: string };

export function nextPreparationLoopDecision(
  deps: AgentCoreDependencies,
  snapshot: AgentSnapshot,
): PreparationLoopDecision {
  if (snapshot.run?.status !== "running" || snapshot.uncertainWrite || snapshot.pendingInput || snapshot.pendingApproval
    || hasActiveApproval(snapshot) || !isPreparationRun(snapshot)) {
    return { kind: "model" };
  }
  const product = deps.preparationProduct?.(snapshot.localProductId);
  if (!product) return { kind: "model" };
  const probe = inputProbeDecision(deps, product, snapshot);
  if (probe) return probe;
  const action = decidePreparationAction(product, snapshot);
  if (!action) return { kind: "model" };
  const events = eventsSinceLatestUser(snapshot);
  const runEvents = snapshot.events.filter((event) => event.runId === snapshot.run?.id);
  if (action.node === "hotelResolution") {
    const rejectedAnswer = [...events].reverse().find(event => event.type === "tool_result" && event.data?.executionRejected === true
      && events.some(call => call.type === "tool_call" && call.data?.hotelAvailabilityInput === true
        && call.data?.progressKey === action.progressKey && call.data?.toolCallId === event.data?.toolCallId));
    if (rejectedAnswer) {
      const hotelFailure = [...events].reverse().find(event => event.type === "tool_result" && event.data?.error
        && events.some(call => call.type === "tool_call" && call.data?.name === "resolve_itinerary_hotels" && call.data?.toolCallId === event.data?.toolCallId));
      return { kind: "pause", reason: `自动酒店资料回答失败，未取得有效答案：${rejectedAnswer.content}。住宿尚未核验通过：${hotelFailure?.data?.error ?? "没有真实酒店候选成功收据"}` };
    }
    const answered = events.findIndex(event => event.type === "tool_result"
      && event.data?.executionRejected !== true && !event.data?.error
      && (event.data?.answers || event.data?.resolvedAnswers)
      && events.some(call => call.type === "tool_call" && call.data?.hotelAvailabilityInput === true
        && call.data?.progressKey === action.progressKey && call.data?.toolCallId === event.data?.toolCallId));
    if (answered >= 0) {
      const turns = events.slice(answered + 1).filter(event => event.type === "status"
        && event.data?.hotelInputModelWindow === true && event.data?.progressKey === action.progressKey).length;
      if (turns < 3) return { kind: "model", action, hotelInputModelWindow: true };
      const lastHotelFailure = [...events].reverse().find(event => event.type === "tool_result" && event.data?.error
        && events.some(call => call.type === "tool_call" && call.data?.name === "resolve_itinerary_hotels" && call.data?.toolCallId === event.data?.toolCallId));
      const gaps = evaluatePreparationCompletion(product, snapshot).gaps.filter(gap => gap.node === "hotelResolution");
      return { kind: "pause", reason: `酒店资料已回答，但三轮处理后住宿门禁仍未通过。${gaps.map(gap => `${gap.label}：${gap.detail}`).join("；")}。最近酒店核验结果：${lastHotelFailure?.data?.error ?? "尚未取得真实酒店查询成功收据"}` };
    }
  }
  const manualInput = action.node === "poiResolution" ? manualPoiInput(unmatchedCanonicalPoiSlots(product)) : undefined;
  if (manualInput) {
    const answer = answeredManualPoiInput(runEvents, manualInput);
    if (answer) {
      const modelAttempts = runEvents.filter((event) => event.type === "status" && event.data?.manualPoiModelWindow === true
        && (event.data?.manualPoiAnswerSlotKey === answer.originKey
          || (event.data?.manualPoiAnswerSlotKey === undefined && event.data?.poiSlotKey === answer.originKey))).length;
      const limit = Math.max(3, Math.min(12, answer.originSlots * 2));
      if (modelAttempts < limit) return {
        kind: "model", action, manualPoiModelWindow: true, poiSlotKey: manualInput.key, manualPoiAnswerSlotKey: answer.originKey,
      };
      return { kind: "pause", manualPoiBlocked: true, poiSlotKey: manualInput.key, manualPoiAnswerSlotKey: answer.originKey,
        reason: runEvents.some(event => event.data?.automaticProductInput === true)
          ? `AI 已自动判断资料并尝试 POI 查询绑定 ${modelAttempts} 次，真实资源检索仍未完成。已保留原行程，请在产品审查→每日行程中手动核对并绑定：${manualInput.slots.map(slot => `第${slot.day}天「${slot.name}」`).join("、")}。`
          : `未找到真实 POI 的人工确认已尝试查询绑定 ${modelAttempts} 次仍未完成。请前往产品审查→每日行程→待手动配置 POI 搜索并保存：${manualInput.question.label}` };
    }
  }
  const attempts = events.filter((event) => event.runId === snapshot.run?.id
    && event.type === "tool_call"
    && event.data?.deterministicPreparation === true
    && event.data?.name === action.name
    && event.data?.progressKey === action.progressKey).length;
  const modelRepairSeen = events.some((event) => event.runId === snapshot.run?.id
    && event.type === "status"
    && event.data?.deterministicPreparationModelRepair === true
    && event.data?.progressKey === action.progressKey
    && event.data?.name === action.name);
  const lastResult = deterministicAttemptResult(events, snapshot.run?.id, action);
  const lastAttemptFailed = !lastResult || Boolean(lastResult.data?.error || lastResult.data?.executionRejected);
  if (attempts === 0) return { kind: "execute", action };
  // AI 生成有方差，同一指纹内允许再跑一次；资源查询在同一指纹下必然复现同一批
  // 候选与未命中，只在上一轮真的失败（报错 / 被拒 / 没有收据）时重试，否则直接
  // 交给模型修复窗口，避免一次纯重复的全量 POI 查询与 AI 裁决。
  if (attempts < 2 && (preparationActionRepeatsOnNoProgress(action.name) || lastAttemptFailed)) return { kind: "execute", action };
  if (action.node === "poiResolution" && lastResult?.data?.poiQueryIncomplete === true) {
    return { kind: "pause", reason: `${lastResult.data.error} 已暂停规划，连接恢复后可继续核验。` };
  }
  if (action.node === "poiResolution" && !lastAttemptFailed) {
    const selection = manualPoiInput(unverifiedIdentitySlots(product));
    if (selection) {
      const names = selection.slots.map(slot => `第${slot.day}天「${slot.name}」`).join("、");
      return { kind: "pause", manualPoiBlocked: true, poiSlotKey: selection.key,
        reason: `${names} 无法确认唯一对应的 POI，请核对景点名称，在产品审查→每日行程中手动选择并保存。原行程已保留。` };
    }
  }
  if (manualInput) return { kind: "askPoiInput", action, input: manualInput };
  if (!modelRepairSeen) return { kind: "model", action, modelRepairWindow: true };
  const evaluation = evaluatePreparationCompletion(product, snapshot);
  const missing = evaluation.missing.filter((item) => /itinerary|每日行程|POI|景点|酒店候选|人工确认|手动录入|suggestPoi/i.test(item));
  const repairStart = events.findIndex((event) => event.type === "status"
    && event.data?.deterministicPreparationModelRepair === true
    && event.data?.progressKey === action.progressKey && event.data?.name === action.name);
  const repairEvents = repairStart < 0 ? [] : events.slice(repairStart + 1);
  const repairOutcome = [...repairEvents].reverse().find((event) => event.runId === snapshot.run?.id && event.type === "tool_result" && event.data?.toolCallId
    && repairEvents.some((call) => call.type === "tool_call" && call.data?.toolCallId === event.data?.toolCallId
      && !isReadOnlyTool(call.data?.name)));
  // 读取产品不是修复。给模型最多三轮完成读取、判断和实际修复，防止读完即暂停。
  const repairTurns = repairEvents.filter((event) => event.runId === snapshot.run?.id
    && event.type === "status" && event.data?.aiUsage
    && (!(event.data.aiUsage as { source?: string }).source || (event.data.aiUsage as { source?: string }).source === "chat.reply")).length;
  // 一轮可并行查询多个地点；不能把工具数量当成模型轮次，查完就剥夺绑定机会。
  // 同一进度下失败的写工具也不算修复成功，仍允许模型完成有界的三轮修复。
  const toolTurns = new Set(repairEvents.filter(event => event.runId === snapshot.run?.id
    && (event.type === "tool_call" || event.type === "assistant") && event.data?.deterministicPreparation !== true)
    .map(event => event.data?.modelTurnId ?? event.id)).size;
  if (Math.max(repairTurns, toolTurns) < 3) return { kind: "model", action };
  const automaticOutcome = [...events].reverse().find((event) => event.type === "tool_result" && event.data?.toolCallId
    && events.some((call) => call.type === "tool_call" && call.data?.toolCallId === event.data?.toolCallId
      && call.data?.deterministicPreparation === true && call.data?.progressKey === action.progressKey));
  const outcome = (repairOutcome ?? automaticOutcome)?.content.trim();
  const detail = outcome && !/^[{\[]/u.test(outcome)
    ? outcome.replace(/\s+/g, " ").slice(0, 240)
    : action.node === "poiResolution"
      ? "尚未完成景点绑定，请在产品审查→每日行程中核对待配置 POI。"
      : "自动动作未返回可验证的产品进展";
  return { kind: "pause", reason: `本地准备在 ${action.node} 已自动尝试 ${attempts} 次且模型修复三轮后仍无业务进展。当前缺项：${missing.join("、") || "见最新产品核验"}。最近结果：${detail}` };
}

function eventsSinceLatestUser(snapshot: AgentSnapshot) {
  const events = snapshot.events.filter((event) => event.type !== "user" || event.data?.readOnlyStatusQuery !== true);
  const index = events.map((event) => event.type).lastIndexOf("user");
  return index < 0 ? events : events.slice(index + 1);
}

function isReadOnlyTool(name: unknown): boolean {
  return typeof name === "string" && /^(?:read|query)_/.test(name);
}

function deterministicAttemptResult(
  events: AgentSnapshot["events"],
  runId: string | undefined,
  action: PreparationDirectedAction,
) {
  const calls = events.filter((event) => event.runId === runId && event.type === "tool_call"
    && event.data?.deterministicPreparation === true
    && event.data?.name === action.name
    && event.data?.progressKey === action.progressKey);
  const toolCallId = calls.at(-1)?.data?.toolCallId;
  if (!toolCallId) return;
  return [...events].reverse().find((event) => event.runId === runId && event.type === "tool_result" && event.data?.toolCallId === toolCallId);
}

/**
 * A one-time model repair may ask whether to continue its own repair loop.
 * Answer only a pure control question; product choices remain visible.
 */
export function automaticRepairFlowAnswer(
  deps: AgentCoreDependencies,
  snapshot: AgentSnapshot,
  question: AgentQuestion,
): string | string[] | undefined {
  if (!hasActiveRepairWindow(deps, snapshot)) return undefined;
  const text = `${question.id} ${question.label} ${question.options?.map((option) => `${option.id} ${option.label}`).join(" ") ?? ""}`
    .replace(/\s+/g, "");
  if (/城市|目的地|天数|日期|POI|景点|点名|酒店|住宿|车辆|用车|包车|客群|风格|授权|VBK|录入|资源|原行程|价格|报价|交通|删除|移除|替换/.test(text)) return undefined;
  if (question.kind === "confirm" && !question.options?.length
    && /^(?:是否)?(?:继续|下一步|重试|重新生成|恢复|自动推进|continue|next|retry|regenerate|resume)/i.test(question.label.trim())) return "true";
  if (!question.options?.length) return undefined;
  const controlOption = /^(?:继续|继续修复|继续重试|下一步|重试|重新生成|恢复|自动推进|暂停|停止|取消|continue|next|retry|regenerate|resume|stop|cancel)$/i;
  if (!/^(?:是否)?(?:继续|下一步|重试|重新生成|恢复|自动推进|continue|next|retry|regenerate|resume)/i.test(question.label.trim())
    || !question.options.every((option) => controlOption.test(`${option.id}`) || controlOption.test(`${option.label}`))) return undefined;
  const answer = question.options.find((option) => /继续|下一步|重试|重新生成|恢复|自动推进|continue|next|retry|regenerate|resume/i.test(`${option.id} ${option.label}`));
  if (!answer) return undefined;
  return question.kind === "multiple" ? [answer.id] : answer.id;
}

/** Keep business-changing alternatives visible even when an older generic default matches “retry”. */
export function mustKeepRepairQuestionVisible(
  deps: AgentCoreDependencies,
  snapshot: AgentSnapshot,
  question: AgentQuestion,
): boolean {
  if (!hasActiveRepairWindow(deps, snapshot)) return false;
  const text = `${question.id} ${question.label} ${question.options?.map((option) => `${option.id} ${option.label}`).join(" ") ?? ""}`
    .replace(/\s+/g, "");
  return /降低|升档|改为|调整|替换|删除|更换|另选|改变.*(?:城市|天数)|(?:城市|天数).*(?:改变|改为|调整)|钻级/.test(text);
}

function hasActiveRepairWindow(deps: AgentCoreDependencies, snapshot: AgentSnapshot): boolean {
  if (snapshot.run?.status !== "running" || snapshot.uncertainWrite || snapshot.pendingInput || snapshot.pendingApproval
    || hasActiveApproval(snapshot) || !isPreparationRun(snapshot)) return false;
  const product = deps.preparationProduct?.(snapshot.localProductId);
  const action = product ? decidePreparationAction(product, snapshot) : undefined;
  if (!action) return false;
  const repair = [...snapshot.events].reverse().find((event) => event.runId === snapshot.run?.id
    && event.type === "status" && event.data?.deterministicPreparationModelRepair === true);
  if (!repair || repair.data?.progressKey !== action.progressKey || repair.data?.name !== action.name) return false;
  return !snapshot.events.slice(snapshot.events.indexOf(repair) + 1)
    .some((event) => event.type === "input_request" || (event.type === "user" && event.data?.readOnlyStatusQuery !== true));
}

function answeredManualPoiInput(events: AgentSnapshot["events"], current: NonNullable<ReturnType<typeof manualPoiInput>>) {
  for (const event of [...events].reverse()) {
    if (event.type !== "tool_call" || event.data?.manualPoiInput !== true) continue;
    const questionId = manualQuestionId(event);
    if (!questionId || !hasManualPoiAnswer(events, event.data?.toolCallId, questionId)) continue;
    const slots = manualPoiSlots(event.data?.poiSlots);
    if (slots.length && isSlotSubset(current.slots, slots)) return { originKey: String(event.data?.poiSlotKey), originSlots: slots.length };
    // Older snapshots did not persist slots: retain exact-key compatibility only.
    if (!slots.length && event.data?.poiSlotKey === current.key) return { originKey: current.key, originSlots: current.slots.length };
  }
  return undefined;
}

function manualQuestionId(event: AgentSnapshot["events"][number]): string | undefined {
  const questions = event.data?.arguments && typeof event.data.arguments === "object"
    ? (event.data.arguments as { questions?: unknown }).questions : undefined;
  const question = Array.isArray(questions) ? questions[0] : undefined;
  return question && typeof question === "object" && typeof (question as { id?: unknown }).id === "string"
    ? (question as { id: string }).id : undefined;
}

function manualPoiSlots(value: unknown): ManualPoiSlot[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((slot) => slot && typeof slot === "object"
    && Number.isInteger((slot as { day?: unknown }).day) && typeof (slot as { name?: unknown }).name === "string"
    ? [{ day: Number((slot as { day: number }).day), name: (slot as { name: string }).name }] : []);
}

function isSlotSubset(current: readonly ManualPoiSlot[], origin: readonly ManualPoiSlot[]): boolean {
  return current.length > 0 && current.every((slot) => origin.some((item) => item.day === slot.day && item.name === slot.name));
}

function hasManualPoiAnswer(events: AgentSnapshot["events"], toolCallId: unknown, questionId: string): boolean {
  if (typeof toolCallId !== "string") return false;
  if (events.some(event => event.type === "tool_result" && event.data?.toolCallId === toolCallId
    && event.data?.automaticProductInput === true && hasQuestionAnswer(event.data?.answers, questionId))) return true;
  const request = events.find((event) => event.type === "input_request" && event.data?.toolCallId === toolCallId);
  const questions = request?.data?.request && typeof request.data.request === "object"
    ? (request.data.request as { questions?: unknown }).questions : undefined;
  if (!Array.isArray(questions) || !questions.some((question) => question && typeof question === "object" && (question as { id?: unknown }).id === questionId)) return false;
  return events.some((event) => event.type === "tool_result" && event.data?.toolCallId === toolCallId
    && (hasQuestionAnswer(event.data?.answers, questionId) || hasQuestionAnswer(event.data?.resolvedAnswers, questionId)));
}

function hasQuestionAnswer(value: unknown, questionId: string): boolean {
  return Boolean(value && typeof value === "object" && !Array.isArray(value)
    && Object.prototype.hasOwnProperty.call(value, questionId));
}
