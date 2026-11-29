'use strict';
/**
 * 万稿汇"纯上传测试版" —— 本地网页操作台服务端
 * 只负责：配置读写 / 文件管理 / 作品预览 / 调度上传 / 实时日志
 * 底层上传逻辑完全复用 upload.js（万稿汇原始模块），此处不含任何发布实现。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { publish, verify, parseWork, PLATFORMS } = require('./upload.js');
const { startLogin, SITES } = require('./lib/qrlogin.cjs');
const { detectPlatforms, platformName } = require('./lib/platform-detect.cjs');

// 数据目录与代码目录分离：app 打包后代码在只读 asar，数据必须放可写位置
const DATA_ROOT = process.env.BJH_DATA_DIR || __dirname;
const CODE_ROOT = __dirname;
const CONFIG_PATH = path.join(DATA_ROOT, 'config.json');
const PENDING_DIR = path.join(DATA_ROOT, '待发布');
const DONE_DIR = path.join(DATA_ROOT, '已发布');
const FAIL_DIR = path.join(DATA_ROOT, '失败');
const LOG_DIR = path.join(DATA_ROOT, 'logs');
const UI_DIR = path.join(CODE_ROOT, 'ui');
const PORT = Number(process.env.UI_PORT || 18770);
const SUPPORTED = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.json']);
const LABELS = { baijiahao: '百家号', toutiao: '今日头条', xhs: '小红书', wechat: '微信公众号' };
const TIPS = {
  baijiahao: 'F12 → Network → 任一 baijiahao.baidu.com 请求 → Cookie 头',
  toutiao: 'F12 → Network → 任一 toutiao.com 请求 → Cookie 头',
  xhs: 'F12 → Network → 任一 xiaohongshu.com 请求 → Cookie 头',
  wechat: '推荐扫码登录（Cookie + token 自动提取）；也可手动填后台 Cookie 与 URL 中 token=',
};

const tasks = new Map();
let taskSeq = 0;

// ---------- 基础工具 ----------
function json(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = [], len = 0;
    req.on('data', (c) => { chunks.push(c); len += c.length; if (len > 40 * 1024 * 1024) reject(new Error('请求体过大（上限 40MB）')); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function bodyJSON(req) {
  const s = await readBody(req);
  return s ? JSON.parse(s) : {};
}
function ensureDirs() {
  // 只创建可写数据目录；UI_DIR 在只读 asar 内，不能 mkdir（否则打包后 ENOTDIR）
  [DATA_ROOT, PENDING_DIR, DONE_DIR, FAIL_DIR, LOG_DIR].forEach((d) => fs.mkdirSync(d, { recursive: true }));
}
function defaultCfg() {
  return {
    bjhTtv: true, bjhAiTts: true, bjhAigc: false, bjhAutoGoods: false, saveDraftOnly: false, toutiaoWtt: false,
    wechatPublish: false,
    accounts: {
      baijiahao: { cookie: '' },
      toutiao: { cookie: '' },
      xhs: { cookie: '', images: [] },
      wechat: { cookie: '', token: '' },
    },
  };
}
function loadRawConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return null;
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return null; }
}
function saveRawConfig(cfg) { fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); }
function pickOptions(cfg) {
  return {
    bjhTtv: cfg.bjhTtv ?? true,
    bjhAiTts: cfg.bjhAiTts ?? true,
    bjhAigc: cfg.bjhAigc ?? false,
    bjhAutoGoods: cfg.bjhAutoGoods ?? false,
    saveDraftOnly: cfg.saveDraftOnly ?? false,
    toutiaoWtt: cfg.toutiaoWtt ?? false,
    wechatPublish: cfg.wechatPublish ?? false,
  };
}
function safeFileName(name) {
  const b = path.basename(String(name || ''));
  return b && b !== '.' && b !== '..' ? b : '';
}
/** 读取作品文件并给出精简的识别摘要（不含正文） */
function detectFile(abs) {
  try {
    const ext = path.extname(abs).toLowerCase();
    if (!SUPPORTED.has(ext)) return { status: 'none', platforms: [], names: [], message: '不支持的文件格式' };
    const d = detectPlatforms(fs.readFileSync(abs, 'utf8'), ext, path.basename(abs));
    return {
      status: d.status,
      platforms: d.platforms,
      names: d.platforms.map(platformName),
      unknown: d.unknown,
      message: d.message,
    };
  } catch (e) {
    return { status: 'ambiguous', platforms: [], names: [], message: '识别失败：' + e.message };
  }
}

