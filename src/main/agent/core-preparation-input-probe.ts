// 准备循环里的输入探测决策：输入变了先探测，探测出问题就带建议向用户提问，同一输入状态只问一次；问过之后用户每发一条新消息重新只读探测一次。
import type { AgentQuestion, AgentSnapshot, ProductDetail } from "../../shared/contracts.js";
import { probeFingerprint } from "../planning/input-probe/inputs.js";
import { inputProbeQuestions, inputProbeState, readInputProbeReport } from "../planning/input-probe/gaps.js";
import type { AgentCoreDependencies } from "./types.js";

export type InputProbeDecision =
  | { kind: "probeInputs"; fingerprint: string }
  | { kind: "askInputProbe"; fingerprint: string; questions: AgentQuestion[] }
  | { kind: "pause"; reason: string };

export function inputProbeDecision(
  deps: AgentCoreDependencies,
  product: ProductDetail,
  snapshot: AgentSnapshot,
): InputProbeDecision | undefined {
  if (!deps.probeInputs) return undefined;
  const fingerprint = probeFingerprint(product.product);
  const runEvents = snapshot.events.filter((event) => event.runId === snapshot.run?.id);
  const state = inputProbeState(product.product);
  if (state === "clean") return undefined;
  if (state === "missing") {
    const attempted = runEvents.some((event) => event.type === "status" && event.data?.inputProbeFingerprint === fingerprint);
    return attempted ? undefined : { kind: "probeInputs", fingerprint };
  }
  const asked = runEvents.some((event) => event.type === "tool_call" && event.data?.inputProbeInput === true
    && event.data?.inputProbeFingerprint === fingerprint);
  const report = readInputProbeReport(product.product)!;
  const lastIndex = (match: (event: AgentSnapshot["events"][number]) => boolean) => runEvents.reduce((last, event, index) => (match(event) ? index : last), -1);
  const lastProbe = lastIndex((event) => event.type === "status" && event.data?.inputProbeFingerprint === fingerprint);
  const lastUser = lastIndex((event) => event.type === "user" && event.data?.requestId === undefined);
  if (asked && lastUser > lastProbe) return { kind: "probeInputs", fingerprint };
  if (!asked) return { kind: "askInputProbe", fingerprint, questions: inputProbeQuestions(report) };
  const problems = report.findings.map((finding) => finding.problem).join("；");
  return { kind: "pause", reason: `输入核验未通过，且当前输入没有变化：${problems}。请在产品里修改这些输入后继续。` };
}
