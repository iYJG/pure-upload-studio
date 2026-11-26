# 贡献指南

欢迎 Issue、PR 与讨论。为保证后续可持续更新，请遵守以下约定。

## 开发环境

- Node.js 18+
- 可选：npm / pnpm / yarn 任一

```bash
npm install
npm start
```

## 提交前检查

```bash
node tests/test-detect.cjs
node tests/test-qrlogin.cjs
node tests/test-mock.cjs
node tests/test-platforms-mock.cjs
```

## 分支与提交

- 新功能：`feat/简短描述`
- 修复：`fix/简短描述`
- 文档：`docs/简短描述`
- 提交信息使用中文或英文均可，但请写清楚「改了什么、为什么改」。

## 绝对不要提交

- `config.json`（真实 Cookie）
- `.browser-profiles/`（扫码登录态）
- `待发布/`、`已发布/`、`失败/` 里的真实作品
- 任何 token、Cookie、手机号、账号密码

`.gitignore` 已排除上述路径；提交前请再自查一次：

```bash
git status
git diff --cached
```

## 新增平台的建议步骤

1. 在 `platforms/` 下新增一个模块，导出 `publish()` / `verify()`。
2. 在 `lib/platform-detect.cjs` 的 `PLATFORMS` 中登记 id 与别名。
3. 在 `ui-server.cjs` 的平台列表、提示文案中加入对应项。
4. 在 `ui/index.html` 的平台徽标映射 `PLAT_META` 中加入。
5. 补充 mock 测试，确保不依赖真实账号。

## 问题反馈

提 Issue 时请附：

- 操作系统与 Node 版本
- 复现步骤
- 相关日志（请自行打码 Cookie/token）
- 期望行为与实际行为
