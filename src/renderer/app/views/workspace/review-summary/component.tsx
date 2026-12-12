// 组合产品规划审核界面与各模块操作。

import { ReviewSmallGroup } from "./small-group.js";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type {
  ContactCardSelection,
  CtripLibraryImageCandidate,
  CtripLibraryPlaceCandidate,
  CtripLibraryPlaceSearchResult,
  CtripLibrarySearchResult,
  ProductDetail,
  ProductReadiness,
  ResearchTask,
} from "../../../../../shared/contracts-types.js";
import layout from "../layout.module.less";
import { AppWorkspaceReviewSummaryBasicInfo } from "../review-summary-basic-info";
import { PlatformReferenceCard } from "./platform-reference.js";
import { AppWorkspaceReviewSummaryHead, type SummaryViewMode } from "../review-summary-head";
import { AppWorkspaceReviewSummaryItinerary, type ItineraryDay } from "../review-summary-itinerary";
import { AppWorkspaceReviewSummaryJson } from "../review-summary-json";
import { AppWorkspaceReviewSummaryOpenIssues } from "../review-summary-open-issues";
import { AppWorkspaceReviewSummaryTraffic } from "../review-summary-traffic";
import styles from "../review-summary.module.less";
import { ActiveTaskFooter } from "./active-task-footer";
import { GeneratingSkeleton } from "./generating-skeleton";
import { usesPlatformHotelRules } from "../../../../../shared/platform-hotel-rules.js";

export interface ReviewSummaryProps {
  product: ProductDetail;
  readiness: ProductReadiness;
  itinerary: ItineraryDay[];
  taskList: ResearchTask[];
  activeTask: ResearchTask | undefined;
  verificationNote: string;
  setVerificationNote: (value: string) => void;
  setComposerInput?: (value: string) => void;
  planningRecovery?: { status: string; currentStageLabel?: string; completed?: string[]; allStagesCompleted?: boolean } | null;
  setActiveTask: (id: string | null) => void;
  expandedDayIndexes: Set<number>;
  setExpandedDayIndexes: Dispatch<SetStateAction<Set<number>>>;
  vbkLoggedIn: boolean;
  currentAccountName?: string | null;
  basicInfoDraft?: Record<string, string>;
  setBasicInfoDraft?: Dispatch<SetStateAction<Record<string, string>>>;
  basicInfoSaving?: string | null;
  basicInfoErrors?: Record<string, string>;
  basicInfoButlerDefault?: ContactCardSelection | null;
  basicInfoServicePhone?: string | null;
  fixedInfoReloadToken?: number;
  loadButlerDefault?: (localProductId: string, accountName: string | null) => Promise<void> | void;
  saveSubtitle?: (localProductId: string, value?: string) => Promise<void> | void | undefined;
  regenerateSubtitle?: (localProductId: string) => Promise<string | null>;
  saveButler?: (localProductId: string, selection: ContactCardSelection | null) => Promise<void> | void | undefined;
  savePricing?: (localProductId: string, adult: number, child: number, minimumTravelers: number) => Promise<void> | void | undefined;
  saveInventory?: (localProductId: string, startDate: string, endDate: string, dailyQuota: number) => Promise<void> | void | undefined;
  saveVehicleCost?: (localProductId: string, value: number | null) => Promise<void> | void | undefined;
  uploadAndSaveManualCover?: (localProductId: string, args: { file: { name: string; type: string; base64: string } }) => Promise<import("../../../../../shared/contracts-types.js").ManualUploadCoverMeta | null>;
  saveCtripLibraryCover?: (localProductId: string, args: { candidate: CtripLibraryImageCandidate }) => Promise<boolean>;
  searchCtripLibraryPlaces?: (localProductId: string, args: { keyword: string }) => Promise<CtripLibraryPlaceSearchResult | null>;
  searchCtripLibraryImages?: (localProductId: string, args: { keyword: string; place: CtripLibraryPlaceCandidate }) => Promise<CtripLibrarySearchResult | null>;
  clearBasicInfoError?: (field: string) => void;
  resolvingVehicleTaskId: string | null;
  loading: boolean;
  onConfirmTask: () => Promise<void> | void;
  onResolveVehicle: () => Promise<void> | void;
  refreshingIssues: boolean;
  onRefreshIssues: () => Promise<void> | void;
  onDeletePoiIssue: (target: import("../../../../../shared/poi-issue-delete.js").PoiIssueDeleteTarget, name: string) => Promise<void>;
}

function countTopLevelKeys(value: unknown): number {
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0;
  return Object.keys(value as Record<string, unknown>).length;
}

