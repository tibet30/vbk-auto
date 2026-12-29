// 共用明确记忆指令的句法，仅在提取路线节点时剥离附在行尾的偏好句。
import { ROUTE_DAY_MARKER } from "./route-requirement-context.js";

const request = /[ \t]*(?:请[ \t]*)?(?:你们?|我(?:想|希望))?(?:(?:以后|今后)(?:都|就|默认)?)?(?:帮我)?[ \t]*(?:记住|记下)[ \t]*[,，:：]?[ \t]*([^。；;！!？?\r\n]+)/u;
export const EXPLICIT_MEMORY_REQUEST = new RegExp(String.raw`(?:^|[,，。;；!?！？:：\n])` + request.source, "u");
const routeTail = new RegExp(String.raw`[,，。;；!?！？\n]` + request.source + String.raw`[。；;！!？?]*[ \t]*$`, "gmu");

export function withoutRouteMemoryTail(text: string): string {
  return text.replace(routeTail, (sentence, content: string) =>
    ROUTE_DAY_MARKER.test(content) || /[-→—–]/u.test(content) ? sentence : "");
}
