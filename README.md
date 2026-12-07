# 纯上传台 · Pure Upload Studio

一个本地优先的多平台作品发布工作台：选择作品 → 自动识别目标平台 → 扫码登录 → 一键发布。支持百家号、今日头条、小红书、微信公众号；另设独立的「视频发布」页，通过创作者后台自动化发布视频（当前支持今日头条）。

> **免责声明**：本项目仅用于 AI/自动化发布流程的学习与研究。请遵守各平台的服务条款与内容规范，勿用于批量养号、刷量、侵权或绕过平台风控。使用本项目产生的任何后果由使用者自行承担。

## 功能特性

- **自动识别目标平台**：支持作品内显式标注、HTML 元素标注、文件名前缀兜底；识别结果在发布计划中逐作品展示。
- **多平台发布**：百家号、今日头条、小红书、微信公众号；每个作品可发布到各自不同的平台。
- **扫码登录**：本地持久化登录态，Cookie/token 只保存在用户目录，不上传。
- **图片处理**：本地/网络/data URL 图片；webp/avif 自动转 JPEG（发布端兼容）。
- **视频发布**（两步流程）：先点平台卡片 → 进入该平台的独立发布页 → 再挑视频发布。mp4/mov/webm 等视频 + 同名 `.json`/`.md` 元数据用于自动识别/筛选平台；用创作者后台 UI 自动化上传，**默认静默运行、不弹浏览器窗口**，体验和发 HTML 一样。多候选 selector 抗改版，失败保存现场截图；需要人工处理时取消「静默发布」即可看到浏览器。当前已打通今日头条，其余平台入口已预留。
- **四种页面 + 视频子页**：发布工作台、视频发布（平台入口 + 各平台独立发布页）、作品库、设置页；配置默认隐藏，集中管理。
- **本地优先**：服务端与浏览器/桌面端均在本机运行，不经过第三方中转。

## 支持平台

| 平台 | ID | 登录方式 | 备注 |
|---|---|---|---|
| 百家号 | `baijiahao` | 扫码 / Cookie | 支持自动视频、播客、AI 声明、商品挂载 |
| 今日头条 | `toutiao` | 扫码 / Cookie | 可开关“同步发微头条” |
| 小红书 | `xhs` | 扫码 / Cookie | 支持图片列表 |
| 微信公众号 | `wechat` | 扫码（自动提取 token）/ Cookie + token | 默认只存草稿（多数账号无发布权限）；认证服务号可开启「尝试直接发布」 |

> **微信发布说明**：微信公众号（尤其个人主体/未认证号）通常没有群发/发布 API 权限，直接发布会返回 200003/720006/48001。因此微信默认采用「存草稿即成功」策略：草稿进箱后在公众号后台「草稿箱」手动群发。若你的账号是已认证服务号且有发布权限，可在「设置 → 发布选项」勾选「公众号·尝试直接发布」。登录会话失效（200003 invalid session）时，请到「设置」重新扫码登录公众号以更新 token 与 Cookie。

## 快速开始

### 前置要求（两种方式都需要）

