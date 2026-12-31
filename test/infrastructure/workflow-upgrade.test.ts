// 用隔离数据库验证旧版已完成任务升级后的状态与录入权限边界。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { VbkDatabase } from '../../src/main/infrastructure/database/database.js';
import { entryPhaseInput, stampCompletedEntryPhase } from '../../src/main/application/product-entry-phase-fingerprint.js';
import { hasVerifiedMotherPhases } from '../../src/main/automation/automation.main/automation.main.resume-phase.js';
import { parseProduct } from '../../src/main/automation/schema/schema.js';
import { canonicalJson } from '../../src/shared/product-storage-projection.js';
import { verifiedAutomation } from '../helpers/verified-automation.js';

for (const scenario of ['原始输入', '解析输入', '已误报', '缺失阶段', '行程改变', '预检改变', '新版指纹不符']) {
  test('重启核验历史自由行草稿：' + scenario, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vbk-upgrade-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const db = new VbkDatabase(dir);
    const product = db.createProduct({ destination: '成都', days: 2, productForm: 'freeTravel' });
    const run = verifiedAutomation(product);
    db.updateProduct(product.id, product.product);
    db.setProductLifecycle(product.id, { productId: '12345', status: 'draft_saved', basicInfoSaved: true });
    const raw = db.getProduct(product.id)!.product;
    const input = scenario === '解析输入' ? parseProduct(raw) : raw;
    for (const row of run.phases) stampCompletedEntryPhase(run, input, row.phase);
    const trip = run.phases.find(row => row.phase === 'itinerary')!;
    const { basicInfo, sales, itinerary } = entryPhaseInput(input, 'itinerary') as Record<string, unknown>;
    trip.inputFingerprint = createHash('sha256').update(canonicalJson({ basicInfo, sales,
      itinerary: scenario === '行程改变' ? [] : itinerary })).digest('hex');
    if (scenario === '新版指纹不符') trip.inputFingerprint = 'stale';
    const preflight = run.phases.find(row => row.phase === 'preflight')!;
    if (scenario === '缺失阶段') preflight.status = 'pending';
    if (scenario === '预检改变') preflight.inputFingerprint = 'stale';
    db.saveAutomation(product.id, run);
    const task = db.createWorkflowTask(product.id, product.name);
    db.updateWorkflowTask(task.id, scenario === '原始输入'
      ? { status: 'succeeded', stage: 'completed', progress: 100 }
      : { status: 'needs_attention', stage: 'completed', progress: 99, message: '产品尚未通过阶段完成核验' });
    db.completeSavedProductWorkflowTasks();
    const restored = db.getWorkflowTask(task.id)!;
    const detail = db.getProduct(product.id)!;
    assert.equal(hasVerifiedMotherPhases(detail), false);
    assert.equal(detail.automation!.phases.find(row => row.phase === 'itinerary')!.inputFingerprint, trip.inputFingerprint);
    if (['原始输入', '解析输入', '已误报'].includes(scenario)) {
      assert.equal(restored.status, 'succeeded');
      assert.equal(restored.stage, 'completed');
      assert.equal(restored.progress, 100);
    } else {
      assert.equal(restored.status, 'needs_attention');
      assert.equal(restored.stage, 'automation');
      assert.match(restored.message, scenario === '缺失阶段' || scenario === '预检改变' ? /整体核验/ : /每日行程/);
      assert.ok(restored.progress < 100);
    }
    assert.deepEqual(db.completeSavedProductWorkflowTasks(), []);
  });
}
