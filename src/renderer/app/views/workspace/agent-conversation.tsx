// 展示运营规划对话、核验进度和录入确认。
import { operatorSmallGroupChoice } from "../../../../shared/operator-small-group";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CircleAlert, MessageCircleMore, Pause, Play, Send } from "lucide-react";
import type { AiModelCatalogs, AiProvider, ProductDetail, ProductReadiness, Settings, TrafficLineConfig, VbkApi } from "../../../../shared/contracts";
import { blockingTrafficVariants } from "../../../../shared/traffic-resource-status";
import { parseProductBriefMessage } from "../../../../shared/product-brief-message";
import { AgentInput } from "./agent-input";
import { AgentModelSelect } from "./agent-model-select";
import { AgentStageTimeline } from "./agent-stage-timeline";
import { STATUS } from "./agent-conversation-items";
import { useAgentSession } from "./use-agent-session";
import shared from "../shared.module.less";
import layout from "./layout.module.less";
import styles from "./agent-conversation.module.less";

const PHASE_NAMES: Record<string, string> = {
  saleControl: "创建草稿", basic: "基础信息", presentation: "产品展示", itinerary: "每日行程", package: "套餐",
  pricingInventory: "价格与库存", hotelResource: "住宿资源", vehicleResource: "用车资源", terms: "条款", trafficLine: "大交通", preflight: "整体核验",
};
function scopeLabel(scope: string) {
  if (scope === "vbk.review_unlock:itinerary") return "自动审核行程并解锁标签";
  if (scope === "vbk.duration_replacement") return "改天数被拒时保留旧草稿并新建产品";
  return PHASE_NAMES[scope.replace("vbk.write_phase:", "")] ?? scope;
}

function FailureNotice({ failure, disabled, busy, repairing, submitted, onRepair }: {
  failure: NonNullable<ReturnType<typeof latestAutomationFailure>>;
  disabled: boolean;
  busy: boolean;
  repairing: boolean;
  submitted: boolean;
  onRepair(): void;
}) {
  const canRepairCopy = failure.keywords.length > 0;
  const guidance = canRepairCopy
    ? "已定位到受影响的产品文案。重写时会保留行程、资源、价格和库存。"
    : failure.phase === "pricingInventory"
      ? "请在右侧补全套餐定价与班期库存，再继续录入。"
      : failure.phase === "trafficLine"
        ? "已保存的草稿会保留。请根据平台反馈修正交通套餐，再继续交通阶段。"
        : "请根据平台反馈补全对应信息，再继续录入。";
  return <section className={styles.failureNotice} role="alert" aria-label={`${failure.phaseLabel}录入受阻`}>
    <div className={styles.failureHeader}>
      <span className={styles.failureIcon} aria-hidden="true"><CircleAlert size={16} strokeWidth={2.2} /></span>
      <div className={styles.failureHeading}>
        <span>录入受阻</span>
        <strong>{failure.phaseLabel}暂未写入</strong>
      </div>
    </div>
    <div className={styles.failureFeedback}>
      <p>{failure.message}</p>
    </div>
    <div className={styles.failureGuidance}>
      <span>下一步</span>
      <p>{guidance}</p>
    </div>
    {canRepairCopy ? <div className={styles.failureRepair}>
      <span>已加入文案黑名单：{failure.keywords.join("、")}</span>
      <button type="button" className={styles.repairAction} disabled={disabled} onClick={onRepair}>
        {submitted ? "已提交重写" : busy || repairing ? "正在处理…" : "重写受影响的图文"}
      </button>
    </div> : null}
  </section>;
}