// ---------- API ----------
function getStatus() {
  ensureDirs();
  const raw = loadRawConfig();
  const files = fs.readdirSync(PENDING_DIR)
    .filter((f) => SUPPORTED.has(path.extname(f).toLowerCase()))
    .map((f) => {
      const st = fs.statSync(path.join(PENDING_DIR, f));
      return { name: f, size: st.size, mtime: st.mtime.toISOString(), detection: detectFile(path.join(PENDING_DIR, f)) };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const accounts = (raw && raw.accounts) || {};
  const platforms = PLATFORMS.map((id) => {
    const acc = accounts[id] || {};
    return {
      id, name: LABELS[id], tip: TIPS[id],
      configured: !!String(acc.cookie || '').trim(),
      qrSupported: !!SITES[id],
      tokenNeeded: id === 'wechat',
      tokenConfigured: id === 'wechat' && !!String(acc.token || '').trim(),
    };
  });
  const counts = { done: 0, failed: 0 };
  try { counts.done = fs.readdirSync(DONE_DIR).length; } catch {}
  try { counts.failed = fs.readdirSync(FAIL_DIR).length; } catch {}
  return {
    configExists: !!raw,
    platforms, files, counts,
    options: pickOptions(raw || defaultCfg()),
  };
}

async function handleConfig(req, res) {
  const body = await bodyJSON(req);
  const cur = loadRawConfig() || defaultCfg();
  const curAcc = cur.accounts || {};
  const nextAcc = {};
  for (const id of PLATFORMS) {
    const inAcc = (body.accounts || {})[id] || {};
    const old = curAcc[id] || {};
    const merged = Object.assign({}, old);
    // null / 未提供 = 保留原值（不明文回显 Cookie）；字符串（含空串）= 更新
    if (Object.prototype.hasOwnProperty.call(inAcc, 'cookie') && inAcc.cookie !== null && inAcc.cookie !== undefined) {
      merged.cookie = String(inAcc.cookie).trim();
    }
    if (Object.prototype.hasOwnProperty.call(inAcc, 'token') && inAcc.token !== null && inAcc.token !== undefined) {
      merged.token = String(inAcc.token).trim();
    }
    if (Array.isArray(inAcc.images)) merged.images = inAcc.images;
    nextAcc[id] = merged;
  }
  const o = body.options || {};
  const out = {
    bjhTtv: o.bjhTtv ?? cur.bjhTtv ?? true,
    bjhAiTts: o.bjhAiTts ?? cur.bjhAiTts ?? true,
    bjhAigc: o.bjhAigc ?? cur.bjhAigc ?? false,
    bjhAutoGoods: o.bjhAutoGoods ?? cur.bjhAutoGoods ?? false,
    saveDraftOnly: o.saveDraftOnly ?? cur.saveDraftOnly ?? false,
    toutiaoWtt: o.toutiaoWtt ?? cur.toutiaoWtt ?? false,
    wechatPublish: o.wechatPublish ?? cur.wechatPublish ?? false,
    accounts: nextAcc,
  };
  saveRawConfig(out);
  json(res, 200, { ok: true });
}

async function handleSaveFile(req, res) {
  const { name, base64 } = await bodyJSON(req);
  const safe = safeFileName(name);
  if (!safe || !SUPPORTED.has(path.extname(safe).toLowerCase())) return json(res, 400, { error: '不支持的文件类型（仅 md/txt/html/json）' });
  if (typeof base64 !== 'string' || !base64.length) return json(res, 400, { error: '文件内容为空' });
  const buf = Buffer.from(base64, 'base64');
  if (buf.length > 30 * 1024 * 1024) return json(res, 400, { error: '单个文件不得超过 30MB' });
  ensureDirs();
  const dest = path.join(PENDING_DIR, safe);
  fs.writeFileSync(dest, buf);
  json(res, 200, { ok: true, name: safe, size: buf.length });
}

async function handlePreview(req, res) {
  const { file } = await bodyJSON(req);
  const safe = safeFileName(file);
  const abs = safe ? path.join(PENDING_DIR, safe) : '';
  if (!abs || !fs.existsSync(abs)) return json(res, 400, { error: '文件不存在' });
  try {
    const cfg = loadRawConfig() || defaultCfg();
    const w = parseWork(abs, pickOptions(cfg));
    const imgCount = (String(w.content).match(/<img[^>]+src=/gi) || []).length;
    json(res, 200, {
      ok: true, title: w.title, contentLength: String(w.content).length,
      contentPreview: String(w.content).slice(0, 260), imgCount,
      cover: w.coverImageUrl ? '有' : '无', options: w.options,
      detection: w.detection ? {
        status: w.detection.status, platforms: w.detection.platforms,
        names: w.detection.platforms.map(platformName), unknown: w.detection.unknown,
        message: w.detection.message,
      } : detectFile(abs),
    });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message });
  }
}

