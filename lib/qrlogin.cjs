'use strict';
/**
 * 扫码登录模块 —— 用 Playwright 打开各平台登录页，用户扫码后抓取完整 Cookie / token
 * 复用万稿汇 platformLogin.cjs 里的登录页 URL / 成功跳转规则 / 关键 Cookie 键
 * 不改动任何上传代码，只负责"拿 Cookie"并写入 config.json
 *
 * v2 修复（2026-11-22）：
 *  1. 补齐微信公众号 wechat —— 扫码后从 URL 提取 token（公众号发布必需）
 *  2. 成功判定改为"URL 跳转 OR 关键 Cookie 命中"，不再依赖过时 URL 正则导致扫码成功后空转
 *  3. authKeys 与万稿汇原始对齐（百家号 BDUSS_BFESS/PTOKEN 等）
 *  4. Electron 环境隔离（unset ELECTRON_RUN_AS_NODE）—— 打包 app 内也能启动浏览器
 *  5. 判定逻辑抽成纯函数 assessLogin()，可离线单测（test-qrlogin.cjs）
 */
const fs = require('fs');
const path = require('path');
const { applyStealth } = require('./stealth.cjs');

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

// 登录配置（源自万稿汇 platformLogin.cjs 的 WEB_LOGIN_CONFIG）
// authKeys：命中任意一个即视为"已登录"（OR 语义，与原始一致）
const SITES = {
  baijiahao: {
    label: '百家号',
    url: 'https://baijiahao.baidu.com/builder/theme/bjh/login',
    successRe: /baijiahao\.baidu\.com\/(builder\/rc|author|dashboard|builder\/cms|builder\/theme\/bjh\/index)/,
    authKeys: ['BDUSS', 'BDUSS_BFESS', 'STOKEN', 'PTOKEN', 'bjhStoken', 'devStoken'],
    domains: ['baijiahao.baidu.com', '.baidu.com', 'baidu.com'],
  },
  toutiao: {
    label: '今日头条',
    url: 'https://mp.toutiao.com/auth/page/login',
    successRe: /mp\.toutiao\.com\/(profile_v4|creator|home)/,
    // ttwid / s_v_web_id / passport_csrf_token 是匿名访客也会有的设备标识，
    // 绝不能当作登录凭证（否则打开登录页就误判成功，保存一份 user not login 的 Cookie）
    authKeys: ['sessionid', 'sessionid_ss', 'uid_tt', 'sid_tt'],
    domains: ['mp.toutiao.com', '.toutiao.com', 'toutiao.com', '.bytedance.com', 'bytedance.com'],
  },
  xhs: {
    label: '小红书',
    url: 'https://creator.xiaohongshu.com/login',
    successRe: /creator\.xiaohongshu\.com\/(new\/home|home|publish|web_api|api\/galaxy)/,
    authKeys: ['web_session', 'webId', 'customerClientId', 'galaxy_creator_session_id'],
    domains: ['xiaohongshu.com', '.xiaohongshu.com', '.xhscdn.com', 'xhscdn.com'],
  },
  wechat: {
    label: '微信公众号',
    url: 'https://mp.weixin.qq.com/',
    successRe: /\/cgi-bin\/home\?.*token=/,
    authKeys: ['slave_sid', 'rand_info', 'data_ticket'],
    domains: ['mp.weixin.qq.com', 'weixin.qq.com', '.weixin.qq.com', '.qq.com'],
    tokenNeeded: true, // 公众号发布除 Cookie 外还需要 token
  },
};

// ---------- 登录态真实性二次校验 ----------
// Cookie 名命中只能说明"曾经登录过"，不能说明"当前还有效"。
// 对有可靠接口的平台再发一次请求，避免保存匿名/过期 Cookie 导致发布时报 user not login。
const VERIFY = {
  toutiao: {
    url: 'https://mp.toutiao.com/mp/agw/article/new?article_type=0&format=json&compat=1&column_no=',
    ok: (data) => Number(data && data.code) === 0,
    label: '头条号',
  },
};

/**
 * 用浏览器当前页面的会话真实请求一次平台接口，确认登录态有效。
 * 未配置校验的平台直接放行；请求失败保守判为无效。
 * @returns {{checked:boolean, ok:boolean, error?:string}}
 */
