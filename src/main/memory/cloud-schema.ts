// 严格校验桌面操作和云端回读的范围、标识及内容。
import { z } from "zod";
import { PRODUCT_FORMS } from "../../shared/product-form.js";
import { REVIEW_FINDINGS, TEAM_MEMORY_TOPICS } from "../../shared/contracts-cloud-memory.js";
import { sensitiveMemoryText } from "./memory-parser.js";

const positive = z.number().int().positive();
const id = z.string().uuid();
const topic = z.enum(TEAM_MEMORY_TOPICS);
const owner = { ownerUserId: positive };
const protectedText = [
  /[\p{Cs}\p{Cf}\p{Cc}]|手机|authorization|姓名|联系人|收件人|客户名|游客名|管家名|(?:账号|邮箱|电话)(?:\s+|[:=])/iu,
  /(?:客户|旅客|游客|管家|联系人|负责人|姓[名氏]|导游|司机)(?:姓名)?(?:\s*[:=为是]|\s+)\s*\S+/u,
  /sk-[a-z0-9_-]{6,}|vbk[_-]\w+|[a-z0-9_-]{32,}|\S+@\S+\.\S+/iu,
  /(?:^|\D)(?:(?:\+?86[- ]?)?1[3-9](?:[- ]?\d){9}|0\d{2,3}[- ]?\d{7,8}|\d{15,19}[xX]?)(?:\D|$)/u,
  /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|\{.*\}|basicInfo|productId|supplierProductCode|userIdea|dailyDescription/iu,
  /(?:原始(?:产品|需求|行程|会话|消息)|(?:用户|客户|产品|需求|行程|对话|聊天)(?:原文|原话|全文|原始需求|原始内容))\s*[:=]/u,
  /(?:用户输入|产品(?:ID|编号|名称)|订单(?:号|编号)|客户(?:电话|地址)|联系方式|meetingCity|destinationCity|hotelCity)\s*[:=]/iu,
];

export function sensitiveCloudText(text: string): boolean {
  const value = text.normalize("NFKC");
  return sensitiveMemoryText(value) || protectedText.some(rule => rule.test(value));
}

const safe = (limit: number, min = 1) => z.string().min(min).max(limit)
  .refine(text => text.trim().length >= min && !sensitiveCloudText(text));

export const cloudCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({ ...owner, action: z.literal("configure"), enabled: z.boolean() }).strict(),
  z.object({ ...owner, action: z.literal("sync") }).strict(),
  z.object({ ...owner, action: z.literal("refreshTeam") }).strict(),
  z.object({ ...owner, action: z.literal("configureTeam"), useTeam: z.boolean(), teamId: positive.optional() }).strict(),
  z.object({ ...owner, action: z.literal("resolve"), id, version: positive, choice: z.enum(["local", "remote"]) }).strict(),
]).refine(command => command.action !== "configureTeam" || !command.useTeam || !!command.teamId);

const fields = {
  topic: safe(64), content: safe(1000, 2), conditions: z.array(safe(120)).max(10), enabled: z.boolean(),
};
const record = z.discriminatedUnion("deleted", [
  z.object({ id, version: positive, deleted: z.literal(true) }).strict(),
  z.object({ id, version: positive, deleted: z.literal(false), ...fields }).strict(),
]);
const count = z.int().nonnegative();
const productForm = z.enum(PRODUCT_FORMS);
const finding = z.enum(REVIEW_FINDINGS);
const point = z.object({
  code: finding, content: safe(300, 2), contributors: positive.min(2), products: positive,
}).strict().refine(p => p.products >= p.contributors);
const group = z.object({
  productForm, topic, contributors: positive.min(2), summary: safe(2000), points: z.array(point).min(1),
}).strict().refine(row => row.points.every(p => p.contributors <= row.contributors)
  && new Set(row.points.map(p => p.code)).size === row.points.length
  && row.points.reduce((sum, p) => sum + p.contributors, 0) >= row.contributors);
const team = z.object({
  id: positive, name: z.string().trim().min(1).max(150), joinedAt: z.iso.datetime({ offset: true }),
  reviewCount: count, contributors: count,
  topics: z.array(group).max(TEAM_MEMORY_TOPICS.length * PRODUCT_FORMS.length)
    .refine(rows => new Set(rows.map(row => row.productForm + "/" + row.topic)).size === rows.length),
}).strict().refine(t => t.reviewCount >= t.contributors && t.topics.every(g =>
  g.contributors <= t.contributors && g.points.every(p => p.products <= t.reviewCount)));
export const cloudSnapshotSchema = z.object({
  ...owner, team: team.nullable(), reviewId: id.optional(),
  privateMemories: z.array(record).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
}).strict();
export const reviewSchema = z.object({
  action: z.literal("review"), id, teamId: positive, joinedAt: z.iso.datetime({ offset: true }), productForm,
  findings: z.array(finding).max(REVIEW_FINDINGS.length).refine(values => new Set(values).size === values.length),
}).strict();
export const cloudChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), id, baseVersion: z.number().int().nonnegative(), ...fields }).strict(),
  z.object({ action: z.literal("delete"), id, baseVersion: z.number().int().nonnegative() }).strict(),
  reviewSchema,
]);
