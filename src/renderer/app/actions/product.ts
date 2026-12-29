// 协调产品创建、工作区切换、对话和后台任务操作。
import { useRef } from "react";
import { workspaceSnapshots } from "../state/workspace-snapshot-store.js";
import type { ProductSummary, ProductWorkflowTask, WorkflowTaskRetryMode } from "../../../shared/contracts.js";
import { aiProviderLabel, hasActiveAiKey } from "../../../shared/contracts.js";
import { api } from "../helpers";
import { validateProductBrief } from "../helpers/product-brief-validation.js";
import type { AppState } from "../state/useAppState";

export function useProductHandlers(state: AppState) {
  const openSequence = useRef(0);
  const creationPending = useRef(false);
  const {
    product,
    input,
    loading,
    createInput,
    settings,
    setInput,
    setLoading,
    setNotice,
    setProduct,
    setProducts,
    setWorkflowTasks,
    setCreating,
    setAutoConfirmCreation,
    setSavingProduct,
    setView,
    setStage,
    setAccountMenuOpen,
    setActiveTaskId,
    setBrowserOpen,
  } = state;

  const send = async (retryContent?: string, keepNotice = false, options: { isRetry?: boolean } = {}) => {
    const retryFallback = options.isRetry
      ? product?.messages?.slice().reverse().find((message) => message.role === "user" && message.content.trim())?.content.trim()
      : "";
    const rawText = (retryContent || input || retryFallback || "").trim();
    if (loading) return;
    if (!product) {
      if (!keepNotice) setNotice("当前未选中产品，请先打开产品后再发送。");
      return;
    }
    const aiApi = api();
    if (!aiApi) {
      setNotice("AI 通道未就绪，请稍后重试。");
      return;
    }
    if (!rawText) {
      setNotice(options.isRetry
        ? "未检测到可重试的问题内容，请在输入框手动重新提交该问题。"
        : "请先输入要发送给 AI 的内容。");
      return;
    }
    const text = rawText;
    // 避免“点击重试后无感知”：先恢复到发送态并清理一次旧notice。
    setNotice(null);
    setInput("");
    setLoading(true);
    if (options.isRetry) {
      setNotice("正在重新发送问题…");
    } else if (!keepNotice) {
      setNotice(null);
    }
    try {
      await aiApi.agent.send(product.id, text);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "方案生成失败，请重试。");
    } finally {
      setLoading(false);
    }
  };

  const cancel = async () => {
    if (!product) return;
    const aiApi = api();
    if (!aiApi) return;
    setNotice("正在取消本次 AI 对话…");
    try {
      await aiApi.agent.pause(product.id);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "取消 AI 对话失败，请稍后重试。");
    }
  };

  const createProduct = async (override?: typeof createInput) => {
    if (creationPending.current) return;
    const productInput = override ?? createInput;
    if (!hasActiveAiKey(settings)) {
      setNotice(`尚未配置 AI 模型，请先到「设置」中配置 ${aiProviderLabel(settings)} 的 API Key 后再创建产品。`);
      return;
    }
    const fieldErrors = validateProductBrief(productInput);
    const firstFieldError = Object.values(fieldErrors)[0];
    if (firstFieldError) {
      setNotice(firstFieldError);
      return;
    }
    creationPending.current = true;
    setSavingProduct(true);
    setNotice(null);
    try {
      const client = api();
      if (!client) throw new Error("应用通道未就绪，请稍后重试。");
      const created = await client.products.create({
        ...productInput,
        destination: productInput.destination.trim(),
        userIdea: (productInput.userIdea ?? "").trim(),
        autoConfirm: false,
      });
      const latestTask = created.workflowTask;
      const visibleCreated = latestTask
        ? { ...created, workflowTask: latestTask, updatedAt: latestTask.updatedAt }
        : created;
      setProducts((items) => [visibleCreated, ...items.filter(item => item.id !== created.id)]);
      if (latestTask) setWorkflowTasks((items) => [latestTask, ...items.filter((item) => item.id !== latestTask.id)]);
      setProduct(visibleCreated);
      setStage("review");
      setView("workspace");
      setCreating(false);
      if (latestTask?.status === "needs_attention" && latestTask.stage === "queued") {
        setNotice("产品已创建，规划未启动。请在产品列表点「从错误处」继续。");
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "创建产品失败，请重试。");
    } finally {
      creationPending.current = false;
      setSavingProduct(false);
      setAutoConfirmCreation(false);
    }
  };

  const openProduct = async (item: ProductSummary) => {
    if (!api()) return;
    setNotice(null);
    setCreating(false);
    setAccountMenuOpen(false);
    try {
      const sequence = ++openSequence.current;
      const client = api()!;
      const opened = client.workspace ? (await workspaceSnapshots.read(client, item.id)).product : await client.products.get(item.id);
      if (sequence !== openSequence.current) return;
      setProduct(opened);
      setActiveTaskId(null);
      const savedDraft = opened.status === "draft_saved" && Boolean(opened.productId);
      setStage(savedDraft ? "vbk" : "review");
      setView("workspace");
      if (savedDraft) {
        setBrowserOpen(true);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "打开产品失败，请重试。");
    }
  };

  const openWorkflowTask = async (task: ProductWorkflowTask) => {
    if (!api()) return;
    setNotice(null);
    setCreating(false);
    setAccountMenuOpen(false);
    try {
      const sequence = ++openSequence.current;
      const client = api()!;
      const opened = client.workspace ? (await workspaceSnapshots.read(client, task.localProductId)).product : await client.products.get(task.localProductId);
      if (sequence !== openSequence.current) return;
      setProduct(opened);
      setActiveTaskId(null);
      setStage(task.stage === "automation" || task.stage === "completed" ? "vbk" : "review");
      setView("workspace");
      requestAnimationFrame(() => {
        document.getElementById("workflow-task-status")?.focus();
      });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "打开任务关联产品失败，请重试。");
    }
  };

  const abandonWorkflowTask = async (task: ProductWorkflowTask) => {
    const client = api();
    if (!client) return false;
    setNotice(null);
    try {
      const abandoned = await client.workflowTasks.abandon(task.id);
      setWorkflowTasks((items) => [abandoned, ...items.filter((item) => item.id !== abandoned.id)]);
      setProducts((items) => items.map((item) => item.id === abandoned.localProductId
        ? { ...item, workflowTask: abandoned, updatedAt: abandoned.updatedAt }
        : item));
      setProduct((current) => current?.id === abandoned.localProductId
        ? { ...current, workflowTask: abandoned }
        : current);
      setNotice(`任务「${abandoned.productName}」已永久废弃；关联产品和携程草稿未删除。`);
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "废弃任务失败，请重试。");
      return false;
    }
  };

  const resumeWorkflowTask = async (task: ProductWorkflowTask, mode: WorkflowTaskRetryMode) => {
    const client = api();
    if (!client) return false;
    setNotice(null);
    try {
      const resumed = await client.workflowTasks.resume(task.id, mode);
      setWorkflowTasks((items) => [resumed, ...items.filter((item) => item.id !== resumed.id)]);
      setProducts((items) => items.map((item) => item.id === resumed.localProductId
        ? { ...item, workflowTask: resumed, updatedAt: resumed.updatedAt }
        : item));
      setProduct((current) => current?.id === resumed.localProductId
        ? { ...current, workflowTask: resumed }
        : current);
      setNotice(mode === "from_error"
        ? `任务「${resumed.productName}」已从报错处继续执行。`
        : `任务「${resumed.productName}」已从头开始重新执行。`);
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "继续执行失败，请重试。");
      return false;
    }
  };

  const deleteProduct = async (item: ProductSummary) => {
    if (!api()) return false;
    setNotice(null);
    try {
      await api()!.products.delete(item.id);
      setProducts((items) => items.filter((candidate) => candidate.id !== item.id));
      if (product?.id === item.id) setProduct(null);
      setNotice(`已删除本机产品「${item.name}」。VBK 平台上的产品未受影响。`);
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "删除产品失败，请重试。");
      return false;
    }
  };

  return {
    send,
    cancel,
    createProduct,
    openProduct,
    openWorkflowTask,
    abandonWorkflowTask,
    resumeWorkflowTask,
    deleteProduct,
  };
}
