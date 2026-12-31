// 提供本地产品归属、首次输入和诊断队列的数据库操作。
import * as initial from "./parts/initial-input-outbox.js";
import type { CreateProductInput, ProductDetail } from "../../../shared/contracts.js";
import type { ProductTelemetryReport } from "../../../shared/product-usage-report.js";
import { ProductExecutionDatabase } from "./execution-database.js";
import * as state from "./parts/local-product-state.js";
import { recordResourceObservation } from './parts/product-architecture-store.js';
import type { ProductResourceEvidence } from '../../../shared/contracts-product-architecture.js';

export class LocalProductDatabase extends ProductExecutionDatabase {
  recordResourceObservation(id: string, observation: NonNullable<ProductResourceEvidence['observations']>[number]) {
    recordResourceObservation(this.db, id, observation);
  }
  readLocalProductState(id: string) { return state.readLocalProductState(this.db, id); }
  attachLocalProductState(product: ProductDetail, owner: number, revision: number) {
    state.attachLocalProductState(this.db, product, owner, revision);
  }
  saveLocalProductState(product: ProductDetail, owner: number, revision: number) {
    return state.saveLocalProductState(this.db, product, owner, revision);
  }
  ownedLocalProductIds(owner: number) { return state.ownedLocalProductIds(this.db, owner); }
  listOwnedLocalProductSummaries(owner: number) { return state.listOwnedLocalProductSummaries(this.db, owner); }
  enqueueInitialInput(owner: number, draft: ProductDetail, input: CreateProductInput) {
    initial.enqueueInitialInput(this.db, owner, draft.id, draft.updatedAt, input);
  }
  dueInitialInputs(owner: number, now: number) { return initial.dueInitialInputs(this.db, owner, now); }
  settleInitialInput(owner: number, id: string, result: "sent" | "conflict" | number) {
    initial.settleInitialInput(this.db, owner, id, result);
  }
  enqueueDiagnostic(owner: number, eventId: string, report: ProductTelemetryReport) {
    state.enqueueDiagnostic(this.db, owner, eventId, report);
  }
  pendingDiagnostics(owner: number) { return state.pendingDiagnostics(this.db, owner); }
  markDiagnosticSent(owner: number, eventId: string) { state.markDiagnosticSent(this.db, owner, eventId); }
}
