// 手动创建产品与切换文档创建方式。
import { SmallGroupChoice } from "./small-group-choice.js";
import { requiresOperatorSmallGroup } from "../../../shared/operator-small-group.js";
import { ProductDocumentForm } from "./product-document-form.js";
import { ProductCreateModeSwitch, type ProductCreateMode } from "./product-create-mode-switch.js";
import { Select } from "./Select";
import { Check, ChevronRight, LoaderCircle, Plus, RotateCcw, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CreateProductInput, ProductIdeaOptimizationRequest, ProductIdeaOptimizationResult } from "../../../shared/contracts.js";
import { PRODUCT_FORM_LABELS, type ProductForm } from "../../../shared/product-form.js";
import shared from "../views/shared.module.less";
import styles from "./product-brief-form.module.less";
import { api } from "./constants.js";
import { type ProductBriefField, type ProductBriefFieldErrors, validateProductBrief } from "./product-brief-validation";
import { CREATE_PRODUCT_MAX_DAYS, CREATE_PRODUCT_MIN_DAYS, parseProductDaysInput, productDaysInputValue } from "./product-days-input";

type Props = { input: CreateProductInput; setInput: (input: CreateProductInput) => void; autoConfirm: boolean; setAutoConfirm: (value: boolean) => void; submitting: boolean; onCancel: () => void; onSubmit: (input?: CreateProductInput) => void };
type OptimizationSource = ProductIdeaOptimizationRequest;

