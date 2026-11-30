# 桌面客户端下载页

`https://www.atdtour.com/downloads/sanrentongyou/` 的页面源码，静态托管在 `sx2:/data/www/web/downloads/sanrentongyou`。

## 文件

| 文件 | 职责 |
| --- | --- |
| `index.html` | 页面骨架：品牌栏、版本读数条、安装包规格表、安装说明 |
| `download.css` | 基础版式：色板、品牌壳、标题、读数条、页脚 |
| `builds.css` | 安装包规格表、状态提示、安装说明 |
| `changelog.css` | 版本说明列表与折叠 |
| `manifest.js` | 解析 electron-updater 清单与格式化，浏览器与测试共用 |
| `release-notes.js` | 解析与筛选版本说明数据，浏览器与测试共用 |
| `download.js` | 读取清单与版本说明、渲染版本与下载链接、标注当前设备、错误态重试 |
| `icon.png` | 应用图标（由 `build/icon.icns` 导出 256px） |

## 数据来源

页面在浏览器里 fetch 同目录的 `updates/stable/latest-mac.yml` 与 `updates/stable/latest.yml`，取版本号、发布日期、安装包文件名与体积。发布流程 `scripts/publish.sh` 更新这两个清单后，页面自动显示新版本，**不需要重新部署页面**。

清单里的 `url` 相对清单所在目录解析（electron-updater 约定），由 `manifest.js` 的 `resolveArtifactPath` 负责。**不要**改成相对页面目录解析，否则下载链接会 404；`test/web/download-page.test.ts` 锁住了这条约束。

## 版本说明

`版本说明` 区块读取同目录的 `updates/stable/release-notes.json`：

```json
{ "generatedAt": "...", "source": "git", "releases": [
  { "version": "1.1.37", "date": "2026-11-22T08:47:08+08:00",
    "changes": { "feat": ["..."], "fix": [], "improve": [] } }
] }
```

由 `scripts/build-release-notes.mjs` 从 git 提交生成，`scripts/publish.sh` 发布时自动跑。页面默认展示最新 3 个版本、更早的折叠；最新版本即使没有记录也一定展示，历史空版本会被过滤掉（只保留有内容的），避免列表被「未记录变更」淹没。

生成与筛选逻辑分两处：[release-notes-core.mjs](../../scripts/release-notes-core.mjs) 负责 git 提交切分（`feat` / `fix` / `refactor·perf·style·build` 入册，`test` / `docs` / `chore` / `ci` 丢弃），本目录的 `release-notes.js` 负责前端解析与展示筛选。

版本说明读取失败时整块隐藏，不影响下载主功能。

## 状态处理

- 当前设备为 macOS / Windows 时高亮对应行并标注「当前设备」；手机访问时提示改用电脑下载。
- 两个清单读取失败时自动重试一次，仍失败则显示「读取失败」与重试入口，下载按钮禁用——不退回到可能过期的版本号。
- 平台版本不一致（例如只发布了 macOS）时，主版本号取较新者，并提示哪个平台尚未更新。
- 某平台清单存在但没有安装包条目时，该行标注「暂未发布」并禁用下载。

## 部署

页面改动后执行：

```bash
bash scripts/deploy-download-page.sh --dry-run   # 预览同步计划
bash scripts/deploy-download-page.sh             # 上传 + 回读验证
```

脚本只同步上表 8 个文件、把远端权限改成 `644`，不触碰 `updates/`；上传后回读页面与各资源确认可访问。详见根目录 [README](../../README.md) 的「下载页」章节。

## 设计约定

- 品牌色 `#1677ff`，橙色 `#ff8a1f` 只用作版本状态点；下载动作按钮用加深的 `#0b66e4` 保证白字对比度。
- 不依赖外部域名资源：字体用系统中文栈，图标与样式全部本地。页面带 CSP meta，只允许同源资源。
- 文案只写事实（平台、架构、体积、版本、首次打开路径），不写功能解说。