- **Node.js 18+**（[下载](https://nodejs.org/)）
- **Chrome 或 Edge 浏览器**——扫码登录靠它打开各平台页面，不装无法登录
- 当前扫码的浏览器路径只适配 **Windows 默认安装位置**；macOS/Linux 需在 `lib/qrlogin.cjs` 的 `CHROME_CANDIDATES` 里加上本机浏览器路径

### 方式 A：浏览器模式（最简单）

```bash
npm install
npm run server
```

浏览器打开 `http://127.0.0.1:18770/`。进入「设置」扫码登录，回到「发布工作台」添加作品并发布。

### 方式 A2：桌面窗口模式

```bash
npm install
npm start
```

直接打开 Electron 独立窗口（内部服务端口 18772，无需手动开浏览器）。

### 方式 B：构建桌面应用

```bash
npm install
npm run dist
```

生成的安装包位于 `dist/`。桌面版数据目录与程序目录分离，默认在：

```text
Windows: %APPDATA%\pure-upload-studio\data\
```

> 注意：构建桌面应用需要在 Windows 上执行（`electron-builder` 打的是 NSIS 安装包）。`npm install` 会下载 Electron 等依赖，约数百 MB，需联网首次安装。

## 作品里怎么标注平台

优先级：**作品内容里的显式标注 > 文件名前缀**。内容标注会在发布前自动从正文剔除。

```html
<!-- 发布平台：百家号、今日头条 -->
<p class="meta">发布平台：微信公众号</p>
```

```markdown
---
平台: 小红书, 头条
---
# 标题
正文
```

```markdown
发布平台：百家号 / 今日头条
# 标题
正文
```

```json
{
  "title": "标题",
  "content": "<p>正文</p>",
  "platforms": ["baijiahao", "toutiao"]
}
```

文件名兜底示例：

```text
百家号-标题.html
今日头条_标题.md
公众号-标题.html
```

### 视频作品的元数据

视频本身不含文字，所以标题/简介/平台写在**同名**元数据文件里（`视频.mp4` 配 `视频.json` 或 `视频.md`）：

```json
{
  "title": "视频标题",
  "description": "视频简介",
  "platforms": ["toutiao"],
  "cover": "cover.jpg"
}
```

Markdown 形式：

```markdown
---
title: 视频标题
平台: 今日头条
cover: cover.jpg
---
这里是视频简介
```

元数据没写 `platforms` 时，也支持视频文件名前缀兜底（如 `头条-标题.mp4`）。

发布流程是「视频发布 → 点平台卡片 → 独立发布页选视频 → 发布」。独立页只列出识别为当前平台的视频；未标注平台的视频也会显示但不可勾选，点开编辑并保存时会自动归入当前平台。视频发布复用「设置」页扫码得到的登录态。

**静默发布**：默认勾选「静默发布（不打开网页）」，浏览器在后台无窗口运行，自动上传、填标题/简介、点发布；日志会实时显示上传百分比（大视频按 20KB/s 估算可能需要较长时间）。平台没有对个人开放的视频上传 API，所以底层仍是浏览器自动化，只是不显示窗口。遇到验证码或平台改版时，取消该勾选再发一次即可看到浏览器并人工处理；失败现场截图与 DOM 快照保存在数据目录的 `logs/`。

别名：`baijiahao/bjh/百家号`、`toutiao/tt/头条/今日头条`、`xhs/小红书/红书`、`wechat/wx/微信/公众号/微信公众号`。多个平台用逗号、顿号、斜杠或空格分隔。

更完整的格式说明见 [`docs/APP使用说明.md`](docs/APP使用说明.md) 与 [`docs/平台标注格式.md`](docs/平台标注格式.md)。

## 目录结构

```text
app-main.cjs        Electron 主进程
ui-server.cjs       本地 HTTP 服务与 API
upload.js           发布调度入口
cli.js              命令行入口
ui/index.html       四页面前端（含视频平台入口与独立发布页）
lib/                解析、平台识别、扫码登录、图片处理、视频解析
platforms/          各平台发布实现（含头条视频）
tests/              识别、发布、视频 API 的 mock 与端到端测试
docs/               使用说明与实现规格
examples/           示例作品
config.example.json 配置示例（不含任何真实 Cookie）
```

## 安全与隐私

- 仓库中**不包含**任何真实 Cookie、token、浏览器登录态或作品数据。
- `config.json`、`.browser-profiles/`、`待发布/`、`已发布/`、`失败/` 均已在 `.gitignore` 中排除。
- 如需备份，请自行复制上文的本地数据目录；不要把它提交到 Git。

## 测试

```bash
node tests/test-detect.cjs
node tests/test-qrlogin.cjs
node tests/test-mock.cjs
node tests/test-platforms-mock.cjs
node tests/test-video-parse.cjs
node tests/test-toutiao-video.cjs
node tests/test-video-api.cjs
```

## 后续计划

- [ ] 断点续传与失败重试队列
- [ ] 平台账号多账号切换
- [ ] 发布结果回写与统计
- [ ] 更细粒度的图片压缩策略
- [ ] CI 自动测试与 Release 产物

欢迎 Issue / PR，见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。
