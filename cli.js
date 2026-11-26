'use strict';
/**
 * 百家号上传工具 CLI
 * 用法：
 *   node cli.js verify                # 验证 cookie 是否有效
 *   node cli.js once <文件或目录>      # 单次上传
 *   node cli.js watch                 # 监听 待发布/ 目录，放入文件即上传
 */
const fs = require('fs');
const path = require('path');
const bjh = require('./lib/bjh.cjs');
const { parseWork } = require('./lib/parse.cjs');

const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'config.json');
const PENDING_DIR = path.join(ROOT, '待发布');
const DONE_DIR = path.join(ROOT, '已发布');
const FAIL_DIR = path.join(ROOT, '失败');
const LOG_DIR = path.join(ROOT, 'logs');
const SUPPORTED = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.json']);

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`缺少配置文件 ${CONFIG_PATH}，请复制 config.example.json 为 config.json 并填入 cookie`);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  if (!cfg.cookie || !cfg.cookie.trim()) throw new Error('config.json 中 cookie 为空');
  return cfg;
}

function logLine(msg) {
  const ts = new Date().toLocaleString('zh-CN', { hour12: false });
  const line = `[${ts}] ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, `run-${new Date().toISOString().slice(0, 10)}.log`), line + '\n');
  } catch { /* ignore */ }
}

async function uploadOne(file, cfg) {
  logLine(`▶ 开始处理: ${path.basename(file)}`);
  try {
    const work = parseWork(file, {
      bjhTtv: cfg.bjhTtv,
      bjhAiTts: cfg.bjhAiTts,
      bjhAigc: cfg.bjhAigc,
      bjhAutoGoods: cfg.bjhAutoGoods,
      saveDraftOnly: cfg.saveDraftOnly,
    });
    logLine(`  标题: ${work.title}`);
    const result = await bjh.publishArticle(
      cfg.cookie,
      {
        title: work.title,
        content: work.content,
        coverImageUrl: work.coverImageUrl,
        ...work.options,
      },
      (m) => logLine(`  ${m}`),
      work.baseDir,
    );
    if (result.success) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      fs.mkdirSync(DONE_DIR, { recursive: true });
      const dest = path.join(DONE_DIR, `${stamp}_${path.basename(file)}`);
      fs.renameSync(file, dest);
      logLine(`✅ 成功 [${result.method}] article_id=${result.articleId} → 已移至 已发布/`);
      return { ok: true, ...result };
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    fs.mkdirSync(FAIL_DIR, { recursive: true });
    const dest = path.join(FAIL_DIR, `${stamp}_${path.basename(file)}`);
    fs.renameSync(file, dest);
    logLine(`❌ 失败: ${result.error} → 已移至 失败/`);
    return { ok: false, error: result.error };
  } catch (err) {
    logLine(`❌ 解析/处理失败: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

function collectFiles(target) {
  const abs = path.resolve(target);
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return [abs];
  const dir = fs.existsSync(abs) ? abs : PENDING_DIR;
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => SUPPORTED.has(path.extname(f).toLowerCase()))
    .map((f) => path.join(dir, f))
    .sort();
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const cfg = loadConfig();

  if (cmd === 'verify') {
    logLine('验证百家号登录态...');
    const r = await bjh.verifyLogin(cfg.cookie);
    if (r.valid) logLine('✅ Cookie 有效，可以发布');
    else logLine(`❌ Cookie 无效: ${r.error} — 请重新登录百家号并更新 config.json`);
    return;
  }

  if (cmd === 'once') {
    const files = collectFiles(arg || PENDING_DIR);
    if (!files.length) { logLine('没有找到待上传作品'); return; }
    logLine(`单次模式：共 ${files.length} 个文件`);
    for (const f of files) await uploadOne(f, cfg);
    return;
  }

  if (cmd === 'watch') {
    fs.mkdirSync(PENDING_DIR, { recursive: true });
    logLine(`👀 监听模式启动: ${PENDING_DIR}（每 10 秒扫描一次，Ctrl+C 停止）`);
    let busy = false;
    const tick = async () => {
      if (busy) return;
      const files = collectFiles(PENDING_DIR);
      if (!files.length) return;
      busy = true;
      try {
        for (const f of files) await uploadOne(f, cfg);
      } finally { busy = false; }
    };
    await tick();
    setInterval(tick, 10000);
    return;
  }

  console.log('用法: node cli.js <verify|once [文件或目录]|watch>');
}

main().catch((e) => { logLine(`致命错误: ${e.message}`); process.exit(1); });
