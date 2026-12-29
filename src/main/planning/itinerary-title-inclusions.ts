// 从运营逐日原文提取服务含项，供生成、标题重写和审批前回读共用。
import type { ProductDetail } from "../../shared/contracts.js";
import { parseDayTitle } from "../../shared/day-title-grammar.js";
import { originalOvernightRoute } from "../../shared/original-itinerary-route.js";
import { parseProductBriefMessage } from "../../shared/product-brief-message.js";
import { constraintUserIdea } from "../../shared/product-idea-optimization.js";
import { daySection } from "./day-sections.js";

export function itineraryDaySourceText(product: ProductDetail, day: number): string {
  const sources = [constraintUserIdea(product.product.basicInfo), ...(product.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => parseProductBriefMessage(message.content)?.userIdea?.trim() || message.content)];
  const current = sources.map((value) => daySection(value, day).replace(/^[:：、，,\s]+/u, "").trim()).filter(Boolean).at(-1);
  return current ?? originalOvernightRoute(product.product, { day }) ?? "";
}

export function includeNoteCandidates(sourceText: string): string[] {
  const affirmative = sourceText.replace(/(?:但|且)?[不未]\s*(?:包含|含)/gu, "，");
  const stated = [...affirmative.matchAll(/(?<!包)(?:包含|含)[^，,。；;：:、\n【】（）()]{2,24}/gu)]
    .map((match) => match[0].trim());
  return [...new Set(stated)];
}

export function dayTitleInclusionProblem(includes: string, notes: string[]): string | undefined {
  const compact = (value: string) => value.replace(/\s+/gu, "");
  if (includes && !notes.some((note) => compact(note).includes(compact(includes)))) {
    return `含项说明须取自当天原文：${includes}`;
  }
  return undefined;
}

export function savedTitleInclusionProblem(product: ProductDetail): string | undefined {
  const { itinerary } = product.product;
  if (!Array.isArray(itinerary)) return undefined;
  for (const day of itinerary) {
    const includes = parseDayTitle(day.title).includes;
    if (!includes) continue;
    const source = itineraryDaySourceText(product, day.day);
    if (!source) continue;
    const problem = dayTitleInclusionProblem(includes, includeNoteCandidates(source));
    if (problem) return `第 ${day.day} 天${problem}`;
  }
  return undefined;
}
