import assert from "node:assert/strict";
import test from "node:test";

import { classifyCommit, groupByRelease } from "../../scripts/release-notes-core.mjs";
import {
  RELEASE_NOTES_PATH,
  SECTION_LABELS,
  countChanges,
  hasChanges,
  parseReleaseNotes,
  selectVisibleReleases,
} from "../../web/download/release-notes.js";

const commits = [
  { hash: "d", date: "2026-11-22T10:00:00+08:00", subject: "chore: release v1.2.0" },
  { hash: "c", date: "2026-11-22T09:00:00+08:00", subject: "fix: 修复 B" },
  { hash: "b", date: "2026-11-22T08:00:00+08:00", subject: "feat(ui): 新功能 A" },
  { hash: "a", date: "2026-11-22T07:00:00+08:00", subject: "chore: release v1.1.9" },
  { hash: "9", date: "2026-11-22T06:00:00+08:00", subject: "docs: 补充文档" },
  { hash: "8", date: "2026-11-22T05:00:00+08:00", subject: "refactor: 重构 C" },
  { hash: "7", date: "2026-11-22T04:00:00+08:00", subject: "chore: release v1.1.8" },
];

test("groupByRelease 把每个 release 到上一个 release 之间的提交归入该版本", () => {
  const releases = groupByRelease(commits);
  assert.equal(releases.length, 3);
  assert.equal(releases[0].version, "1.2.0");
  assert.deepEqual(releases[0].changes.feat, ["新功能 A"]);
  assert.deepEqual(releases[0].changes.fix, ["修复 B"]);
  assert.equal(releases[1].version, "1.1.9");
  assert.deepEqual(releases[1].changes.improve, ["重构 C"]);
  assert.equal(releases[2].version, "1.1.8");
  assert.equal(countOf(releases[2]), 0);
});

test("groupByRelease 保留没有任何提交的版本，便于页面如实说明", () => {
  const releases = groupByRelease([
    { subject: "chore: release v1.1.40", date: "2026-11-23T10:00:00+08:00" },
    { subject: "chore: release v1.1.39", date: "2026-11-22T10:00:00+08:00" },
  ]);
  assert.equal(releases.length, 2);
  assert.equal(countOf(releases[0]), 0);
  assert.equal(countOf(releases[1]), 0);
});

test("classifyCommit 按提交类型分组，测试与文档类不展示", () => {
  assert.deepEqual(classifyCommit("feat(ai): 接入网关"), { section: "feat", text: "接入网关" });
  assert.deepEqual(classifyCommit("fix(vbk): 登录失效透传"), { section: "fix", text: "登录失效透传" });
  assert.deepEqual(classifyCommit("perf(db): 加快查询"), { section: "improve", text: "加快查询" });
  assert.equal(classifyCommit("test(ipc): 覆盖通道"), null);
  assert.equal(classifyCommit("docs(agent): 交接文档"), null);
  assert.equal(classifyCommit("chore(deps): 升级依赖"), null);
});

test("classifyCommit 对无前缀的提交保留原文并归入改进", () => {
  assert.deepEqual(classifyCommit("修复导出按钮"), { section: "improve", text: "修复导出按钮" });
});

test("parseReleaseNotes 规范化版本说明并丢弃结构不完整的条目", () => {
  const releases = parseReleaseNotes(
    JSON.stringify({
      releases: [
        { version: "1.2.0", date: "2026-11-22T10:00:00+08:00", changes: { feat: ["A", ""], fix: [], improve: [] } },
        { version: "1.1.9", date: "2026-11-21T10:00:00+08:00", changes: {} },
        { version: 1.1, date: "2026-11-20T10:00:00+08:00", changes: { feat: ["数字版本号"] } },
        "broken",
      ],
    }),
  );
  assert.equal(releases.length, 2);
  assert.deepEqual(releases[0].changes.feat, ["A"]);
  assert.deepEqual(releases[1].changes, { feat: [], fix: [], improve: [] });
});

test("parseReleaseNotes 拒绝缺少 releases 数组的数据", () => {
  assert.throws(() => parseReleaseNotes("{}"), /版本说明格式不正确/);
  assert.throws(() => parseReleaseNotes("not json"), SyntaxError);
});

test("hasChanges 与 countChanges 统计各组条目", () => {
  const release = { version: "1.2.0", date: "", changes: { feat: ["A", "B"], fix: [], improve: ["C"] } };
  assert.equal(hasChanges(release), true);
  assert.equal(countChanges(release), 3);
  assert.equal(hasChanges({ changes: { feat: [], fix: [], improve: [] } }), false);
});

test("selectVisibleReleases 始终保留最新版本并过滤无记录的历史版本", () => {
  const releases = [
    { version: "1.1.39", date: "", changes: { feat: [], fix: [], improve: [] } },
    { version: "1.1.38", date: "", changes: { feat: [], fix: [], improve: [] } },
    { version: "1.1.37", date: "", changes: { feat: ["A"], fix: [], improve: [] } },
    { version: "1.1.36", date: "", changes: { feat: [], fix: [], improve: [] } },
  ];
  const visible = selectVisibleReleases(releases);
  assert.deepEqual(visible.map((release) => release.version), ["1.1.39", "1.1.37"]);
  assert.deepEqual(selectVisibleReleases([]), []);
});

test("版本说明地址与更新发布目录一致", () => {
  assert.equal(RELEASE_NOTES_PATH, "updates/stable/release-notes.json");
  assert.deepEqual(SECTION_LABELS.map(([key]) => key), ["feat", "fix", "improve"]);
});

function countOf(release) {
  return release.changes.feat.length + release.changes.fix.length + release.changes.improve.length;
}
