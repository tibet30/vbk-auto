// 展示当前拼小团选择并允许在创建携程产品前提交修订。
import { useState } from "react";
import type { ProductDetail } from "../../../../../shared/contracts.js";
import { operatorSmallGroupChoice, requiresOperatorSmallGroup } from "../../../../../shared/operator-small-group.js";
import { record } from "../../../../../shared/product-storage-projection.js";
import { api } from "../../../helpers/constants.js";
import { SmallGroupChoice } from "../../../helpers/small-group-choice.js";
import shared from "../../shared.module.less";

export function ReviewSmallGroup({ product, disabled }: { product: ProductDetail; disabled: boolean }) {
  const sales = record(product.product.sales);
  const savedChoice = operatorSmallGroupChoice(sales);
  const [choice, setChoice] = useState(savedChoice);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!requiresOperatorSmallGroup(sales.productForm) || savedChoice === undefined) return null;
  const locked = Boolean(product.productId || product.automation || product.status === "automating");
  async function save(value: boolean) {
    const client = api();
    if (!client) return;
    setSaving(true);
    setError("");
    try {
      await client.products.updateOperatorSmallGroup(product.id, value, product.productJsonVersion ?? 0);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  }
  return <section className={shared.card} aria-label="跟团游销售配置">
    <SmallGroupChoice value={choice} disabled={disabled || saving || locked}
      error={error} onChange={value => { setChoice(value); setError(""); }} />
    {!locked && choice !== undefined && choice !== savedChoice && <>
      <p>保存后将重新检查方案并请求确认。</p>
      <button type="button" className={shared.btn} disabled={disabled || saving} onClick={() => void save(choice)}>
        {saving ? "保存中…" : "保存选择"}
      </button>
    </>}
  </section>;
}
