// 验证旧任务残留完成阶段时，任务中心与详情只对成功任务展示全部完成。
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppTasksPage } from '../../src/renderer/app/views/tasks/index.js';
import { WorkflowTaskStrip } from '../../src/renderer/app/views/workflow-task/TaskStrip.js';
import type { ProductWorkflowTask } from '../../src/shared/contracts.js';

Object.assign(globalThis, { React });

for (const status of ['needs_attention', 'succeeded'] as const) {
  test('历史完成阶段展示与任务状态一致：' + status, () => {
    const task: ProductWorkflowTask = { id: 'task', localProductId: 'id', productName: '巴黎6天5晚自由行',
      stage: 'completed', status, progress: status === 'succeeded' ? 100 : 99, message: '测试',
      createdAt: '2026-12-31T02:15:00Z', updatedAt: '2026-12-31T02:15:00Z' };
    for (const component of [createElement(AppTasksPage, { model: { workflowTasks: [task] } as never }),
      createElement(WorkflowTaskStrip, { task })]) {
      const html = renderToStaticMarkup(component);
      assert.equal(html.includes('全部完成'), status === 'succeeded');
      assert.equal(html.includes('录入核验'), status === 'needs_attention');
    }
  });
}
