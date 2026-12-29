// 声明渲染进程可用的主进程 API 契约。
import type { CloudMemoryCommand, CloudMemoryView } from "./contracts-cloud-memory.js";
import type {
  CreateProductInput, ProductDetail, ProductReadiness,
  ProductSummary, ProductWorkflowTask, ManualReviewFieldInput,

  ProductIdeaOptimizationRequest, ProductIdeaOptimizationResult, AiConnectionTestInput,
  AiModelListInput, AiModelListResult, AiRegenerateField,

  CtripLibraryPlaceCandidate, CtripLibraryPlaceSearchResult, CtripLibrarySearchResult,
  PoiSuggestDetailResult, PoiSuggestLogContext,

  LoginAccountsSnapshot, VbkLoginStatus, AccountFixedInfo,
  AccountFixedInfoField, AccountFixedInfoFieldKey, AccountFixedInfoValue,
  ProviderContactCard,

  ManualUploadCoverMeta, VehicleResourceMatch, HotelResourceMatch,

  Settings, AppUpdateState, SystemNotificationResult,
  ConnectionTest,

  OperationLogPage, OperationLogQuery, OperationLogExportResult,
  RuntimeLogCaptureInput,

  MemoryFilter, MemoryInput, MemoryMaintenanceResult,
  MemoryMaintenanceSettings, MemoryMaintenanceState, MemoryPatch,
  MemorySaveResult, UserMemory,
} from "./contracts-types.js";
import type { TibetPlatformReferenceResult, TibetServiceStatusSummary, TibetServiceTokenSnapshot } from "./contracts-service-token.js";
import type { PlanningRunResult } from "./contracts-planning/output.js";
import type { PlanningGenerationState, PlanningMajorStage, PlanningModule } from "./contracts-planning.js";
import type { AgentDisplaySnapshot, AgentHistoryPage, AgentInputResponse, AgentApprovalResponse, AgentIllegalKeywordRepairInput } from "./contracts-agent.js";
import type { AgentWorkspaceApi } from "./contracts-agent-workspace.js";
import type { AppAuthAccountsSnapshot, AppAuthCaptcha, AppAuthLoginInput, AppAuthStatus } from "./contracts-auth.js";

export type WorkflowTaskRetryMode = "from_error" | "from_start";

