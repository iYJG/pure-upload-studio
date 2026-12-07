'use strict';
/**
 * 今日头条 · 视频发布（创作者后台 UI 自动化）
 *
 * 设计原则：
 *  1. 复用扫码登录的持久化 profile（.browser-profiles/toutiao），天然带登录态
 *  2. 每个步骤用「多候选 selector」逐个尝试，任一命中即继续，抗平台改版
 *  3. 自动发布失败不硬报错，降级为「辅助模式」：信息已填好，停在页面让用户手动点发布
 *  4. 全程日志 + 失败截图 + DOM 快照，便于反馈后精准修 selector
 *
 * 入口：publishVideo(opts) / probeVideoPage(opts)
 */
const fs = require('fs');
const path = require('path');
const { applyStealth } = require('../lib/stealth.cjs');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const VIDEO_PUBLISH_URL = 'https://mp.toutiao.com/profile_v4/video/publish';
const MANAGE_URL_RE = /profile_v4\/(video|content)\/(manage|list)|publish\/success|article\/manage/;

// ---------- selector 候选表（按命中概率排序，可随时增补） ----------
const SEL = {
  fileInput: [
    'input[type="file"][accept*="video"]',
    'input[type="file"][accept*="mp4"]',
    'input[type="file"]',
  ],
  title: [
    'input[placeholder*="标题"]',
    'textarea[placeholder*="标题"]',
    '.title-input input',
    '#title',
    '[class*="title"] input:not([type="file"])',
  ],
  description: [
    'textarea[placeholder*="简介"]',
    'textarea[placeholder*="描述"]',
    'textarea[placeholder*="介绍"]',
    '[class*="desc"] textarea',
    '[contenteditable="true"]',
  ],
  coverInput: [
    'input[type="file"][accept*="image"]',
    'input[type="file"]:not([accept*="video"])',
  ],
  uploadDone: [
    'text=上传成功',
    'text=上传完成',
    'input[placeholder*="标题"]',
    '[class*="upload"][class*="success"]',
    '[class*="video-item"]',
  ],
  publishBtn: [
    'button:has-text("发布")',
    'text=发布',
    '[class*="publish"] button',
    'button[class*="publish"]',
  ],
  successToast: [
    'text=发布成功',
    'text=提交成功',
    '[class*="toast"][class*="success"]',
    '[class*="message"]:has-text("成功")',
  ],
};

// ---------- 浏览器加载（与 qrlogin.cjs 保持一致） ----------
const PW_LOCAL = path.resolve(__dirname, '../node_modules/playwright-core');
const PW_FALLBACK = path.resolve(__dirname, '../../rea-workspace/node_modules/playwright-core');
let chromium = null;
function loadChromium() {
  if (chromium) return chromium;
  for (const p of [PW_LOCAL, PW_FALLBACK]) {
    try { chromium = require(p).chromium; break; } catch {}
  }
  if (!chromium) throw new Error('未找到 playwright-core');
  return chromium;
}
function findBrowser() {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return null;
}
function childEnv() {
  const e = Object.assign({}, process.env);
  delete e.ELECTRON_RUN_AS_NODE;
  delete e.ELECTRON_EXECUTE_PATH;
  delete e.ELECTRON_INITIAL_DATABASE_PATH;
  e.ELECTRON_NO_ATTACH_CONSOLE = '1';
  return e;
}

// ---------- 纯函数：selector 决策（可离线单测） ----------
/** 从候选列表里选出第一个「看起来合法」的 selector（这里只做静态校验） */
function pickSelector(list, used = []) {
  const s = (list || []).find((x) => x && !used.includes(x));
  return s || '';
}
/** 把候选列表展开成带序号的审计信息 */
function describeSelectors(name) {
  return (SEL[name] || []).map((s, i) => `${i + 1}. ${s}`).join(' | ');
}
/** 判定发布结果：URL 命中管理页 或 成功提示 */
function judgePublish(pageUrl, bodyText) {
  if (MANAGE_URL_RE.test(String(pageUrl || ''))) return { success: true, by: 'url' };
  if (String(bodyText || '').includes('发布成功') || String(bodyText || '').includes('提交成功')) {
    return { success: true, by: 'toast' };
  }
  return { success: false };
}

