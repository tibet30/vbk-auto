// 将通用智能体写入动作的预览、执行和只读核查绑定到同一产品许可。
import type { AgentSkill, AgentSkillAction, AgentSkillContext } from "../../types.js";

export interface VbkProductBasicInfo {
  supplierProductName: string;
  meetingCity: string;
  days: number;
  nights: number;
  servicePhone: string;
  butlerName: string;
}

export type VbkWriteGateResult =
  | { allowed: false; reason: string }
  | {
    allowed: true;
    accountKey: string;
    vbkProductId: string;
    confirmationId: string;
    targetKey: string;
    info: VbkProductBasicInfo;
  };

type Target = NonNullable<AgentSkillContext["target"]>;

export interface VbkWritePort {
  gate(productId: string): Promise<VbkWriteGateResult>;
  writeBasicInfo(productId: string, target: Target): Promise<{ before: string; result: string }>;
  verifyBasicInfo(productId: string, target: Target): Promise<string>;
}

function requireProductId(args: Record<string, unknown>): string {
  const value = args.productId;
  if (typeof value !== "string" || !value.trim()) throw new Error("缺少必填参数 productId（本地产品 id）。");
  return value.trim();
}

function describeBasicInfo(info: VbkProductBasicInfo): string {
  return [
    `供应商产品名：${info.supplierProductName}`,
    `集合城市：${info.meetingCity}`,
    `天数：${info.days} 天 ${info.nights} 晚`,
    `400 电话：${info.servicePhone}`,
    `管家联系人：${info.butlerName}`,
  ].join("\n");
}

function executionTarget(context: AgentSkillContext) {
  if (!context.target?.targetKey || !context.target.accountKey) throw new Error("写入缺少审批目标，请重新确认。");
  return context.target;
}

export function createVbkWriteSkill(port: VbkWritePort): AgentSkill {
  const inspect = async (args: Record<string, unknown>) => {
    const gate = await port.gate(requireProductId(args));
    if (!gate.allowed) throw new Error(`产品门禁未通过，拒绝写入：${gate.reason}`);
    if (!gate.accountKey || !gate.vbkProductId || !gate.targetKey || !gate.confirmationId) {
      throw new Error("缺少后台账号、VBK 产品 id 或确认凭据，拒绝写入。");
    }
    return gate;
  };
  const basicInfoAction: AgentSkillAction = {
    name: "vbk.product.basicInfo",
    kind: "write",
    label: "写入产品基本信息",
    risk: "high",
    description:
      "把本地产品的基本信息（供应商产品名/集合城市/天数/400 电话/管家联系人）写入 VBK。"
      + "只允许对已通过程序检查且已完成运营确认的产品执行。",
    parameters: {
      type: "object",
      properties: { productId: { type: "string", description: "本地产品 id" } },
      required: ["productId"],
      additionalProperties: false,
    },
    async target(args) {
      const { targetKey, accountKey } = await inspect(args);
      return { action: "vbk.product.basicInfo", targetKey, accountKey, risk: "high" };
    },
    async preview(args, context) {
      const gate = await inspect(args);
      if (context.target && (gate.targetKey !== context.target.targetKey || gate.accountKey !== context.target.accountKey)) {
        throw new Error("生成预览时产品或账号已变化，请重新确认。");
      }
      return {
        summary: `写入 VBK 产品基本信息（VBK 产品 id ${gate.vbkProductId}，确认凭据 ${gate.confirmationId}）`,
        diff: describeBasicInfo(gate.info),
      };
    },
    async execute(args, context) {
      const written = await port.writeBasicInfo(requireProductId(args), executionTarget(context));
      return {
        content: `已写入 VBK 产品基本信息：${written.result}`,
        summary: written.result.slice(0, 80),
        before: written.before,
        result: written.result.slice(0, 500),
      };
    },
    async reconcile(args, context) {
      const detail = await port.verifyBasicInfo(requireProductId(args), executionTarget(context));
      return { landed: true, detail };
    },
  };

  return {
    id: "vbk-write",
    label: "VBK 后台（写入）",
    description: "向 VBK 写入已通过程序检查与运营确认的产品数据；每次写入都要授权并留下收据。",
    actions: [basicInfoAction],
  };
}
