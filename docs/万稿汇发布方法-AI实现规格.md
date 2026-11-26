# 万稿汇「发布作品到百家号」方法 — AI 实现规格

> 面向 AI 的自包含实现说明。读完本文即可复刻该功能。
> 来源：万稿汇 Electron 应用 `app.asar` 静态逆向 + 本地 mock 端到端验证。
> 合规边界：仅用于学习研究/互操作；禁止用于批量养号、绕过风控、分发侵权内容。

---

## 0. 一句话本质

**不走百家号官方开放 API。** 让用户在内置浏览器登录百家号后台拿到 Cookie，然后在主进程用 `fetch` **模拟浏览器调用百家号 Web 后台的私有 HTTP 接口**，四步完成发布。本质是"带登录态的 Web 接口自动化"。

---

## 1. 不可偏离的核心事实

1. 鉴权靠两样东西：`Cookie`（登录态）+ `token`（由 Cookie 换取，放请求头）。
2. 有**两个关键 Cookie 会被塞进自定义请求头**：`bjhStoken` → 头 `bjh`，`devStoken` → 头 `dev`。
3. 发布是**两步**：先 `article/save` 拿 `article_id`，再 `article/publish`。**不能跳过 save**。
4. 响应是 **JSONP**（`bjhdraft(...)` / `bjhpublish(...)`），不是纯 JSON，必须容错解析。
5. 正文中的图片**必须先上传到百家号 CDN 换成 `bos_url`**，再回填正文，否则图片丢失。
6. 发布请求需要两个**手工构造的签名头**：`Acs-Token`、`BJH_FE_NOUNCE`。
7. 所有请求的 `Origin` / `Referer` / `User-Agent` 必须伪装成百家号后台页面。

---

## 2. 全局常量（直接复制）

```js
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
           '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ORIGIN = 'https://baijiahao.baidu.com';
const REFERER_EDIT = 'https://baijiahao.baidu.com/builder/rc/edit?type=news&is_from_cms=1';
const REFERER_HOME = 'https://baijiahao.baidu.com/builder/rc/author';
const CT_FORM = 'application/x-www-form-urlencoded';
const ACCEPT = 'application/json, text/plain, */*';

const URL_DEALTOKEN = 'https://baijiahao.baidu.com/pcui/home/dealtoken';
const URL_UPLOAD   = 'https://baijiahao.baidu.com/materialui/picture/uploadProxy';
const URL_SAVE     = 'https://baijiahao.baidu.com/pcui/article/save?callback=bjhdraft';
const URL_PUBLISH  = 'https://baijiahao.baidu.com/pcui/article/publish?type=news&callback=bjhpublish';
```

---

## 3. 完整调用链

```
用户作品文件
  → 解析为 {title, contentHTML, coverImageUrl, options}
  → Step 1  getToken(cookie)              → token
  → Step 2  uploadImage(每张正文图/cover)  → CDN URL，回填正文
  → Step 3  POST article/save             → article_id（草稿）
  → Step 4  POST article/publish          → 成功
```

Electron 原应用内部链路（供理解，非必需实现）：
`renderer UI → preload.publishArticle → IPC 'publish-article' → ipcMain 'platform-publish' → baijiahao.publishArticle`

---

## 4. 登录态（Cookie）获取

原应用做法：内置 `BrowserWindow` 打开 `https://baijiahao.baidu.com/builder/theme/bjh/login`，用独立 partition `persist:pub-baijiahao` 持久化会话，`successRe = /baijiahao\.baidu\.com\/(builder\/rc|author|dashboard)/` 判定登录成功，抽取鉴权 Cookie 项：`BDUSS`, `BDUSS_BFESS`, `STOKEN`, `PTOKEN`。

**你的实现只要拿到完整 Cookie 字符串即可**，来源不限（浏览器 F12 Network 复制、或自己实现上述登录窗口）。

Cookie 规范化函数（必须先跑）：
```js
function normalizeCookie(raw = '') {
  const t = String(raw || '').trim();
  if (!t) return '';
  const c = t.replace(/^cookie\s*:\s*/i, '')
             .replace(/[\r\n\t]+/g, '; ')
             .replace(/;\s*;+/g, ';').trim();
  if (c.includes(';')) return c;
  if (c.includes(',')) return c.split(',').map(s => s.trim()).filter(Boolean).join('; ');
  return c;
}
```

---

## 5. 四步接口规格（逐步照做）

### Step 1 — getToken

```
POST URL_DEALTOKEN
Headers:
  Cookie: <规范化后的 cookie>
  Referer: <REFERER_HOME>
  Origin: <ORIGIN>
  User-Agent: <UA>
  Accept: <ACCEPT>
  Content-Type: <CT_FORM>
  bjh: <cookie 中 bjhStoken 的值>      // 仅当存在时加
  dev: <cookie 中 devStoken 的值>      // 仅当存在时加
Body: ''（空）
```
成功判定：`token = 响应头 token || data.data.token || data.token`，为空则抛错。
该 token 用于后续所有写请求。

