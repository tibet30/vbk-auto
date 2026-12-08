// 读取 AI 逐日路线结构里标为 place（城市落脚、中转、接送点）的节点名，供投影与输入合同判定哪些名称不是景点。
import { constraintUserIdea } from "../../shared/product-idea-optimization.js";
import { mergedDailyRouteSources } from "../agent/daily-route-source.js";
import { readStored, routeFingerprint } from "./daily-route-structure.js";

const squash = (value: string) => value.replace(/\s+/gu, "");

export function storedPlaceNodeNames(product: Record<string, unknown>, day?: number): Set<string> {
  const stored = readStored(product);
  if (!stored) return new Set();
  const basic = product.basicInfo && typeof product.basicInfo === "object" && !Array.isArray(product.basicInfo)
    ? product.basicInfo as Record<string, unknown> : {};
  const sources = mergedDailyRouteSources(constraintUserIdea(basic));
  if (!sources.length || stored.fingerprint !== routeFingerprint(sources)) return new Set();
  const nodes = stored.days.flatMap((entry) => entry.nodes);
  const scoped = day === undefined ? nodes : (stored.days.find((entry) => Number(entry.day) === day)?.nodes ?? []);
  const attractions = new Set(nodes.filter((node) => node.kind !== "place").map((node) => squash(node.name)));
  return new Set(scoped.filter((node) => node.kind === "place").map((node) => squash(node.name))
    .filter((name) => !attractions.has(name)));
}
