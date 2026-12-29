// 验证记忆管理的账号范围、开关回读、逐条操作与分页边界。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { VbkApi } from "../../src/shared/contracts-api.js";
import type { UserMemory } from "../../src/shared/contracts-memory.js";
import { MemoryBlock, MemoryRow } from "../../src/renderer/app/views/settings/memory-block.js";
import { readCaptureSetting, readMemoryPage } from "../../src/renderer/app/views/settings/memory-management.js";

function sample(id: string): UserMemory {
  return {
    id, ownerUserId: 1, scopeType: "global", scopeKey: "global", kind: "explicit", topic: "copywriting",
    content: `偏好 ${id}`, conditions: [], status: "active", revision: 1, createdAt: "", updatedAt: "",
  };
}

function memoryApi(rows: UserMemory[]) {
  const calls: string[] = [];
  let enabled = true;
  const memory: Pick<VbkApi["memory"], "settings" | "list" | "update" | "disable" | "delete"> = {
    async settings(scope, patch) {
      assert.equal(scope, null);
      calls.push(patch ? "save" : "read");
      if (patch?.autoCapture !== undefined) enabled = patch.autoCapture;
      return {
        autoCapture: enabled, ownerUserId: 1, scopeKey: null,
        lastTaskId: null, pendingCount: 0, lastSuccessAt: null, updatedAt: "",
      };
    },
    async list(scope, query) {
      assert.equal(scope, null);
      assert.equal(query?.includeInactive, true);
      assert.equal(query?.scopeKey, undefined);
      assert.equal(query?.scopeType, undefined);
      const offset = query?.offset ?? 0;
      calls.push(`list@${offset}`);
      return rows.slice(offset, offset + (query?.limit ?? 20));
    },
    async delete(scope, id) {
      assert.equal(scope, null);
      calls.push("delete");
      rows = rows.filter((row) => row.id !== id);
    },
    async disable(scope, id) {
      assert.equal(scope, null);
      calls.push("disable");
      const changed = { ...sample(id), status: "inactive" as const };
      rows = [changed, ...rows.filter((row) => row.id !== id)];
      return changed;
    },
    async update(scope, id, patch) {
      assert.equal(scope, null);
      assert.deepEqual(patch, { status: "active" });
      calls.push("enable");
      const changed = sample(id);
      rows = [changed, ...rows.filter((row) => row.id !== id)];
      return changed;
    },
  };
  return { memory, calls };
}

test("设置页说明记忆作用范围与关闭行为，初始收起内容", () => {
  const html = renderToStaticMarkup(createElement(MemoryBlock, {}));
  assert.match(html, /记住以后/);
  assert.match(html, /记住这个产品/);
  assert.match(html, /关闭后仍会使用已启用的记忆/);
  assert.match(html, /role="switch"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /管理记忆/);
});

test("区分产品和全局记忆，停用可恢复，删除需在单独的确认状态执行", () => {
  function render(memory: UserMemory, confirming = false) {
    return renderToStaticMarkup(createElement(MemoryRow, {
      memory, productName: "成都 2 日", confirming, busy: false,
      onConfirm: () => assert.fail("渲染不应触发操作"), onAction: () => assert.fail("渲染不应触发操作"),
    }));
  }
  const active = render(sample("a"));
  assert.match(active, /全局/);
  assert.match(active, />停用</);
  assert.doesNotMatch(active, /确认删除|成都 2 日/);
  const inactive = render({ ...sample("b"), status: "inactive", scopeType: "product", scopeKey: "b" });
  assert.match(inactive, /仅限产品 · 成都 2 日/);
  assert.match(inactive, />启用</);
  const confirming = render(sample("a"), true);
  assert.match(confirming, /删除后无法恢复/);
  assert.match(confirming, />确认删除</);
  assert.match(confirming, />取消</);
  assert.doesNotMatch(confirming, />停用</);
  const sensitive = render({ ...sample("private"), redacted: true, content: "敏感示例" });
  const inferred = render({ ...sample("guess"), kind: "inferred", status: "inactive" });
  assert.doesNotMatch(sensitive, /敏感示例/);
  for (const html of [sensitive, inferred]) {
    assert.match(html, /不用于对话/);
    assert.match(html, />删除</);
    assert.doesNotMatch(html, />(停用|启用|已启用)</);
  }
});

test("记忆开关写入后再次读取，读取不一致和保存失败均明确报错", async () => {
  const { memory, calls } = memoryApi([]);
  assert.equal(await readCaptureSetting(memory, false), false);
  assert.deepEqual(calls, ["save", "read"]);
  await assert.rejects(readCaptureSetting({ settings: () => memory.settings(null) }, true), /已变化/);
  await assert.rejects(readCaptureSetting({ settings: async () => { throw new Error("保存失败"); } }, true), /保存失败/);
});

test("分页不会漏掉下一页，删除最后一条后回读前一页", async () => {
  const { memory, calls } = memoryApi(Array.from({ length: 6 }, (_, i) => sample(String(i))));
  const first = await readMemoryPage(memory, 0);
  assert.equal(first.hasMore, true);
  assert.equal(first.memories.length, 5);
  const last = await readMemoryPage(memory, 1);
  assert.deepEqual(last.memories.map((row) => row.id), ["5"]);
  assert.equal(last.hasMore, false);
  const afterDelete = await readMemoryPage(memory, 1, { type: "delete", id: "5" });
  assert.equal(afterDelete.hasMore, false);
  assert.equal(afterDelete.index, 0);
  assert.deepEqual(calls, ["list@0", "list@5", "delete", "list@5", "list@0"]);
});

test("停用与启用都回读最新排序，回读错误不伪装成成功", async () => {
  const { memory, calls } = memoryApi(Array.from({ length: 7 }, (_, i) => sample(String(i))));
  const disabled = await readMemoryPage(memory, 1, { type: "disable", id: "6" });
  assert.equal(disabled.memories[0].id, "6");
  assert.equal(disabled.memories[0].status, "inactive");
  const enabled = await readMemoryPage(memory, 0, { type: "enable", id: "6" });
  assert.equal(enabled.memories[0].status, "active");
  assert.deepEqual(calls, ["disable", "list@0", "enable", "list@0"]);
  const stale = { ...memory, list: async () => [sample("6")] };
  await assert.rejects(readMemoryPage(stale, 0, { type: "disable", id: "6" }), /不一致/);
  await assert.rejects(readMemoryPage(stale, 0, { type: "delete", id: "6" }), /不一致/);
  memory.list = async () => { throw new Error("读取失败"); };
  await assert.rejects(readMemoryPage(memory, 0, { type: "delete", id: "6" }), /读取失败/);
});