### Step 2 — uploadImage

输入图片源三类，统一转成 `{buf: Buffer, contentType}`：
- `data:<mime>;base64,<...>` → `Buffer.from(base64, 'base64')`
- `http(s)://...` → `fetch` 下载，`contentType` 取响应头
- 本地路径 → `fs.readFileSync`，按扩展名推断 mime

```
POST URL_UPLOAD
Headers: { Cookie, token, Origin, Referer: REFERER_EDIT, User-Agent: UA, Accept }
Body: FormData，唯一字段 media = new Blob([buf], {type: contentType}), filename = 'image.<ext>'
```
成功判定：`Number(data.errno) === 0`，取 `data.ret.bos_url || data.ret.url`，把 `http://` 替换为 `https://`，返回该 URL。

### Step 3 — article/save（存草稿）

前置：遍历正文 `<img[^>]+src="([^"]+)"` 提取所有图片 URL，逐个 Step 2 上传，把正文里每个原 URL 替换成 CDN URL → 得到 `safeContent`。
封面：第一张正文图；若无正文图则用 `coverImageUrl`（也要上传换 CDN）。

```
POST URL_SAVE
Headers: { Cookie, Content-Type: CT_FORM, Origin, Referer: REFERER_EDIT,
           User-Agent: UA, Accept, Accept-Language: 'zh-CN,zh;q=0.9', token }
Body: toForm(draftPayload)   // 见第 6 节字段表
redirect: 'manual'
```
成功判定：JSONP 解析后 `errno === 0`，取 `article_id = ret.article_id || data.article_id || ret.id || ''`。
若响应头带新 `token`，更新 token。
若 `saveDraftOnly === true` → 到此返回 `{success:true, articleId, method:'draft'}`。

### Step 4 — article/publish（正式发布）

构造 `publishPayload`（见第 6 节），并生成签名：
```js
const nonce = Array.from({length:32}, () => Math.floor(Math.random()*16).toString(16)).join('');
const imageEditPoint = JSON.stringify([
  { img_type:'cover', img_num:{template:0,font:0,filter:0,paster:0,cut:0,any:0} },
  { img_type:'body',  img_num:{template:0,font:0,filter:0,paster:0,cut:0,any:0} }
]);
const ts1 = Date.now();
const ts2 = ts1 - Math.floor(Math.random() * 1000000);
const acsToken = `${ts2}_${ts1}_${Buffer.from(String(ts2)).toString('base64').replace(/=/g,'')}`;
```

```
POST URL_PUBLISH
Headers: { Cookie, Content-Type: CT_FORM, Origin, User-Agent: UA, Accept,
           Accept-Language: 'zh-CN,zh;q=0.9', token,
           Referer: `https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=${articleId}`,
           'Acs-Token': acsToken }
Body: toForm(publishPayload)
```
成功判定：JSONP 解析后 `errno === 0` → `{success:true, articleId, method:'publish'}`。

---

## 6. Payload 字段表（精确）

`draftPayload`（Step 3 body）：

| 字段 | 值 |
|---|---|
| `type` | `'news'` |
| `title` | 标题 |
| `content` | safeContent（图片已换 CDN） |
| `event_spec[pos]` / `event_spec[time]` | `''` |
| `auto_mount_goods` | `bjhAutoGoods ? 1 : 0` |
| `news_mount` | `''` |
| `len` | safeContent.length |
| `activity_list[0][id]` / `[is_checked]` | `'ttv'` / `bjhTtv?1:0`（默认 1） |
| `activity_list[1][id]` / `[is_checked]` | `'ai_tts'` / `bjhAiTts?1:0`（默认 1） |
| `activity_list[2][id]` / `[is_checked]` | `'telphone'` / `0` |
| `activity_list[3][id]` / `[is_checked]` | `'reward'` / `1` |
| `activity_list[4][id]` / `[is_checked]` | `'aigc_bjh_status'` / `bjhAigc?1:0`（默认 0） |
| `cover_image_source[wide_cover_image_source]` | `'text'` |
| `abstract_from` | `1` |
| `isBeautify` / `usingImgFilter` | `false` / `false` |
| `first_exclusive_publish_v2` | `3` |
| `cover_layout` | 有封面 `'one'`，否则 `''` |
| `cover_images` | 有封面时 `JSON.stringify([{src,cropData:{},machine_chooseimg:0,isLegal:0,cover_source_tag:'text'}])`，否则 `'[]'` |
| `_cover_images_map` | 有封面时 `JSON.stringify([{src, origin_src}])`，否则 `'[]'` |
| `source` | `'upload'` |
| `cover_source` | 有封面 `'upload'`，否则 `''` |
| `subtitle` / `bjhtopic_id` / `bjhtopic_info` | `''` |

