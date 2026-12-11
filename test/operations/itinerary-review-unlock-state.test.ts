import assert from "node:assert/strict";
import test from "node:test";
import { ItineraryReviewDigestMismatchError } from "../../src/main/automation/ctrip/itinerary-review/evidence.js";
import {
  uncertainItineraryReviewState,
  verifiedItineraryReviewState,
} from "../../src/main/operations/itinerary-review-unlock-state.js";
import { isValidationOnlyNormalizationMismatch } from "../../src/main/operations/itinerary-review-unlock-recovery.js";
import type { ItineraryReviewUnlockState } from "../../src/shared/itinerary-review-unlock.js";

test("manual unlock state stores only the safe mismatch fields", () => {
  const mismatch = {
    step: "审核校验", beforeDigest: "a".repeat(64), afterDigest: "b".repeat(64),
    paths: ["$.tourDailyDescriptions[0].tourDailyInfos[0].description"],
  };
  const error = new ItineraryReviewDigestMismatchError(mismatch) as Error & { digestMismatch: unknown };
  error.digestMismatch = { ...mismatch, tourDaily: "正文不得保存" };
  const state: ItineraryReviewUnlockState = {
    localProductId: "local", status: "dispatched", attemptId: "attempt", productId: "100",
    accountKey: "account", tourInfoId: "tour", beforeDigest: mismatch.beforeDigest, updatedAt: "before",
  };
  const result = uncertainItineraryReviewState(state, error, "after");
  assert.equal(result.status, "uncertain");
  assert.deepEqual(result.digestMismatch, mismatch);
  assert.equal(JSON.stringify(result).includes("正文不得保存"), false);
});

test("checkTourDaily 注入 transportationShuttle 导致的 uncertain 可识别为平台规范化、能只读恢复", () => {
  // 冰岛→挪威产品卡在 uncertain：digestMismatch 全是每条 info 的 transportationShuttle。
  // 恢复白名单必须与内容摘要归一保持一致，否则卡住的产品无法只读核查恢复、只能停摆。
  const digest = "c".repeat(64);
  const shuttlePaths = Array.from({ length: 12 }, (_, i) =>
    `$.tourDailyDescriptions[${Math.floor(i / 6)}].tourDailyInfos[${i % 6}].transportationShuttle`);
  const base: ItineraryReviewUnlockState = {
    localProductId: "local", status: "uncertain", attemptId: "attempt", productId: "83730911",
    accountKey: "vbk_2405770", tourInfoId: "430507691671273487", beforeDigest: digest,
    requestSteps: [], updatedAt: "now",
    digestMismatch: { step: "审核校验", beforeDigest: digest, afterDigest: "d".repeat(64), paths: shuttlePaths },
  };
  assert.equal(isValidationOnlyNormalizationMismatch(base), true);
  // 真实行程字段差异不得被当成平台规范化，仍判不可只读恢复。
  assert.equal(isValidationOnlyNormalizationMismatch({
    ...base,
    digestMismatch: { ...base.digestMismatch!, paths: [...shuttlePaths, "$.tourDailyDescriptions[0].tourDailyInfos[0].description"] },
  }), false);
});

test("readonly recovery preserves the exact uncertain workflow binding", () => {
  const previous: ItineraryReviewUnlockState = {
    localProductId: "local", status: "uncertain", attemptId: "attempt",
    approvalId: "approval", agentRunId: "run", productId: "100", accountKey: "account",
    tourInfoId: "tour", beforeDigest: "a".repeat(64), requestSteps: [{
      step: "saveProduct3", endpoint: "/save", saveType: 3, ack: "Success", at: "now",
    }], updatedAt: "before",
  };
  const receipt: any = {
    verified: true, productId: "100", tourInfoId: "tour", beforeDigest: "a".repeat(64),
    afterDigest: "a".repeat(64), contentDigest: "a".repeat(64), routeId: 7, maxStep: 10,
    menus: [], publication: { active: "F", isonline: "F", releaseActive: "F" },
    trafficChildren: 0, checkedAt: "now", tabs: [], requestSteps: previous.requestSteps,
  };
  const result = verifiedItineraryReviewState(
    { id: "local", productId: "100", vbkAccount: "account" } as any,
    previous, "attempt", receipt, "after",
  );
  assert.equal(result.approvalId, "approval");
  assert.equal(result.agentRunId, "run");
});
