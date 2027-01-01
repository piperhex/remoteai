# Remote AI 官网

[官网](https://remoteai.piperhex.com/) 使用 React、Ant Design 和 Vite 生成静态页面。
站点文案和资源链接由 `packages/i18n/src/website-content/` 管理，覆盖中文、英文、俄文和日文。
功能页的 `source` 字段指向对应的项目说明。

## 本地开发

在主仓库根目录执行以下命令。

```sh
git submodule update --init shared packages/i18n
npm ci --workspace @codex-switch/website --include-workspace-root=false --ignore-scripts
npm run dev:website
```

默认地址为 `http://127.0.0.1:4175/`。`scripts/prepare-assets.mjs` 从 [media](media/) 和
[项目介绍配图](../../docs/assets/)生成响应式截图、图标和分享预览。更新实录时使用演示数据，保留 MP4、
WebM 和封面原图。截图尺寸见 `src/lib/screenshots.json`，视频分段和发布时间见 `src/lib/tour.ts`。
字幕、文字稿和视频章节共用语言包里的 `website-content/tour.ts`。

构建会为每种语言输出静态 HTML、每页的 `index.md`、资料索引 `llms.txt` 和全文 `llms-full.txt`，
并在站点根目录生成含语言、图片和视频信息的 `sitemap.xml`。只维护源文件，无需提交生成的文件。

## 检查和发布

- `npm run check:website` 检查类型、构建页面，并验证多语言内容、链接和图片。
- 按[浏览器测试指南](../../docs/browser-tests.md)安装 Chromium 后，运行 `npm run test:website:e2e`。
- [GitHub Pages 工作流](../../.github/workflows/website.yml)发布 `apps/website/dist/`。
  自定义域名时，保持 Actions 变量 `WEBSITE_URL` 与 Pages 的完整公开地址一致。