export function AgentConversation({
  product, userName, readiness, client, input, setInput, settings, modelLists, switchingModel, onModelChange, onApproved,
}: {
  product: ProductDetail;
  userName: string;
  readiness: ProductReadiness;
  client: VbkApi | undefined;
  input: string;
  setInput(value: string): void;
  settings: Settings | null;
  modelLists: AiModelCatalogs;
  switchingModel: boolean;
  onModelChange(provider: AiProvider, model: string): Promise<void>;
  onApproved(): void;
}) {
  const { snapshot, history, error, busy, run, loadHistoryPage } = useAgentSession(product.id, client);
  const viewport = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const follow = useRef(true);
  const [unseen, setUnseen] = useState(false);
  const [showAbandon, setShowAbandon] = useState(false);
  const [generateTrafficChildren, setGenerateTrafficChildren] = useState(false);
  const [routeReviewAuthorized, setRouteReviewAuthorized] = useState(true);
  const [repairingKeywords, setRepairingKeywords] = useState(false);
  const status = snapshot.run?.status;
  const running = status === "running" || status === "queued";
  const approval = snapshot.pendingApproval;
  const smallGroup = operatorSmallGroupChoice(product.product.sales);
  const itineraryReviewAuthorized = approval?.scope.includes("vbk.review_unlock:itinerary") ?? false;
  useEffect(() => { setRouteReviewAuthorized(true); setGenerateTrafficChildren(false); }, [product.id, approval?.id]);
  const request = snapshot.pendingInput;
  const events = history.events;
  const latestEvent = snapshot.events.at(-1);
  const automationFailure = latestAutomationFailure(product);
  const pausedReason = status === "paused" || status === "failed"
    ? automationFailure?.message || snapshot.events.slice().reverse().find((event) => event.type === "status" && event.data?.status === status)?.content || "可继续执行或补充要求。"
    : undefined;
  const illegalKeywordRepairRequested = events.some((event) => event.data?.illegalKeywordRepair === true);
  const illegalKeywordRepairSubmitted = illegalKeywordRepairRequested && !automationFailure?.affectedPaths.length;
  const draftKey = `agent-composer:${product.id}`;
  useEffect(() => {
    if (!input) {
      try { const saved = sessionStorage.getItem(draftKey); if (saved) setInput(saved); } catch (error) { console.warn("无法读取会话草稿。", error); }
    }
  }, [draftKey]);
  useEffect(() => { try { sessionStorage.setItem(draftKey, input); } catch (error) { console.warn("无法保存会话草稿。", error); } }, [input, draftKey]);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    if (history.page > 0) { setUnseen(true); return; }
    if (follow.current) {
      node.scrollTop = node.scrollHeight;
      if (request || approval) {
        const summary = node.querySelector<HTMLElement>('[data-agent-stage]:last-child [data-stage-summary]');
        if (summary && summary.offsetHeight > node.clientHeight) {
          node.scrollTop += summary.getBoundingClientRect().top - node.getBoundingClientRect().top;
        }
      }
    }
    else setUnseen(true);
  }, [events.length, latestEvent?.id, latestEvent?.content.length, request?.id, approval?.id, snapshot.stages?.at(-1)?.status, history.page]);
  const send = async () => {
    if (!input.trim() || busy || composing.current) return;
    const content = input.trim();
    const result = await run((agent) => agent.send(product.id, content));
    if (result) { setInput(""); follow.current = true; }
  };
  const repairIllegalKeywords = async () => {
    if (!automationFailure || busy || repairingKeywords || illegalKeywordRepairSubmitted) return;
    setRepairingKeywords(true);
    try {
      const result = await run((agent) => agent.repairIllegalKeywords(product.id, {
        content: buildIllegalKeywordRepairPrompt(automationFailure),
        keywords: automationFailure.keywords,
        affectedPaths: automationFailure.affectedPaths,
      }));
      if (result) follow.current = true;
    } finally {
      setRepairingKeywords(false);
    }
  };
  return <section className={`${layout.panel} ${styles.panel}`} aria-label="方案对话">
    <div className={layout.panelHeader}>
      <div className={layout.panelTitleRow}><strong className={layout.panelTitle}>方案协作</strong></div>
      <span className={layout.panelSubLine}>{status ? STATUS[status] : "说说你想做什么"}</span>
    </div>
    <div className={styles.status} role="status"><MessageCircleMore size={15} /><span>{running ? "小助手正在根据结果继续处理，可随时暂停或补充要求" : "在这里沟通和确认，在右侧查看结构化结果"}</span>
      {running && <button type="button" className={styles.pauseAction} disabled={busy} onClick={() => void run((agent) => agent.pause(product.id))}><Pause size={14} />暂停执行</button>}
      {(status === "paused" || status === "failed") && <button type="button" className={styles.pauseAction} disabled={busy} onClick={() => void run((agent) => agent.resume(product.id))}><Play size={14} />继续执行</button>}
    </div>
    {pausedReason && <div className={styles.pauseReason} role="status" aria-label="任务暂停原因">
      <strong>{automationFailure ? `${automationFailure.phaseLabel}未完成` : "任务暂停原因"}</strong>
      <p>{pausedReason}</p>
    </div>}
    <div className={styles.timeline} ref={viewport} role="log" aria-live="polite" onScroll={() => {
      const node = viewport.current;
      if (!node) return;
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60;
      if (follow.current) setUnseen(false);
    }}>
      {product.messages.map((message) => {
        const brief = message.role === "user" ? parseProductBriefMessage(message.content) : undefined;
        const speaker = message.role === "user" ? userName : "AI";
        const avatar = message.role === "user" ? userName.slice(0, 1) : "AI";
        const avatarClass = message.role === "user" ? styles.messageAvatar : styles.assistantAvatar;
        return <article className={styles.message} key={message.id} data-role={message.role} data-brief={brief ? "true" : undefined} aria-label={`${speaker}的消息`}>
          <span className={styles.messageIdentity} aria-hidden="true"><span className={avatarClass}>{avatar}</span></span>
          {brief ? <dl className={styles.briefFields}>
            <div><dt>目的地</dt><dd>{brief.destination}</dd></div>
            <div><dt>产品形态</dt><dd>{brief.productFormLabel}</dd></div>
            <div><dt>行程</dt><dd>{brief.days} 天 {brief.nights} 晚</dd></div>
            {brief.ideaOptimization ? <>
              <div><dt>原始想法</dt><dd>{brief.ideaOptimization.originalIdea}</dd></div>
              <div><dt>AI 版本</dt><dd>{brief.ideaOptimization.optimizedIdea}</dd></div>
              <div><dt>优化记录</dt><dd>{brief.ideaOptimization.changes.length} 项调整 · {brief.ideaOptimization.recommendations.length} 项建议</dd></div>
            </> : brief.userIdea ? <div><dt>你的想法</dt><dd>{brief.userIdea}</dd></div> : null}
          </dl> : <div className={styles.messageContent}>{message.content}</div>}
        </article>;
      })}
      {!events.length && !product.messages.length && <p className={styles.empty}>告诉我旅行安排、资源要求，或希望修改的内容。我会结合查询结果完善右侧方案，最后由你确认录入。</p>}
      {history.olderEventCount > 0 && <div className={styles.historyPager} role="status">
        <span>当前显示第 {history.page + 1}/{history.pageCount} 页；更早还有 {history.olderEventCount} 条记录。</span>
        <button type="button" onClick={() => { follow.current = false; void loadHistoryPage(Math.min(history.page + 1, history.pageCount - 1)); }}>查看更早记录</button>
      </div>}
      {history.newerEventCount > 0 && <div className={styles.historyPager} role="status">
        <span>较新 {history.newerEventCount} 条记录未在本页显示。</span>
        <button type="button" onClick={() => { follow.current = true; void loadHistoryPage(0); }}>返回最新记录</button>
      </div>}
      <AgentStageTimeline snapshot={snapshot} events={events} userName={userName} latestPage={history.page === 0}>
      {request && status === "waiting_input" && <AgentInput key={request.id} request={request} busy={busy} onSubmit={async (response) => { await run((agent) => agent.respond(product.id, response)); }} />}
      {approval?.status === "pending" && status === "waiting_approval" && <section className={styles.approval} aria-label="最终方案确认">
        <strong>确认右侧方案后开始录入</strong>
        {smallGroup !== undefined && <p className={styles.scope}>是否拼小团：{smallGroup ? "是 · 参加拼单广场 · 最大 8 人" : "否 · 普通跟团游"}</p>}
        <p className={styles.scope}>目标账号：{approval.accountKey}<br />录入范围：{approval.scope.filter(scope => scope !== "vbk.write_phase:trafficLine" || generateTrafficChildren).map(scopeLabel).join("、")}</p>
        <p className={styles.scope}>{itineraryReviewAuthorized
          ? <>本次确认：保存产品并自动审核行程，解锁全部标签；不发布{generateTrafficChildren ? "。交通子产品将按单独勾选处理。" : "、不创建交通子产品。"}</>
          : <>本次确认只保存产品草稿；不发布、不创建交通子产品。</>}</p>
        {approval.scope.includes("vbk.write_phase:trafficLine") && <label className={styles.routeReviewAuthorization}>
          <input type="checkbox" checked={generateTrafficChildren} disabled={busy} onChange={event => setGenerateTrafficChildren(event.target.checked)} />
          <span>是否生成子产品（飞机／火车套餐）；默认不创建，可稍后在第二个 tab「审查结果与 VBK 录入」创建</span>
        </label>}
        {generateTrafficChildren && approval.scope.includes("vbk.write_phase:trafficLine") && <label className={styles.routeReviewAuthorization}>
          <input type="checkbox" checked={routeReviewAuthorized} disabled={busy} onChange={event => setRouteReviewAuthorized(event.target.checked)} />
          <span>同时授权玩法线路匹配审核（飞机／火车套餐启用前置）</span>
        </label>}
        {!readiness.ready && <p role="status">本地方案尚未准备完成，不能录入：{readiness.issues.slice(0, 3).map((issue) => issue.label).join("、")}</p>}
        <div className={styles.actions}>
          <button type="button" className={shared.btn} data-variant="primary" disabled={busy || !readiness.ready} onClick={async () => {
            const result = await run((agent) => agent.approve(product.id, { approvalId: approval.id, productVersion: approval.productVersion, trafficRouteReviewAuthorized: routeReviewAuthorized, generateTrafficChildren,
              ...(itineraryReviewAuthorized ? { itineraryReviewUnlockAuthorized: true } : {}) }));
            if (result?.events.some((event) => event.type === "approval" && (event.data?.approvalId ?? (event.data?.approval as { id?: string } | undefined)?.id) === approval.id
              && (event.data?.approval as { status?: string } | undefined)?.status === "approved")) onApproved();
          }}>确认方案并录入 VBK</button>
          <button type="button" className={shared.btn} disabled={busy} onClick={async () => {
            const result = await run((agent) => agent.pause(product.id));
            if (result) document.getElementById("agent-composer")?.focus();
          }}>继续调整</button>
        </div>
      </section>}
      </AgentStageTimeline>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {automationFailure ? <FailureNotice failure={automationFailure}
        disabled={busy || repairingKeywords || illegalKeywordRepairSubmitted} busy={busy} repairing={repairingKeywords}
        submitted={illegalKeywordRepairSubmitted} onRepair={() => void repairIllegalKeywords()} /> : null}
    </div>
    {unseen && <button className={styles.newMessages} type="button" onClick={() => {
      follow.current = true; setUnseen(false);
      if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
    }}>有新消息 · 回到最新</button>}
    <div className={styles.composer}>
      <textarea id="agent-composer" aria-label="补充你的要求" placeholder="提出需求、补充文案，或继续调整右侧方案…"
        value={input} onChange={(event) => setInput(event.target.value)} rows={2} maxLength={6000}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
      <div className={styles.actions}>
        <AgentModelSelect
          settings={settings}
          modelLists={modelLists}
          disabled={busy || running}
          switching={switchingModel}
          onChange={onModelChange}
        />
        {running && <button className={shared.btn} type="button" disabled={busy} onClick={() => void run((agent) => agent.pause(product.id))}><Pause size={14} />暂停执行</button>}
        {(status === "paused" || status === "failed") && <button className={shared.btn} type="button" disabled={busy} onClick={() => void run((agent) => agent.resume(product.id))}><Play size={14} />继续执行</button>}
        {status && !["completed", "abandoned"].includes(status) && <button className={shared.btn} type="button" disabled={busy} onClick={() => setShowAbandon(!showAbandon)}>废弃任务</button>}
        <span className={styles.shortcut}>⌘ / Ctrl + Enter</span>
        <button className={shared.btn} data-variant="primary" type="button" disabled={busy || !input.trim()} onClick={() => void send()}><Send size={14} />{busy ? "提交中…" : "发送"}</button>
      </div>
      {showAbandon && <div className={styles.abandon}>废弃后保留产品和已写入的草稿，当前任务不再恢复。<button type="button" disabled={busy} onClick={async () => { await run((agent) => agent.abandon(product.id)); setShowAbandon(false); }}>确认废弃</button><button type="button" onClick={() => setShowAbandon(false)}>保留任务</button></div>}
    </div>
  </section>;
}

