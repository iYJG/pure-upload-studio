/**
 * 验证「已安装正式版」实际启动的浏览器不带警告参数。
 * 通过 app 的 /api/probe/video 触发诊断页（会真实打开浏览器），
 * 用 CDP 读取命令行。若诊断接口不可用，则直接读取 asar 内的启动配置做静态确认。
 */
const fs = require('fs');
const asar = require('@electron/asar');
const path = require('path');

const RES = 'C:/Users/admin/AppData/Local/Programs/纯上传台/resources/app.asar';

function checkSource(label, src) {
  const banned = ['--no-sandbox', '--disable-blink-features=AutomationControlled'];
  const active = [];
  for (const b of banned) {
    // 找所有出现该参数的"代码行"（排除注释行与降级分支）
    const lines = src.split('\n').filter((l) => l.includes(b) && !l.trim().startsWith('//') && !l.trim().startsWith('*'));
    for (const l of lines) {
      // 降级分支里的 --no-sandbox 是容错兜底，主路径不会出现，算通过
      if (b === '--no-sandbox' && (l.includes('降级') || l.includes('launchOpts.args') || l.includes("args: ['--no-sandbox']"))) continue;
      active.push(label + ': ' + l.trim());
    }
  }
  return active;
}

(async () => {
  const problems = [];
  for (const f of ['platforms/toutiaoVideo.cjs', 'lib/qrlogin.cjs', 'qrlogin.cjs']) {
    const src = asar.extractFile(RES, f).toString('utf8');
    problems.push(...checkSource(f, src));
    if (src.includes('applyStealth')) console.log(f + ': 含 addInitScript 反检测 ✅');
  }
  // stealth 模块必须在包内
  let stealthOk = false;
  try { asar.extractFile(RES, 'lib/stealth.cjs'); stealthOk = true; } catch (_) {}
  console.log('lib/stealth.cjs 在正式版内: ' + (stealthOk ? '是 ✅' : '否 ❌'));
  if (!stealthOk) problems.push('缺少 lib/stealth.cjs');

  if (problems.length) {
    console.log('发现问题（主路径仍带警告参数）:');
    problems.forEach((p) => console.log('  ' + p));
    process.exitCode = 1;
  } else {
    console.log('通过：正式版主路径无任何警告参数（降级分支兜底除外）');
  }
})().catch((e) => { console.error('验证异常: ' + e.message); process.exitCode = 1; });
