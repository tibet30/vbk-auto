// 手动创建、文档创建与方案编辑共用的拼小团选择控件。
import { useId } from "react";
import { SMALL_GROUP_MAX_SIZE } from "../../../shared/operator-small-group.js";
import shared from "../views/shared.module.less";
import styles from "./small-group-choice.module.less";

export function SmallGroupChoice({ value, onChange, disabled, error }: {
  value?: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  error?: string;
}) {
  const id = useId();
  return <fieldset className={styles.field} disabled={disabled} aria-describedby={error ? `${id}-error` : undefined}>
    <legend className={shared.fieldLabel}>是否拼小团 <small>必填</small></legend>
    <div className={styles.options}>
      <label><input type="radio" name={id} checked={value === true} onChange={() => onChange(true)} />是</label>
      <label><input type="radio" name={id} checked={value === false} onChange={() => onChange(false)} />否</label>
    </div>
    {value === true && <>
      <p>参加拼单广场：是 · 最大拼团人数：{SMALL_GROUP_MAX_SIZE} 人</p>
      <p className={styles.warning}>携程创建后，产品名称会加上「拼小团」，且无法切回。</p>
    </>}
    {error && <p className={styles.error} id={`${id}-error`} role="alert">{error}</p>}
  </fieldset>;
}
