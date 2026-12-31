// 输入探测的运行时：用已登录的 VBK 会话只读探测并把报告存进产品诊断，再把用户选中的建议写回产品输入。
import type { MainIpcContext } from "../../ipc/context.js";
import type { AgentCoreDependencies } from "../types.js";
import { productNotFound } from "../../infrastructure/db-errors.js";
import { getVbkRequestPage } from "../../infrastructure/vbk-request-page.js";
import { probeProductInputs } from "../../planning/input-probe/probe.js";
import { vbkInputProbeRemote } from "./input-probe-remote.js";
import { inputProbeState, findInputProbeSuggestion, readInputProbeReport } from "../../planning/input-probe/gaps.js";
import { applyInputProbePatch, autoFixNotice } from "../../planning/input-probe/patch.js";
import type { InputProbeAssist } from "../../planning/input-probe/types.js";
import { splitCountryFromPlace } from "../../minimax/place-split.js";
import type { AiUsageEvent } from "../../../shared/contracts-ai-usage.js";
import { pickVbkCity } from "../../minimax/city-pick.js";
import { MiniMaxServiceError } from "../../minimax/minimax-constants.js";
import { aiProviderConfig } from "../../../shared/ai-provider-config.js";
import { recordAgentUsage } from "../integration-usage.js";

type Json = Record<string, any>;
type Selection = Parameters<NonNullable<AgentCoreDependencies["prepareUserInstruction"]>>[2];

async function aiConfig(context: MainIpcContext) {
  const settings = context.getSettings();
  const profile = aiProviderConfig(settings, settings.aiProvider);
  return { apiKey: await context.apiKey(settings.aiProvider), baseUrl: profile.baseUrl, model: profile.model, provider: settings.aiProvider };
}

function probeAssist(context: MainIpcContext, localProductId: string, productName: string | undefined): InputProbeAssist {
  const usage = { localProductId, productName, onEvent: (event: AiUsageEvent) => recordAgentUsage(context.db, localProductId, event) };
  const unavailable = (error: unknown) => {
    if (error instanceof MiniMaxServiceError) return undefined;
    throw error;
  };
  return {
    pick: async ({ subject, userIdea, candidates }) => pickVbkCity(await aiConfig(context), {
      field: subject.field, value: subject.value, userIdea, candidates, usage,
    }).catch(unavailable),
    splitProvince: async (request) => splitCountryFromPlace(await aiConfig(context), { ...request, usage }).catch(unavailable),
  };
}

export async function probeInputsForProduct(context: MainIpcContext, localProductId: string): Promise<string[]> {
  const current = context.db.getProduct(localProductId);
  if (!current) throw productNotFound(localProductId);
  const product = current.product as Json;
  const assist = probeAssist(context, localProductId, current.name);
  const report = await context.productWorkflows.runVbkPageExclusive(async () =>
    probeProductInputs(vbkInputProbeRemote(await getVbkRequestPage(context.browser), product), product, new Date(), assist));
  const repaired = report.autoFixes.reduce((value, fix) => applyInputProbePatch(value, fix.patch), product);
  const next = { ...repaired, diagnostics: { ...repaired.diagnostics, inputProbe: report } };
  const saved = context.productMutations.commands.mergeChanges(localProductId, current, next as never, "resource",
    { status: current.status, notify: false });
  if (report.autoFixes.length) context.emitProduct(saved);
  return report.autoFixes.map(autoFixNotice);
}

export function applyInputProbeAnswers(context: MainIpcContext, localProductId: string, selection: Selection): boolean {
  let current = context.db.getProduct(localProductId);
  if (!current) throw productNotFound(localProductId);
  if (inputProbeState(current.product) !== "blocked") return false;
  const report = readInputProbeReport(current.product);
  let changed = false;
  for (const question of selection?.selectedQuestions ?? []) {
    const suggestion = report && findInputProbeSuggestion(report, question.id, question.selectedLabel);
    if (!suggestion) continue;
    current = context.productMutations.commands.mergeChanges(localProductId, current, applyInputProbePatch(current.product, suggestion.patch), "user", {
      status: current.status, expectedVersion: current.productJsonVersion, allowMeetingCityCorrection: true,
      ...(suggestion.patch.kind === "selectCity" ? { operatorCitySelection: true } : {}),
    });
    changed = true;
  }
  if (changed) context.emitProduct(current);
  return changed;
}
