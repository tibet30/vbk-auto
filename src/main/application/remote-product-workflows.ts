// 准备新产品和首条规划任务，并协调产品回读与删除。
import type { CreateProductInput, ProductDetail, ProductSummary } from "../../shared/contracts.js";
import type { VbkDatabase } from "../infrastructure/database/database.js";
import type { TibetProductService } from "../infrastructure/tibet-products.js";
import type { ProductWorkflow } from "./product-workflow-coordinator.js";
import { productNotFound } from "../infrastructure/db-errors.js";
import { requiresOperatorSmallGroup, SMALL_GROUP_CHOICE_REQUIRED } from "../../shared/operator-small-group.js";
import { prepareProductWithAccountButler } from "../operations/account-butler-inject.js";

export async function listRemoteProducts(
  remoteProducts: TibetProductService,
): Promise<ProductSummary[]> {
  return remoteProducts.list();
}

export async function createRemoteProduct(
  db: VbkDatabase,
  remoteProducts: TibetProductService,
  input: CreateProductInput,
  accountName: string | null,
  vbkAccount: string | null = null,
  initialDraft?: ProductDetail,
): Promise<{ product: ProductDetail; injectReason?: string; injected: boolean }> {
  const needsChoice = requiresOperatorSmallGroup(input.productForm);
  if (needsChoice && typeof input.operatorSplitGroup !== "boolean") throw new Error(SMALL_GROUP_CHOICE_REQUIRED);
  if (!needsChoice && input.operatorSplitGroup !== undefined) throw new Error("仅跟团游需要选择是否拼小团，请核对产品形态。");
  const draft = initialDraft ?? db.buildProductSnapshot(input);
  const { product: preparedProduct, injectResult } = prepareProductWithAccountButler(db, draft, accountName);
  const product: ProductDetail = {
    ...preparedProduct,
    ...(vbkAccount ? { vbkAccount } : {}),
  };
  const saved = await remoteProducts.upsert(product, { queuePlanning: true });
  const cached = remoteProducts.storage === "local" ? saved : db.importProductSnapshot(saved);
  return { product: cached, injectReason: injectResult.reason, injected: injectResult.written };
}

export async function getRemoteProduct(
  db: VbkDatabase,
  remoteProducts: TibetProductService,
  id: string,
): Promise<ProductDetail> {
  const remote = await remoteProducts.get(id);
  return remoteProducts.storage === "local" ? remote : db.importProductSnapshot(remote);
}

export async function getProductForRead(
  db: VbkDatabase,
  remoteProducts: TibetProductService,
  id: string,
  activeWorkflow?: ProductWorkflow,
): Promise<ProductDetail> {
  if (remoteProducts.storage === "local") return remoteProducts.get(id);
  const local = db.getProduct(id);
  if (activeWorkflow) {
    if (!local) throw productNotFound(id);
    return local;
  }
  const remote = await remoteProducts.get(id);
  const currentLocal = db.getProduct(id);
  if (currentLocal && localChangedDuringRemoteRead(local, currentLocal)) return currentLocal;
  if (currentLocal && !isStrictlyNewer(remote.updatedAt, currentLocal.updatedAt)) return currentLocal;
  return db.importProductSnapshot(remote);
}

function isStrictlyNewer(remoteUpdatedAt: string, localUpdatedAt: string): boolean {
  const remoteTime = Date.parse(remoteUpdatedAt);
  const localTime = Date.parse(localUpdatedAt);
  return Number.isFinite(remoteTime) && Number.isFinite(localTime) && remoteTime > localTime;
}

function localChangedDuringRemoteRead(
  before: ProductDetail | undefined,
  after: ProductDetail,
): boolean {
  if (!before) return true;
  return before.updatedAt !== after.updatedAt
    || before.productJsonVersion !== after.productJsonVersion
    || before.status !== after.status;
}

export async function deleteRemoteProduct(
  db: VbkDatabase,
  remoteProducts: TibetProductService,
  id: string,
): Promise<boolean> {
  if (remoteProducts.storage === "local") {
    await remoteProducts.delete(id);
    return true;
  }
  const local = db.getProduct(id);
  const snapshot = local ?? await remoteProducts.get(id);
  await remoteProducts.delete(id);
  if (!local) return true;
  try {
    return db.deleteProduct(id);
  } catch (error) {
    await remoteProducts.upsert(snapshot);
    throw error;
  }
}