const LIB_DIRS = { pending: PENDING_DIR, done: DONE_DIR, fail: FAIL_DIR };
function handleLibrary(req, res, u) {
  const dir = u.searchParams.get('dir') || 'pending';
  const base = LIB_DIRS[dir];
  if (!base) return json(res, 400, { error: '未知的作品分类' });
  let files = [];
  try {
    files = fs.readdirSync(base)
      .filter((f) => SUPPORTED.has(path.extname(f).toLowerCase()))
      .map((f) => {
        const st = fs.statSync(path.join(base, f));
        return { name: f, size: st.size, mtime: st.mtime.toISOString(), detection: dir === 'pending' ? detectFile(path.join(base, f)) : null };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime));
  } catch {}
  json(res, 200, { dir, files });
}

async function handleFileAction(req, res) {
  const b = await bodyJSON(req);
  const { action, file, dir } = b || {};
  const base = LIB_DIRS[dir];
  if (!base) return json(res, 400, { error: '未知的作品分类' });
  const safe = safeFileName(file);
  if (!safe) return json(res, 400, { error: '文件名不合法' });
  const src = path.join(base, safe);
  if (!fs.existsSync(src)) return json(res, 400, { error: '文件不存在' });
  if (action === 'restore') {
    if (dir === 'pending') return json(res, 400, { error: '该文件已在待发布' });
    const dst = path.join(PENDING_DIR, safe);
    fs.renameSync(src, dst);
    return json(res, 200, { ok: true });
  }
  if (action === 'delete') {
    try {
      // 移到回收站目录而非直接删除，避免误删不可恢复
      const trashDir = path.join(DATA_ROOT, '.回收站');
      fs.mkdirSync(trashDir, { recursive: true });
      fs.renameSync(src, path.join(trashDir, `${Date.now()}_${safe}`));
      return json(res, 200, { ok: true, note: '已移入 .回收站' });
    } catch (e) { return json(res, 500, { error: e.message }); }
  }
  return json(res, 400, { error: '未知操作' });
}

async function handleVerify(req, res) {
  const { platform } = await bodyJSON(req);
  if (!PLATFORMS.includes(platform)) return json(res, 400, { error: '不支持的平台' });
  const raw = loadRawConfig();
  const acc = ((raw && raw.accounts) || {})[platform] || {};
  try {
    const r = await verify(platform, acc);
    json(res, 200, r);
  } catch (e) {
    json(res, 200, { valid: false, error: e.message });
  }
}