export interface VbkApi {
  agentWorkspace: AgentWorkspaceApi;
  workspace: {
    get(id: string): Promise<import('./contracts-product-architecture.js').ProductWorkspaceSnapshot>;
  };
  agent: {
    get(localProductId: string): Promise<AgentDisplaySnapshot>;
    getHistory(localProductId: string, page: number): Promise<AgentHistoryPage>;
    send(localProductId: string, content: string): Promise<AgentDisplaySnapshot>;
    repairIllegalKeywords(localProductId: string, input: AgentIllegalKeywordRepairInput): Promise<AgentDisplaySnapshot>;
    respond(localProductId: string, response: AgentInputResponse): Promise<AgentDisplaySnapshot>;
    createTrafficChildren(localProductId: string, routeReviewAuthorized: boolean): Promise<AgentDisplaySnapshot>;
    approve(localProductId: string, response: AgentApprovalResponse): Promise<AgentDisplaySnapshot>;
    pause(localProductId: string): Promise<AgentDisplaySnapshot>;
    resume(localProductId: string): Promise<AgentDisplaySnapshot>;
    abandon(localProductId: string): Promise<AgentDisplaySnapshot>;
  };
  aiQuota: {
    get(): Promise<import("./contracts-ai-quota.js").AiQuotaSnapshot>;
    request(input: import("./contracts-ai-quota.js").AiQuotaRequestInput): Promise<void>;
  };
  appAuth: {
    status(): Promise<AppAuthStatus>;
    listAccounts(): Promise<AppAuthAccountsSnapshot>;
    captcha(): Promise<AppAuthCaptcha>;
    login(input: AppAuthLoginInput): Promise<AppAuthStatus>;
    switchAccount(userId: number): Promise<AppAuthStatus>;
    startLogin(): Promise<void>;
    logout(): Promise<void>;
  };
  desktopAccess: {
    status(): Promise<import("./contracts-desktop-access.js").DesktopAccessSnapshot>;
    recheck(): Promise<import("./contracts-desktop-access.js").DesktopAccessSnapshot>;
  };
  products: {
    executionTimes?(ids: string[]): Promise<Record<string, import("./product-execution-time.js").ProductExecutionTime>>;
    list(): Promise<ProductSummary[]>;
    create(input: CreateProductInput): Promise<ProductDetail>;
    get(id: string): Promise<ProductDetail>;
    delete(id: string): Promise<void>;
    readiness(id: string): Promise<ProductReadiness>;
    updateOperatorSmallGroup(id: string, value: boolean, version: number): Promise<ProductDetail>;
    updateReviewField(id: string, input: ManualReviewFieldInput): Promise<ProductDetail>;
    updateProductJson(id: string, json: string): Promise<ProductDetail>;
  };
  workflowTasks: {
    list(): Promise<ProductWorkflowTask[]>;
    get(id: string): Promise<ProductWorkflowTask>;
    abandon(id: string): Promise<ProductWorkflowTask>;
    resume(id: string, mode: WorkflowTaskRetryMode): Promise<ProductWorkflowTask>;
  };
  ai: {
    document: { extract(name: string, bytes: Uint8Array): Promise<import('./product-document.js').DocumentExtraction>; discuss(input: import('./product-document.js').DocumentChatRequest): Promise<import('./product-document.js').DocumentChatResult> };
    optimizeProductIdea(input: ProductIdeaOptimizationRequest): Promise<ProductIdeaOptimizationResult>;
    send(localProductId: string, content: string): Promise<void>;
    cancel(localProductId: string): Promise<{ cancelled: boolean }>;
    regenerate(localProductId: string, field: AiRegenerateField): Promise<string>;
  };
  research: {
    accept(localProductId: string, taskId: string, note?: string): Promise<void>;
    refreshIssues(localProductId: string): Promise<{ updated: number; taskIds: string[]; confirmed: number; confirmedTaskIds: string[]; reopened: number; reopenedTaskIds: string[]; product: ProductDetail; readiness: ProductReadiness }>;
    removePoiIssue(localProductId: string, target: import('./poi-issue-delete.js').PoiIssueDeleteTarget): Promise<{ product: ProductDetail; readiness: ProductReadiness; removedNames: string[]; resolvedTaskIds: string[] }>;
    resolveVehicleResource(localProductId: string, taskId?: string): Promise<VehicleResourceMatch | undefined>;
    resolveHotelResource(localProductId: string, taskId?: string): Promise<HotelResourceMatch>;
  };
  browser: {
    login(): Promise<void>;
    logout(): Promise<void>;
    status(refresh?: boolean): Promise<VbkLoginStatus>;
    navigate(url: string): Promise<void>;
    currentUrl(): Promise<string>;
    openExternal(): Promise<void>;
    setBounds(bounds: { x: number; y: number; width: number; height: number }): Promise<void>;
    setVisible(visible: boolean): Promise<void>;
    setOverlayOpen(open: boolean): Promise<void>;
    listLoginAccounts(): Promise<LoginAccountsSnapshot>;
    addLogin(): Promise<void>;
    switchAccount(accountKey: string): Promise<void>;
    forgetAccount(accountKey: string): Promise<void>;
    suggestPoi(keyword: string): Promise<{ poiName: string; poiId: number } | null>;
    suggestPoiDetail(keyword: string, context?: PoiSuggestLogContext): Promise<PoiSuggestDetailResult>;
    suggestPoiDemo(keyword: string): Promise<unknown>;
  };
  automation: {
    getItineraryReviewUnlockState(localProductId: string): Promise<import("./itinerary-review-unlock.js").ItineraryReviewUnlockState | null>;
    prepareItineraryReviewUnlock(localProductId: string): Promise<import("./itinerary-review-unlock.js").ItineraryReviewUnlockPlan>;
    executeItineraryReviewUnlock(token: string): Promise<import("./itinerary-review-unlock.js").ItineraryReviewUnlockReceipt>;
    refreshItineraryReviewUnlock(localProductId: string): Promise<import("./itinerary-review-unlock.js").ItineraryReviewUnlockState>;
    prepareHotelDraftRetry(localProductId: string): Promise<import("./hotel-draft-retry.js").HotelDraftRetryPlan>;
    saveHotelDraftRetry(token: string): Promise<import("./hotel-draft-retry.js").HotelDraftRetryResult>;
    refreshHotelDraftState(localProductId: string): Promise<{ product: ProductDetail; readiness: ProductReadiness }>;
    start(localProductId: string): Promise<void>;
    continueApproved(localProductId: string): Promise<unknown>;
    retry(localProductId: string): Promise<void>;
    retryPhase(localProductId: string, phase: string): Promise<void>;
    retryOnePhase(localProductId: string, phase: string): Promise<void>;
    replaceLockedDraft(localProductId: string): Promise<{ previousProductId: string }>;
    stop(localProductId: string): Promise<void>;
  };
  accounts: {
    getFixedInfo(accountName: string): Promise<AccountFixedInfo>;
    saveFixedInfo(accountName: string, values: Partial<Record<AccountFixedInfoFieldKey, AccountFixedInfoValue | null>>): Promise<AccountFixedInfo>;
    fixedInfoSchema(): Promise<AccountFixedInfoField[]>;
    detectProviderId(): Promise<number | null>;
    currentProviderId(): Promise<number | null>;
    listKnownAccounts(): Promise<Array<{ accountName: string; providerId?: number }>>;
    providerIdFor(accountName: string): Promise<number | null>;
  };
  contacts: {
    listProviderContactCards(providerId: number, searchKeyword?: string): Promise<ProviderContactCard[]>;
    suggestPoi(keyword: string): Promise<{ poiName: string; poiId: number } | null>;
  };
  cover: {
    generate(localProductId: string): Promise<ProductDetail>;
    uploadManual(args: { originalName: string; mimeType: string; base64: string }): Promise<ManualUploadCoverMeta>;
    read(args: { fileId: string; originalName: string }): Promise<{ url: string | null; mimeType: string | null; sizeBytes: number | null; uploadedAt: string | null; originalName: string | null }>;
    listManual(): Promise<{ supportedMimeTypes: readonly string[]; records: ManualUploadCoverMeta[] }>;
    exists(args: { fileId: string; originalName: string }): Promise<boolean>;
    searchCtripLibraryPlaces(args: { keyword: string }): Promise<CtripLibraryPlaceSearchResult>;
    searchCtripLibraryImages(args: { keyword: string; place: CtripLibraryPlaceCandidate }): Promise<CtripLibrarySearchResult>;
  };
  settings: {
    get(): Promise<Settings>;
    listModels(input: AiModelListInput): Promise<AiModelListResult>;
    save(input: Partial<Settings> & { apiKey?: string; deepseekApiKey?: string }): Promise<Settings>;
    test(input: AiConnectionTestInput): Promise<ConnectionTest>;
    testNotification(): Promise<SystemNotificationResult>;
    openNotificationSettings(): Promise<void>;
    tibetServiceToken(): Promise<TibetServiceTokenSnapshot>;
    saveTibetServiceToken(token: string): Promise<TibetServiceTokenSnapshot>;
    clearTibetServiceToken(): Promise<TibetServiceTokenSnapshot>;
    verifyTibetServiceToken(): Promise<TibetServiceTokenSnapshot>;
  };
  updates: {
    status(): Promise<AppUpdateState>;
    check(): Promise<AppUpdateState>;
    download(): Promise<AppUpdateState>;
    openInstaller(): Promise<void>;
    showInstallerInFolder(): Promise<void>;
    quitAndInstall(): Promise<void>;
  };
  events: {
    onWorkspaceUpdated(listener: (snapshot: import('./contracts-product-architecture.js').ProductWorkspaceSnapshot) => void): () => void;
    onAgentUpdated(listener: (snapshot: AgentDisplaySnapshot) => void): () => void;
    onProductUpdated(listener: (product: ProductDetail) => void): () => void;
    onWorkflowTaskUpdated(listener: (task: ProductWorkflowTask) => void): () => void;
    onPlanningStateUpdated(listener: (localProductId: string, state: PlanningGenerationState) => void): () => void;
    onPageReady(listener: () => void): () => void;
    onUpdateChanged(listener: (state: AppUpdateState) => void): () => void;
    onDesktopAccessChanged(listener: (snapshot: import('./contracts-desktop-access.js').DesktopAccessSnapshot) => void): () => void;
  };
  operationLog: {
    load(query?: OperationLogQuery): Promise<OperationLogPage>;
    capture(input: RuntimeLogCaptureInput): Promise<void>;
    export(query?: OperationLogQuery): Promise<OperationLogExportResult>;
    open(path: string): Promise<void>;
  };
  planning: {
    start(localProductId: string): Promise<PlanningRunResult>;
    resume(localProductId: string): Promise<PlanningRunResult>;
    state(localProductId: string): Promise<PlanningGenerationState | undefined>;
    rerunMajorStage(localProductId: string, stage: PlanningMajorStage): Promise<PlanningRunResult>;
    acceptItineraryAndRerunCompletion(localProductId: string): Promise<PlanningRunResult>;
  };
  tibet: {
    platformReference(productId: string): Promise<TibetPlatformReferenceResult>;
    status(): Promise<TibetServiceStatusSummary>;
  };
  memory: {
    cloud(command: CloudMemoryCommand): Promise<CloudMemoryView>;
    saveExplicit(localProductId: string, input: Omit<MemoryInput, "ownerUserId" | "kind">): Promise<MemorySaveResult>;
    list(localProductId: string | null, filter?: MemoryFilter): Promise<UserMemory[]>;
    get(localProductId: string, id: string): Promise<UserMemory | undefined>;
    update(localProductId: string | null, id: string, patch: MemoryPatch): Promise<UserMemory>;
    disable(localProductId: string | null, id: string): Promise<UserMemory>;
    delete(localProductId: string | null, id: string): Promise<void>;
    maintenance(localProductId: string): Promise<MemoryMaintenanceResult>;
    settings(localProductId: string | null, settings?: MemoryMaintenanceSettings): Promise<MemoryMaintenanceState>;
  };
}

export type { PlanningRunResult } from "./contracts-planning/output.js";
