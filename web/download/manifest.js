// 下载页读取 electron-updater 清单（latest-mac.yml / latest.yml）的解析与格式化，浏览器与 node:test 共用。

export const MANIFESTS = {
  mac: "updates/stable/latest-mac.yml",
  win: "updates/stable/latest.yml",
};

export function parseManifest(text) {
  const manifest = { version: "", releaseDate: "", files: [] };
  let file = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const line = raw.trim();
    if (raw.length - raw.trimStart().length === 0) {
      file = null;
      const match = line.match(/^([A-Za-z]+):\s*(.*)$/);
      if (!match) continue;
      if (match[1] === "version") manifest.version = unquote(match[2]);
      if (match[1] === "releaseDate") manifest.releaseDate = unquote(match[2]);
      continue;
    }
    if (line.startsWith("- ")) {
      file = {};
      manifest.files.push(file);
      assignField(file, line.slice(2));
      continue;
    }
    if (file) assignField(file, line);
  }
  return manifest;
}

export function pickArtifact(manifest, extension) {
  return manifest.files.find((file) => file.url.toLowerCase().endsWith(extension)) ?? null;
}

export function resolveArtifactPath(manifestPath, fileName) {
  return `${manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1)}${fileName}`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const megabytes = bytes / 1024 / 1024;
  return `${megabytes.toFixed(megabytes >= 100 ? 0 : 1)} MB`;
}

export function formatReleaseDate(isoDate) {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).replaceAll("/", "-");
}

export function isNewerVersion(candidate, current) {
  const left = candidate.split(".").map(Number);
  const right = current.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

function assignField(target, line) {
  const match = line.match(/^([A-Za-z]+):\s*(.*)$/);
  if (!match) return;
  target[match[1]] = match[1] === "size" ? Number(unquote(match[2])) : unquote(match[2]);
}

function unquote(value) {
  return value.trim().replace(/^'(.*)'$/, "$1").trim();
}
