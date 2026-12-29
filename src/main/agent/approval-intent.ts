// 只为纯续跑指令或纯状态追问保留原审批。
const BARE_RECOVERY = /^(?:继续(?:吧|啊|一下|下去|处理|执行|录入)?|接着(?:做|处理|执行)?|再试(?:一次|下)?|重试(?:一下|失败(?:的)?(?:阶段)?)?|从(?:刚才|原处|报错处|失败处)(?:继续|接着)(?:做|处理|执行)?|恢复(?:执行|处理)?|按原方案(?:继续|重试))$/u;
const KEEP_PLAN = /^(?:保持|沿用|按|使用)(?:当前|原|既有)(?:产品)?(?:方案|行程|设置)(?:不变)?$/u;
const NO_CHANGE = /^(?:不要|无需|不再|别|勿|不)(?:修改|改动|调整|变更)(?:当前|原|既有)?(?:产品)?(?:方案|行程|设置|内容)$/u;
const RETRY_STAGE = /^从(?:saleControl|basic|presentation|itinerary|package|pricingInventory|hotelResource|vehicleResource|terms|trafficLine|preflight|销售控制|基本信息|产品图文|行程|套餐|价格库存|酒店资源|用车资源|条款|大交通|预检)阶段(?:继续|重试|恢复)(?:执行|录入)?$/iu;

export function preservesApprovedIntent(content: string): boolean {
  const text = content.trim().replace(/\s+/gu, "").replace(/[。！!]+$/gu, "");
  if (text === "请继续当前产品规划与录入。先读取已有状态，不要重置或重复已验证内容") return true;
  if (BARE_RECOVERY.test(text)) return true;
  const parts = text.split(/[，,。；;]+/u).map(part => part.replace(/^(?:请|只|仅)/u, ""));
  return parts.some(part => KEEP_PLAN.test(part)) && parts.some(part => NO_CHANGE.test(part))
    && parts.some(part => RETRY_STAGE.test(part) || BARE_RECOVERY.test(part))
    && parts.every(part => KEEP_PLAN.test(part) || NO_CHANGE.test(part) || RETRY_STAGE.test(part) || BARE_RECOVERY.test(part));
}

export function isPendingApprovalStatusFollowup(content: string): boolean {
  const text = content.trim().replace(/\s+/gu, "").replace(/[？?。！!]+$/gu, "");
  return /^(?:请|帮我|请帮我)?(?:查看|看看|检查|处理|把|显示|还有哪些|还有什么|为什么还有)?(?:推荐理由|待处理事项|待办事项|当前状态|处理进度|是否完成)(?:如何|怎么样|是什么|有哪些|还有吗|是否完成|完成了吗|处理掉|处理一下|呢)?$/u.test(text);
}
