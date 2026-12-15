// 解析和验证按天排列的原始路线、行政地点与住宿信息。
import { toWritableAdministrativeCityName } from "../../shared/region-overrides.js";
import { createHash } from "node:crypto";
import type { LockedItineraryDay } from "../../shared/contracts-preparation.js";
import { constraintUserIdea } from "../../shared/product-idea-optimization.js";
import { isReplayDataMissing } from "../infrastructure/replay-data-error.js";
import { mergedDailyRouteSources, type DailyRouteSource } from "../agent/daily-route-source.js";

export type DailyRouteNodeKind = "attraction" | "place" | "highlight";

export interface DailyRouteNode {
  name: string;
  kind: DailyRouteNodeKind;
  relation?: "or";
}

export interface DailyRouteOvernight { name: string }

export interface DailyRouteStructure {
  version: 1 | 2;
  fingerprint: string;
  days: Array<{ day: number; nodes: DailyRouteNode[]; overnight?: DailyRouteOvernight }>;
}

export interface DailyRouteStructureRequest {
  days: DailyRouteSource[];
  rejectedReason?: string;
}

export type DailyRouteStructureGenerator = (request: DailyRouteStructureRequest) => Promise<Array<{
  day: number;
  nodes: Array<{ name: string; kind: string; relation?: string }>;
  overnight?: string;
}>>;

const KINDS = new Set<string>(["attraction", "place", "highlight"]);

export function dailyRouteAlternativeGroups(days: DailyRouteStructure["days"]): Array<{ day: number; names: string[] }> {
  return days.flatMap((entry) => {
    const groups: Array<{ day: number; names: string[] }> = [];
    let run: string[] = [];
    for (const node of [...entry.nodes, { name: "", relation: undefined }]) {
      if (node.relation === "or") { run.push(node.name); continue; }
      if (run.length > 1) groups.push({ day: entry.day, names: run });
      run = [];
    }
    return groups;
  });
}

function alternativeGroupProblem(source: string, nodes: DailyRouteNode[]): string | undefined {
  const groups: Array<{ first: string; last: string; size: number }> = [];
  let run: DailyRouteNode[] = [];
  for (const node of [...nodes, { name: "", kind: "place" as const, relation: undefined }]) {
    if (node.relation === "or") { run.push(node); continue; }
    if (run.length) groups.push({ first: run[0]!.name, last: run[run.length - 1]!.name, size: run.length });
    run = [];
  }
  for (const group of groups) {
    if (group.size < 2) return `候选「${group.first}」必须与同组候选相邻成组，至少两项。`;
    const first = squash(group.first);
    const start = source.indexOf(first);
    const end = source.indexOf(squash(group.last), start + first.length);
    if (start < 0 || end < 0) return `候选「${group.first}」「${group.last}」没有按原文顺序相邻出现。`;
    const between = source.slice(start + first.length, end);
    const lastEnd = end + squash(group.last).length;
    const marker = /(?:或者|或|二选一|多选一|任选其一|任选|\/|／)/u;
    const betweenMarker = /^[\s、，,·|｜/／（）()\-—–]*(?:或者|或|二选一|多选一|任选其一|任选|\/|／)?[\s、，,·|｜/／（）()\-—–]*$/u;
    const tail = source.slice(lastEnd).split(/[。；;\n（）()]/u)[0]!.slice(0, 12);
    const head = source.slice(0, start).split(/[（(）)，,、。；;\n]/u).at(-1)!.slice(-12);
    const betweenHasMarker = marker.test(between) && betweenMarker.test(between);
    if (!betweenHasMarker && !marker.test(tail) && !marker.test(head)) {
      return `候选「${group.first}」「${group.last}」附近原文没有选择标记（或/二选一/任选其一）。`;
    }
  }
  return undefined;
}

export function routeFingerprint(sources: readonly DailyRouteSource[]): string {
  return createHash("sha256").update(JSON.stringify(sources.map((item) => [item.day, item.text]))).digest("hex");
}

const squash = (value: string) => value.replace(/\s+/gu, "");

const LODGING_ACTION_NODE = /^(?:入住|住宿|住(?!宿)|宿(?!州|迁|松))\S{2,}/u;

const ORIGIN_PLACEHOLDER_NODE = /^(?:出发地|客源地)$/u;

function isNonRouteNode(node: { name: string }): boolean {
  const name = node.name.trim();
  return LODGING_ACTION_NODE.test(name) || ORIGIN_PLACEHOLDER_NODE.test(name);
}

