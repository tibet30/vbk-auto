// 设置页管理本地偏好、可选个人同步和团队自动复盘概览。
import React, { useEffect, useId, useRef, useState } from "react";
import { BookOpen, ChevronDown, ChevronUp } from "lucide-react";
import type { ProductSummary, UserMemory } from "../../../../shared/contracts.js";
import { api } from "../../helpers/constants.js";
import shared from "../shared.module.less";
import preference from "./preference-block.module.less";
import styles from "./memory-block.module.less";
import { readCaptureSetting, readMemoryPage, type MemoryAction, type MemoryPage } from "./memory-management.js";
import { useMemoryCloud } from "./memory-cloud-state.js";
import { MemorySync } from "./memory-sync.js";
import { TeamMemory } from "./memory-team.js";

type Products = readonly Pick<ProductSummary, "id" | "name">[];
const button = `${shared.btn} ${shared.btnSm}`;
const statusText: Record<UserMemory["status"], string> = {
  active: "已启用", inactive: "已停用", pending: "待确认", archived: "已归档", superseded: "已替换",
};

function memoryApi() {
  const memory = api()?.memory;
  if (!memory) throw new Error("记忆服务尚未就绪，请重启应用后重试。");
  return memory;
}

export function MemoryBlock({ products = [], accountId }: { products?: Products; accountId?: number }) {
  const cloud = useMemoryCloud(accountId);
  const [changing, setChanging] = useState(false);
  const cloudBusy = cloud.pending !== null;
  const [expanded, setExpanded] = useState(false);
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(true);
  const [error, setError] = useState("");
  const pending = useRef(false);

  const refresh = async (value?: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      setEnabled(await readCaptureSetting(memoryApi(), value));
    } catch (reason) {
      setEnabled(undefined);
      setError(reason instanceof Error ? reason.message : "无法读取最新记忆设置。");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  useEffect(() => { void refresh(); }, []);

  const Chevron = expanded ? ChevronUp : ChevronDown;
  return <section className={preference.block} aria-labelledby="memory-title">
    <div className={preference.heading}>
      <span className={preference.icon}><BookOpen size={18} aria-hidden="true" /></span>
      <div className={preference.headingBody}>
        <h2 id="memory-title">智能体记忆</h2>
        <p>当前账号「记住以后标题简短些」 · 当前产品「记住这个产品节奏慢一些」</p>
      </div>
      <button type="button" className={button} aria-expanded={expanded} aria-controls="memory-list" disabled={changing}
        onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起记忆" : "管理记忆"}<Chevron size={14} aria-hidden="true" />
      </button>
    </div>
    <div className={`${preference.settingRow} ${styles.capture}`}>
      <div className={preference.settingCopy}>
        <strong>保存明确要求记住的偏好</strong>
        <span>适用于创建产品时填写的想法和对话。关闭后仍会使用已启用的记忆。</span>
      </div>
      {error ? <button type="button" className={button} onClick={() => void refresh()}>重新读取</button>
        : <>
          <span className={styles.state} role="status">{saving ? "更新中…" : enabled ? "已开启" : "已关闭"}</span>
          <button type="button" className={preference.switch} role="switch" aria-checked={enabled === true}
            aria-label="保存明确要求记住的偏好" data-checked={enabled} disabled={saving}
            onClick={() => void refresh(!enabled)}><span /></button>
        </>}
    </div>
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div id="memory-list" hidden={!expanded}>{expanded && <MemoryList products={products} key={cloud.localRevision} syncEnabled={cloud.view?.enabled}
      disabled={cloudBusy} onChanging={setChanging} onChanged={() => void cloud.run({ action: "status" })} />}</div>
    {cloud.view ? <>
      <MemorySync run={cloud.run} view={cloud.view} busy={cloudBusy || changing} pending={cloud.pending} error={cloud.syncError} />
      <TeamMemory run={cloud.run} view={cloud.view} busy={cloudBusy || changing} error={cloud.teamError} />
    </> : cloud.syncError ? <div className={styles.row}>
      <p role="alert" className={styles.error}>{cloud.syncError}</p>
      <button className={button} type="button" disabled={cloudBusy}
        onClick={() => void cloud.run({ action: "status" })}>重新读取同步状态</button>
    </div> : <p role="status" className={styles.hint}>正在读取同步设置…</p>}
  </section>;
}

function MemoryList({ products, disabled, onChanging, onChanged, syncEnabled }: {
  products: Products;
  disabled: boolean;
  syncEnabled?: boolean;
  onChanging(changing: boolean): void;
  onChanged(): void;
}) {
  const [page, setPage] = useState<MemoryPage>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [confirmId, setConfirmId] = useState<string>();
  const [notice, setNotice] = useState("");
  const pending = useRef(false);

  const load = async (index: number, action?: MemoryAction) => {
    if (pending.current) return;
    pending.current = true;
    if (action) onChanging(true);
    setBusy(true);
    setError("");
    setConfirmId(undefined);
    setNotice("");
    try {
      const next = await readMemoryPage(memoryApi(), index, action);
      setPage(next);
      if (action) setNotice({ enable: "记忆已启用。", disable: "记忆已停用。", delete: "记忆已删除。" }[action.type]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取最新记忆，请重试。");
      setPage(undefined);
    } finally {
      pending.current = false;
      setBusy(false);
      if (action) {
        onChanging(false);
        onChanged();
      }
    }
  };
  useEffect(() => { void load(0); }, []);

  if (error) return <div className={styles.row}>
    <p className={styles.error} role="alert">{error}</p>
    <button type="button" className={button} onClick={() => void load(0)}>重新读取</button>
  </div>;
  if (!page) return <p className={styles.hint} role="status">正在读取记忆…</p>;

  const names = new Map(products.map((product) => [product.id, product.name]));
  return <div aria-busy={busy}>
    {notice && <p className={styles.hint} role="status">{notice}</p>}
    {page.memories.length === 0 && <p className={styles.hint}>还没有保存的记忆。</p>}
    <ul className={styles.list} aria-label="当前账号的记忆">
      {page.memories.map((memory) => <MemoryRow key={memory.id} memory={memory} productName={names.get(memory.scopeKey)}
        busy={busy || disabled} confirming={confirmId === memory.id} onConfirm={setConfirmId} syncEnabled={syncEnabled}
        onAction={(action) => void load(page.index, action)} />)}
    </ul>
    {(page.index > 0 || page.hasMore) && <div className={styles.pager}>
      <button type="button" className={button} disabled={busy || page.index === 0}
        onClick={() => void load(page.index - 1)}>上一页</button>
      <span>第 {page.index + 1} 页</span>
      <button type="button" className={button} disabled={busy || !page.hasMore}
        onClick={() => void load(page.index + 1)}>下一页</button>
    </div>}
  </div>;
}

export function MemoryRow({ memory, productName, busy, confirming, onConfirm, onAction, syncEnabled }: {
  memory: UserMemory;
  productName?: string;
  busy: boolean;
  confirming: boolean;
  syncEnabled?: boolean;
  onConfirm(id?: string): void;
  onAction(action: MemoryAction): void;
}) {
  const { id, status } = memory;
  const description = useId();
  const excluded = memory.redacted ? "敏感内容 · 不用于对话" : memory.kind === "inferred" ? "推断 · 不用于对话" : "";
  const active = !excluded && status === "active";
  return <li className={styles.row}>
    <div className={styles.body} id={description}>
      <div className={styles.meta}>
        <span className={shared.state} data-state={active ? "confirmed" : undefined}>{excluded || statusText[status]}</span>
        <span>{memory.scopeType === "global" ? "全局" : `仅限产品 · ${productName || memory.scopeKey}`}</span>
      </div>
      <p>{memory.redacted ? "内容已隐藏" : memory.content}</p>
      {confirming && <span className={styles.error} role="alert">
        {syncEnabled && memory.scopeType === "global" && !excluded && "同步后其他设备也会删除这条记忆。"}
        删除后无法恢复，确认删除这条记忆？
      </span>}
    </div>
    <div className={shared.btnRow} role="group" aria-labelledby={description}>
      {confirming ? <>
        <button type="button" disabled={busy} className={button} data-variant="danger-solid"
          onClick={() => onAction({ type: "delete", id })}>确认删除</button>
        <button type="button" disabled={busy} className={button} onClick={() => onConfirm()}>取消</button>
      </> : <>
        {!excluded && (active || status === "inactive") && <button type="button" disabled={busy} className={button}
          onClick={() => onAction({ type: active ? "disable" : "enable", id })}>{active ? "停用" : "启用"}</button>}
        <button type="button" disabled={busy} className={button} data-variant="danger"
          onClick={() => onConfirm(id)}>删除</button>
      </>}
    </div>
  </li>;
}