async function runTask(task, plan, cfg, moveAfter) {
  const push = (m) => { task.logs.push(m); };
  const accounts = cfg.accounts || {};
  const opts = pickOptions(cfg);
  const totalPublishes = plan.reduce((n, x) => n + x.platforms.length, 0);
  push(`开始任务：${plan.length} 个作品，共 ${totalPublishes} 次发布`);
  for (const item of plan) {
    const fileName = item.file;
    const platforms = item.platforms;
    const safe = safeFileName(fileName);
    const file = safe ? path.join(PENDING_DIR, safe) : '';
    if (!file || !fs.existsSync(file)) { push(`跳过不存在的文件：${fileName}`); continue; }
    let work;
    try { work = parseWork(file, opts); }
    catch (e) { push(`解析失败 ${fileName}：${e.message}`); task.results.push({ file: fileName, platform: '-', ok: false, error: e.message }); continue; }
    push(`作品：${work.title || fileName}  →  ${platforms.map((p) => LABELS[p]).join('、')}`);
    if (!platforms.length) {
      push(`⚠️ ${fileName} 未指定目标平台，已跳过（可在作品上点「指定平台」后重试）`);
      task.results.push({ file: fileName, platform: '-', ok: false, error: '未指定目标平台' });
      continue;
    }
    for (const p of platforms) {
      const acc = accounts[p] || {};
      if (!String(acc.cookie || '').trim()) {
        push(`⚠️ ${LABELS[p]} 未配置登录（Cookie 为空），跳过`);
        task.results.push({ file: fileName, platform: p, ok: false, error: '该平台未配置登录' });
        continue;
      }
      push(`▶ ${LABELS[p]} 发布中…`);
      let r;
      try { r = await publish(p, work, acc, (m) => push(`  ${m}`)); }
      catch (e) { r = { ok: false, error: e.message }; }
      const ok = !!r.ok;
      const methodTag = r.method === 'draft' ? '存草稿' : '';
      push(`${ok ? '✅' : '❌'} ${LABELS[p]} ${ok ? ('成功' + (methodTag ? '（' + methodTag + '）' : '') + (r.articleId ? ' id=' + r.articleId : '')) : ('失败：' + (r.error || ''))}`);
      if (ok && r.note) push(`  ℹ️ ${r.note}`);
      task.results.push({ file: fileName, platform: p, ok, error: r.error || '', articleId: r.articleId || '', method: r.method || '' });
    }
    if (moveAfter && fs.existsSync(file)) {
      // 只有"该作品本次所有目标平台都成功"才移入已发布；跳过的不算失败
      const rs = task.results.filter((x) => x.file === fileName && x.platform !== '-');
      const allOk = rs.length === platforms.length && rs.every((x) => x.ok);
      const dir = allOk ? DONE_DIR : FAIL_DIR;
      try {
        fs.mkdirSync(dir, { recursive: true });
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        fs.renameSync(file, path.join(dir, `${ts}_${path.basename(file)}`));
        push(`📁 文件已移至「${allOk ? '已发布' : '失败'}」`);
      } catch (e) { push(`移动文件失败：${e.message}`); }
    }
  }
  push('任务结束');
  task.status = task.results.length && task.results.every((r) => r.ok) ? 'done' : 'partial';
  task.done = true;
}

// 扫码登录：启动后台任务，浏览器弹窗让用户扫码，成功后自动写入 config.json
async function handleQrLogin(req, res) {
  const { platform } = await bodyJSON(req);
  if (!SITES[platform]) return json(res, 400, { error: '该平台暂不支持扫码登录' });
  const id = `login_${++taskSeq}_${Date.now()}`;
  const task = { id, status: 'waiting_scan', logs: [], results: [], done: false, createdAt: new Date().toISOString() };
  tasks.set(id, task);
  setImmediate(async () => {
    try {
      const r = await startLogin(platform, (m) => task.logs.push(m));
      if (r.ok) {
        // 写入 config.json（保留其他平台与选项）
        const cfg = loadRawConfig() || defaultCfg();
        cfg.accounts = cfg.accounts || {};
        const merged = Object.assign({}, cfg.accounts[platform], { cookie: r.cookie });
        // 公众号：扫码拿到的 token 一并写入，否则发布仍会报"需要 token"
        if (r.token) merged.token = String(r.token);
        cfg.accounts[platform] = merged;
        saveRawConfig(cfg);
        task.logs.push(`✅ ${LABELS[platform] || platform} Cookie 已自动保存（${r.cookie.length} 字符）`);
        if (r.token) task.logs.push(`✅ token 已自动提取并保存：${r.token}`);
        if (r.alreadyLoggedIn) task.logs.push('（复用了上次登录会话，无需重新扫码）');
        task.status = 'done';
        task.results = [{ platform, ok: true, cookieLength: r.cookie.length }];
      } else {
        task.logs.push('❌ 登录失败：' + (r.error || '未知原因'));
        task.status = 'failed';
        task.results = [{ platform, ok: false, error: r.error }];
      }
    } catch (e) {
      task.logs.push('❌ 登录异常：' + e.message);
      task.status = 'error';
      task.results = [{ platform, ok: false, error: e.message }];
    } finally {
      task.done = true;
    }
  });
  json(res, 200, { taskId: id });
}

