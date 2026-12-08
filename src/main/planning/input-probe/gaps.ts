// 把输入探测报告转成准备阶段的缺项与向用户提问的问题；指纹与当前输入不一致的报告视为过期，不拦截。
import type { AgentQuestion } from "../../../shared/contracts-agent.js";
import type { PreparationGap } from "../../../shared/contracts-preparation.js";
import { probeFingerprint } from "./inputs.js";
import type { InputProbeFinding, InputProbeReport } from "./types.js";

type Json = Record<string, unknown>;

const QUESTION_PREFIX = "inputProbe:";
export const KEEP_AS_IS_LABEL = "保持原样，我自己去修改输入";

export function readInputProbeReport(product: Json): InputProbeReport | undefined {
  const diagnostics = product.diagnostics;
  const raw = diagnostics && typeof diagnostics === "object" ? (diagnostics as Json).inputProbe : undefined;
  if (!raw || typeof raw !== "object" || (raw as Json).version !== 1 || !Array.isArray((raw as Json).findings)) return undefined;
  return raw as InputProbeReport;
}

export type InputProbeState = "missing" | "clean" | "blocked";

export function inputProbeState(product: Json): InputProbeState {
  const report = readInputProbeReport(product);
  if (!report || report.fingerprint !== probeFingerprint(product)) return "missing";
  return report.findings.length ? "blocked" : "clean";
}

export function inputProbeGaps(product: Json): PreparationGap[] {
  if (inputProbeState(product) !== "blocked") return [];
  return readInputProbeReport(product)!.findings.map((finding) => ({
    code: finding.stage === "foundation" ? "foundation" as const : "validation" as const,
    label: `输入核验：${finding.field}`,
    detail: `${finding.problem}${finding.suggestions.length ? `；建议：${finding.suggestions.map((item) => item.label).join("；")}` : "；VBK 里没有找到合适的候选，请换一个写法"}`,
    stage: finding.stage,
    node: finding.stage === "foundation" ? "skeleton" as const : "finalValidation" as const,
  }));
}

export function inputProbeQuestions(report: InputProbeReport): AgentQuestion[] {
  return report.findings.map((finding: InputProbeFinding) => ({
    id: `${QUESTION_PREFIX}${finding.id}`,
    label: `${finding.problem}。要怎么处理？`,
    kind: "single" as const,
    required: true,
    options: [
      ...finding.suggestions.map((suggestion, index) => ({ id: `suggestion-${index}`, label: suggestion.label })),
      { id: "keep", label: KEEP_AS_IS_LABEL },
    ],
  }));
}

export function findInputProbeSuggestion(report: InputProbeReport, questionId: string, selectedLabel: string) {
  if (!questionId.startsWith(QUESTION_PREFIX)) return undefined;
  const finding = report.findings.find((item) => item.id === questionId.slice(QUESTION_PREFIX.length));
  return finding?.suggestions.find((suggestion) => suggestion.label === selectedLabel);
}
