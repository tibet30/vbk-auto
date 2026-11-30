// 下载页装配：读取两个平台清单、渲染最新版本与安装包链接、标注当前设备。

import {
  MANIFESTS,
  formatBytes,
  formatReleaseDate,
  isNewerVersion,
  parseManifest,
  pickArtifact,
  resolveArtifactPath,
} from "./manifest.js";
import {
  RELEASE_NOTES_PATH,
  SECTION_LABELS,
  hasChanges,
  parseReleaseNotes,
  selectVisibleReleases,
} from "./release-notes.js";

const PLATFORM_EXTENSION = { mac: ".dmg", win: ".exe" };
const PLATFORM_LABEL = { mac: "macOS", win: "Windows" };
const RETRY_DELAY_MS = 1200;
const RECENT_RELEASE_COUNT = 3;

const view = {
  status: document.querySelector("#status"),
  statusText: document.querySelector("#status-text"),
  version: document.querySelector("#version"),
  releaseDate: document.querySelector("#release-date"),
  note: document.querySelector("#builds-note"),
  deviceBanner: document.querySelector("#device-banner"),
  changelogSection: document.querySelector("#changelog-section"),
  changelog: document.querySelector("#changelog"),
  changelogMore: document.querySelector("#changelog-more"),
  changelogEarlier: document.querySelector("#changelog-earlier"),
  rows: {
    mac: document.querySelector('.spec-row[data-platform="mac"]'),
    win: document.querySelector('.spec-row[data-platform="win"]'),
  },
};

markCurrentPlatform();
void load();
void loadReleaseNotes();

function detectPlatform() {
  const agent = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod/i.test(agent)) return "mobile";
  if (/Windows/i.test(agent)) return "win";
  if (/Macintosh|Mac OS X/i.test(agent)) return navigator.maxTouchPoints > 1 ? "mobile" : "mac";
  return "";
}

function markCurrentPlatform() {
  const platform = detectPlatform();
  if (platform === "mobile") {
    view.deviceBanner.hidden = false;
    return;
  }
  const row = view.rows[platform];
  if (!row) return;
  row.classList.add("is-current");
  row.querySelector(".spec-current").hidden = false;
}

async function load(attempt = 0) {
  try {
    const manifests = await readManifests();
    render(manifests);
  } catch (error) {
    if (attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      return load(1);
    }
    renderFailure(error);
  }
}

async function readManifests() {
  const platforms = Object.keys(MANIFESTS);
  const results = await Promise.allSettled(
    platforms.map(async (platform) => {
      const path = MANIFESTS[platform];
      const response = await fetch(path, { cache: "no-store" });
      if (!response.ok) throw new Error(`${path} 返回 ${response.status}`);
      return parseManifest(await response.text());
    }),
  );

  const manifests = {};
  results.forEach((result, index) => {
    if (result.status === "fulfilled") manifests[platforms[index]] = result.value;
  });
  if (Object.keys(manifests).length === 0) throw new Error("版本清单不可用");
  return manifests;
}

function render(manifests) {
  const releases = {};
  for (const [platform, manifest] of Object.entries(manifests)) {
    const artifact = pickArtifact(manifest, PLATFORM_EXTENSION[platform]);
    releases[platform] = { artifact, version: manifest.version, releaseDate: manifest.releaseDate };
  }

  const versions = Object.values(manifests).map((manifest) => manifest.version).filter(Boolean);
  const latest = versions.reduce((a, b) => (isNewerVersion(b, a) ? b : a), versions[0]);
  const latestRelease = Object.values(releases).find((release) => release.version === latest);

  view.version.textContent = latest ? `v${latest}` : "—";
  view.releaseDate.textContent = formatReleaseDate(latestRelease?.releaseDate ?? "") || "—";
  setStatus("ready", "版本已同步");

  for (const [platform, release] of Object.entries(releases)) {
    applyRow(platform, release);
  }

  announceGaps(releases, latest);
}

function applyRow(platform, release) {
  const row = view.rows[platform];
  if (!row) return;
  const link = row.querySelector('[data-field="link"]');
  const size = row.querySelector('[data-field="size"]');

  if (!release.artifact) {
    link.removeAttribute("href");
    link.setAttribute("aria-disabled", "true");
    size.textContent = "";
    return;
  }

  link.href = new URL(resolveArtifactPath(MANIFESTS[platform], release.artifact.url), document.baseURI).href;
  link.removeAttribute("aria-disabled");
  link.setAttribute("download", "");
  size.textContent = formatBytes(release.artifact.size);
  size.title = `${release.artifact.size} 字节`;
}

