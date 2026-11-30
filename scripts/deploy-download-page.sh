#!/usr/bin/env bash
# 三人同游桌面客户端下载页部署入口：把 web/download/ 的静态文件同步到下载目录并回读验证。
#
# 页面读取同目录 updates/stable/latest-mac.yml 与 latest.yml 展示最新版本，
# 发布新版本后无需重新部署页面；只有页面本身改动时才需要重跑本脚本。
#
# 用法：bash scripts/deploy-download-page.sh [--dry-run]
#   --dry-run   只打印同步计划，不上传、不验证
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

log() { printf '\033[1;34m[download-page]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[download-page]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m[download-page]\033[0m %s\n' "$*" >&2; exit 1; }

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "未知参数：${arg}（用 --help 查看用法）" ;;
  esac
done

REMOTE_HOST="${VBK_UPDATE_SSH_HOST:-sx2}"
REMOTE_DIR="${VBK_DOWNLOAD_PAGE_REMOTE_DIR:-/data/www/web/downloads/sanrentongyou}"
REMOTE_OWNER="${VBK_DOWNLOAD_PAGE_REMOTE_OWNER:-root:root}"
PAGE_URL="${VBK_DOWNLOAD_PAGE_URL:-https://www.atdtour.com/downloads/sanrentongyou/}"
SOURCE_DIR="web/download"
FILES=(index.html download.css builds.css changelog.css download.js manifest.js release-notes.js icon.png)

for file in "${FILES[@]}"; do
  [[ -f "$SOURCE_DIR/$file" ]] || die "缺少源文件：$SOURCE_DIR/$file"
done
for cmd in rsync ssh curl; do
  command -v "$cmd" >/dev/null 2>&1 || die "缺少命令：$cmd"
done

log "源目录：$SOURCE_DIR"
log "目标：$REMOTE_HOST:$REMOTE_DIR"
log "页面：$PAGE_URL"

if [[ "$DRY_RUN" == "1" ]]; then
  rsync -av --dry-run -- "${FILES[@]/#/$SOURCE_DIR/}" "$REMOTE_HOST:$REMOTE_DIR/"
  log "dry run 完成：未上传、未验证"
  exit 0
fi

rsync -av -- "${FILES[@]/#/$SOURCE_DIR/}" "$REMOTE_HOST:$REMOTE_DIR/"
ssh "$REMOTE_HOST" "chown $REMOTE_OWNER ${FILES[*]/#/$REMOTE_DIR/} && chmod 644 ${FILES[*]/#/$REMOTE_DIR/}"
log "上传完成，回读验证"

page="$(curl -fsSL "$PAGE_URL")" || die "页面读取失败：$PAGE_URL"
grep -q "三人同游" <<<"$page" || die "页面缺少品牌标识"
grep -q "最新版本" <<<"$page" || die "页面缺少版本区块"

for asset in download.css builds.css changelog.css download.js manifest.js release-notes.js icon.png; do
  code="$(curl -sS -o /dev/null -w '%{http_code}' "$PAGE_URL$asset")"
  [[ "$code" == "200" ]] || die "资源不可访问：$asset（HTTP $code）"
done

version="$(curl -fsSL "${PAGE_URL}updates/stable/latest-mac.yml" | sed -n 's/^version: *//p' | head -1)"
[[ -n "$version" ]] || warn "线上 macOS 清单未读到版本号"
log "页面可访问，线上 macOS 版本：${version:-未知}"
log "完成：$PAGE_URL"