// ---------- 页面操作辅助 ----------
async function firstVisible(page, selectors, timeout = 2500) {
  const tried = [];
  for (const sel of selectors) {
    tried.push(sel);
    try {
      const loc = page.locator(sel).first();
      await loc.waitFor({ state: 'visible', timeout });
      return { loc, sel };
    } catch {}
  }
  return { loc: null, sel: '', tried };
}
async function fillByCandidates(page, selectors, value, log) {
  const r = await firstVisible(page, selectors);
  if (!r.loc) {
    log(`  ⚠ 未找到输入控件（已试 ${r.tried.length} 种）：${describeSelectors(selectors.slice(0, 2))}`);
    return false;
  }
  await r.loc.fill(String(value == null ? '' : value), { timeout: 8000 });
  log(`  ✓ 已填入（selector: ${r.sel}）`);
  return true;
}
async function setInputFilesByCandidates(page, selectors, filePaths, log) {
  const r = await firstVisible(page, selectors, 2000);
  // 文件 input 常是隐藏的，visible 找不到时用 attached 再试
  let loc = r.loc;
  let sel = r.sel;
  if (!loc) {
    for (const s of selectors) {
      try {
        const l = page.locator(s).first();
        await l.waitFor({ state: 'attached', timeout: 1500 });
        loc = l; sel = s; break;
      } catch {}
    }
  }
  if (!loc) {
    log(`  ✗ 未找到文件输入框（已试 ${selectors.length} 种）`);
    return { ok: false, sel: '' };
  }
  await loc.setInputFiles(filePaths, { timeout: 15000 });
  log(`  ✓ 文件已上传（selector: ${sel}）`);
  return { ok: true, sel };
}
async function waitUploadDone(page, log, timeoutMs = 300000) {
  log('  等待视频上传与转码完成（最长 5 分钟）…');
  const deadline = Date.now() + timeoutMs;
  let tick = 0;
  while (Date.now() < deadline) {
    const r = await firstVisible(page, SEL.uploadDone, 1200);
    if (r.loc) { log(`  ✓ 上传完成信号：${r.sel}`); return true; }
    const el = Math.round((timeoutMs - Math.max(0, deadline - Date.now())) / 1000);
    if (el - tick >= 30) { log(`  … 仍在上传 ${el}s`); tick = el; }
    await new Promise((r2) => setTimeout(r2, 1500));
  }
  log('  ⚠ 等待上传超时，继续尝试填写');
  return false;
}

