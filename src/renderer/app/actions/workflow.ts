// 组装工作区动作，并将异步核查结果限定在发起操作时打开的产品内。
import { useLayoutEffect, useMemo } from "react";
import type { AppState } from "../state/useAppState";
import { buildResearchHandlers } from "./workflow/research.js";
import { buildAutomationHandlers } from "./workflow/automation.js";
import { buildLoginHandlers } from "./workflow/login.js";
import { buildRoutingHandlers } from "./workflow/routing.js";

export function useWorkflowHandlers(state: AppState) {
  const scope = useMemo(() => ({ active: false }), [state.product?.id]);
  const { setRefreshingIssues, setResolvingVehicleTaskId, setJustConfirmedTaskId } = state;
  useLayoutEffect(() => {
    scope.active = true;
    setRefreshingIssues(false);
    setResolvingVehicleTaskId(null);
    setJustConfirmedTaskId(null);
    return () => { scope.active = false; };
  }, [scope, setRefreshingIssues, setResolvingVehicleTaskId, setJustConfirmedTaskId]);
  const researchDeps = { state };
  const loginHandlers = buildLoginHandlers(researchDeps);
  const fullDeps = { state, openLogin: loginHandlers.openLogin, isCurrentProduct: () => scope.active };
  return {
    ...buildResearchHandlers(fullDeps),
    ...buildAutomationHandlers(researchDeps),
    ...loginHandlers,
    ...buildRoutingHandlers(researchDeps),
  };
}
