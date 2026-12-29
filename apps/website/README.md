# Remote AI 官网

[官网](https://piperhex.github.io/remoteai/) 使用 React、Ant Design 和 Vite 生成静态页面。
站点文案和资源链接由 `packages/i18n/src/website-content/` 管理，覆盖中文、英文、俄文和日文。
功能页的 `source` 字段指向对应的项目说明。

## 本地开发

在主仓库根目录执行以下命令。

```sh
git submodule update --init shared packages/i18n
npm ci --workspace @codex-switch/website --include-workspace-root=false --ignore-scripts
npm run dev:website
```

默认地址为 `http://127.0.0.1:4175/remoteai/`。
`scripts/prepare-assets.mjs` 从[产品截图](../../docs/assets/)生成不同尺寸的图片、图标和分享预览。
只维护原图，构建产物无需提交。

## 检查和发布

- `npm run check:website` 检查类型、构建页面，并验证多语言内容、链接和图片。
- 按[浏览器测试指南](../../docs/browser-tests.md)安装 Chromium 后，运行 `npm run test:website:e2e`。
- [GitHub Pages 工作流](../../.github/workflows/website.yml)发布 `apps/website/dist/`。
  自定义域名时，保持 Actions 变量 `WEBSITE_URL` 与 Pages 的完整公开地址一致。
