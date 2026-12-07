'use strict';
/** 真实浏览器验证：视频发布页勾选流程（需要 app 已在 18772 运行） */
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
  await p.waitForTimeout(400);
  await p.locator('#platGrid .plat-card').first().click();
  await p.waitForTimeout(1800);

  const boxes = p.locator('#videoList input[type=checkbox]');
  const n = await boxes.count();
  let disabled = 0;
  for (let i = 0; i < n; i++) { if (await boxes.nth(i).isDisabled()) disabled++; }
  console.log('步骤1  视频条目=' + n + '  禁用勾选=' + disabled);

  await boxes.nth(0).click();
  await p.waitForTimeout(300);
  await boxes.nth(1).click();
  await p.waitForTimeout(400);
  const checked = await p.locator('#videoList input[type=checkbox]:checked').count();
  const cnt = (await p.locator('#videoSelCount').textContent()).trim();
  const highlighted = await p.locator('#videoList .item.checked').count();
  const btnEnabled = await p.locator('#btnVideoUpload').isEnabled();
  console.log('步骤2  勾选数=' + checked + '  计数文案=' + cnt);
  console.log('步骤3  高亮条目=' + highlighted + '  发布按钮可用=' + btnEnabled);
  console.log('JS错误=' + (errs.length ? errs.slice(0, 3).join(' | ') : '无'));

  await b.close();
  if (disabled > 0 || checked !== 2 || errs.length) process.exit(1);
  console.log('✅ 勾选流程验证通过');
})().catch((e) => { console.error('失败: ' + e.message); process.exit(1); });
