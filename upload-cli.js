'use strict';
/**
 * 万稿汇"纯上传测试版" CLI
 * 用法：
 *   node upload-cli.js verify <平台>                验证登录态
 *   node upload-cli.js once <作品文件> <平台>        单篇上传到单平台
 *   node upload-cli.js batch <作品文件> <平台1,平台2> 单篇多平台
 *   node upload-cli.js watch <平台>                  监听 待发布/ 自动上传
 */
const fs = require('fs');
const path = require('path');
const { publish, verify, parseWork, PLATFORMS } = require('./upload.js');

const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'config.json');
const PENDING_DIR = path.join(ROOT, '待发布');
const DONE_DIR = path.join(ROOT, '已发布');
const FAIL_DIR = path.join(ROOT, '失败');
const LOG_DIR = path.join(ROOT, 'logs');
const SUPPORTED = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.json']);

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`缺少 ${CONFIG_PATH}，请复制 config.full.example.json 并填写各平台凭证`);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  return cfg.accounts || cfg;
}

function logLine(msg) {
  const ts = new Date().toLocaleString('zh-CN', { hour12: false });
  const line = `[${ts}] ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, `upload-${new Date().toISOString().slice(0, 10)}.log`), line + '\n');
  } catch {}
}

function defaultOptions(cfg) {
  return {
    bjhTtv: cfg.bjhTtv ?? true,
    bjhAiTts: cfg.bjhAiTts ?? true,
    bjhAigc: cfg.bjhAigc ?? false,
    bjhAutoGoods: cfg.bjhAutoGoods ?? false,
    saveDraftOnly: cfg.saveDraftOnly ?? false,
  };
}

async function uploadOne(file, platform, accounts) {
  logLine(`▶ ${path.basename(file)} → ${platform}`);
  try {
    const work = parseWork(file, defaultOptions(accounts));
    const account = accounts[platform];
    if (!account) {
      logLine(`❌ config.json 中没有 ${platform} 账号配置`);
      return { ok: false, error: `缺少 ${platform} 账号配置` };
    }
    const result = await publish(platform, work, account, (m) => logLine(`  ${m}`));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const dir = result.ok ? DONE_DIR : FAIL_DIR;
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(file, path.join(dir, `${stamp}_${path.basename(file)}`));
    logLine(result.ok
      ? `✅ 成功 [${result.method}] id=${result.articleId || 'N/A'}`
      : `❌ 失败: ${result.error}`);
    return result;
  } catch (e) {
    logLine(`❌ 处理失败: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

function collectFiles(target) {
  const abs = path.resolve(target || PENDING_DIR);
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return [abs];
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs)
    .filter((f) => SUPPORTED.has(path.extname(f).toLowerCase()))
    .map((f) => path.join(abs, f))
    .sort();
}

async function main() {
  const [cmd, a, b] = process.argv.slice(2);
  const accounts = loadConfig();

  if (cmd === 'verify') {
    if (!PLATFORMS.includes(a)) throw new Error(`用法: verify <${PLATFORMS.join('|')}>`);
    const r = await verify(a, accounts[a] || {});
    logLine(r.valid ? `✅ ${a} 登录态有效` : `❌ ${a} 登录态无效: ${r.error || r.note || ''}`);
    return;
  }

  if (cmd === 'once') {
    if (!a || !PLATFORMS.includes(b)) throw new Error(`用法: once <作品文件> <${PLATFORMS.join('|')}>`);
    await uploadOne(a, b, accounts);
    return;
  }

  if (cmd === 'batch') {
    if (!a || !b) throw new Error('用法: batch <作品文件> <平台1,平台2,...>');
    const file = path.resolve(a);
    const platforms = b.split(',').map((s) => s.trim()).filter((p) => PLATFORMS.includes(p));
    for (const p of platforms) await uploadOne(file, p, accounts);
    return;
  }

  if (cmd === 'watch') {
    if (!PLATFORMS.includes(a)) throw new Error(`用法: watch <${PLATFORMS.join('|')}>`);
    fs.mkdirSync(PENDING_DIR, { recursive: true });
    logLine(`👀 监听 ${PENDING_DIR} → ${a}（10 秒扫描，Ctrl+C 停止）`);
    let busy = false;
    const tick = async () => {
      if (busy) return;
      const files = collectFiles(PENDING_DIR);
      if (!files.length) return;
      busy = true;
      try { for (const f of files) await uploadOne(f, a, accounts); }
      finally { busy = false; }
    };
    await tick();
    setInterval(tick, 10000);
    return;
  }

  console.log('用法:');
  console.log('  node upload-cli.js verify <平台>');
  console.log('  node upload-cli.js once <作品文件> <平台>');
  console.log('  node upload-cli.js batch <作品文件> <平台1,平台2>');
  console.log('  node upload-cli.js watch <平台>');
  console.log(`  平台: ${PLATFORMS.join(' / ')}`);
}

main().catch((e) => { logLine(`致命错误: ${e.message}`); process.exit(1); });
