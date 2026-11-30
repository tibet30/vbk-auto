// 版本说明的核心切分逻辑：把 git 提交按 release 边界归入各版本并分组。
// 纯函数，供 build-release-notes.mjs 与回归测试共用。

export const RELEASE_SUBJECT = /^chore: release v(\d+\.\d+\.\d+)$/;
export const SECTION_KEYS = ["feat", "fix", "improve"];

const CONVENTIONAL = /^(\w+)(?:\(([^)]*)\))?: (.+)$/;
const IMPROVE_TYPES = new Set(["refactor", "perf", "style", "build"]);
const HIDDEN_TYPES = new Set(["test", "docs", "chore", "ci"]);

export function groupByRelease(commits) {
  const releases = [];
  for (let index = 0; index < commits.length; index += 1) {
    const match = RELEASE_SUBJECT.exec(commits[index].subject);
    if (!match) continue;
    const changes = { feat: [], fix: [], improve: [] };
    for (let cursor = index + 1; cursor < commits.length; cursor += 1) {
      if (RELEASE_SUBJECT.test(commits[cursor].subject)) break;
      const entry = classifyCommit(commits[cursor].subject);
      if (entry) changes[entry.section].push(entry.text);
    }
    releases.push({ version: match[1], date: commits[index].date, changes });
  }
  return releases;
}

export function classifyCommit(subject) {
  const match = CONVENTIONAL.exec(subject);
  if (!match) return { section: "improve", text: subject };
  const [, type, , text] = match;
  if (HIDDEN_TYPES.has(type)) return null;
  if (type === "feat") return { section: "feat", text };
  if (type === "fix") return { section: "fix", text };
  if (IMPROVE_TYPES.has(type)) return { section: "improve", text };
  return { section: "improve", text };
}