export function dailyRouteStructureProblem(
  sources: readonly DailyRouteSource[],
  days: DailyRouteStructure["days"],
): string | undefined {
  const expected = sources.map((item) => item.day);
  const actual = days.map((item) => item.day);
  if (expected.join(",") !== actual.join(",")) {
    return `天序必须恰好为 ${expected.join("、")}，实际为 ${actual.join("、") || "空"}。`;
  }
  let anyNode = false;
  for (const entry of days) {
    const source = squash(sources.find((item) => item.day === entry.day)?.text ?? "");
    const missing = entry.nodes.find((node) => !source.includes(squash(node.name)));
    if (missing) return `第 ${entry.day} 天节点「${missing.name}」没有逐字出现在当天原文中。`;
    const bad = entry.nodes.find((node) => node.name.trim().length < 2 || node.name.length > 20);
    if (bad) return `第 ${entry.day} 天节点「${bad.name}」长度必须为 2-20 个字符。`;
    const orProblem = alternativeGroupProblem(source, entry.nodes);
    if (orProblem) return `第 ${entry.day} 天二选一${orProblem}`;
    const overnight = entry.overnight?.name?.trim();
    if (entry.overnight && !overnight) return `第 ${entry.day} 天住宿地不能为空。`;
    if (overnight) {
      if (overnight.length < 2 || overnight.length > 20) return `第 ${entry.day} 天住宿地「${overnight}」长度必须为 2-20 个字符。`;
      if (isNonRouteNode({ name: overnight })) return `第 ${entry.day} 天住宿地「${overnight}」是住宿动作短语，不是地名。`;
      if (!source.includes(squash(overnight))) return `第 ${entry.day} 天住宿地「${overnight}」没有逐字出现在当天原文中。`;
    }
    if (entry.nodes.length) anyNode = true;
  }
  if (!anyNode) return "AI 没有给出任何路线节点，不能把它当成已读懂的原路线。";
  return undefined;
}

function normaliseDays(raw: Awaited<ReturnType<DailyRouteStructureGenerator>>): DailyRouteStructure["days"] {
  return raw.map((entry) => {
    const seen = new Set<string>();
    const nodes: DailyRouteNode[] = [];
    const expanded = entry.nodes.flatMap(node => {
      const pair = /^(钟楼|钟塔|大教堂|市政厅)[与和](钟楼|钟塔|大教堂|市政厅)$/u.exec(node.name);
      return pair && !normaliseRelation(node.relation)
        ? pair.slice(1).map(name => ({ ...node, name, kind: "attraction" })) : [node];
    });
    for (const node of expanded) {
      const name = String(node.name ?? "").trim();
      const key = squash(name);
      if (!name || seen.has(key) || !KINDS.has(node.kind) || isNonRouteNode({ name })) continue;
      seen.add(key);
      const relation = normaliseRelation(node.relation);
      nodes.push({ name, kind: node.kind as DailyRouteNodeKind, ...(relation ? { relation } : {}) });
    }
    for (const [index, node] of nodes.entries()) {
      const next = nodes[index + 1];
      if (!node.relation && !next?.relation && next?.name === node.name + "湖"
        && toWritableAdministrativeCityName(node.name) !== node.name) node.kind = "place";
    }
    const overnight = String(entry.overnight ?? "").trim();
    return { day: Number(entry.day), nodes, ...(overnight ? { overnight: { name: overnight } } : {}) };
  }).sort((left, right) => left.day - right.day);
}