/** 保存失败现场：截图 + DOM 快照到 logs 目录 */
async function dumpFailure(page, dataRoot, tag) {
  const out = { screenshot: '', dom: '' };
  try {
    const logDir = path.join(dataRoot || __dirname, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const shot = path.join(logDir, `toutiao-video-${tag}-${ts}.png`);
    await page.screenshot({ path: shot, fullPage: false, timeout: 10000 });
    out.screenshot = shot;
    const dom = path.join(logDir, `toutiao-video-${tag}-${ts}.html`);
    fs.writeFileSync(dom, await page.content(), 'utf8');
    out.dom = dom;
  } catch {}
  return out;
}

/**
 * 发布视频
 * @param {object} opts
 *   cookie, videoPath, title, description, cover, dataRoot,
 *   saveDraftOnly（暂不支持，仅记录）, headless, onLog,
 *   browserFactory（测试注入）, autoPublish（默认 true；false=填完即停）
 */
async function publishVideo(opts = {}) {
  const o = Object.assign({
    cookie: '', videoPath: '', title: '', description: '', cover: '',
    dataRoot: __dirname, headless: false, autoPublish: true,
  }, opts);
  const log = (m) => { if (typeof o.onLog === 'function') o.onLog(m); };

  if (!o.videoPath || !fs.existsSync(o.videoPath)) return { success: false, error: '视频文件不存在' };
  if (!o.title) return { success: false, error: '缺少标题' };

  const dataRoot = o.dataRoot || __dirname;
  const profileDir = path.join(dataRoot, '.browser-profiles', 'toutiao');
  fs.mkdirSync(profileDir, { recursive: true });

  const exe = o.__exe || findBrowser();
  if (!exe) return { success: false, error: '未找到 Chrome / Edge 浏览器' };
  const cr = o.__chromium || loadChromium();

  log('启动浏览器（复用头条登录 profile）…');
  let context;
  try {
    // 默认启用 Chromium 沙箱，避免 Chrome 顶部「--no-sandbox 不受支持」警告条。
    // 注意：Playwright 1.60 在 chromiumSandbox !== true 时会自动注入 --no-sandbox，
    // 因此必须显式设为 true。
    const launchOpts = {
      headless: !!o.headless,
      executablePath: exe,
      env: childEnv(),
      viewport: { width: 1280, height: 900 },
      // 不传任何自定义命令行参数：Chrome 会对 --disable-blink-features=AutomationControlled
      // 等标记显示「不受支持」警告条。反检测改用 context.addInitScript 注入，效果相同且无警告。
      args: [],
      chromiumSandbox: true,
    };
    try {
      context = await cr.launchPersistentContext(profileDir, launchOpts);
    } catch (e) {
      // 降级：极少数受限环境（无桌面权限 / 容器）无法启用沙箱，退回无沙箱保证可用
      log('沙箱模式启动失败，降级为无沙箱：' + e.message);
      context = await cr.launchPersistentContext(profileDir, {
        ...launchOpts,
        chromiumSandbox: false,
        args: [...launchOpts.args, '--no-sandbox'],
      });
    }
  } catch (e) {
    return { success: false, error: '浏览器启动失败：' + e.message };
  }

  // 注入反检测脚本（替代会触发警告的命令行参数）
  await applyStealth(context);
  const page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(10000);
  try {
    log('打开视频发布页…');
    await page.goto(VIDEO_PUBLISH_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(2000);

    // 若用户手填了 Cookie，补充注入（持久化 profile 通常已带登录态）
    if (o.cookie) {
      try {
        const cookies = String(o.cookie).split(';').map((p) => {
          const i = p.indexOf('=');
          return i > 0 ? { name: p.slice(0, i).trim(), value: p.slice(i + 1).trim(), url: 'https://mp.toutiao.com' } : null;
        }).filter(Boolean);
        await context.addCookies(cookies);
      } catch {}
    }

    const url0 = page.url();
    if (/\/auth\/page\/login|passport/.test(url0)) {
      const dump = await dumpFailure(page, dataRoot, 'not-login');
      return { success: false, error: '头条登录态失效，请到「设置」页重新扫码登录', ...dump };
    }

    log('上传视频文件…');
    const up = await setInputFilesByCandidates(page, SEL.fileInput, [o.videoPath], log);
    if (!up.ok) {
      const dump = await dumpFailure(page, dataRoot, 'no-file-input');
      return { success: false, error: '未找到视频上传控件（平台可能改版），已保存现场截图', ...dump };
    }
    await waitUploadDone(page, log);

    log('填写标题与简介…');
    const titleOk = await fillByCandidates(page, SEL.title, o.title, log);
    if (o.description) await fillByCandidates(page, SEL.description, o.description, log);

    if (o.cover && fs.existsSync(o.cover)) {
      log('上传封面…');
      await setInputFilesByCandidates(page, SEL.coverInput, [o.cover], log).catch(() => {});
    }

    // 辅助模式：填完即停，让用户手动确认发布（最稳，抗改版）
    if (o.autoPublish === false) {
      log('ℹ 辅助模式：信息已填好，请在浏览器里核对并手动点「发布」');
      await page.waitForTimeout(1500);
      o._keepOpen = true; // 保持浏览器打开，供用户手动发布
      return { success: true, method: 'assist', note: '已填好并停在发布页，请手动点发布' };
    }

    log('点击发布…');
    const btn = await firstVisible(page, SEL.publishBtn, 2000);
    if (!btn.loc) {
      const dump = await dumpFailure(page, dataRoot, 'no-publish-btn');
      log('ℹ 自动发布按钮未找到，已降级为辅助模式：请在浏览器里手动点发布');
      o._keepOpen = true;
      return { success: true, method: 'assist', note: '自动按钮未找到，已停在发布页请手动发布', ...dump };
    }
    await btn.loc.click({ timeout: 10000 });
    await page.waitForTimeout(4000);

    const body = await page.locator('body').innerText().catch(() => '');
    const judged = judgePublish(page.url(), body);
    if (judged.success) {
      log(`✅ 发布成功（判定依据：${judged.by}）`);
      return { success: true, method: 'publish', by: judged.by };
    }

    // 未拿到明确成功信号 → 不误报失败，降级辅助
    const dump = await dumpFailure(page, dataRoot, 'publish-unconfirmed');
    log('ℹ 未捕获到明确成功提示，已停在发布页供人工确认（截图已保存）');
    o._keepOpen = true;
    return { success: true, method: 'assist', note: '发布结果待人工确认', ...dump };
  } catch (e) {
    const dump = await dumpFailure(page, dataRoot, 'error').catch(() => ({}));
    return { success: false, error: e.message || '视频发布异常', ...dump };
  } finally {
    // 辅助模式保持浏览器打开，由用户手动关闭；其余情况关闭释放资源
    if (!o._keepOpen) {
      await context.close().catch(() => {});
    }
  }
}

/** 探测模式：只打开发布页并输出 DOM 快照，用于反馈后精准修 selector */
async function probeVideoPage(opts = {}) {
  const dataRoot = opts.dataRoot || __dirname;
  const profileDir = path.join(dataRoot, '.browser-profiles', 'toutiao');
  fs.mkdirSync(profileDir, { recursive: true });
  const exe = findBrowser();
  if (!exe) return { ok: false, error: '未找到 Chrome / Edge' };
  // 沙箱默认开启，消除 Chrome 顶部 --no-sandbox 警告；失败则降级
  let context;
  try {
    context = await loadChromium().launchPersistentContext(profileDir, {
      headless: false, executablePath: exe, env: childEnv(),
      viewport: { width: 1280, height: 900 },
      args: [],
      chromiumSandbox: true,
    });
  } catch (e) {
    context = await loadChromium().launchPersistentContext(profileDir, {
      headless: false, executablePath: exe, env: childEnv(),
      viewport: { width: 1280, height: 900 },
      args: ['--no-sandbox'],
    });
  }
  await applyStealth(context);
  const page = context.pages()[0] || await context.newPage();
  try {
    await page.goto(VIDEO_PUBLISH_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);
    const logDir = path.join(dataRoot, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const domPath = path.join(logDir, `toutiao-video-probe-${Date.now()}.html`);
    fs.writeFileSync(domPath, await page.content(), 'utf8');
    const inputs = await page.locator('input,textarea,[contenteditable="true"]').evaluateAll((els) =>
      els.map((e) => ({
        tag: e.tagName, type: e.getAttribute('type') || '',
        placeholder: e.getAttribute('placeholder') || '',
        cls: (e.className || '').toString().slice(0, 120),
      })).slice(0, 80));
    return { ok: true, url: page.url(), domPath, inputs };
  } finally {
    await context.close().catch(() => {});
  }
}

module.exports = {
  publishVideo, probeVideoPage, judgePublish, pickSelector, describeSelectors,
  SEL, VIDEO_PUBLISH_URL,
};
