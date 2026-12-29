// 按同一条数和预算边界切分任务历史，生成版本化摘要与连续的近期原文。
import type {
  AgentThreadContext,
  AgentThreadMessage,
  AgentThreadSummary,
} from "../../shared/contracts-agent-workspace.js";

const DEFAULT_RECENT_MESSAGES = 24;
const DEFAULT_TOKEN_BUDGET = 8_000;
const MIN_RECENT_MESSAGES = 4;
const SUMMARY_ITEM_LIMIT = 18;
const SUMMARY_ITEM_CHARS = 180;

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 2));
}

function summaryLine(message: AgentThreadMessage): string {
  const label = message.role === "user" ? "用户" : message.role === "assistant" ? "智能体" : "系统";
  const singleLine = message.content.replace(/\s+/gu, " ").trim();
  const excerpt = singleLine.length > SUMMARY_ITEM_CHARS
    ? `${singleLine.slice(0, SUMMARY_ITEM_CHARS)}…`
    : singleLine;
  return `- ${label}：${excerpt}`;
}

function summaryForPrefix(
  messages: AgentThreadMessage[],
  covered: number,
  previous: AgentThreadSummary | undefined,
  now: string,
  maxTokens: number,
): AgentThreadSummary | undefined {
  if (!covered) return undefined;
  const lines = messages.slice(Math.max(0, covered - SUMMARY_ITEM_LIMIT), covered).map(summaryLine);
  const render = () => [
    covered > lines.length ? `较早的 ${covered - lines.length} 条记录已保留在完整历史中。` : "",
    ...lines,
  ].filter(Boolean).join("\n");
  let text = render();
  while (lines.length > 1 && estimateTokens(text) > maxTokens) {
    lines.shift();
    text = render();
  }
  if (previous?.coveredMessageCount === covered && previous.text === text) return previous;
  return {
    revision: (previous?.revision ?? 0) + 1,
    coveredMessageCount: covered,
    text,
    updatedAt: now,
  };
}

export function buildThreadSummary(
  messages: AgentThreadMessage[],
  previous?: AgentThreadSummary,
  now = new Date().toISOString(),
): AgentThreadSummary | undefined {
  return assembleThreadContext({ messages, summary: previous }, now).summary;
}

export function assembleThreadContext(input: {
  messages: AgentThreadMessage[];
  summary?: AgentThreadSummary;
  recentMessageLimit?: number;
  tokenBudget?: number;
}, now = new Date().toISOString()): AgentThreadContext {
  const recentLimit = Math.max(MIN_RECENT_MESSAGES, input.recentMessageLimit ?? DEFAULT_RECENT_MESSAGES);
  const tokenBudget = Math.max(1_000, input.tokenBudget ?? DEFAULT_TOKEN_BUDGET);
  const recent = input.messages.slice(-recentLimit);
  let used = recent.reduce((sum, message) => sum + estimateTokens(message.content), 0);
  let offset = 0;
  let summary: AgentThreadSummary | undefined;
  for (;;) {
    const covered = input.messages.length - recent.length + offset;
    const atMinimum = recent.length - offset <= MIN_RECENT_MESSAGES;
    if (used <= tokenBudget || atMinimum) {
      summary = summaryForPrefix(input.messages, covered, input.summary, now, atMinimum ? tokenBudget - used : Infinity);
      const summaryCost = summary ? estimateTokens(summary.text) : 0;
      if (used + summaryCost <= tokenBudget || atMinimum) {
        used += summaryCost;
        break;
      }
    }
    used -= estimateTokens(recent[offset++].content);
  }

  const messages = recent.slice(offset).map(({ role, content }) => ({ role, content }));
  return {
    messages,
    ...(summary ? { summary } : {}),
    compressedMessageCount: input.messages.length - messages.length,
    estimatedTokens: used,
  };
}