export async function structureDailyRoute(args: {
  userIdea: string;
  generate: DailyRouteStructureGenerator;
  onWarning?: (message: string) => void;
}): Promise<DailyRouteStructure | undefined> {
  const sources = mergedDailyRouteSources(args.userIdea);
  if (!sources.length) return undefined;
  let rejectedReason: string | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const days = normaliseDays(await args.generate({ days: [...sources], ...(rejectedReason ? { rejectedReason } : {}) }));
      rejectedReason = dailyRouteStructureProblem(sources, days);
      if (!rejectedReason) return { version: 2, fingerprint: routeFingerprint(sources), days };
    } catch (error) {
      if (isReplayDataMissing(error)) throw error;
      args.onWarning?.(`AI 逐日路线结构化失败，回退规则解析：${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }
  args.onWarning?.(`AI 逐日路线结构化未通过校验，回退规则解析：${rejectedReason}`);
  return undefined;
}

export function readStored(product: Record<string, unknown>): DailyRouteStructure | undefined {
  const diagnostics = product.diagnostics;
  const raw = diagnostics && typeof diagnostics === "object" && !Array.isArray(diagnostics)
    ? (diagnostics as Record<string, unknown>).dailyRouteStructure
    : undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const stored = raw as Record<string, unknown>;
  if ((stored.version !== 1 && stored.version !== 2) || !Array.isArray(stored.days)) return undefined;
  const days = stored.days.flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const entry = value as Record<string, unknown>;
    const day = Number(entry.day);
    if (!Number.isInteger(day) || day <= 0) return [];
    const nodes = (Array.isArray(entry.nodes) ? entry.nodes : []).flatMap((item): DailyRouteNode[] => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const node = item as Record<string, unknown>;
      const name = typeof node.name === "string" ? node.name.trim() : "";
      if (!name || !KINDS.has(String(node.kind))) return [];
      const relation = normaliseRelation(node.relation);
      return [{ name, kind: node.kind as DailyRouteNodeKind, ...(relation ? { relation } : {}) }];
    });
    const overnight = normaliseOvernight(entry.overnight);
    return [{ day, nodes, ...(overnight ? { overnight } : {}) }];
  });
  return {
    version: stored.version as 1 | 2,
    fingerprint: typeof stored.fingerprint === "string" ? stored.fingerprint : "",
    days,
  };
}

function normaliseRelation(value: unknown): "or" | undefined {
  if (typeof value !== "string") return undefined;
  return /^(?:or|或|二选一|任选其一|either)$/iu.test(value.trim()) ? "or" : undefined;
}

function normaliseOvernight(value: unknown): DailyRouteOvernight | undefined {
  const name = typeof value === "string" ? value.trim()
    : value && typeof value === "object" && !Array.isArray(value) && typeof (value as { name?: unknown }).name === "string"
      ? (value as { name: string }).name.trim()
      : "";
  return name ? { name } : undefined;
}

export function structuredOvernightName(product: Record<string, unknown>, day: number): string | undefined {
  const stored = readStored(product);
  if (!stored) return undefined;
  const basic = product.basicInfo && typeof product.basicInfo === "object" && !Array.isArray(product.basicInfo)
    ? product.basicInfo as Record<string, unknown> : {};
  const sources = mergedDailyRouteSources(constraintUserIdea(basic));
  if (!sources.length || stored.fingerprint !== routeFingerprint(sources)) return undefined;
  return stored.days.find((entry) => Number(entry.day) === Number(day))?.overnight?.name?.trim() || undefined;
}

export function storedRouteNodeNames(product: Record<string, unknown>): Map<number, string[]> {
  const names = new Map<number, string[]>();
  const stored = readStored(product);
  if (!stored) return names;
  const basic = product.basicInfo && typeof product.basicInfo === "object" && !Array.isArray(product.basicInfo)
    ? product.basicInfo as Record<string, unknown> : {};
  const sources = mergedDailyRouteSources(constraintUserIdea(basic));
  if (!sources.length || stored.fingerprint !== routeFingerprint(sources)) return names;
  if (dailyRouteStructureProblem(sources, stored.days)) return names;
  for (const entry of stored.days) {
    const source = squash(sources.find((item) => item.day === entry.day)?.text ?? "");
    const nodes = entry.nodes.filter((node) => !isNonRouteNode(node));
    const ordered = nodes
      .filter((node, index) => !(node.kind === "place" && index === nodes.length - 1
        && isClosingNode(source, node.name)))
      .map((node) => node.name);
    if (ordered.length) names.set(Number(entry.day), ordered);
  }
  return names;
}

function isClosingNode(source: string, name: string): boolean {
  const keyword = squash(name);
  const at = source.lastIndexOf(keyword);
  if (at < 0) return false;
  return /^(?:结束行程|散团|返程|送站|送机)/u.test(source.slice(at + keyword.length, at + keyword.length + 6));
}

export function structuredAlternativeGroups(product: Record<string, unknown>): Array<{ day: number; names: string[] }> {
  const stored = readStored(product);
  if (!stored) return [];
  const basic = product.basicInfo && typeof product.basicInfo === "object" && !Array.isArray(product.basicInfo)
    ? product.basicInfo as Record<string, unknown> : {};
  const sources = mergedDailyRouteSources(constraintUserIdea(basic));
  if (!sources.length || stored.fingerprint !== routeFingerprint(sources)) return [];
  if (dailyRouteStructureProblem(sources, stored.days)) return [];
  return dailyRouteAlternativeGroups(stored.days);
}

export function storedDailyRouteOrder(product: Record<string, unknown>, userIdea: string): LockedItineraryDay[] | undefined {
  const stored = readStored(product);
  if (!stored) return undefined;
  const sources = mergedDailyRouteSources(userIdea);
  if (!sources.length || stored.fingerprint !== routeFingerprint(sources)) return undefined;
  if (dailyRouteStructureProblem(sources, stored.days)) return undefined;
  const rows = stored.days.flatMap((entry) => {
    const nodes = entry.nodes.filter((node) => !isNonRouteNode(node));
    const attractions = nodes.filter((node) => node.kind === "attraction");
    const spots = (attractions.length ? attractions : nodes.filter((node) => node.kind === "place")).map((node) => node.name);
    const unorderedSpots = nodes.filter((node) => node.kind === "highlight").map((node) => node.name)
      .filter((name) => !spots.includes(name));
    return spots.length || unorderedSpots.length
      ? [{ day: entry.day, spots, ...(unorderedSpots.length ? { unorderedSpots } : {}) }] : [];
  });
  return rows.length ? rows : undefined;
}

export function needsDailyRouteStructure(product: Record<string, unknown>, userIdea: string): boolean {
  if (!mergedDailyRouteSources(userIdea).length) return false;
  if (!storedDailyRouteOrder(product, userIdea)) return true;
  const stored = readStored(product);
  const nights = Number((product.basicInfo as Record<string, unknown> | undefined)?.nights ?? 0);
  return Boolean(stored && stored.version === 1 && nights > 0);
}
