/**
 * itinerary-api/transport.ts：
 *   - soa2 端点常量（GET_TOUR_INFO_LIST / GET_TOUR_DAILY / CHECK / CALC / SAVE_*）；
 *   - 通用请求头（SOHEAD）；
 *   - 通用 postSoa 包装：负责 Ack=Success 校验、错误信息归一化；
 *   - ApiPage / ItineraryApiResult 类型。
 *
 * 所有 soa2 调用都走 postSoa，便于：
 *   - 统一注入 "x-tt-core" 头；
 *   - 统一捕获 Ack=Failure 抛错；
 *   - 测试时只替换 postSoa 或 page.evaluate 一处即可拦截全部 6 个 endpoint。
 *
 * postSoa 退避重试仅覆盖「服务端明确未接受写入」的情形：HTTP 401/403 与会话未登录对所有端点安全；
 * 「返回无效 JSON」（疑似平台瞬时网关页）只对 READ_ONLY_QUERY_ENDPOINTS 的只读查询重试，写入端点结果不明不得重发。
 */

import { vbkSessionRequest, type VbkReferrerPolicy } from "../../../infrastructure/vbk-session-request.js";

export const GET_TOUR_INFO_LIST_URL = "https://online.ctrip.com/restapi/soa2/15638/getProductTourInfoList";
export const GET_TOUR_DAILY_URL = "https://online.ctrip.com/restapi/soa2/20049/getTourDailyDetail.json";
export const GET_DAILY_TEMPLATE_URL = "https://online.ctrip.com/restapi/soa2/20049/getDailyTemplateDetail";
export const CHECK_TOUR_DAILY_URL = "https://online.ctrip.com/restapi/soa2/15638/checkTourDaily";
export const CALC_TOUR_SCORE_URL = "https://online.ctrip.com/restapi/soa2/20049/calculateTourInfoScore";
export const SAVE_TOUR_DAILY_URL = "https://online.ctrip.com/restapi/soa2/20049/saveTourDailyDetail.json";
export const SAVE_TOUR_INFO_URL = "https://online.ctrip.com/restapi/soa2/15638/saveProductTourInfo";

const READ_ONLY_QUERY_ENDPOINTS = new Set<string>([
  GET_TOUR_INFO_LIST_URL,
  GET_TOUR_DAILY_URL,
  GET_DAILY_TEMPLATE_URL,
]);

export const SOHEAD = {
  cid: "",
  ctok: "",
  cver: "1.0",
  lang: "01",
  sid: "8888",
  syscode: "09",
  auth: "",
  extension: [],
} as const;

export interface ApiPage {
  evaluate<T, A = unknown>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T>;
}

export interface ItineraryApiResult {
  productId: string | number;
  tourInfoId: number | string;
  auditTourInfoId: number | string;
  days: number;
  savedSpots: number;
  savedMeals: number;
  savedHotels: number;
  pickupAirport: string;
  pickupTrain: string;
  dropoffAirport: string;
  dropoffTrain: string;
}

export type AckKind = "Success" | "Failure" | "Unknown";

export function statusAck(payload: unknown): AckKind {
  const ack = String((payload as { ResponseStatus?: { Ack?: string } })?.ResponseStatus?.Ack ?? "");
  if (ack === "Success") return "Success";
  if (ack === "Failure") return "Failure";
  return "Unknown";
}

export function describeAckError(payload: unknown): string {
  const status = (payload as { ResponseStatus?: { Errors?: Array<{ Message?: unknown; message?: unknown }> } })?.ResponseStatus;
  if (!status) return "ResponseStatus 缺失";
  if (Array.isArray(status.Errors) && status.Errors.length) {
    return status.Errors.map((e) => e?.Message || e?.message || String(e)).join(", ");
  }
  return JSON.stringify(status).slice(0, 200);
}

export interface PostSoaOptions {
  headers?: Record<string, string>;
  referrer?: string;
  referrerPolicy?: VbkReferrerPolicy;
  browserTimeoutMs?: number;
  evaluateTimeoutMs?: number;
}

/**
 * 通用 postSoa：调 vbkSessionRequest，按 Ack 决定抛错 / 返回 payload。
 *  - Ack=Success → 返回 { payload }；
 *  - Ack=Failure / Unknown → 抛中文业务错误，含 ack 状态 + 错误详情。
 */
export async function postSoa<TBody extends Record<string, unknown>>(
  page: ApiPage,
  endpoint: string,
  body: TBody,
  label: string,
  options: PostSoaOptions = {},
): Promise<{ payload: Record<string, unknown> }> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let response;
    try {
      response = await vbkSessionRequest(page, {
        endpoint,
        browserRequestTimeoutMs: options.browserTimeoutMs ?? 15_000,
        evaluateTimeoutMs: options.evaluateTimeoutMs ?? 20_000,
        errorLabel: label,
        body,
        headers: { cookieorigin: "https://vbooking.ctrip.com", "x-tt-core": "1", ...(options.headers ?? {}) },
        referrer: options.referrer,
        referrerPolicy: options.referrerPolicy,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const authRejected = /失败：HTTP (?:401|403)(?:\D|$)/.test(message);
      const transientReadParse = /返回无效 JSON/.test(message) && READ_ONLY_QUERY_ENDPOINTS.has(endpoint);
      if (!authRejected && !transientReadParse) throw error;
      if (attempt === 3) {
        throw new Error(authRejected
          ? `${label}连续 3 次被会话鉴权拒绝；服务端未接受写入，可在登录态恢复后安全重试。`
          : `${label}连续 3 次返回无效 JSON（疑似平台瞬时网关异常）；请稍后重试。`);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, attempt * 300));
      continue;
    }
    const ack = statusAck(response.payload);
    if (ack === "Success") return { payload: response.payload as Record<string, unknown> };
    const detail = describeAckError(response.payload);
    if (!/当前用户未登录|用户未登录|登录态(?:已)?失效|请(?:先|重新)登录/.test(detail)) {
      throw new Error(`${label}失败（Ack=${ack}）：${detail}`);
    }
    if (attempt === 3) {
      throw new Error(`${label}连续 3 次返回会话未登录；服务端未接受写入，可在登录态恢复后安全重试。`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, attempt * 300));
  }
  throw new Error(`${label}会话重试未完成。`);
}
