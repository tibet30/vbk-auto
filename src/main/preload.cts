/**
 * Electron preload（CommonJS）：通过 contextBridge 把 ipcRenderer.invoke 包装成 window.vbk，
 * 避免 renderer 直接访问 ipcRenderer。
 *
 * 约定：
 *   - 命名空间按业务域（products / ai / research / browser / automation / debug /
 *     accounts / settings / contacts / cover / events / operationLog / planning）分组；
 *   - 每个方法都是一段一行 ipcRenderer.invoke，args 顺序与主进程 handle 保持一致；
 *   - events 的订阅均返回取消订阅函数，避免 renderer 误重复注册；
 *   - 不同 IPC 边界异常穿透：主进程负责 try/catch 与本地化文案，preload 不做额外包装。
 *
 * 封面（cover）命名空间要点：
 *   - uploadManual：renderer → main 把 base64 字节落本地副本，返回 meta；
 *   - read：renderer → main 拿到「data URL 形态的预览」(data:${mime};base64,...)，
 *           旧实现返回 file:// URL 在沙盒下偶发破图，新版统一走 data URL；
 *           返回字段名仍为 url 以兼容 renderer 调用；
 *   - listManual：列出现存手动上传 meta（仅元数据）；
 *   - exists：判定 fileId 本地副本是否还在（仅在 UI 想要给出"已失效"前置文案时调用）；
 *   - searchCtripLibrary：携程图库查询（仅 keyword），返回 image candidates；
 *           走 suggestPoi → searchImage → getImageInfo 直接 BrowserView fetch
 *           链路，不依赖「从图库资源导入」弹窗 / importpic-modal。
 */

import { contextBridge, ipcRenderer } from "electron";
import type { VbkApi } from "../shared/contracts.js";

