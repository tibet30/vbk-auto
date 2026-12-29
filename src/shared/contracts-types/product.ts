// 声明产品列表、详情、创建入参和就绪状态契约。

import type { ProductWorkflowTask } from "./workflow.js";
import type { ResearchTask, ConversationMessage } from "./conversation.js";
import type { AutomationRun } from "./automation.js";
import type { PhaseRecovery } from "./advisor.js";

export interface ProductSummary {
  id: string;
  name: string;
  status: "planning" | "review" | "automating" | "draft_saved" | "blocked";
  coverNeedsReplacement?: boolean;
  productId?: string;
  vbkAccount?: string;
  updatedAt: string;
  revision?: number;
  workflowTask?: ProductWorkflowTask;
  executionTime?: import("../product-execution-time.js").ProductExecutionTime;
}

export interface CreateProductInput {
  destination: string;
  days: number;
  operatorSplitGroup?: boolean;
  productForm: import("../product-form.js").ProductForm;
  userIdea?: string;
  ideaSource?: "manual" | "document";
  ideaOptimization?: ProductIdeaOptimizationReceipt;
  autoConfirm?: boolean;
}

export interface ProductIdeaOptimizationRequest {
  destination: string;
  days: number;
  productForm: import("../product-form.js").ProductForm;
  userIdea: string;
}

export interface ProductIdeaOptimizationChange {
  before: string;
  after: string;
  reason: string;
}

export interface ProductIdeaOptimizationResult {
  optimizedIdea: string;
  preservedItems: string[];
  changes: ProductIdeaOptimizationChange[];
  recommendations: string[];
  warnings: string[];
  sourceFingerprint: string;
  provider: string;
  model: string;
  optimizedAt: string;
}

export interface ProductIdeaOptimizationReceipt extends ProductIdeaOptimizationResult {
  originalIdea: string;
}

export interface ProductReadiness {
  ready: boolean;
  completion: number;
  issues: Array<{ label: string; detail: string }>;
}

export interface ProductDetail extends ProductSummary {
  planVersion?: number;
  evidenceVersion?: number;
  viewRevision?: number;
  plan?: import('../contracts-product-architecture.js').ProductPlan;
  resourceEvidence?: import('../contracts-product-architecture.js').ProductResourceEvidence;
  product: Record<string, unknown>;
  messages: ConversationMessage[];
  researchTasks: ResearchTask[];
  automation?: AutomationRun;
  productJsonVersion?: number;
  basicInfoSaved?: boolean;
  planning?: import("../contracts-planning.js").PlanningPlanV2;
  aiUsage?: import("../contracts-ai-usage.js").ProductAiUsage;
  recovery?: { phases: Record<string, PhaseRecovery> };
}
