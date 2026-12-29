// 只读展示团队自动复盘，办公智能体的授权与产品规划自动参考相互独立。
import React, { useState } from "react";
import { RefreshCw, Users } from "lucide-react";
import type { MemoryTeam, TeamMemoryTopic } from "../../../../shared/contracts-cloud-memory.js";
import { PRODUCT_FORMS, PRODUCT_FORM_LABELS } from "../../../../shared/product-form.js";
import shared from "../shared.module.less";
import preference from "./preference-block.module.less";
import styles from "./memory-cloud.module.less";
import type { CloudPanelProps } from "./memory-cloud-state.js";

const labels: Record<TeamMemoryTopic, string> = {
  general: "通用", hotel: "住宿", copywriting: "文案", itinerary: "行程", transport: "交通",
  pricing: "报价", workflow: "操作流程",
};
const button = `${shared.btn} ${shared.btnSm}`;

export function TeamMemory({ view, error, busy, run }: CloudPanelProps) {
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const refresh = async () => {
    setOpen(true);
    setReading(true);
    setLoaded(await run({ action: "refreshTeam" }));
    setReading(false);
  };
  const { team, useTeam, pendingReviews, reviewError } = view;
  const current = loaded && !reading && !error;

  return <section className={styles.section} aria-label="团队复盘">
    <div className={styles.row}>
      <div className={styles.copy}>
        <h3><Users size={15} aria-hidden="true" />团队自动复盘</h3>
        <p>产品经审批录入并通过最终回读后，复盘仅上传产品形态、匿名去重标识和经验标签。</p>
        <p>新建产品自动参考同形态的共同经验。每条经验须来自至少两名运营。</p>
      </div>
      <div className={shared.btnRow}>
        {open && <button type="button" className={button} disabled={busy} onClick={() => void refresh()}>
          <RefreshCw size={13} aria-hidden="true" />刷新复盘
        </button>}
        <button type="button" className={button} disabled={busy} aria-expanded={open} aria-controls="team-results"
          onClick={() => open ? setOpen(false) : void refresh()}>{open ? "收起复盘" : "查看团队复盘"}</button>
      </div>
    </div>
    {pendingReviews > 0 && <p role="status" className={styles.note}>{pendingReviews} 条复盘待上传</p>}
    {reviewError && <p role="alert" className={styles.error}>{reviewError} 系统会自动重试。</p>}
    <div id="team-results" hidden={!open}>
      {reading && <p className={styles.note} role="status">正在读取团队复盘…</p>}
      {error && <p role="alert" className={styles.error}>{error} 请刷新复盘后核对。</p>}
      {current && team === null && <p role="status" className={styles.note}>当前账号尚未加入团队。</p>}
      {current && team && <TeamResults key={team.id} team={team} />}
      {((current && team) || useTeam) && <div className={styles.preference}>
        <div className={styles.copy}>
          <strong>通用办公智能体参考团队经验</strong>
          <p>开启后，办公对话会将相关共同经验发送给 AI 模型。此开关不影响产品自动复盘和新产品参考共同经验。</p>
        </div>
        <button type="button" className={preference.switch} role="switch" aria-checked={useTeam}
          aria-label="通用办公智能体参考团队经验" data-checked={useTeam} disabled={busy}
          onClick={() => {
            if (useTeam) void run({ action: "configureTeam", useTeam: false });
            else if (current && team) void run({ action: "configureTeam", useTeam: true, teamId: team.id });
          }}><span /></button>
      </div>}
    </div>
  </section>;
}

export function TeamResults({ team }: { team: MemoryTeam }) {
  const topics = team.topics.flatMap(topic => {
    if (team.contributors < 2 || topic.contributors < 2) return [];
    const points = topic.points.filter(point => point.contributors >= 2);
    if (!points.length) return [];
    const summary = points.length === topic.points.length ? topic.summary : "";
    return [{ ...topic, summary, points }];
  });
  return <div className={styles.team}>
    <div className={styles.totals}>
      <strong>{team.name}</strong>
      <span>已复盘 {team.reviewCount} 个产品 · {team.contributors} 名运营参与</span>
    </div>
    {!topics.length && <p className={styles.note}>暂时没有两名以上运营共同积累的同类经验。</p>}
    {PRODUCT_FORMS.map(form => {
      const byForm = topics.filter(topic => topic.productForm === form);
      if (!byForm.length) return null;
      return <section className={styles.form} key={form}>
        <h4>{PRODUCT_FORM_LABELS[form]}</h4>
        {byForm.map(topic => <details key={topic.topic} className={styles.topic}>
          <summary>
            <strong>{labels[topic.topic]}</strong>
            <span>{topic.points.length} 条经验 · {topic.contributors} 名运营</span>
            {topic.summary && <span className={styles.summary}>{topic.summary}</span>}
          </summary>
          <ul>
            {topic.points.map(point => <li key={point.code}>
              <span>{point.content}</span>
              <span className={styles.evidence}>{point.contributors} 名运营 · {point.products} 个产品</span>
            </li>)}
          </ul>
        </details>)}
      </section>;
    })}
  </div>;
}
