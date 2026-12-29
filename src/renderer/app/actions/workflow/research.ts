// 提交人工核查、匹配车辆并在当前产品内刷新待处理事项和住宿草稿。
import { api } from "../../helpers";
import { usesPlatformHotelRules } from "../../../../shared/platform-hotel-rules.js";
import type { PoiIssueDeleteTarget } from "../../../../shared/poi-issue-delete.js";
import type { WorkflowDeps } from "./types.js";

export function buildResearchHandlers(deps: WorkflowDeps & { openLogin: () => void; isCurrentProduct: () => boolean }) {
  const { state, openLogin, isCurrentProduct } = deps;
  const {
    product,
    activeTask,
    setLoading,
    setNotice,
    isVbkLoggedIn,
    resolvingVehicleTaskId,
    setResolvingVehicleTaskId,
    refreshingIssues,
    setRefreshingIssues,
    setActiveTaskId,
    verificationNote,
    setVerificationNote,
    setJustConfirmedTaskId,
    setProduct,
    setReadiness,
  } = state;

  /** 把运营填写的核查结果提交到 main 端，并触发一次 AI 续答以更新产品草稿。 */
  const confirmTask = async () => {
    if (!product || !activeTask) return;
    if (!verificationNote.trim()) {
      setNotice("请填写在 VBK 或公开来源查到的实际结果，再确认。");
      return;
    }

    setLoading(true);
    try {
      const confirmedId = activeTask.id;
      await api()!.research.accept(product.id, confirmedId, verificationNote.trim());
      await api()!.agent.send(
        product.id,
        `运营人员已完成「${activeTask.label}」核查，结果如下：${verificationNote.trim()}。请仅使用这段已核实信息更新产品草稿中对应字段；如仍缺少录入所需数据，请明确保留待核查项。`,
      );
      if (!isCurrentProduct()) return;
      setVerificationNote("");
      setActiveTaskId(null);
      setJustConfirmedTaskId(confirmedId);
      window.setTimeout(() => {
        if (isCurrentProduct()) setJustConfirmedTaskId((current) => (current === confirmedId ? null : current));
      }, 1200);
    } catch (error) {
      if (isCurrentProduct()) setNotice(error instanceof Error ? error.message : "无法保存核查结果。");
    } finally {
      setLoading(false);
    }
  };

  /** 让 VBK 后端去匹配一个用车资源组；成功后刷新 readiness。 */
  const resolveVehicleTask = async () => {
    if (!product || !activeTask || resolvingVehicleTaskId) return;
    if (!isVbkLoggedIn) {
      openLogin();
      return;
    }

    setResolvingVehicleTaskId(activeTask.id);
    setNotice(null);
    state.setBrowserOpen(true);
    try {
      const result = await api()!.research.resolveVehicleResource(product.id, activeTask.id);
      if (!isCurrentProduct()) return;
      if (!result) {
        setNotice("VBK 未返回可匹配的用车资源组，请调整全程用车总成本或关键词后重试。");
        return;
      }
      setNotice(`已匹配资源组：${result.resourceGroupName}（ID ${result.resourceGroupId}）。`);
      setVerificationNote("");
      setActiveTaskId(null);
      const readiness = await api()!.products.readiness(product.id);
      if (isCurrentProduct()) setReadiness(readiness);
    } catch (error) {
      if (isCurrentProduct()) setNotice(error instanceof Error ? error.message : "无法匹配车辆或回读录入前检查结果。");
    } finally {
      if (isCurrentProduct()) setResolvingVehicleTaskId(null);
    }
  };

  /** 删除 POI 待处理项，并同步从每日行程移除对应景点。 */
  const deletePoiIssue = async (target: PoiIssueDeleteTarget, name: string) => {
    if (!product || !api()) return;
    setNotice(null);
    try {
      const result = await api()!.research.removePoiIssue(product.id, target);
      if (!isCurrentProduct()) return;
      setProduct(result.product);
      setReadiness(result.readiness);
      setActiveTaskId(null);
      setVerificationNote("");
      const removed = result.removedNames.length
        ? `，并从每日行程移除 ${result.removedNames.join("、")}`
        : "（当前行程已无该景点）";
      setNotice(`已删除「${name}」待处理项${removed}。`);
    } catch (error) {
      if (isCurrentProduct()) setNotice(error instanceof Error ? error.message : "删除 POI 失败，请重试。");
      throw error;
    }
  };

  /** 重算并清理已由当前 product_json 满足的历史待处理事项。 */
  const refreshResearchIssues = async () => {
    if (!product || !api() || refreshingIssues) return;
    setRefreshingIssues(true);
    setNotice(null);
    try {
      if (usesPlatformHotelRules(product.product) && product.automation?.phases.some(phase => phase.phase === "hotelResource" && phase.status === "failed")) {
        const result = await api()!.automation.refreshHotelDraftState(product.id);
        if (!isCurrentProduct()) return;
        setProduct(result.product); setReadiness(result.readiness);
        setNotice("住宿规则草稿已回读确认，指定酒店为空。任务保持暂停，其余阶段尚未执行。");
        return;
      }
      const result = await api()!.research.refreshIssues(product.id);
      if (!isCurrentProduct()) return;
      setProduct(result.product);
      state.setReadiness(result.readiness);
      setActiveTaskId(null);
      setVerificationNote("");
      const changes = [
        result.reopened > 0 ? `重新打开 ${result.reopened} 项人工核验。` : "",
        result.confirmed > 0 ? `清理 ${result.confirmed} 项。` : "",
      ].filter(Boolean);
      setNotice(changes.length > 0 ? `已刷新待处理事项，${changes.join("")}` : "已刷新待处理事项，暂无可自动清理项。");
    } catch (error) {
      if (isCurrentProduct()) setNotice(error instanceof Error ? error.message : "刷新待处理事项失败。");
    } finally {
      if (isCurrentProduct()) setRefreshingIssues(false);
    }
  };

  return { confirmTask, resolveVehicleTask, refreshResearchIssues, deletePoiIssue };
}
