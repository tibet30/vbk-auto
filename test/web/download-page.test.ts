import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  MANIFESTS,
  formatBytes,
  formatReleaseDate,
  isNewerVersion,
  parseManifest,
  pickArtifact,
  resolveArtifactPath,
} from "../../web/download/manifest.js";

const pageDir = path.join(process.cwd(), "web/download");

const macManifest = `version: 1.1.39
files:
  - url: 三人同游-1.1.39-universal.zip
    sha512: hjcQhULAy0U2ph8jtS/4OTh/eeVuiY8pnsCgXs3+tOjBRQg03tLSK3+ceJsme5eQn83tGlOHOucnT8NzzZf7iw==
    size: 245051162
  - url: 三人同游-1.1.39-universal.dmg
    sha512: y+GaTGbdxgdgZFiR4gUREVmn6YAHTYg6m99PX534911atqcsjO8rm+svl8TSFLD5drDp5N1uZt3hT4rliYdJLQ==
    size: 245769650
path: 三人同游-1.1.39-universal.zip
sha512: hjcQhULAy0U2ph8jtS/4OTh/eeVuiY8pnsCgXs3+tOjBRQg03tLSK3+ceJsme5eQn83tGlOHOucnT8NzzZf7iw==
releaseDate: '2026-11-22T02:43:41.151Z'
`;

test("parseManifest 读取 electron-updater 清单的版本、日期与文件列表", () => {
  const manifest = parseManifest(macManifest);
  assert.equal(manifest.version, "1.1.39");
  assert.equal(manifest.releaseDate, "2026-11-22T02:43:41.151Z");
  assert.equal(manifest.files.length, 2);
  assert.equal(manifest.files[0].url, "三人同游-1.1.39-universal.zip");
  assert.equal(manifest.files[0].size, 245051162);
});

test("顶层 path 与 sha512 不会被当作文件字段", () => {
  const manifest = parseManifest(macManifest);
  for (const file of manifest.files) {
    assert.equal(file.path, undefined);
    assert.equal(file.releaseDate, undefined);
  }
});

test("pickArtifact 按扩展名选出安装包，缺失返回 null", () => {
  const manifest = parseManifest(macManifest);
  assert.equal(pickArtifact(manifest, ".dmg")?.size, 245769650);
  assert.equal(pickArtifact(manifest, ".exe"), null);
});

test("formatBytes 以 MB 展示安装包体积", () => {
  assert.equal(formatBytes(245769650), "234 MB");
  assert.equal(formatBytes(119808910), "114 MB");
  assert.equal(formatBytes(0), "");
  assert.equal(formatBytes(Number.NaN), "");
});

test("formatReleaseDate 按 Asia/Shanghai 折算发布日期", () => {
  assert.equal(formatReleaseDate("2026-11-22T02:43:41.151Z"), "2026-11-22");
  assert.equal(formatReleaseDate("2026-11-22T18:00:00.000Z"), "2026-11-23");
  assert.equal(formatReleaseDate("not-a-date"), "");
});

test("isNewerVersion 比较三段版本号", () => {
  assert.equal(isNewerVersion("1.1.40", "1.1.39"), true);
  assert.equal(isNewerVersion("1.1.39", "1.1.40"), false);
  assert.equal(isNewerVersion("1.2.0", "1.1.99"), true);
  assert.equal(isNewerVersion("1.1.39", "1.1.39"), false);
  assert.equal(isNewerVersion("2.0.0", "10.0.0"), false);
});

test("resolveArtifactPath 按清单所在目录解析安装包地址", () => {
  assert.equal(
    resolveArtifactPath(MANIFESTS.mac, "三人同游-1.1.39-universal.dmg"),
    "updates/stable/三人同游-1.1.39-universal.dmg",
  );
  assert.equal(
    resolveArtifactPath(MANIFESTS.win, "三人同游-1.1.39-x64-setup.exe"),
    "updates/stable/三人同游-1.1.39-x64-setup.exe",
  );
});

test("清单地址与更新发布路径一致", () => {
  assert.equal(MANIFESTS.mac, "updates/stable/latest-mac.yml");
  assert.equal(MANIFESTS.win, "updates/stable/latest.yml");
});

test("页面引用的本地资源全部存在且不依赖外部域名", () => {
  const html = fs.readFileSync(path.join(pageDir, "index.html"), "utf8");
  const references = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((value) => !value.startsWith("#") && !value.startsWith("http"));
  assert.ok(references.length >= 4, `本地资源引用过少：${references.join(", ")}`);
  for (const reference of references) {
    assert.ok(fs.existsSync(path.join(pageDir, reference)), `缺少资源：${reference}`);
  }
  assert.equal(/https?:\/\//.test(html), false, "页面不应依赖外部域名资源");
});

test("下载页脚本引用的模块都存在", () => {
  const script = fs.readFileSync(path.join(pageDir, "download.js"), "utf8");
  const imports = [...script.matchAll(/from "\.\/([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(imports, ["manifest.js", "release-notes.js"]);
  for (const imported of imports) {
    assert.ok(fs.existsSync(path.join(pageDir, imported)), `缺少模块：${imported}`);
  }
});