`publishPayload`（Step 4 body） = `{...draftPayload}` 再覆盖/追加：

| 字段 | 值 |
|---|---|
| `activity_list[3][id]` / `[is_checked]` | `'aigc_bjh_status'` / `bjhAigc?1:0` |
| `activity_list[4][id]` / `[is_checked]` | `'reward'` / `1` |
| `clue` / `bjhmt` / `order_id` / `aigc_rebuild` | `''` |
| `BJH_FE_NOUNCE` | 上面生成的 32 位随机 hex |
| `image_edit_point` | 上面的 JSON 字符串 |
| `article_id` | Step 3 拿到的 id |
| `token` | 当前 token |

`toForm(obj)` = `new URLSearchParams(Object.entries(obj).map(([k,v]) => [k, v==null?'':String(v)])).toString()`

---

## 7. 关键算法

**JSONP 解析**（响应形如 `bjhdraft({...})`）：
```js
function parseJsonp(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch {}
  const m = t.match(/\{[\s\S]*\}/);
  return m ? (() => { try { return JSON.parse(m[0]); } catch { return null; } })() : null;
}
```

**签名小结**：`Acs-Token = ts2_ts1_base64(ts2)去等号`，其中 `ts1=Date.now()`，`ts2=ts1-随机数(<1e6)`。`BJH_FE_NOUNCE` 是 32 位随机十六进制串。

**错误铁律**：任何一步失败立即返回 `{success:false, error:具体原因}`，不要继续下一步。

---

## 8. 作品输入格式（解析规则）

三种输入，统一输出 `{title, contentHTML, coverImageUrl, options}`：

- **Markdown（推荐）**：`# 标题`（必需）、`## 小标题`、`-/*/•/数字.` 列表、`>` 引用、`---` 分割线、空行分段、`**加粗**`、`![说明](路径或URL)` 图片。首图自动作封面。
- **HTML**：`<title>`/`<h1>` 作标题，`<body>` 内容作正文，`<img src>` 支持 data:/URL/本地路径。
- **JSON**：`{title, content(HTML字符串), coverImageUrl, bjhTtv, bjhAiTts, bjhAigc, bjhAutoGoods, saveDraftOnly}`。

开关默认值：`bjhTtv=true, bjhAiTts=true, bjhAigc=false, bjhAutoGoods=false, saveDraftOnly=false`。

> 实现提示：`len` 字段若直接取含 base64 图片的 HTML 长度会虚高，建议按替换后的 CDN HTML 计算，避免触发长度校验。

---

## 9. 反检测手段（必须一起实现）

1. 固定 Chrome 131 UA。
2. `Origin` 恒为 `https://baijiahao.baidu.com`；`Referer` 随步骤变化（见各步）。
3. `bjh` / `dev` 头透传 stoken。
4. 手工构造 `Acs-Token` / `BJH_FE_NOUNCE`。
5. 每个 `fetch` 带 `AbortSignal.timeout`（取 token 20s / 下载图 30s / 上传 60s / save 30s / publish 30s）。
6. Cookie 先规范化再使用。

---

## 10. 自检清单（实现完逐条验证）

- [ ] `normalizeCookie` 能处理带 `Cookie:` 前缀、换行、逗号分隔三种情况
- [ ] `getToken` 能从响应头或 body 取到 token，失败时明确报错
- [ ] `uploadImage` 三类图片源都能转 Buffer，返回 https CDN URL
- [ ] 正文所有 `<img src>` 都被替换为 CDN URL
- [ ] `errno !== 0` 时立即失败并带 `errmsg`
- [ ] `save` 与 `publish` 两步顺序正确，`article_id` 正确衔接
- [ ] `Acs-Token` 与 `BJH_FE_NOUNCE` 格式正确
- [ ] JSONP 响应能解析（纯 JSON 与 `callback(...)` 两种都能）
- [ ] **用本地 mock 服务器跑通四步，再连真实接口**（不要一上来打真实请求）

---

## 11. 已知边界（诚实声明）

- 这是**静态逻辑重建**，不保证百家号服务端当前仍接受这套私有接口/签名头；需真实环境验证。
- 运行时行为（风控、限流、字段校验）静态分析无法证明。
- 不提供官方 OAuth 路径；若用于生产，优先走百度内容开放平台的正式授权。

---

## 12. 可直接参考的可运行实现

本地已有经过 mock 端到端验证的 Node.js 实现：
- `bjh-uploader/lib/bjh.cjs` — 第 5/6/7 节全部逻辑（`publishArticle` / `getToken` / `uploadImage`）
- `bjh-uploader/lib/parse.cjs` — 第 8 节解析器（`articleBlocks` / `parseWork`）
- `bjh-uploader/test-mock.cjs` — 第 10 节自检的 mock 测试范例

AI 复刻时可直接以这三个文件为黄金参考。