function announceGaps(releases, latest) {
  const missing = Object.entries(releases)
    .filter(([, release]) => !release.artifact)
    .map(([platform]) => PLATFORM_LABEL[platform]);
  const behind = Object.entries(releases)
    .filter(([, release]) => release.artifact && release.version !== latest)
    .map(([platform, release]) => `${PLATFORM_LABEL[platform]} v${release.version}`);

  const messages = [];
  if (missing.length) messages.push(`${missing.join("、")} 安装包暂未发布`);
  if (behind.length) messages.push(`${behind.join("、")} 尚未更新到最新版本`);

  if (!messages.length) {
    view.note.hidden = true;
    view.note.textContent = "";
    return;
  }
  view.note.hidden = false;
  view.note.dataset.state = "gap";
  view.note.textContent = messages.join("；");
}

function renderFailure(error) {
  setStatus("error", "读取失败");
  for (const row of Object.values(view.rows)) {
    const link = row.querySelector('[data-field="link"]');
    link.removeAttribute("href");
    link.setAttribute("aria-disabled", "true");
    row.querySelector('[data-field="size"]').textContent = "";
  }
  view.note.hidden = false;
  view.note.dataset.state = "error";
  view.note.textContent = `${error.message}。`;

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "note-retry";
  retry.textContent = "重试";
  retry.addEventListener("click", () => {
    view.note.hidden = true;
    setStatus("loading", "读取版本");
    void load();
  });
  view.note.append(retry);
}

function setStatus(state, text) {
  view.status.dataset.state = state;
  view.statusText.textContent = text;
}

async function loadReleaseNotes() {
  try {
    const response = await fetch(RELEASE_NOTES_PATH, { cache: "no-store" });
    if (!response.ok) throw new Error(`${RELEASE_NOTES_PATH} 返回 ${response.status}`);
    renderReleaseNotes(selectVisibleReleases(parseReleaseNotes(await response.text())));
  } catch (error) {
    view.changelogSection.hidden = true;
    console.warn("[download] 版本说明不可用", error.message);
  }
}

function renderReleaseNotes(releases) {
  if (!releases.length) return;
  view.changelog.replaceChildren(...releases.slice(0, RECENT_RELEASE_COUNT).map((release, index) => releaseNode(release, index === 0)));

  const earlier = releases.slice(RECENT_RELEASE_COUNT);
  if (earlier.length === 0) {
    view.changelogMore.hidden = true;
  } else {
    view.changelogEarlier.replaceChildren(...earlier.map((release) => releaseNode(release, false)));
    view.changelogMore.hidden = false;
  }
  view.changelogSection.hidden = false;
}

function releaseNode(release, isLatest) {
  const item = document.createElement("li");
  item.className = "changelog-release";

  const head = document.createElement("div");
  head.className = "changelog-head";

  const version = document.createElement("span");
  version.className = "changelog-version";
  version.textContent = `v${release.version}`;
  if (isLatest) {
    const badge = document.createElement("span");
    badge.className = "changelog-recent";
    badge.textContent = "最新";
    version.append(badge);
  }

  const date = document.createElement("span");
  date.className = "changelog-date";
  date.textContent = formatReleaseDate(release.date);

  head.append(version, date);
  item.append(head);

  if (!hasChanges(release)) {
    const empty = document.createElement("p");
    empty.className = "changelog-empty";
    empty.textContent = "本次发布未记录具体变更";
    item.append(empty);
    return item;
  }

  for (const [key, label] of SECTION_LABELS) {
    const entries = release.changes[key];
    if (entries.length === 0) continue;
    const group = document.createElement("div");
    group.className = "changelog-group";
    const heading = document.createElement("h3");
    heading.className = "changelog-label";
    heading.textContent = label;
    const list = document.createElement("ul");
    list.className = "changelog-items";
    for (const entry of entries) list.append(Object.assign(document.createElement("li"), { textContent: entry }));
    group.append(heading, list);
    item.append(group);
  }
  return item;
}
