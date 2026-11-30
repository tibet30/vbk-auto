import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { groupByRelease } from "./release-notes-core.mjs";

const SECTIONS = [
  ["feat", "新功能"],
  ["fix", "修复"],
  ["improve", "改进"],
];

const options = parseArgs(process.argv.slice(2));
const remoteHost = process.env.VBK_UPDATE_SSH_HOST || "sx2";
const remoteRoot = process.env.VBK_UPDATE_REMOTE_ROOT || "/data/www/web/downloads/sanrentongyou/updates";
const remoteTarget = `${remoteRoot.replace(/\/$/, "")}/stable/release-notes.json`;

const releases = collectReleases().slice(0, options.limit);
const payload = {
  generatedAt: new Date().toISOString(),
  source: "git",
  releases,
};

console.log(`[release-notes] 版本数：${releases.length}（保留最近 ${options.limit} 个）`);
for (const release of releases.slice(0, 6)) {
  const counts = SECTIONS.map(([key, label]) => `${label} ${release.changes[key].length}`).join(" / ");
  console.log(`[release-notes] v${release.version} ${release.date.slice(0, 10)}  ${counts}`);
}

if (options.dryRun) {
  console.log(JSON.stringify(payload, null, 2).split("\n").slice(0, 40).join("\n"));
  console.log("[release-notes] dry run：未上传");
  process.exit(0);
}

const outputPath = path.resolve(options.output);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(payload, null, 2)}\n`);
console.log(`[release-notes] 已写入 ${outputPath}`);

if (!options.upload) {
  console.log("[release-notes] 已按 --no-upload 跳过上传");
  process.exit(0);
}

run("ssh", [remoteHost, "mkdir", "-p", shellQuote(`${remoteRoot}/stable`)]);
run("rsync", ["-av", "--", outputPath, `${remoteHost}:${remoteTarget}`]);
run("ssh", [remoteHost, `chown root:root ${shellQuote(remoteTarget)} && chmod 644 ${shellQuote(remoteTarget)}`]);
console.log(`[release-notes] 已上传 ${remoteHost}:${remoteTarget}`);

function collectReleases() {
  const log = runCapture("git", ["log", "--no-merges", "--pretty=format:%H%x1f%aI%x1f%s"]);
  const commits = log
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, date, subject] = line.split("\x1f");
      return { hash, date, subject };
    });
  return groupByRelease(commits);
}

function parseArgs(raw) {
  const parsed = { limit: 12, dryRun: false, upload: true, output: "release/release-notes.json" };
  for (let index = 0; index < raw.length; index += 1) {
    const arg = raw[index];
    if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--no-upload") parsed.upload = false;
    else if (arg === "--limit") parsed.limit = Number(raw[(index += 1)]);
    else if (arg === "--output") parsed.output = String(raw[(index += 1)] ?? "");
    else if (arg === "-h" || arg === "--help") {
      console.log("用法：node scripts/build-release-notes.mjs [--dry-run] [--no-upload] [--limit N] [--output path]");
      process.exit(0);
    } else {
      console.error(`[release-notes] 未知参数：${arg}`);
      process.exit(2);
    }
  }
  if (!Number.isInteger(parsed.limit) || parsed.limit < 1) {
    console.error("[release-notes] --limit 必须是正整数");
    process.exit(2);
  }
  return parsed;
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`[release-notes] 命令失败：${command} ${args.join(" ")}`);
    process.exit(result.status ?? 1);
  }
}

function runCapture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0) {
    console.error(`[release-notes] 命令失败：${command} ${args.join(" ")}`);
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

function shellQuote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
