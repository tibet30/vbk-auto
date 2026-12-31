// 定义产品存储契约，区分新建规划和普通快照保存。
import type { ProductDetail, ProductSummary } from "../../shared/contracts.js";

/** Legacy name retained for callers; the application now injects only the local SQLite implementation. */
export interface TibetProductService {
  storage?: "local";
  flushInitialInputs?(): Promise<void>;
  list(): Promise<ProductSummary[]>;
  upsert(product: ProductDetail, options?: { queuePlanning: boolean }): Promise<ProductDetail>;
  update(product: ProductDetail, expectedRevision: number): Promise<ProductDetail>;
  get(id: string): Promise<ProductDetail>;
  delete(id: string): Promise<void>;
}

export class TibetProductConflictError extends Error {
  constructor(public readonly latest: ProductDetail, message = "产品已在其他位置更新，请刷新后重试。") {
    super(message);
    this.name = "TibetProductConflictError";
  }
}
