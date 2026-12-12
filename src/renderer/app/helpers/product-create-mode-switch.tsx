// 手工填写和文档创建共用的模式切换控件。
import { FileText, Pencil } from 'lucide-react';
import styles from './product-create-mode-switch.module.less';

export type ProductCreateMode = 'manual' | 'document';

type Props = { mode: ProductCreateMode; onChange: (mode: ProductCreateMode) => void; disabled?: boolean };

export function ProductCreateModeSwitch({ mode, onChange, disabled }: Props) {
  const options = [['manual', '手工填写', Pencil], ['document', '从文档创建', FileText]] as const;
  return <div className={styles.switch} role="group" aria-label="创建方式">
    {options.map(([value, label, Icon]) => <button key={value} type="button" className={styles.option}
      aria-pressed={mode === value} disabled={disabled && mode !== value} onClick={() => mode !== value && onChange(value)}>
      <Icon size={13} aria-hidden="true" />{label}
    </button>)}
  </div>;
}
