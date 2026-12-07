'use strict';
/** 真实浏览器验证：勾选未标注视频后点发布，不会被「未标注平台」拦截 */
const { chromium } = require('C:/Users/admin/WorkBuddy/2026-11-21-17-03-16/rea-workspace/node_modules/playwright-core');
(async () => {
  const b = await chromium.launch({
    headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--no-sandbox'],
  });
  const p = await b.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('http://127.0.0.1:18772/', { waitUntil: 'domcontentloaded', timeout: 15000 });
  await p.waitForTimeout(1200);
  await p.click('.nav button[data-view="video"]');
  await p.waitForTimeout(300);
  await p.locator('#platGrid .plat-card').first().click();
  await p.waitForTimeout(1800);

  await p.locator('#videoList input[type=checkbox]').first().click();
  await p.waitForTimeout(300);
  await p.locator('#btnVideoUpload').click();
  await p.waitForTimeout(1200);

  const toast = (await p.locator('#toast').textContent()).trim();
  const log = (await p.locator('#videoLog').textContent()).trim();
  console.log('toast=' + toast);
  console.log('日志=' + log.slice(0, 200));
  const blocked = toast.includes('未标注平台');
  console.log('被平台拦截=' + blocked + '  JS错误=' + (errs.length ? errs.join(' | ') : '无'));
  await b.close();
  if (blocked || errs.length) process.exit(1);
  console.log('✅ 发布未被平台拦截');
})().catch((e) => { console.error('失败: ' + e.message); process.exit(1); });
