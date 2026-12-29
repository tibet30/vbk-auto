// 限定已确认行程的文案修复范围，无法证明等价时退回规划。
import { outsidePoiNames, poiIdentityNames } from "../../planning/vbk-copy-identity.js";
import { repairVbkCopyPolicyValue } from "../../planning/vbk-copy-policy.js";
import { WriteNotDispatchedError } from "./automation.main.errors.js";

export class ItineraryCopyReplanningError extends WriteNotDispatchedError {
  constructor(reason: string) {
    super(`行程文案需要重新规划：${reason} 请修改方案后重新检查并确认。`);
    this.name = "ItineraryCopyReplanningError";
  }
}

export function copyWriteMayHaveOccurred(error: unknown): boolean {
  const failure = error as { uncertainWrite?: boolean; writeDispatched?: boolean } | undefined;
  return failure?.uncertainWrite === true || failure?.writeDispatched === true;
}

export const ITINERARY_COPY_CONSTRAINT = "只清理点名的风光宣传词或替换等价措辞，原文其余字词、服务含项及数字须逐字保留；天标题只允许处理括号内的拓展。";

// 规划阶段的通用替换也会删保险、换活动等，录入阶段只能使用能逐字核对的等价短语。
function cleanCopy(text: string, words: ReadonlySet<string>): string {
  return text.replace(/首次到访|夜骑楼(?=风情)|巅峰(?=景观)|(?:极致|绝美|顶级)(?=(?:风光|景色|景观|风景|美景)(?:[，。！？、；)）]|$))/gu, phrase => {
    if (phrase === "首次到访" || phrase === "夜骑楼") {
      if (!words.has(phrase) && !words.has(phrase.slice(0, 2))) return phrase;
      return String(repairVbkCopyPolicyValue(phrase));
    }
    if (!words.has(phrase)) return phrase;
    return phrase === "巅峰" ? "高峰" : "";
  });
}

export function itineraryCopyGuard(product: unknown, sensitiveWords: readonly string[]) {
  const names = poiIdentityNames(product);
  const words = new Set(sensitiveWords.map(word => word.trim()).filter(Boolean));
  const clean = (value: string) => outsidePoiNames(value, names, copy => cleanCopy(copy, words));
  return (path: string, before: string, candidate: string) => {
    const title = /^\/(?:itinerary\/\d+\/title|tourDailyDescriptions\/\d+\/dailyDescription)$/u.test(path);
    const expected = title
      ? before.replace(/【[^】]*】|\([^()【】]*\)/gu, part => part.startsWith("(") ? clean(part) : part)
      : before.replace(/【[^】]*】|[^【]+/gu, part => part.startsWith("【") ? part : clean(part));
    if (path.endsWith("/specialGift") || candidate !== expected || expected === before) {
      throw new ItineraryCopyReplanningError(`${path} 的改写无法确认与原方案等价，未采用该改写。`);
    }
  };
}
