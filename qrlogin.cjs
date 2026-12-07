'use strict';
/**
 * 扫码登录模块 —— 用 Playwright 打开各平台登录页，用户扫码后抓取完整 Cookie
 * 复用万稿汇 platformLogin.cjs 里的登录页 URL / 成功跳转规则 / 关键 Cookie 键
 * 不改动任何上传代码，只负责"拿 Cookie"并写入 config.json
 */
const fs = require('fs');
const path = require('path');
const { applyStealth } = require('./lib/stealth.cjs');

// playwright-core：优先用项目本地依赖（打包后），回退到 rea-workspace（开发时）
const PW_LOCAL = path.resolve(__dirname, '../node_modules/playwright-core');
const PW_FALLBACK = path.resolve(__dirname, '../../rea-workspace/node_modules/playwright-core');
let chromium = null;
function loadChromium() {
  if (chromium) return chromium;
  for (const p of [PW_LOCAL, PW_FALLBACK]) {
    try { chromium = require(p).chromium; break; } catch {}
  }
  if (!chromium) throw new Error('未找到 playwright-core（已尝试项目目录与 rea-workspace）');
  return chromium;
}

// 浏览器可执行文件候选（Windows）
const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];
function findBrowser() {
  for (const p of CHROME_CANDIDATES) if (fs.existsSync(p)) return p;
  return null;
}

// 登录配置（源自万稿汇 platformLogin.cjs）
const SITES = {
  baijiahao: {
    label: '百家号',
    url: 'https://baijiahao.baidu.com/builder/theme/bjh/login',
    successRe: /baijiahao\.baidu\.com\/(builder\/rc|author|dashboard)/,
    authKeys: ['BDUSS', 'bjhStoken', 'devStoken', 'STOKEN'],
    domains: ['baijiahao.baidu.com', '.baidu.com', 'baidu.com'],
  },
  toutiao: {
    label: '今日头条',
    url: 'https://mp.toutiao.com/auth/page/login',
    successRe: /mp\.toutiao\.com\/(profile_v4|creator|home)/,
    authKeys: ['sessionid', 'sid_tt', 'uid_tt'],
    domains: ['mp.toutiao.com', '.toutiao.com', 'toutiao.com'],
  },
  xhs: {
    label: '小红书',
    url: 'https://creator.xiaohongshu.com/login',
    successRe: /creator\.xiaohongshu\.com\/(new\/home|home|publish)/,
    authKeys: ['web_session', 'a1', 'customerClientId'],
    domains: ['xiaohongshu.com', '.xiaohongshu.com'],
  },
};

/**
 * 启动扫码登录
 * @param {string} platform 平台 id
 * @param {function} onLog 日志回调
 * @param {object} opts { timeoutMs, headless }
 * @returns {Promise<{ok:boolean, cookie?:string, error?:string}>}
 */
async function startLogin(platform, onLog, opts = {}) {
  const site = SITES[platform];
  if (!site) throw new Error('该平台暂不支持扫码登录：' + platform);
  const log = (m) => { if (typeof onLog === 'function') onLog(m); };
  const executablePath = findBrowser();
  if (!executablePath) throw new Error('未找到 Chrome / Edge 浏览器');
  const cr = loadChromium();

  const DATA_ROOT = process.env.BJH_DATA_DIR || path.resolve(__dirname, '..');
  const profileDir = path.join(DATA_ROOT, '.browser-profiles', platform);
  fs.mkdirSync(profileDir, { recursive: true });

  log(`启动浏览器（${site.label}）…`);
  let context, browser;
  try {
    // 默认启用沙箱，避免 Chrome 顶部「--no-sandbox 不受支持」警告条；失败则降级
    const launchOpts = {
      headless: opts.headless === true,
      executablePath,
      viewport: { width: 1280, height: 860 },
      // 不传自定义参数，避免 Chrome「不受支持」警告条；反检测用 addInitScript 注入
      args: [],
      chromiumSandbox: true,
    };
    try {
      context = await cr.launchPersistentContext(profileDir, launchOpts);
    } catch (e) {
      log('沙箱模式启动失败，降级为无沙箱：' + e.message);
      context = await cr.launchPersistentContext(profileDir, {
        ...launchOpts,
        chromiumSandbox: false,
        args: [...launchOpts.args, '--no-sandbox'],
      });
    }
  } catch (e) {
    throw new Error('浏览器启动失败：' + e.message);
  }
  await applyStealth(context);
  const page = context.pages()[0] || (await context.newPage());

  // 已登录检测：若 profile 里已有关键 Cookie，直接可用
  const readCookies = async () => {
    const all = await context.cookies();
    return all.filter((c) => site.domains.some((d) => {
      const host = (c.domain || '').replace(/^\./, '');
      return host === d.replace(/^\./, '') || host.endsWith('.' + d.replace(/^\./, '')) || d === '.' + host;
    }));
  };
  const buildCookie = (list) => list.map((c) => `${c.name}=${c.value}`).join('; ');
  const hasAuth = (list) => site.authKeys.some((k) => list.some((c) => c.name === k));

  try {
    log('打开登录页…');
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 45000 });

    // 先看是否已经登录（持久化 profile 复用）
    let cookies = await readCookies();
    if (hasAuth(cookies)) {
      log('检测到已登录（复用上次会话），直接提取 Cookie');
      const cookie = buildCookie(cookies);
      await context.close();
      return { ok: true, cookie, alreadyLoggedIn: true };
    }

    log('请在弹出的浏览器窗口里扫码登录…');
    const deadline = Date.now() + (opts.timeoutMs || 180000);
    let lastTick = 0;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      const url = page.url();
      cookies = await readCookies();
      const byUrl = site.successRe.test(url);
      const byCookie = hasAuth(cookies);
      const elapsed = Math.round((Date.now() - (deadline - (opts.timeoutMs || 180000))) / 1000);
      if (elapsed - lastTick >= 15) { log(`等待扫码… ${elapsed}s`); lastTick = elapsed; }
      if (byUrl || byCookie) {
        log('登录成功，正在提取 Cookie…');
        // 稍等，确保关键 Cookie 落稳
        await new Promise((r) => setTimeout(r, 1500));
        cookies = await readCookies();
        const cookie = buildCookie(cookies);
        if (!hasAuth(cookies)) {
          await context.close();
          return { ok: false, error: '检测到跳转但缺少关键登录 Cookie，请重试扫码' };
        }
        await context.close();
        return { ok: true, cookie };
      }
      if (page.isClosed()) {
        await context.close().catch(() => {});
        return { ok: false, error: '浏览器窗口被关闭，登录取消' };
      }
    }
    await context.close().catch(() => {});
    return { ok: false, error: '扫码超时（3 分钟），请重试' };
  } catch (e) {
    await context.close().catch(() => {});
    throw e;
  }
}

module.exports = { startLogin, SITES, findBrowser };
