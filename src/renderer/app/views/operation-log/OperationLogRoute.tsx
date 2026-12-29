// 连接操作日志的筛选、导出与关联产品跳转。
import type { OperationLogEntry, OperationLogQuery, ProductDetail } from "../../../../shared/contracts.js";
import type { AppModel } from "../../app.main.model";
import { api, operationStageToSection } from "../../helpers";
import { AppOperationLogPage, useOperationLogState } from "./index";

export function OperationLogRoute({ model }: { model: AppModel }) {
  const { page, loading, refreshedAtLabel, notice, setNotice, refresh } = useOperationLogState(model.apiAvailable);
  const handleRetry = async (entry: OperationLogEntry) => {
    // 真实数据接上后，这里调 automation.retryOnePhase(localProductId, entry.phase)。
    // 现在用 notice 表达「已发起」并让用户感知操作已生效。
    setNotice({ kind: "info", text: `已请求重试「${entry.name}」${entry.phase ? `（${entry.phase}）` : ""}，请在 VBK 浏览器观察执行进度。` });
  };

  // 「详情」：打开该操作关联的产品，并把 VBK 浏览器导航到对应阶段页面。
  // 全局操作（无 localProductId，如登录态检测）没有可跳转的产品，只打开 VBK 浏览器。
  const handleShowDetail = async (entry: OperationLogEntry) => {
    model.setNotice(null);
    const bridge = api();
    if (!bridge) {
      model.setNotice("主进程接口未就绪，无法打开关联产品。");
      return;
    }

    if (!entry.localProductId) {
      model.setView("workspace");
      model.setStage("vbk");
      model.setBrowserOpen(true);
      model.setNotice(`「${entry.name}」是全局操作，没有关联产品；已为你打开 VBK 浏览器。`);
      return;
    }

    // 1) 加载关联产品（拿到 productId 才能构造 VBK 页面 URL）。
    let detail: ProductDetail;
    try {
      detail = await bridge.products.get(entry.localProductId);
    } catch {
      model.setNotice(
        `无法打开日志关联的产品「${entry.productName ?? entry.localProductId}」：该记录属于内置预览样例，本地没有对应产品。接入真实数据源后，这里会直接跳转到该产品。`,
      );
      return;
    }
    model.setProduct(detail);
    model.setView("workspace");
    model.setStage("vbk");
    model.setBrowserOpen(true);

    // 2) 把 VBK 浏览器导航到该操作对应的页面。
    const section = operationStageToSection(entry.stage);
    if (!section) {
      model.setNotice(`已打开产品「${detail.name}」。该操作没有对应的 VBK 页面，可在工作台继续查看。`);
      return;
    }
    const url = section.buildUrl(detail.productId);
    if (!url) {
      model.setNotice(`已打开产品「${detail.name}」。进入「${section.label}」需要先创建产品草稿，请先在销售控制创建产品。`);
      return;
    }
    try {
      await bridge.browser.navigate(url);
      const current = await bridge.browser.currentUrl().catch(() => "");
      if (current) model.setBrowserUrl(current);
      model.setNotice(`已打开产品「${detail.name}」并跳转到「${section.label}」。`);
    } catch (error) {
      model.setNotice(`已打开产品「${detail.name}」，但 VBK 页面跳转失败：${error instanceof Error ? error.message : "请检查浏览器登录状态。"}`);
    }
  };

  const openExportedFile = async (filePath: string) => {
    const bridge = api();
    if (!bridge?.operationLog) {
      setNotice({ kind: "warn", text: "日志打开接口尚未就绪。" });
      return;
    }
    try {
      await bridge.operationLog.open(filePath);
    } catch (error) {
      setNotice({ kind: "warn", text: error instanceof Error ? error.message : "打开日志文件失败。" });
    }
  };

  const handleExport = async (query: OperationLogQuery) => {
    const bridge = api();
    if (!bridge?.operationLog) {
      setNotice({ kind: "warn", text: "日志导出接口尚未就绪。" });
      return;
    }
    try {
      const result = await bridge.operationLog.export(query);
      if (result.canceled) return;
      const filePath = result.path;
      const fileName = filePath?.split(/[\\/]/).pop() ?? "CSV 文件";
      setNotice({
        kind: "info",
        text: `已安全导出 ${result.count} 条日志`,
        action: filePath ? { label: fileName, onClick: () => void openExportedFile(filePath) } : undefined,
      });
    } catch (error) {
      setNotice({ kind: "warn", text: error instanceof Error ? error.message : "日志导出失败。" });
    }
  };

  return (
    <AppOperationLogPage
      loading={loading}
      page={page}
      refreshedAtLabel={refreshedAtLabel}
      onRefresh={(query) => refresh(query)}
      onExport={handleExport}
      onRetry={handleRetry}
      onShowDetail={handleShowDetail}
      notice={notice}
      onDismissNotice={() => setNotice(null)}
    />
  );
}