export function ProductBriefForm({ input, setInput, submitting, onCancel, onSubmit }: Props) {
  const [mode, setMode] = useState<ProductCreateMode>("manual");
  const [documentVisited, setDocumentVisited] = useState(false);
  const switchMode = (next: ProductCreateMode) => { if (next === "document") setDocumentVisited(true); setMode(next); };
  const [fieldErrors, setFieldErrors] = useState<ProductBriefFieldErrors>({});
  const [sourceIdea, setSourceIdea] = useState(input.ideaOptimization?.originalIdea ?? input.userIdea ?? "");
  const [result, setResult] = useState<ProductIdeaOptimizationResult | null>(input.ideaOptimization ?? null);
  const [resultSource, setResultSource] = useState<OptimizationSource | null>(() => input.ideaOptimization ? {
    destination: input.destination.trim(), days: input.days, productForm: input.productForm, userIdea: sourceIdea,
  } : null);
  const [optimizing, setOptimizing] = useState(false);
  const [optimizationError, setOptimizationError] = useState<string | null>(null);
  const [adopted, setAdopted] = useState(Boolean(input.ideaOptimization));
  const ideaComposingRef = useRef(false);
  const requestSequence = useRef(0);
  useEffect(() => () => { requestSequence.current += 1; }, []);

  const stale = Boolean(resultSource && (resultSource.destination !== input.destination.trim()
    || resultSource.days !== input.days || resultSource.productForm !== input.productForm
    || resultSource.userIdea !== sourceIdea.trim()));
  const canOptimize = !optimizing && !submitting && sourceIdea.trim().length > 0
    && Object.keys(validateProductBrief({ ...input, userIdea: sourceIdea }, { forIdeaOptimization: true })).length === 0;

  const updateBase = (field: ProductBriefField, next: CreateProductInput) => {
    if (adopted) setAdopted(false);
    setInput({ ...next, userIdea: sourceIdea, ideaOptimization: undefined });
    if (fieldErrors[field]) setFieldErrors((current) => ({ ...current, [field]: undefined }));
  };
  const updateSourceIdea = (userIdea: string) => {
    setSourceIdea(userIdea);
    if (adopted) setAdopted(false);
    setInput({ ...input, userIdea, ideaOptimization: undefined });
    if (fieldErrors.userIdea) setFieldErrors((current) => ({ ...current, userIdea: undefined }));
  };

  const optimize = async () => {
    const request: OptimizationSource = { destination: input.destination.trim(), days: input.days, productForm: input.productForm, userIdea: sourceIdea.trim() };
    const errors = validateProductBrief({ ...input, userIdea: request.userIdea }, { forIdeaOptimization: true });
    if (!request.userIdea) errors.userIdea = "请先填写想法，再让 AI 优化。";
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    const client = api();
    if (!client) { setOptimizationError("AI 通道未就绪，请稍后重试。"); return; }
    const sequence = ++requestSequence.current;
    setOptimizing(true); setOptimizationError(null);
    try {
      const next = await client.ai.optimizeProductIdea(request);
      if (sequence !== requestSequence.current) return;
      setResult(next); setResultSource(request); setAdopted(false);
    } catch (error) {
      if (sequence === requestSequence.current) setOptimizationError(error instanceof Error ? error.message : "AI 优化失败，请重试。");
    } finally {
      if (sequence === requestSequence.current) setOptimizing(false);
    }
  };

  const adopt = () => {
    if (!result || !resultSource || stale) return;
    setAdopted(true);
    setInput({ ...input, userIdea: result.optimizedIdea, ideaOptimization: { ...result, originalIdea: resultSource.userIdea } });
  };
  const needsSmallGroupChoice = requiresOperatorSmallGroup(input.productForm);
  const [smallGroup, setSmallGroup] = useState(false);
  const submit = () => {
    const next: CreateProductInput = {
      ...input, ideaSource: "manual", operatorSplitGroup: needsSmallGroupChoice ? smallGroup : undefined,
      userIdea: adopted ? input.userIdea : sourceIdea,
      ideaOptimization: adopted ? input.ideaOptimization : undefined,
    };
    const errors = validateProductBrief(next);
    setFieldErrors(errors);
    if (Object.keys(errors).length === 0) onSubmit(next);
  };

  return <>
    {documentVisited && <div hidden={mode !== "document"}>
      <ProductDocumentForm submitting={submitting} onCancel={onCancel} mode={mode} onModeChange={switchMode} onSubmit={onSubmit} />
    </div>}
    <section className={styles.panel} aria-labelledby="create-product-title" hidden={mode !== "manual"}>
      <header className={styles.formHead}>
        <div className={styles.title}>
          <span className={styles.titleIcon}><Plus size={18} aria-hidden="true" /></span>
          <h2 id="create-product-title">新建产品</h2>
        </div>
        <ProductCreateModeSwitch mode={mode} onChange={switchMode} disabled={submitting || optimizing} />
      </header>

      <section className={styles.block} aria-labelledby="create-product-settings">
        <h3 id="create-product-settings">产品设置</h3>
        <div className={styles.fields}>
          <label>
            <span className={shared.fieldLabel}>目的地</span>
            <input className={shared.input} autoFocus placeholder="例如：成都" value={input.destination}
              aria-invalid={Boolean(fieldErrors.destination)} aria-describedby={fieldErrors.destination ? "create-product-destination-error" : undefined}
              onChange={(event) => updateBase("destination", { ...input, destination: event.target.value })} />
            {fieldErrors.destination && <span id="create-product-destination-error" className={styles.fieldError} role="alert">{fieldErrors.destination}</span>}
          </label>
          <label>
            <span className={shared.fieldLabel}>产品形态</span>
            <Select value={input.productForm} onChange={(event) => {
              setSmallGroup(false);
              updateBase("userIdea", { ...input, productForm: event.target.value as ProductForm });
            }}>
              {Object.entries(PRODUCT_FORM_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </Select>
          </label>
          <label>
            <span className={shared.fieldLabel}>天数</span>
            <span className={styles.daysControl}>
              <input className={shared.input} type="number" min={CREATE_PRODUCT_MIN_DAYS} max={CREATE_PRODUCT_MAX_DAYS}
                value={productDaysInputValue(input.days)} aria-invalid={Boolean(fieldErrors.days)}
                aria-describedby={fieldErrors.days ? "create-product-days-error" : undefined}
                onChange={(event) => updateBase("days", { ...input, days: parseProductDaysInput(event.target.value) })} />
              <span aria-hidden="true">天</span>
            </span>
            {fieldErrors.days && <span id="create-product-days-error" className={styles.fieldError} role="alert">{fieldErrors.days}</span>}
          </label>
        </div>
        {needsSmallGroupChoice && <SmallGroupChoice variant="panel" value={smallGroup} disabled={submitting} onChange={setSmallGroup} />}
      </section>

      <section className={styles.block} aria-labelledby="create-product-idea-title">
        <div className={styles.ideaHeader}>
          <h3 id="create-product-idea-title">规划想法 <small>选填</small></h3>
          <button type="button" className={`${shared.btn} ${styles.optimize}`} disabled={!canOptimize} onClick={() => void optimize()}>
            {optimizing ? <><LoaderCircle size={14} className={styles.spin} aria-hidden="true" />正在优化</>
              : result ? <><RotateCcw size={14} aria-hidden="true" />重新优化</>
              : <><Sparkles size={14} aria-hidden="true" />AI 优化想法</>}
          </button>
        </div>
        <div className={result ? styles.ideaCompare : undefined}>
          <div>
            {result && <label className={styles.columnLabel} htmlFor="create-product-idea">原版</label>}
            <div className={styles.editor}>
              <textarea id="create-product-idea" className={shared.textarea} rows={result ? 9 : 4} maxLength={1000}
                placeholder="填写想去的地方、住宿落点或必须保留的安排"
                aria-label={result ? undefined : "规划想法"}
                defaultValue={sourceIdea} onCompositionStart={() => { ideaComposingRef.current = true; }}
                onCompositionEnd={(event) => { ideaComposingRef.current = false; updateSourceIdea(event.currentTarget.value.slice(0, 1000)); }}
                onChange={(event) => { if (!ideaComposingRef.current) updateSourceIdea(event.target.value.slice(0, 1000)); }}
                aria-invalid={Boolean(fieldErrors.userIdea)}
                aria-describedby={fieldErrors.userIdea ? "create-product-idea-error product-idea-hint" : "product-idea-hint"} />
              <span id="product-idea-hint" className={styles.count}>{sourceIdea.length} / 1000 字</span>
            </div>
            {fieldErrors.userIdea && <span id="create-product-idea-error" className={styles.fieldError} role="alert">{fieldErrors.userIdea}</span>}
          </div>
          {result && <div>
            <label className={styles.columnLabel} htmlFor="create-product-ai-idea">AI 版本</label>
            <div className={styles.editor}>
              <textarea id="create-product-ai-idea" className={shared.textarea} rows={9} value={result.optimizedIdea} readOnly />
              <span className={styles.count}>{result.optimizedIdea.length} / 1000 字</span>
            </div>
          </div>}
        </div>
        {optimizationError && <div className={styles.errorNotice} role="alert">
          <TriangleAlert size={15} aria-hidden="true" /><span>{optimizationError}</span>
          <button type="button" onClick={() => void optimize()}>重试</button>
        </div>}
        {result && <OptimizationReview result={result} stale={stale} adopted={adopted} onAdopt={adopt} />}
        {input.productForm === "privateTour" && <p className={styles.ideaGuide}>建议补充：付费景点及门票是否包含、特色体验、适合客群、游览节奏和已确认服务。私家团副标题固定包含“一单一团+24h线上管家”。</p>}
      </section>

      <footer className={styles.formFoot}>
        <p className={styles.flow}>
          <strong>创建后</strong>
          <span>行程规划</span><ChevronRight size={12} aria-hidden="true" />
          <span>程序检查</span><ChevronRight size={12} aria-hidden="true" />
          <span>运营确认</span><ChevronRight size={12} aria-hidden="true" />
          <span>VBK 录入</span>
        </p>
        <div className={styles.actions}>
          <button type="button" className={shared.btn} data-variant="ghost" onClick={onCancel}>取消</button>
          <button type="button" className={shared.btn} data-variant="primary" disabled={submitting} onClick={submit}>
            {submitting ? <><LoaderCircle size={15} className={styles.spin} aria-hidden="true" />创建中</> : "创建并进入规划"}
          </button>
        </div>
      </footer>
    </section>
  </>;
}

function OptimizationReview({ result, stale, adopted, onAdopt }: { result: ProductIdeaOptimizationResult; stale: boolean; adopted: boolean; onAdopt: () => void }) {
  return <section className={styles.review} aria-label="AI 优化变化">
    {stale ? <p className={styles.stale} role="status"><TriangleAlert size={14} />输入已变化，请重新优化后再采用。旧结果保留供参考。</p> : null}
    <div className={styles.changeGrid}>
      <ChangeGroup title="已保留" items={result.preservedItems} empty="核心要求已保留在优化稿中" />
      <ChangeGroup title="已调整" items={result.changes.map((item) => `${item.before} → ${item.after}（${item.reason}）`)} empty="没有实质调整" />
      <ChangeGroup title="新增建议" items={result.recommendations} empty="没有新增建议" />
      <ChangeGroup title="待留意" items={result.warnings} empty="未发现明显冲突" />
    </div>
    <div className={styles.reviewActions}><span>{adopted ? <><Check size={14} />已使用 AI 版本，创建后将始终以此为准</> : "确认前仍使用原版；确认后 AI 版本会覆盖创建内容"}</span><button type="button" className={shared.btn} data-variant="primary" disabled={stale || adopted} onClick={onAdopt}>{adopted ? "已使用 AI 版本" : "使用 AI 版本"}</button></div>
  </section>;
}

function ChangeGroup({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return <div><strong>{title}</strong>{items.length ? <ul>{items.map((item, index) => <li key={`${title}-${index}`}>{item}</li>)}</ul> : <p>{empty}</p>}</div>;
}
