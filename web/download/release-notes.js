// 版本说明数据的解析与筛选：读取 release-notes.json，保留最新版本并过滤无记录的历史版本。

export const SECTION_LABELS = [
  ["feat", "新功能"],
  ["fix", "修复"],
  ["improve", "改进"],
];

export const RELEASE_NOTES_PATH = "updates/stable/release-notes.json";

export function parseReleaseNotes(text) {
  const payload = JSON.parse(text);
  if (!Array.isArray(payload.releases)) throw new Error("版本说明格式不正确");
  return payload.releases.filter(isRelease).map((release) => ({
    version: String(release.version),
    date: String(release.date ?? ""),
    changes: {
      feat: entriesOf(release.changes?.feat),
      fix: entriesOf(release.changes?.fix),
      improve: entriesOf(release.changes?.improve),
    },
  }));
}

export function hasChanges(release) {
  return SECTION_LABELS.some(([key]) => release.changes[key].length > 0);
}

export function selectVisibleReleases(releases) {
  const [latest, ...earlier] = releases;
  if (!latest) return [];
  return [latest, ...earlier.filter(hasChanges)];
}

export function countChanges(release) {
  return SECTION_LABELS.reduce((total, [key]) => total + release.changes[key].length, 0);
}

function isRelease(release) {
  return Boolean(release) && typeof release === "object" && typeof release.version === "string";
}

function entriesOf(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.trim()) : [];
}