function latestAutomationFailure(product: ProductDetail) {
  const config = (product.product.operations as { trafficLine?: TrafficLineConfig } | undefined)?.trafficLine;
  const incomplete = blockingTrafficVariants(config, product.automation?.trafficLine);
  if (incomplete.length) {
    const reasons = [...new Set(product.automation?.trafficLine?.children
      .filter((child) => incomplete.includes(child.variant))
      .map((child) => child.failureReason?.trim()).filter(Boolean))];
    if (reasons.length) return { phaseLabel: "交通套餐", phase: "trafficLine", keywords: [], affectedPaths: [],
      message: `母产品草稿${product.status === "draft_saved" ? "已保存" : "尚未保存"}；交通套餐尚未完成。${reasons.join("；") || "尚未通过最终回读，请继续交通阶段。"}` };
  }
  if (product.status === "draft_saved" || product.automation?.status === "succeeded") return null;
  const automation = product.automation;
  const phases = Object.values(automation?.recovery?.phases ?? {})
    .filter((phase) => phase.finalError?.trim())
    .sort((a, b) => timestamp(b.attempts.at(-1)?.at) - timestamp(a.attempts.at(-1)?.at));
  const phase = phases[0];
  if (!phase?.finalError) return null;
  const keywords = extractIllegalKeywords(phase.finalError);
  return {
    phaseLabel: scopeLabel(`vbk.write_phase:${phase.phase}`),
    phase: phase.phase,
    message: phase.finalError.trim(),
    keywords,
    affectedPaths: findAffectedPresentationPaths(product.product, keywords),
  };
}

