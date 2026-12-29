// 将核验完成的产品复盘按账号持久化，独立回读后去重，断网或换号不丢失待传记录。
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { z } from "zod";
import type { ProductReview } from "../../shared/contracts-cloud-memory.js";
import { logWarn } from "../../shared/log-timestamp.js";
import type { VbkDatabase } from "../infrastructure/database/database.js";
import type { MemoryConnection } from "../infrastructure/tibet-memory.js";
import { AlreadyReviewedError, CloudAccountError, CloudMemoryError } from "./cloud-error.js";
import { reviewSchema } from "./cloud-schema.js";

const pendingSchema = reviewSchema.omit({ action: true, teamId: true, joinedAt: true }).extend({
  completedAt: z.int().positive(),
  membership: reviewSchema.pick({ teamId: true, joinedAt: true }).optional(),
});
type Pending = z.infer<typeof pendingSchema>;
const queueKey = (owner: number) => `memory:reviews:pending:${owner}`;
const settledKey = (owner: number, id: string) => `memory:reviews:done:${owner}:${id}`;

function reviewId(account: string, productId: string): string {
  const bytes = createHash("sha256").update(JSON.stringify(["vbk.product.review.v1", account, productId])).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex", 0, 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function pending(db: VbkDatabase, owner: number): Pending[] {
  const raw = db.getSetting(queueKey(owner))?.value;
  if (raw === undefined) return [];
  try {
    const parsed = z.array(pendingSchema).safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new CloudMemoryError("产品复盘队列异常，已暂停上传并保留原记录。");
}

export function queueReview(
  db: VbkDatabase, owner: number, account: string, productId: string, result: Pick<ProductReview, "productForm" | "findings">,
): boolean {
  const id = reviewId(account, productId);
  if (db.getSetting(settledKey(owner, id))) return false;
  const jobs = pending(db, owner);
  if (jobs.some(job => job.id === id)) return false;
  const job = pendingSchema.safeParse({ ...result, id, completedAt: Date.now() });
  if (!job.success) throw new CloudMemoryError("复盘标签不符合上传范围。");
  db.setSetting(queueKey(owner), JSON.stringify([...jobs, job.data]));
  return true;
}

export class ReviewOutbox {
  private active?: Promise<void>;
  private error?: string;
  private readonly owner: number;

  constructor(private readonly db: VbkDatabase, private readonly connection: MemoryConnection) {
    this.owner = connection.ownerUserId;
  }

  status() {
    try {
      return { pendingReviews: pending(this.db, this.owner).length, reviewError: this.error };
    } catch (error) {
      if (!(error instanceof CloudMemoryError)) throw error;
      return { pendingReviews: 0, reviewError: error.message };
    }
  }

  private update(id: string, membership?: Pending["membership"]) {
    this.connection.assertActive();
    this.db.runProductTransaction(() => {
      const rows = pending(this.db, this.owner);
      const job = rows.find(row => row.id === id);
      if (!job) throw new CloudMemoryError("待传复盘已变化。");
      if (membership) job.membership = membership;
      else {
        rows.splice(rows.indexOf(job), 1);
        this.db.setSetting(settledKey(this.owner, id), "1");
      }
      if (rows.length) this.db.setSetting(queueKey(this.owner), JSON.stringify(rows));
      else this.db.deleteSetting(queueKey(this.owner));
    });
  }

  private async send() {
    let batch = pending(this.db, this.owner);
    while (batch.length) {
      await this.sendBatch(batch);
      batch = pending(this.db, this.owner);
    }
    this.error = undefined;
  }

  private async sendBatch(batch: Pending[]) {
    const { team } = await this.connection.read("team", 2500);
    this.connection.assertActive();
    for (const job of batch) {
      const { id, productForm, findings, membership } = job;
      // 未入组期间完成的产品和原团队的离线复盘不能归入新团队。
      if (!team || Date.parse(team.joinedAt) > job.completedAt ||
          (membership && (membership.teamId !== team.id || membership.joinedAt !== team.joinedAt))) {
        this.update(id);
        continue;
      }
      const granted = { teamId: team.id, joinedAt: team.joinedAt };
      if (!membership) this.update(id, granted);
      const change: ProductReview = { action: "review", id, ...granted, productForm, findings };
      try {
        const receipt = await this.connection.write(change);
        if (receipt.team?.id !== team.id || receipt.team.joinedAt !== team.joinedAt) {
          throw new CloudMemoryError("复盘回执团队或入组时间不一致。");
        }
      } catch (error) {
        if (!(error instanceof AlreadyReviewedError)) throw error;
        this.update(id);
        continue;
      }
      const confirmed = await this.connection.readReview(id);
      if (confirmed.team?.id !== team.id || confirmed.team.joinedAt !== team.joinedAt || confirmed.reviewId !== id) {
        throw new CloudMemoryError("未确认远端产品复盘。");
      }
      this.update(id);
    }
  }

  flush(): Promise<void> {
    if (!this.active) {
      this.active = this.send().catch((error: unknown) => {
        if (error instanceof CloudAccountError) return;
        if (!(error instanceof CloudMemoryError || error instanceof Database.SqliteError)) throw error;
        this.error = error instanceof CloudMemoryError ? error.message : "未能保存产品复盘状态。";
        logWarn("[memory] review deferred", { reason: error.name });
      }).finally(() => { this.active = undefined; });
    }
    return this.active;
  }

  async awaitRecentReview() {
    if (!this.active && !this.status().pendingReviews) return;
    const sending = this.flush();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); });
    try { await Promise.race([sending, deadline]); }
    finally { clearTimeout(timer); }
  }
}
