// 串行处理个人同步、复盘读取和办公智能体授权，丢弃已退出账号的异步响应。
import { useEffect, useRef, useState } from "react";
import { api } from "../../helpers/constants.js";
import type { CloudMemoryCommand, CloudMemoryView } from "../../../../shared/contracts-cloud-memory.js";

type WithoutOwner<T> = T extends unknown ? Omit<T, "ownerUserId"> : never;
export type CloudAction = WithoutOwner<CloudMemoryCommand>;

export interface CloudPanelProps {
  view: CloudMemoryView;
  busy: boolean;
  pending?: CloudAction["action"] | null;
  error?: string;
  run(action: CloudAction): Promise<boolean>;
}

class OwnerChanged extends Error {}

export async function requestCloudView(
  invoke: (command: CloudMemoryCommand) => Promise<CloudMemoryView>,
  action: CloudAction,
  current?: Pick<CloudMemoryView, "ownerUserId" | "team">,
) {
  const ownerUserId = current?.ownerUserId;
  let result: CloudMemoryView;
  if (action.action === "status") {
    result = await invoke(action);
  } else {
    if (!ownerUserId) throw new OwnerChanged("请先读取当前账号的同步状态。");
    if (action.action === "configureTeam" && action.useTeam && (!action.teamId || current?.team?.id !== action.teamId)) {
      throw new Error("请先刷新当前团队。");
    }
    result = await invoke({ ...action, ownerUserId });
  }
  if (ownerUserId !== undefined && result.ownerUserId !== ownerUserId) {
    throw new OwnerChanged("账号已切换，请重新打开设置。");
  }
  if (action.action === "refreshTeam" && result.team === undefined) {
    throw new Error("暂时无法读取团队复盘，请检查网络连接。");
  }
  if (action.action === "configureTeam" && action.useTeam && result.team?.id !== action.teamId) {
    throw new Error("当前团队发生变化，无法确认操作结果。");
  }
  if (result.team === undefined && current?.team !== undefined) {
    return { ...result, team: current.team };
  }
  return result;
}

export function useMemoryCloud(accountId?: number) {
  const [view, setView] = useState<CloudMemoryView>();
  const [pending, setPending] = useState<CloudAction["action"] | null>("status");
  const [syncError, setSyncError] = useState("");
  const [teamError, setTeamError] = useState("");
  const [localRevision, setLocalRevision] = useState(0);
  const inFlight = useRef<symbol | undefined>(undefined);

  const run = async (action: CloudAction) => {
    if (inFlight.current) return false;
    const operation = Symbol(action.action);
    inFlight.current = operation;
    const teamRequest = action.action === "refreshTeam" || action.action === "configureTeam";
    const setError = teamRequest ? setTeamError : setSyncError;
    setError("");
    setPending(action.action);
    try {
      const bridge = api()?.memory;
      if (!bridge?.cloud) throw new Error("云端记忆服务尚未就绪，本机记忆仍可使用。");
      const current = view ?? (accountId === undefined ? undefined : { ownerUserId: accountId });
      const next = await requestCloudView(command => bridge.cloud(command), action, current);
      if (inFlight.current !== operation) return false;
      setView(next);
      if (["sync", "configure", "resolve"].includes(action.action)) setLocalRevision(previous => previous + 1);
      return true;
    } catch (reason) {
      if (inFlight.current !== operation) return false;
      if (reason instanceof OwnerChanged) {
        setView(undefined);
        setSyncError(reason.message);
      } else {
        if (teamRequest && view) setView({ ...view, team: undefined });
        setError(reason instanceof Error ? reason.message : "操作未完成，请检查连接后重试。");
      }
      return false;
    } finally {
      if (inFlight.current === operation) {
        inFlight.current = undefined;
        setPending(null);
      }
    }
  };

  useEffect(() => {
    void run({ action: "status" });
    return () => { inFlight.current = undefined; };
  }, []);

  return { view, run, pending, syncError, teamError, localRevision };
}