async function handleUpload(req, res) {
  const body = await bodyJSON(req);
  let plan = [];

  // 新模式：plan = [{ file, platforms:[...] }]，每个作品可去不同平台
  if (Array.isArray(body.plan)) {
    const seen = new Set();
    for (const it of body.plan) {
      const file = safeFileName(it && it.file);
      if (!file || seen.has(file)) continue;
      seen.add(file);
      const ps = Array.isArray(it.platforms) ? it.platforms.filter((p) => PLATFORMS.includes(p)) : [];
      plan.push({ file, platforms: [...new Set(ps)] });
    }
  } else {
    // 兼容旧模式：files + 统一 platforms
    const files = Array.isArray(body.files) ? body.files.filter((x) => typeof x === 'string').map(safeFileName).filter(Boolean) : [];
    const platforms = Array.isArray(body.platforms) ? body.platforms.filter((p) => PLATFORMS.includes(p)) : [];
    plan = files.map((file) => ({ file, platforms }));
  }

  if (!plan.length) return json(res, 400, { error: '请至少勾选一个作品文件' });
  if (!plan.some((x) => x.platforms.length)) return json(res, 400, { error: '请至少为一个作品指定目标平台' });
  const cfg = loadRawConfig();
  if (!cfg) return json(res, 400, { error: '请先在「设置」页保存登录配置' });
  const id = `task_${++taskSeq}_${Date.now()}`;
  const task = { id, status: 'running', logs: [], results: [], done: false, createdAt: new Date().toISOString() };
  tasks.set(id, task);
  const moveAfter = body.moveAfter !== false;
  setImmediate(() => runTask(task, plan, cfg, moveAfter).catch((e) => {
    task.logs.push('致命错误：' + e.message); task.status = 'error'; task.done = true;
  }));
  json(res, 200, { taskId: id });
}

function serveHTML(res) {
  const p = path.join(UI_DIR, 'index.html');
  if (!fs.existsSync(p)) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('缺少 ui/index.html');
  }
  const body = fs.readFileSync(p);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveHTML(res);
    if (req.method === 'GET' && p === '/api/status') return json(res, 200, getStatus());
    if (req.method === 'GET' && p === '/api/library') return handleLibrary(req, res, u);
    if (req.method === 'POST' && p === '/api/file') return await handleFileAction(req, res);
    if (req.method === 'POST' && p === '/api/config') return await handleConfig(req, res);
    if (req.method === 'POST' && p === '/api/save-file') return await handleSaveFile(req, res);
    if (req.method === 'POST' && p === '/api/preview') return await handlePreview(req, res);
    if (req.method === 'POST' && p === '/api/verify') return await handleVerify(req, res);
    if (req.method === 'POST' && p === '/api/qrlogin') return await handleQrLogin(req, res);
    if (req.method === 'POST' && p === '/api/upload') return await handleUpload(req, res);
    if (req.method === 'GET' && p === '/api/task') {
      const t = tasks.get(u.searchParams.get('id'));
      return json(res, 200, t ? { status: t.status, logs: t.logs, results: t.results, done: t.done } : { error: '任务不存在' });
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    return json(res, 500, { error: e.message });
  }
});

ensureDirs();
server.listen(PORT, '127.0.0.1', () => {
  console.log('==================================================');
  console.log('  万稿汇纯上传测试版 · 本地操作台已启动');
  console.log(`  打开浏览器访问： http://127.0.0.1:${PORT}`);
  console.log('  关闭此窗口即停止服务');
  console.log('==================================================');
});
