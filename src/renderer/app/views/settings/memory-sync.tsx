// 展示本人跨设备同步的范围、回读状态及逐条冲突选择。
import React, { useState } from "react";
import { Cloud, RefreshCw } from "lucide-react";
import type { MemoryConflict } from "../../../../shared/contracts-cloud-memory.js";
import { formatUpdatedAt } from "../../helpers/constants.js";
import shared from "../shared.module.less";
import styles from "./memory-cloud.module.less";
import type { CloudPanelProps } from "./memory-cloud-state.js";

const button = `${shared.btn} ${shared.btnSm}`;

export function MemorySync({ view, error, busy, pending, run }: CloudPanelProps) {
  const [confirm, setConfirm] = useState(false);
  const message = error || view.error;
  const enable = async () => {
    if (await run({ action: "configure", enabled: true })) setConfirm(false);
  };
  const syncing = pending === "sync" || pending === "configure" || pending === "resolve";
  return <section className={styles.section} aria-label="个人云端记忆" aria-busy={syncing}>
    <div className={styles.row}>
      <div className={styles.copy}>
        <h3><Cloud size={15} aria-hidden="true" />个人偏好跨设备同步
          <span className={shared.state} data-state={view.enabled ? "confirmed" : undefined}>
            {view.enabled ? "已开启" : "仅本机"}
          </span>
        </h3>
        <p>仅同步当前账号明确保存的非敏感全局偏好及启停、删除操作。不上传产品记忆、聊天或来源记录。</p>
        {syncing ? <p role="status">正在更新同步状态…</p> : view.enabled && <p role="status">
          {view.lastSyncAt ? `上次同步 ${formatUpdatedAt(view.lastSyncAt)}` : "尚未完成首次同步"}
          {view.pending > 0 && ` · ${view.pending} 条待同步`}
        </p>}
      </div>
      <div className={shared.btnRow}>
        {view.enabled ? <>
          <button type="button" className={button} disabled={busy} onClick={() => void run({ action: "sync" })}>
            <RefreshCw aria-hidden="true" size={13} />立即同步
          </button>
          <button type="button" className={button} disabled={busy}
            onClick={() => void run({ action: "configure", enabled: false })}>关闭同步</button>
        </> : !confirm && <button type="button" className={button} disabled={busy}
          onClick={() => setConfirm(true)}>开启同步</button>}
      </div>
    </div>
    {confirm && !view.enabled && <div className={styles.review}>
      <p>开启后会上传符合条件的已有偏好，并下载本账号的云端记忆。关闭同步会保留云端副本。</p>
      <div className={shared.btnRow}>
        <button type="button" className={button} disabled={busy} onClick={() => setConfirm(false)}>取消</button>
        <button type="button" className={button} disabled={busy} data-variant="primary" onClick={() => void enable()}>确认开启</button>
      </div>
    </div>}
    {message && !syncing && <p role="alert" className={styles.error}>{message}</p>}
    {view.enabled && view.conflicts.length > 0 && <div className={styles.conflicts}>
      <strong>{view.conflicts.length} 条记忆需要选择版本</strong>
      {view.conflicts.map(conflict => <Conflict key={conflict.id} conflict={conflict} busy={busy} run={run} />)}
    </div>}
  </section>;
}

function Conflict({ conflict, busy, run }: Pick<CloudPanelProps, "busy" | "run"> & { conflict: MemoryConflict }) {
  const { id, version, local, remote } = conflict;
  const resolve = (choice: "local" | "remote") => run({ action: "resolve", id, version, choice });
  return <div className={styles.versions}>
    <div>
      <strong>本机</strong>
      <p>{local ?? "本机已删除"}</p>
      {remote !== null && <button type="button" className={button} disabled={busy} data-variant={local === null ? "danger" : undefined}
        onClick={() => void resolve("local")}>{local === null ? "同步删除云端版本" : "保留本机版本"}</button>}
    </div>
    <div>
      <strong>云端</strong>
      <p>{remote ?? "云端已删除，无法重新上传这条记忆。"}</p>
      <button type="button" className={button} disabled={busy} data-variant={remote === null ? "danger" : undefined}
        onClick={() => void resolve("remote")}>{remote === null ? "确认同步删除" : "采用云端版本"}</button>
    </div>
  </div>;
}
