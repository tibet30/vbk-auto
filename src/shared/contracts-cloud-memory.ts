// 桌面端与 Tibet 的个人记忆同步、产品复盘和团队经验契约。
import type { ProductForm } from "./product-form.js";

export const TEAM_MEMORY_TOPICS = [
  "general", "hotel", "copywriting", "itinerary", "transport", "pricing", "workflow",
] as const;
export type TeamMemoryTopic = typeof TEAM_MEMORY_TOPICS[number];
export const REVIEW_FINDINGS = [
  "multi_city_stay", "stay_city_corrected", "poi_removed", "poi_choice", "itinerary_reworked",
  "separate_return", "train_only", "shared_vehicle", "no_vehicle", "manual_cover", "presentation_reworked",
  "commercial_reworked", "approval_replanned", "entry_recovered",
] as const;
export type ReviewFinding = typeof REVIEW_FINDINGS[number];

export interface PrivateFields {
  topic: string;
  content: string;
  conditions: string[];
  enabled: boolean;
}
export type PrivateRecord = { id: string; version: number } & (
  | { deleted: true }
  | ({ deleted: false } & PrivateFields)
);
export type PrivateChange = { id: string; baseVersion: number } & (
  | { action: "delete" }
  | ({ action: "save" } & PrivateFields)
);

export interface ProductReview {
  action: "review";
  id: string;
  teamId: number;
  joinedAt: string;
  productForm: ProductForm;
  findings: ReviewFinding[];
}
export interface TeamTopic {
  productForm: ProductForm;
  topic: TeamMemoryTopic;
  contributors: number;
  summary: string;
  points: Array<{ code: string; content: string; contributors: number; products: number }>;
}
export interface MemoryTeam {
  id: number;
  name: string;
  joinedAt: string;
  reviewCount: number;
  contributors: number;
  topics: TeamTopic[];
}
export interface RemoteMemorySnapshot {
  ownerUserId: number;
  privateMemories: PrivateRecord[];
  team: MemoryTeam | null;
  reviewId?: string;
}
export interface MemoryConflict {
  id: string;
  version: number;
  local: string | null;
  remote: string | null;
}
export interface ConflictChoice {
  id: string;
  version: number;
  choice: "local" | "remote";
}
export type CloudMemoryCommand = { action: "status" } | ({ ownerUserId: number } & (
  | { action: "configure"; enabled: boolean }
  | { action: "sync" }
  | { action: "refreshTeam" }
  | { action: "configureTeam"; useTeam: boolean; teamId?: number }
  | ({ action: "resolve" } & ConflictChoice)
));
export interface CloudMemoryView {
  ownerUserId: number;
  enabled: boolean;
  useTeam: boolean;
  lastSyncAt?: string;
  pending: number;
  conflicts: MemoryConflict[];
  pendingReviews: number;
  reviewError?: string;
  team?: MemoryTeam | null;
  error?: string;
}
