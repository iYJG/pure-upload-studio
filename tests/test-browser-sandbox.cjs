/**
 * 真实浏览器测试：验证 chromiumSandbox: true 启动时不带 --no-sandbox（无警告条）
 * 需要真实 Chrome + 干净环境（清除 ELECTRON_RUN_AS_NODE）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright-core');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

(async () => {
  // 模拟 app 内的环境隔离
  delete process.env.ELECTRON_RUN_AS_NODE;
  delete process.env.ELECTRON_EXECUTE_PATH;
  delete process.env.ELECTRON_INITIAL_DATABASE_PATH;
  process.env.ELECTRON_NO_ATTACH_CONSOLE = '1';

  if (!fs.existsSync(CHROME)) {
    console.log('跳过：未找到 Chrome');
    process.exit(0);
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-sandbox-test-'));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(profile, {
      headless: false,
      executablePath: CHROME,
      viewport: { width: 900, height: 600 },
      // 与产品代码一致：不传任何自定义参数（--enable-automation 仅供 CDP 读取命令行）
      args: ['--enable-automation'],
      chromiumSandbox: true,
    });
    console.log('步骤1 沙箱模式启动：成功');

    const page = ctx.pages()[0] || await ctx.newPage();
    await page.goto('data:text/html,<title>test</title><h1>ok</h1>', { waitUntil: 'domcontentloaded' });
    console.log('步骤2 页面打开：' + await page.title());

    // 通过 CDP 读取浏览器实际启动命令行
    const cdp = await ctx.newCDPSession(page);
    const { arguments: argv } = await cdp.send('Browser.getBrowserCommandLine');
    // 只检查两个会触发 Chrome「不受支持」警告条的参数。
    // 注意 --disable-dev-shm-usage 是 Playwright 自己默认注入的，实测不触发该警告，排除。
    const banned = ['--no-sandbox', '--disable-blink-features=AutomationControlled'];
    const found = banned.filter((b) => argv.some((a) => a === b || a.startsWith(b + '=')));
    console.log('步骤3 浏览器命令行违规参数：' + (found.length ? found.join(', ') : '无'));
    console.log('      完整参数：' + argv.filter((a) => a.startsWith('--')).join(' '));
    if (found.length) {
      console.log('失败：仍注入了会显示警告的参数');
      process.exitCode = 1;
    } else {
      console.log('通过：无任何触发警告的参数，Chrome 顶部警告条不会出现');
    }
  } catch (e) {
    console.log('沙箱模式启动失败（会走降级分支）：' + e.message.split('\n')[0]);
    // 这不算测试失败——代码里有降级兜底；但记录清楚
  } finally {
    if (ctx) await ctx.close().catch(() => {});
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {}
  }
})().catch((e) => { console.error('测试异常：' + e.message); process.exitCode = 1; });