const api: VbkApi = {
  agentWorkspace: {
    list: () => ipcRenderer.invoke("agentWorkspace:list"),
    create: (input) => ipcRenderer.invoke("agentWorkspace:create", input),
    get: (id) => ipcRenderer.invoke("agentWorkspace:get", id),
    update: (id, patch) => ipcRenderer.invoke("agentWorkspace:update", id, patch),
    remove: (id) => ipcRenderer.invoke("agentWorkspace:remove", id),
    send: (id, content) => ipcRenderer.invoke("agentWorkspace:send", id, content),
    approve: (id, toolCallId, scope) => ipcRenderer.invoke("agentWorkspace:approve", id, toolCallId, scope),
    reject: (id, toolCallId, reason) => ipcRenderer.invoke("agentWorkspace:reject", id, toolCallId, reason),
    reconcile: (id, toolCallId) => ipcRenderer.invoke("agentWorkspace:reconcile", id, toolCallId),
    openArtifact: (id, receiptId, mode) => ipcRenderer.invoke("agentWorkspace:openArtifact", id, receiptId, mode),
    previewArtifact: (id, receiptId) => ipcRenderer.invoke("agentWorkspace:previewArtifact", id, receiptId),
    capabilities: () => ipcRenderer.invoke("agentWorkspace:capabilities"),
    externalTools: () => ipcRenderer.invoke("agentWorkspace:externalTools"),
    saveExternalTools: (servers) => ipcRenderer.invoke("agentWorkspace:saveExternalTools", servers),
    refreshExternalTools: () => ipcRenderer.invoke("agentWorkspace:refreshExternalTools"),
    setExternalToolConnection: (serverId, connected) => ipcRenderer.invoke("agentWorkspace:setExternalToolConnection", serverId, connected),
    resume: (id) => ipcRenderer.invoke("agentWorkspace:resume", id),
    cancel: (id) => ipcRenderer.invoke("agentWorkspace:cancel", id),
    selectDirectory: (id) => ipcRenderer.invoke("agentWorkspace:selectDirectory", id),
  },
  tibet: {
    platformReference: (productId) => ipcRenderer.invoke("tibet:platformReference", productId),
    status: () => ipcRenderer.invoke("tibet:status"),
  },
  workspace: { get: id => ipcRenderer.invoke('workspace:get', id) },
  agent: {
    get: (id) => ipcRenderer.invoke("agent:get", id),
    getHistory: (id, page) => ipcRenderer.invoke("agent:getHistory", id, page),
    send: (id, content) => ipcRenderer.invoke("agent:send", id, content),
    repairIllegalKeywords: (id, input) => ipcRenderer.invoke("agent:repairIllegalKeywords", id, input),
    respond: (id, response) => ipcRenderer.invoke("agent:respond", id, response),
    createTrafficChildren: (id, routeReviewAuthorized) => ipcRenderer.invoke("agent:createTrafficChildren", id, routeReviewAuthorized),
    approve: (id, response) => ipcRenderer.invoke("agent:approve", id, response),
    pause: (id) => ipcRenderer.invoke("agent:pause", id),
    resume: (id) => ipcRenderer.invoke("agent:resume", id),
    abandon: (id) => ipcRenderer.invoke("agent:abandon", id),
  },
  aiQuota: {
    get: () => ipcRenderer.invoke("ai:quota"),
    request: (input) => ipcRenderer.invoke("ai:quotaRequest", input),
  },
  appAuth: {
    status: () => ipcRenderer.invoke("appAuth:status"),
    listAccounts: () => ipcRenderer.invoke("appAuth:listAccounts"),
    captcha: () => ipcRenderer.invoke("appAuth:captcha"),
    login: (input) => ipcRenderer.invoke("appAuth:login", input),
    switchAccount: (userId) => ipcRenderer.invoke("appAuth:switchAccount", userId),
    startLogin: () => ipcRenderer.invoke("appAuth:startLogin"),
    logout: () => ipcRenderer.invoke("appAuth:logout"),
  },
  desktopAccess: {
    status: () => ipcRenderer.invoke("desktopAccess:status"),
    recheck: () => ipcRenderer.invoke("desktopAccess:recheck"),
  },
  products: { list: () => ipcRenderer.invoke("products:list"), executionTimes: (ids) => ipcRenderer.invoke("products:executionTimes", ids), create: (input) => ipcRenderer.invoke("products:create", input), get: (id) => ipcRenderer.invoke("products:get", id), delete: (id) => ipcRenderer.invoke("products:delete", id), readiness: (id) => ipcRenderer.invoke("products:readiness", id), updateReviewField: (id, input) => ipcRenderer.invoke("products:updateReviewField", id, input), updateProductJson: (id, json) => ipcRenderer.invoke("products:updateProductJson", id, json) },
  workflowTasks: {
    list: () => ipcRenderer.invoke("workflowTasks:list"),
    get: (id) => ipcRenderer.invoke("workflowTasks:get", id),
    abandon: (id) => ipcRenderer.invoke("workflowTasks:abandon", id),
    resume: (id, mode) => ipcRenderer.invoke("workflowTasks:resume", id, mode),
  },
  ai: {
    document: { extract: (name, bytes) => ipcRenderer.invoke("document:extract", name, bytes), discuss: input => ipcRenderer.invoke("document:discuss", input) },
    optimizeProductIdea: (input) => ipcRenderer.invoke("ai:optimizeProductIdea", input),
    send: (localProductId, content) => ipcRenderer.invoke("ai:send", localProductId, content),
    cancel: (localProductId) => ipcRenderer.invoke("ai:cancel", localProductId),
    regenerate: (localProductId, field) => ipcRenderer.invoke("ai:regenerate", localProductId, field),
  },
  research: {
    accept: (localProductId, taskId, evidenceId) => ipcRenderer.invoke("research:accept", localProductId, taskId, evidenceId),
    refreshIssues: (localProductId) => ipcRenderer.invoke("research:refreshIssues", localProductId),
    removePoiIssue: (localProductId, target) => ipcRenderer.invoke("research:removePoiIssue", localProductId, target),
    resolveVehicleResource: (localProductId, taskId) => ipcRenderer.invoke("research:vehicleResource", localProductId, taskId),
    resolveHotelResource: (localProductId, taskId) => ipcRenderer.invoke("research:hotelResource", localProductId, taskId),
  },
  browser: {
    login: () => ipcRenderer.invoke("browser:login"),
    logout: () => ipcRenderer.invoke("browser:logout"),
    status: (refresh?: boolean) => ipcRenderer.invoke("browser:status", refresh),
    navigate: (url) => ipcRenderer.invoke("browser:navigate", url),
    currentUrl: () => ipcRenderer.invoke("browser:currentUrl"),
    openExternal: () => ipcRenderer.invoke("browser:openExternal"),
    setBounds: (bounds) => ipcRenderer.invoke("browser:setBounds", bounds),
    setVisible: (visible) => ipcRenderer.invoke("browser:setVisible", visible),
    setOverlayOpen: (open) => ipcRenderer.invoke("browser:setOverlayOpen", open),
    listLoginAccounts: () => ipcRenderer.invoke("browser:listLoginAccounts"),
    addLogin: () => ipcRenderer.invoke("browser:addLogin"),
    switchAccount: (accountKey) => ipcRenderer.invoke("browser:switchAccount", accountKey),
    forgetAccount: (accountKey) => ipcRenderer.invoke("browser:forgetAccount", accountKey),
    suggestPoi: (keyword: string) => ipcRenderer.invoke("poi:suggest", keyword),
    suggestPoiDetail: (keyword, context) => ipcRenderer.invoke("poi:suggestDetail", keyword, context),
    suggestPoiDemo: (keyword: string) => ipcRenderer.invoke("poi:suggestDemo", keyword),
  },
  automation: {
    getItineraryReviewUnlockState: (id) => ipcRenderer.invoke("automation:getItineraryReviewUnlockState", id),
    prepareItineraryReviewUnlock: (id) => ipcRenderer.invoke("automation:prepareItineraryReviewUnlock", id),
    executeItineraryReviewUnlock: (token) => ipcRenderer.invoke("automation:executeItineraryReviewUnlock", token),
    refreshItineraryReviewUnlock: (id) => ipcRenderer.invoke("automation:refreshItineraryReviewUnlock", id),
    prepareHotelDraftRetry: (id) => ipcRenderer.invoke("automation:prepareHotelDraftRetry", id),
    saveHotelDraftRetry: (token) => ipcRenderer.invoke("automation:saveHotelDraftRetry", token),
    refreshHotelDraftState: (id) => ipcRenderer.invoke("automation:refreshHotelDraftState", id),
    start: (localProductId) => ipcRenderer.invoke("automation:start", localProductId),
    continueApproved: (localProductId) => ipcRenderer.invoke("automation:continueApproved", localProductId),
    retry: (localProductId) => ipcRenderer.invoke("automation:retry", localProductId),
    retryPhase: (localProductId, phase) => ipcRenderer.invoke("automation:retryPhase", localProductId, phase),
    retryOnePhase: (localProductId, phase) => ipcRenderer.invoke("automation:retryOnePhase", localProductId, phase),
    replaceLockedDraft: (localProductId) => ipcRenderer.invoke("automation:replaceLockedDraft", localProductId),
    stop: (localProductId) => ipcRenderer.invoke("automation:stop", localProductId),
  },
  accounts: {
    getFixedInfo: (accountName) => ipcRenderer.invoke("accounts:getFixedInfo", accountName),
    saveFixedInfo: (accountName, values) => ipcRenderer.invoke("accounts:saveFixedInfo", accountName, values),
    fixedInfoSchema: () => ipcRenderer.invoke("accounts:fixedInfoSchema"),
    /** 从当前已登录的 VBK 页面自动抓取 providerId，抓不到返回 null。 */
    detectProviderId: () => ipcRenderer.invoke("accounts:detectProviderId"),
    currentProviderId: () => ipcRenderer.invoke("accounts:currentProviderId"),
    listKnownAccounts: () => ipcRenderer.invoke("accounts:listKnownAccounts"),
    providerIdFor: (accountName) => ipcRenderer.invoke("accounts:providerIdFor", accountName),
  },
  settings: { get: () => ipcRenderer.invoke("settings:get"), listModels: (input) => ipcRenderer.invoke("settings:listModels", input), save: (input) => ipcRenderer.invoke("settings:save", input), test: (input) => ipcRenderer.invoke("settings:test", input), testNotification: () => ipcRenderer.invoke("settings:testNotification"), openNotificationSettings: () => ipcRenderer.invoke("settings:openNotificationSettings"), tibetServiceToken: () => ipcRenderer.invoke("settings:tibetServiceToken"), saveTibetServiceToken: (token) => ipcRenderer.invoke("settings:saveTibetServiceToken", token), clearTibetServiceToken: () => ipcRenderer.invoke("settings:clearTibetServiceToken"), verifyTibetServiceToken: () => ipcRenderer.invoke("settings:verifyTibetServiceToken") },
  updates: { status: () => ipcRenderer.invoke("updates:status"), check: () => ipcRenderer.invoke("updates:check"), download: () => ipcRenderer.invoke("updates:download"), openInstaller: () => ipcRenderer.invoke("updates:openInstaller"), showInstallerInFolder: () => ipcRenderer.invoke("updates:showInstallerInFolder"), quitAndInstall: () => ipcRenderer.invoke("updates:quitAndInstall") },
  contacts: { listProviderContactCards: (providerId, searchKeyword) => ipcRenderer.invoke("contacts:listProviderContactCards", providerId, searchKeyword), suggestPoi: (keyword) => ipcRenderer.invoke("contacts:suggestPoi", keyword) },
  cover: {
    generate: (id) => ipcRenderer.invoke("cover:generate", id),
    uploadManual: (args) => ipcRenderer.invoke("cover:uploadManual", args),
    read: (args) => ipcRenderer.invoke("cover:read", args),
    listManual: () => ipcRenderer.invoke("cover:listManualCovers"),
    exists: (args) => ipcRenderer.invoke("cover:exists", args),
    /**
     * 阶段 A：按景点名称查 suggestpoi.json → 地址 / 景点候选列表；
     * UI 在地址列表里选中一个 place 后再调 searchCtripLibraryImages 走阶段 B。
     */
    searchCtripLibraryPlaces: (args) => ipcRenderer.invoke("cover:searchCtripLibraryPlaces", args),
    /**
     * 阶段 B：按已选 place 取该地址下的携程图库图片列表；
     * 链路：searchImage → getImageInfo（BrowserView 内联 fetch）。
     */
    searchCtripLibraryImages: (args) => ipcRenderer.invoke("cover:searchCtripLibraryImages", args),
  },
  events: {
    onWorkspaceUpdated: listener => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: import('../shared/contracts-product-architecture.js').ProductWorkspaceSnapshot) => listener(snapshot);
      ipcRenderer.on('workspace:updated', handler);
      return () => { ipcRenderer.removeListener('workspace:updated', handler); };
    },
    onAgentUpdated(listener) { const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown) => listener(snapshot as never); ipcRenderer.on("agent:updated", handler); return () => ipcRenderer.removeListener("agent:updated", handler); },
    onProductUpdated(listener) { const handler = (_event: Electron.IpcRendererEvent, product: unknown) => listener(product as never); ipcRenderer.on("product:updated", handler); return () => ipcRenderer.removeListener("product:updated", handler); },
    onWorkflowTaskUpdated(listener) { const handler = (_event: Electron.IpcRendererEvent, task: unknown) => listener(task as never); ipcRenderer.on("workflow-task:updated", handler); return () => ipcRenderer.removeListener("workflow-task:updated", handler); },
    onPlanningStateUpdated(listener) { const handler = (_event: Electron.IpcRendererEvent, localProductId: unknown, state: unknown) => listener(localProductId as string, state as never); ipcRenderer.on("planning:updated", handler); return () => ipcRenderer.removeListener("planning:updated", handler); },
    onPageReady(listener) { const handler = () => listener(); ipcRenderer.on("vbk:page-ready", handler); return () => ipcRenderer.removeListener("vbk:page-ready", handler); },
    onUpdateChanged(listener) { const handler = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state as never); ipcRenderer.on("updates:changed", handler); return () => ipcRenderer.removeListener("updates:changed", handler); },
    onDesktopAccessChanged(listener) { const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown) => listener(snapshot as never); ipcRenderer.on("desktop-access:changed", handler); return () => ipcRenderer.removeListener("desktop-access:changed", handler); },
  },
  operationLog: {
    load: (query) => ipcRenderer.invoke("operationLog:load", query),
    capture: (input) => ipcRenderer.invoke("operationLog:capture", input),
    export: (query) => ipcRenderer.invoke("operationLog:export", query),
    open: (path) => ipcRenderer.invoke("operationLog:open", path),
  },
  planning: {
    start: (localProductId) => ipcRenderer.invoke("planning:start", localProductId),
    resume: (localProductId) => ipcRenderer.invoke("planning:resume", localProductId),
    state: (localProductId) => ipcRenderer.invoke("planning:state", localProductId),
    rerunMajorStage: (localProductId, stage) => ipcRenderer.invoke("planning:rerunMajorStage", localProductId, stage),
    acceptItineraryAndRerunCompletion: (localProductId) => ipcRenderer.invoke("planning:acceptItineraryAndRerunCompletion", localProductId),
  },
  memory: {
    saveExplicit: (localProductId, input) => ipcRenderer.invoke("memory:saveExplicit", localProductId, input),
    list: (localProductId, filter) => ipcRenderer.invoke("memory:list", localProductId, filter),
    get: (localProductId, id) => ipcRenderer.invoke("memory:get", localProductId, id),
    update: (localProductId, id, patch) => ipcRenderer.invoke("memory:update", localProductId, id, patch),
    disable: (localProductId, id) => ipcRenderer.invoke("memory:disable", localProductId, id),
    delete: (localProductId, id) => ipcRenderer.invoke("memory:delete", localProductId, id),
    maintenance: (localProductId) => ipcRenderer.invoke("memory:maintenance", localProductId),
    settings: (localProductId, settings) => ipcRenderer.invoke("memory:settings", localProductId, settings),
  },
};
contextBridge.exposeInMainWorld("vbk", api);