async function verifySession(page, platform) {
  const v = VERIFY[platform];
  if (!v || !page || page.isClosed && page.isClosed()) return { checked: false, ok: true };
  try {
    const data = await page.evaluate(async (url) => {
      const r = await fetch(url, {
        credentials: 'include',
        headers: { Accept: 'application/json, text/plain, */*' },
      });
      return await r.json();
    }, v.url);
    return { checked: true, ok: !!v.ok(data), detail: data && data.message || '' };
  } catch (e) {
    return { checked: true, ok: false, error: e.message };
  }
}

// ---------- 纯函数：成功判定（可离线单测） ----------
function cookieInDomain(cookie, domains) {
  const host = String(cookie.domain || '').replace(/^\./, '').toLowerCase();
  return domains.some((d) => {
    const bare = d.replace(/^\./, '').toLowerCase();
    return host === bare || host.endsWith('.' + bare) || bare.endsWith('.' + host);
  });
}
function filterCookies(all, site) {
  return (all || []).filter((c) => cookieInDomain(c, site.domains));
}
function buildCookie(list) {
  return list.map((c) => `${c.name}=${c.value}`).join('; ');
}
/**
 * 判断登录是否成功：URL 跳转命中 OR 关键 Cookie 命中
 * @returns {{ok:boolean, byUrl:boolean, byCookie:boolean, matchedKey?:string}}
 */
function assessLogin(url, cookies, site) {
  const byUrl = site.successRe.test(String(url || ''));
  const matched = site.authKeys.find((k) => (cookies || []).some((c) => c.name === k));
  const byCookie = !!matched;
  return { ok: byUrl || byCookie, byUrl, byCookie, matchedKey: matched || '' };
}
/** 从 URL 或 Cookie 中提取公众号 token */
function extractToken(url, cookies) {
  const m = String(url || '').match(/[?&]token=(\d{6,})/);
  if (m) return m[1];
  const c = (cookies || []).find((x) => x.name === 'token' && /^\d{6,}$/.test(x.value));
  return c ? c.value : '';
}

/**
 * 启动扫码登录
 * @param {string} platform 平台 id
 * @param {function} onLog 日志回调
 * @param {object} opts { timeoutMs, headless }
 * @returns {Promise<{ok:boolean, cookie?:string, token?:string, error?:string}>}
 */
