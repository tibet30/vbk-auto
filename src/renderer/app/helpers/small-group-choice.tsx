// 手动创建、文档创建与方案编辑共用的拼小团选择控件。
import { useId } from "react";
import { TriangleAlert } from "lucide-react";
import { SMALL_GROUP_MAX_SIZE } from "../../../shared/operator-small-group.js";
import shared from "../views/shared.module.less";
import styles from "./small-group-choice.module.less";

export function SmallGroupChoice({ value, onChange, disabled, error, variant }: {
  value?: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  error?: string;
  variant?: "panel";
}) {
  const id = useId();
  const panel = variant === "panel";
  return <fieldset className={styles.field} data-variant={variant} disabled={disabled} aria-describedby={error ? `${id}-error` : undefined}>
    <legend className={shared.fieldLabel}>是否拼小团 <small>必填</small></legend>
    <div className={styles.line}>
      {panel && <span className={styles.lineLabel} aria-hidden="true">是否拼小团 <small>必填</small></span>}
      <div className={styles.options}>
        <label><input type="radio" name={id} checked={value === true} onChange={() => onChange(true)} />{panel ? "拼小团" : "是"}</label>
        <label><input type="radio" name={id} checked={value === false} onChange={() => onChange(false)} />{panel ? "不拼小团" : "否"}</label>
      </div>
      {value === true && <p className={styles.summary}>
        {panel ? `参加拼单广场 · 最多 ${SMALL_GROUP_MAX_SIZE} 人` : `参加拼单广场：是 · 最大拼团人数：${SMALL_GROUP_MAX_SIZE} 人`}
      </p>}
    </div>
    {value === true && <p className={styles.warning}>
      {panel && <TriangleAlert size={14} aria-hidden="true" />}
      <span>{panel ? "在携程创建后，产品名称将加上「拼小团」，且无法撤回该设置。" : "携程创建后，产品名称会加上「拼小团」，且无法切回。"}</span>
    </p>}
    {error && <p className={styles.error} id={`${id}-error`} role="alert">{error}</p>}
  </fieldset>;
}
