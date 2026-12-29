// 只提取用户明确要求记住的偏好片段，复用日志脱敏规则识别敏感内容。
import { redactLogString } from "../../shared/log-redaction.js";
import { EXPLICIT_MEMORY_REQUEST } from "../../shared/explicit-memory-request.js";

export interface MemoryIntent {
  shouldCapture: true;
  topic: string;
  preferenceKey?: string;
  content: string;
  conditions: string[];
  raw: string;
  localOnly: boolean;
}

export interface MemoryIntentRejected {
  shouldCapture: false;
  reason: string;
  raw: string;
}

export type ParsedMemoryIntent = MemoryIntent | MemoryIntentRejected;

const SENSITIVE_PATTERNS = [
  /密码|口令|验证码|token|secret|api[\s_-]?key|password|passwd|cookie|bearer|密钥|私钥/i,
  /身份证|护照|银行卡|信用卡|CVV|银行卡号|证件/i,
  /(?:^|\D)(?:1[3-9]\d{9}|[1-9]\d{16}[\dXx])(?:$|\D)/u,
  /手机号|电话号码|微信号|微信|支付宝|支付码|账户|账单/i,
];

export function sensitiveMemoryText(text: string): boolean {
  return SENSITIVE_PATTERNS.some(pattern => pattern.test(text)) || redactLogString(text) !== text;
}

const LOCAL_ONLY = /(?:本|这个|当前|这次|该)(?:产品|方案|任务|对话|行程|路线|线路)|这条线路|这次|本次|仅限本|这趟/u;

const TOPIC_PATTERNS: Array<[RegExp, string]> = [
  [/酒店|星级|客栈|民宿|住宿|房型/u, "hotel"],
  [/文案|标题|推荐语|话术|语气|口吻|风格|表达/u, "copywriting"],
  [/行程|景点|游玩|路线|节奏|自由活动/u, "itinerary"],
  [/用车|车辆|专车|交通|接送/u, "transport"],
  [/价格|成本|报价|预算|毛利/u, "pricing"],
  [/审核|发布|提交|合并|CI|测试/u, "workflow"],
];

const PREFERENCE_PATTERNS: Array<[RegExp, string]> = [
  [/以后|今后|长期|每次|都|默认|优先|偏好|习惯/u, "default"],
  [/不要|别|避免|禁止|不再/u, "avoid"],
  [/必须|一定|务必/u, "required"],
];

function normalizeMemoryText(value: string): string {
  return value.replace(/\s+/g, " ").replace(/^[,，。;；:：\s]+|[,，。;；\s]+$/gu, "").trim();
}

export function memoryTopics(text: string): string[] {
  return TOPIC_PATTERNS.filter(([pattern]) => pattern.test(text)).map(([, topic]) => topic);
}

function classifyPreferenceKey(content: string): string | undefined {
  return PREFERENCE_PATTERNS.find(([pattern]) => pattern.test(content))?.[1];
}

function extractConditions(content: string): string[] {
  const conditions: string[] = [];
  const whenMatch = content.match(/(?:当|如果|遇到|涉及|关于)([^，。；;]{2,60})/u);
  if (whenMatch?.[1]) conditions.push(whenMatch[1].trim());
  if (/以后|今后|默认|长期|每次|都/u.test(content)) conditions.push("长期偏好");
  return Array.from(new Set(conditions));
}

export function parseExplicitMemoryIntent(message: string): ParsedMemoryIntent {
  const raw = String(message ?? "").trim();
  if (!raw) return { shouldCapture: false, reason: "empty", raw };

  const match = EXPLICIT_MEMORY_REQUEST.exec(raw);
  const content = normalizeMemoryText(match?.[1] ?? "");
  if (!content) return { shouldCapture: false, reason: "no-explicit-memory-intent", raw };
  if (/^(?:了|吗|没|过|什么|哪些)|(?:了吗|了没|吗|没有)$/u.test(content)) {
    return { shouldCapture: false, reason: "not-a-request", raw };
  }
  if (content.length < 2) return { shouldCapture: false, reason: "too-short", raw };
  if (content.length > 1000) return { shouldCapture: false, reason: "too-long", raw };
  if (sensitiveMemoryText(content)) {
    return { shouldCapture: false, reason: "sensitive-memory-blocked", raw };
  }

  return {
    shouldCapture: true,
    topic: memoryTopics(content)[0] ?? "general",
    localOnly: LOCAL_ONLY.test(content) || LOCAL_ONLY.test(raw.slice(0, match?.index).split(/[。；;！!？?\n]/u).at(-1) ?? ""),
    preferenceKey: classifyPreferenceKey(content),
    content,
    conditions: extractConditions(content),
    raw,
  };
}