async function startLogin(platform, onLog, opts = {}) {
  const site = SITES[platform];
  if (!site) throw new Error('该平台暂不支持扫码登录：' + platform);
  const log = (m) => { if (typeof onLog === 'function') onLog(m); };
  const executablePath = findBrowser();
  if (!executablePath) throw new Error('未找到 Chrome / Edge 浏览器（请安装其一）');
  const cr = loadChromium();

  const DATA_ROOT = process.env.BJH_DATA_DIR || path.resolve(__dirname, '..');
  const profileDir = path.join(DATA_ROOT, '.browser-profiles', platform);
  fs.mkdirSync(profileDir, { recursive: true });

  // Electron 环境隔离：主进程里 ELECTRON_RUN_AS_NODE 等变量会干扰独立浏览器启动
  const childEnv = Object.assign({}, process.env);
  delete childEnv.ELECTRON_RUN_AS_NODE;
  delete childEnv.ELECTRON_EXECUTE_PATH;
  delete childEnv.ELECTRON_INITIAL_DATABASE_PATH;
  childEnv.ELECTRON_NO_ATTACH_CONSOLE = '1';

  const headless = opts.headless === true;
  log(`启动浏览器（${site.label}）…${headless ? '（无头模式）' : ''}`);
  let context, browser;
  try {
    // 默认启用沙箱，避免 Chrome 顶部「--no-sandbox 不受支持」警告条。
    // Playwright 1.60 在 chromiumSandbox !== true 时会自动注入 --no-sandbox，需显式开启。
    const launchOpts = {
      headless,
      executablePath,
      env: childEnv,
      viewport: { width: 1280, height: 860 },
      // 不传自定义参数，避免 Chrome「不受支持」警告条；反检测用 addInitScript 注入
      args: [],
      chromiumSandbox: true,
    };
    try {
      context = await cr.launchPersistentContext(profileDir, launchOpts);
    } catch (e) {
      // 降级：受限环境无法启用沙箱时退回无沙箱模式，保证登录可用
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
  const getPage = () => context.pages()[0] || context.pages().slice(-1)[0];

  const readCookies = async () => filterCookies(await context.cookies(), site);
  const startedAt = Date.now();

  try {
    log('打开登录页：' + site.url);
    let page = getPage() || (await context.newPage());
    if (page.url() === 'about:blank') {
      await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    } else {
      await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    }

    // 已登录检测（复用持久化 profile）
    let cookies = await readCookies();
    let assess = assessLogin(page.url(), cookies, site);
    if (assess.ok) {
      const vr = await verifySession(page, platform);
      if (vr.ok) {
        log('检测到已登录会话，直接提取凭证');
        const token = site.tokenNeeded ? (extractToken(page.url(), cookies) || (cookies.find((c) => c.name === 'token') || {}).value || '') : '';
        await context.close();
        return { ok: true, cookie: buildCookie(cookies), token, alreadyLoggedIn: true };
      }
      log('上次会话已失效（' + (vr.detail || vr.error || '接口判定未登录') + '），请重新扫码');
    }

    log(headless ? '无头模式无法扫码——请用有头模式（默认）' : '请在弹出的浏览器窗口里扫码登录…');
    const timeoutMs = opts.timeoutMs || 240000; // 默认 4 分钟
    const deadline = startedAt + timeoutMs;
    let lastTick = 0;
    let lastVerifyAt = 0;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      if (context.pages().length === 0) {
        return { ok: false, error: '浏览器窗口被关闭，登录取消' };
      }
      // 兼容扫码后跳到新标签页：检查所有打开页面的 URL
      const pages = context.pages();
      const urls = pages.map((p) => { try { return p.url(); } catch { return ''; } });
      cookies = await readCookies();
      let foundUrl = '';
      for (const u of urls) {
        const a = assessLogin(u, cookies, site);
        if (a.ok) { foundUrl = u; break; }
      }
      assess = assessLogin(foundUrl || urls[0] || '', cookies, site);
      const elapsed = Math.round((Date.now() - startedAt) / 1000);
      if (elapsed - lastTick >= 15) {
        log(`等待扫码… ${elapsed}s（已捕获 ${cookies.length} 个相关 Cookie${assess.matchedKey ? '，命中 ' + assess.matchedKey : ''}）`);
        lastTick = elapsed;
      }
      if (assess.ok) {
        // Cookie 名命中 ≠ 真的登录：再向平台接口确认一次，防止保存匿名/过期 Cookie
        if (Date.now() - lastVerifyAt > 5000) {
          lastVerifyAt = Date.now();
          const verifyPage = pages.find((p) => { try { return p.url() === foundUrl; } catch { return false; } }) || getPage();
          const vr = await verifySession(verifyPage, platform);
          if (!vr.ok) {
            log('平台校验未通过（' + (vr.detail || vr.error || '未登录') + '），继续等待扫码…');
            continue;
          }
        }
        log('登录成功，正在提取凭证…');
        await new Promise((r) => setTimeout(r, 1800)); // 等 token / Cookie 落稳
        cookies = await readCookies();
        const token = site.tokenNeeded ? extractToken(foundUrl || urls[0] || '', cookies) : '';
        if (site.tokenNeeded && !token) {
          await context.close();
          return { ok: false, error: '已登录但未获取到 token，请重新扫码（公众号需从后台 URL 提取 token）' };
        }
        const reCheck = assessLogin(foundUrl || urls[0] || '', cookies, site);
        if (!reCheck.ok && !token) {
          await context.close();
          return { ok: false, error: '检测到登录但关键 Cookie 缺失，请重试扫码' };
        }
        const result = { ok: true, cookie: buildCookie(cookies) };
        if (site.tokenNeeded) result.token = token;
        log(`凭证已提取：Cookie ${result.cookie.length} 字符${token ? '，token ' + token : ''}`);
        await context.close();
        return result;
      }
    }
    await context.close().catch(() => {});
    return { ok: false, error: '扫码超时（4 分钟）。若已扫码仍超时，多半是关键 Cookie 未命中，请截图反馈' };
  } catch (e) {
    await context.close().catch(() => {});
    throw e;
  }
}

module.exports = {
  startLogin, SITES, findBrowser,
  assessLogin, extractToken, filterCookies, buildCookie, cookieInDomain,
  VERIFY, verifySession, // 导出供单测
};
