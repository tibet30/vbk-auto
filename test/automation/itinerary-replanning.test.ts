// 验证文案越界时已确认的录入任务退回规划，旧确认不能用于继续。
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { isPreparationRun } from "../../src/main/agent/preparation-run.js";
import { approvalForRun, agentProductVersion, recoverEquivalentApproval } from "../../src/main/agent/integration-gates.js";
import { automationSession } from "../../src/main/automation/automation.main/runtime/session.js";
import { ItineraryCopyReplanningError } from "../../src/main/automation/automation.main/itinerary-copy-safety.js";
import type { AutomationRunContext } from "../../src/main/automation/automation.main/automation.main.context.js";
import type { AutomationRun } from "../../src/shared/contracts.js";

for (const failure of ["changed", "unchanged", "replaced"] as const) {
  test(`行程文案异常及当前审批的持久化边界 ${failure}`, () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vbk-replan-"));
    let db = new VbkDatabase(dir);
    try {
      const product = db.createProduct({ destination: "成都", days: 2, productForm: "privateTour" });
      const id = product.id;
      const approve = (key: string) => db.saveAgentSnapshot({
        localProductId: id,
        run: { id: key, status: "running", intentVersion: key, createdAt: "a", updatedAt: "b" },
        events: [{ id: key, runId: key, type: "approval", createdAt: "b", content: "确认", data: { approval: {
          id: key, status: "approved", intentVersion: key, accountKey: "operator", scope: ["vbk.write_phase:itinerary"],
          productVersion: agentProductVersion(product),
        } } }],
      });
      approve("first");
      const run: AutomationRun = { id: "automation", status: "running", currentPhase: "itinerary", logs: [],
        phases: [{ phase: "itinerary", status: "running" }] };
      const session = automationSession({ db, agentControlled: true, emit: () => {} } as AutomationRunContext, id, run);
      if (failure === "replaced") approve("next");
      session.fail(failure === "unchanged" ? new Error("页面不可用") : new ItineraryCopyReplanningError("增加午餐"));
      db.close();
      db = new VbkDatabase(dir);
      const current = db.getProduct(id)!;
      const state = db.getAgentSnapshot(id)!;
      assert.equal(current.automation?.status, "failed");
      if (failure === "changed") {
        assert.equal(current.status, "planning");
        assert.equal(isPreparationRun(state), true);
        assert.equal(state.run?.status, "paused");
        assert.notEqual(state.run?.id, "first");
        assert.equal(approvalForRun(state), undefined);
        assert.equal(recoverEquivalentApproval(current, state), undefined);
        assert.equal(db.latestWorkflowTaskForProduct(id)?.stage, "planning");
        assert.equal(db.latestWorkflowTaskForProduct(id)?.status, "needs_attention");
        assert.equal(state.pendingApproval, undefined);
      } else {
        assert.equal(approvalForRun(state)?.id, failure === "replaced" ? "next" : "first");
        if (failure === "unchanged") assert.equal(current.status, "blocked");
      }
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