function timestamp(value: string | undefined): number {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function extractIllegalKeywords(message: string): string[] {
  const words = new Set<string>();
  const pattern = /非法关键词[：:]\s*([^，,、；;\n\r]+)/g;
  for (const match of message.matchAll(pattern)) {
    const value = match[1]?.trim();
    if (value) words.add(value);
  }
  return [...words];
}

function findAffectedPresentationPaths(product: ProductDetail["product"], keywords: string[]): string[] {
  if (!keywords.length) return [];
  const presentation = product.presentation;
  if (!presentation || typeof presentation !== "object" || Array.isArray(presentation)) return [];
  const source = presentation as Record<string, unknown>;
  const candidates: Array<[string, unknown]> = [
    ["presentation.recommendation", source.recommendation],
    ["presentation.features", source.features],
  ];
  if (source.cover && typeof source.cover === "object" && !Array.isArray(source.cover)) {
    candidates.push(["presentation.cover.description", (source.cover as Record<string, unknown>).description]);
  }
  if (Array.isArray(source.recommendations)) {
    source.recommendations.forEach((item, index) => {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        candidates.push([`presentation.recommendations.${index}.text`, (item as Record<string, unknown>).text]);
      }
    });
  }
  return candidates
    .filter(([, value]) => typeof value === "string" && keywords.some((keyword) => value.includes(keyword)))
    .map(([path]) => path);
}

function buildIllegalKeywordRepairPrompt(failure: NonNullable<ReturnType<typeof latestAutomationFailure>>): string {
  const keywords = failure.keywords.length ? failure.keywords.join("、") : "见上方错误详情";
  const paths = failure.affectedPaths.length ? failure.affectedPaths.join("、") : "presentation 中包含非法关键词的推荐语、推荐理由或产品特色字段";
  return [
    `请处理当前产品${failure.phaseLabel}录入失败。`,
    `平台返回非法关键词：${keywords}。请把这些词作为 VBK 文案黑名单，后续所有可见文案都不要再使用。`,
    `请读取当前产品，只重写这些问题字段：${paths}。不要改用户原始想法、POI 官方名称、行程顺序、资源、价格、库存或联系人。`,
    "请将修复后的 presentation 保存到本地方案，并检查重写结果不再包含上述非法关键词；先不要直接录入 VBK，完成后在对话中说明改了哪些字段，等待我确认后再继续录入。",
  ].join("\n");
}