export function AppWorkspaceReviewSummary({
  product,
  readiness,
  itinerary,
  taskList,
  activeTask,
  verificationNote,
  setVerificationNote,
  setComposerInput,
  planningRecovery,
  setActiveTask,
  expandedDayIndexes,
  setExpandedDayIndexes,
  vbkLoggedIn,
  currentAccountName,
  basicInfoDraft,
  setBasicInfoDraft,
  basicInfoSaving,
  basicInfoErrors,
  basicInfoButlerDefault,
  basicInfoServicePhone,
  fixedInfoReloadToken = 0,
  loadButlerDefault,
  saveSubtitle,
  regenerateSubtitle,
  saveButler,
  savePricing,
  saveInventory,
  saveVehicleCost,
  uploadAndSaveManualCover,
  saveCtripLibraryCover,
  searchCtripLibraryPlaces,
  searchCtripLibraryImages,
  clearBasicInfoError,
  resolvingVehicleTaskId,
  loading,
  onConfirmTask,
  onResolveVehicle,
  refreshingIssues,
  onRefreshIssues,
  onDeletePoiIssue,
}: ReviewSummaryProps) {
  const previous = useRef({ id: product.id, value: product.product });
  const [changed, setChanged] = useState<string[]>([]);
  useEffect(() => {
    const sections: Record<string, string> = { basicInfo: "基础信息", presentation: "产品展示", itinerary: "每日行程", commercial: "价格、库存与条款", operations: "资源配置", sales: "产品形态" };
    if (previous.current.id === product.id) {
      const before = previous.current.value as Record<string, unknown>;
      const after = product.product as Record<string, unknown>;
      const changes = Object.keys(sections).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
      if (changes.length) setChanged(changes.map((key) => sections[key]));
    } else setChanged([]);
    previous.current = { id: product.id, value: product.product };
  }, [product.id, product.product]);
  const [viewMode, setViewMode] = useState<SummaryViewMode>("cards");
  const [copyState, setCopyState] = useState<"idle" | "copied">("idle");
  const [itineraryCollapsed, setItineraryCollapsed] = useState(false);
  const [basicInfoCollapsed, setBasicInfoCollapsed] = useState(false);
  const [openIssuesCollapsed, setOpenIssuesCollapsed] = useState(false);
  const [trafficCollapsed, setTrafficCollapsed] = useState(false);
  useEffect(() => {
    setViewMode("cards");
    setCopyState("idle");
    setItineraryCollapsed(false);
    setBasicInfoCollapsed(false);
    setOpenIssuesCollapsed(false);
    setTrafficCollapsed(false);
  }, [product.id]);

  const { jsonText, jsonBytes, topLevelKeyCount } = useMemo(() => {
    const productData = product.product ?? null;
    const text = productData ? JSON.stringify(productData, null, 2) : "";
    const bytes = new Blob([text]).size;
    return { jsonText: text, jsonBytes: bytes, topLevelKeyCount: countTopLevelKeys(productData) };
  }, [product.product]);

  const handleCopyJson = async () => {
    if (!jsonText || topLevelKeyCount === 0) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(jsonText);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = jsonText;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCopyState("copied");
      window.setTimeout(() => setCopyState("idle"), 1600);
    } catch {
      setCopyState("idle");
    }
  };

  const isProductEmpty = !product.product
    || !Array.isArray((product.product as Record<string, unknown>).itinerary)
    || ((product.product as Record<string, unknown>).itinerary as unknown[]).length === 0;
  const planningGenerating = planningRecovery?.status === "pending" || planningRecovery?.status === "running";
  const planningPartial = planningRecovery?.status === "completed" && planningRecovery.allStagesCompleted === false;
  const isGenerating = planningGenerating || (loading && isProductEmpty);
  const showPartialGeneration = (planningGenerating || planningPartial) && !isProductEmpty;
  const showTaskFooter = viewMode === "cards" && !isGenerating;

  const basicInfoReady = Boolean(
    basicInfoDraft
    && setBasicInfoDraft
    && basicInfoSaving !== undefined
    && basicInfoErrors
    && basicInfoButlerDefault !== undefined
    && loadButlerDefault
    && basicInfoServicePhone !== undefined
    && saveSubtitle
    && regenerateSubtitle
    && saveButler
    && savePricing
    && saveInventory
    && saveVehicleCost
    && uploadAndSaveManualCover
    && saveCtripLibraryCover
    && searchCtripLibraryPlaces
    && searchCtripLibraryImages
    && clearBasicInfoError,
  );

  return (
    <aside className={`${layout.panel} ${styles.summary}`} aria-label="审查结果概要" tabIndex={-1}>
      <AppWorkspaceReviewSummaryHead
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
      />
      {changed.length > 0 && <div className={styles.recentChanges} role="status">最近更新：{changed.join("、")}<button type="button" onClick={() => setChanged([])} aria-label="关闭更新提示">已查看</button></div>}

      {viewMode === "cards" ? (
        <div id="summary-view-panel" role="region" aria-label="审查结果卡片" className={styles.cardsPane}>
          {isGenerating && !showPartialGeneration ? (
            <GeneratingSkeleton />
          ) : (
            <div className={styles.scroll}>
              <ReviewSmallGroup key={`${product.id}:${String((product.product.sales as Record<string, unknown> | undefined)?.operatorSplitGroup)}`} product={product} disabled={loading || isGenerating} />
              {basicInfoReady && basicInfoDraft && setBasicInfoDraft && basicInfoSaving !== undefined && basicInfoErrors && loadButlerDefault && basicInfoServicePhone !== undefined && saveSubtitle && regenerateSubtitle && saveButler && savePricing && saveInventory && saveVehicleCost && uploadAndSaveManualCover && saveCtripLibraryCover && searchCtripLibraryPlaces && searchCtripLibraryImages && clearBasicInfoError && (
                <AppWorkspaceReviewSummaryBasicInfo
                  product={product}
                  currentAccountName={currentAccountName ?? null}
                  savingField={basicInfoSaving}
                  errors={basicInfoErrors}
                  draft={basicInfoDraft}
                  setDraft={setBasicInfoDraft}
                  accountButlerDefault={basicInfoButlerDefault ?? null}
                  accountServicePhone={basicInfoServicePhone ?? null}
                  fixedInfoReloadToken={fixedInfoReloadToken}
                  loadAccountFixedInfo={loadButlerDefault}
                  saveSubtitle={saveSubtitle}
                  regenerateSubtitle={regenerateSubtitle}
                  saveButler={saveButler}
                  savePricing={savePricing}
                  saveInventory={saveInventory}
                  saveVehicleCost={saveVehicleCost}
                  uploadAndSaveManualCover={uploadAndSaveManualCover}
                  saveCtripLibraryCover={saveCtripLibraryCover}
                  searchCtripLibraryPlaces={searchCtripLibraryPlaces}
                  searchCtripLibraryImages={searchCtripLibraryImages}
                  clearError={clearBasicInfoError}
                  collapsed={basicInfoCollapsed}
                  onToggleCollapsed={() => setBasicInfoCollapsed((v) => !v)}
                />
              )}

              <AppWorkspaceReviewSummaryItinerary
                localProductId={product.id}
                days={itinerary}
                product={product.product}
                readinessIssues={readiness.issues}
                expandedDayIndexes={expandedDayIndexes}
                onToggle={(index) =>
                  setExpandedDayIndexes((prev) => {
                    const next = new Set(prev);
                    if (next.has(index)) next.delete(index);
                    else next.add(index);
                    return next;
                  })
                }
                collapsed={itineraryCollapsed}
                onToggleCollapsed={() => setItineraryCollapsed((value) => !value)}
              />

              <PlatformReferenceCard productId={product.id} />

              <AppWorkspaceReviewSummaryOpenIssues
                product={product}
                hotelStateRefreshNeeded={usesPlatformHotelRules(product.product) && Boolean(product.automation?.phases.some(p => p.phase === "hotelResource" && p.status === "failed"))}
                readiness={readiness}
                taskList={taskList}
                setComposerInput={setComposerInput}
                setVerificationNote={setVerificationNote}
                setActiveTask={setActiveTask}
                collapsed={openIssuesCollapsed}
                onToggleCollapsed={() => setOpenIssuesCollapsed((v) => !v)}
                refreshing={refreshingIssues}
                onRefresh={onRefreshIssues}
                onDeletePoiIssue={onDeletePoiIssue}
              />

              <AppWorkspaceReviewSummaryTraffic
                product={product}
                collapsed={trafficCollapsed}
                onToggleCollapsed={() => setTrafficCollapsed((value) => !value)}
              />
            </div>
          )}

          {showTaskFooter && activeTask && !activeTask.state.match(/confirmed|resolved/) ? (
            <ActiveTaskFooter
              activeTask={activeTask}
              verificationNote={verificationNote}
              setVerificationNote={setVerificationNote}
              loading={loading}
              vbkLoggedIn={vbkLoggedIn}
              resolvingVehicleTaskId={resolvingVehicleTaskId}
              onConfirm={() => void onConfirmTask()}
              onResolveVehicle={() => void onResolveVehicle()}
            />
          ) : null}

        </div>
      ) : (
        <div id="summary-view-panel" role="region" aria-label="审查结果 JSON" className={styles.jsonPane}>
          <AppWorkspaceReviewSummaryJson
            jsonText={jsonText}
            jsonBytes={jsonBytes}
            topLevelKeyCount={topLevelKeyCount}
            copyState={copyState}
            onCopy={() => void handleCopyJson()}
          />
        </div>
      )}
    </aside>
  );
}
