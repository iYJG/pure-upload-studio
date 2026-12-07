'use strict';
/** 视频 API 端到端冒烟：真实启动 ui-server，走上传→识别→预览→元数据→列表→删除 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'video-api-'));
const PORT = 19099;
const base = `http://127.0.0.1:${PORT}`;

async function api(p, opts = {}) {
  const r = await fetch(base + p, opts);
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r.text();
}
const post = (p, body) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

(async () => {
  const child = spawn(process.execPath, ['ui-server.cjs'], {
    cwd: path.dirname(__dirname),
    env: { ...process.env, UI_PORT: String(PORT), BJH_DATA_DIR: tmp },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d.toString(); });
  child.stderr.on('data', (d) => { serverLog += d.toString(); });

  let pass = 0, fail = 0;
  const t = (name, cond, extra) => {
    if (cond) { console.log('  ✓ ' + name); pass++; }
    else { console.log('  ✗ ' + name + (extra ? ' → ' + JSON.stringify(extra) : '')); fail++; }
  };

  // 等服务起来
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { const s = await api('/api/status'); if (s && s.platforms) { up = true; break; } } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!up) { console.error('服务未启动：' + serverLog); child.kill(); process.exit(1); }

  console.log('视频 API 冒烟测试');
  console.log('== 1. 上传 ==');
  const videoBuf = Buffer.from('fake-video-content-for-test');
  const up1 = await api('/api/video/upload?name=' + encodeURIComponent('头条-测试视频.mp4'), {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: videoBuf,
  });
  t('上传视频成功', up1.ok === true, up1);
  const metaBuf = Buffer.from(JSON.stringify({ title: '测试标题', description: '测试简介', platforms: ['toutiao'] }));
  const up2 = await api('/api/video/upload?name=' + encodeURIComponent('头条-测试视频.json'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: metaBuf,
  });
  t('上传同名元数据成功', up2.ok === true, up2);
  const bad = await api('/api/video/upload?name=' + encodeURIComponent('bad.exe'), {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from('x'),
  });
  t('拒绝非法格式', bad.error && bad.error.includes('不支持'), bad);

  console.log('== 2. 识别与预览 ==');
  const st = await api('/api/status');
  t('status 含视频列表', Array.isArray(st.videoFiles) && st.videoFiles.length === 1, st.videoFiles);
  t('自动识别平台=头条', st.videoFiles[0].detection.platforms.includes('toutiao'), st.videoFiles[0].detection);
  t('元数据标题带入', st.videoFiles[0].meta.title === '测试标题', st.videoFiles[0].meta);
  const pv = await post('/api/video/preview', { file: '头条-测试视频.mp4' });
  t('预览返回标题/简介', pv.ok && pv.title === '测试标题' && pv.description === '测试简介', pv);

  console.log('== 3. 元数据编辑 ==');
  const sm = await post('/api/video/file', {
    action: 'save-meta', dir: 'pending', file: '头条-测试视频.mp4',
    meta: { title: '改后标题', description: '改后简介', platforms: ['toutiao'] },
  });
  t('保存元数据成功', sm.ok === true, sm);
  const pv2 = await post('/api/video/preview', { file: '头条-测试视频.mp4' });
  t('改后标题生效', pv2.title === '改后标题', pv2);

  console.log('== 4. 平台分发（验证 platform 透传）==');
  async function waitTask(id) {
    for (let i = 0; i < 50; i++) {
      const j = await api('/api/task?id=' + encodeURIComponent(id));
      if (j && j.done) return j;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }
  // 先存一份空配置，让 upload-task 的配置检查通过（不触发真实发布）
  await post('/api/config', { accounts: {}, options: {} });
  const t1 = await post('/api/video/upload-task', {
    plan: [{ file: '头条-测试视频.mp4', platform: 'baijiahao' }], autoPublish: false, moveAfter: false,
  });
  const j1 = await waitTask(t1.taskId);
  t('任务返回 taskId', !!t1.taskId, t1);
  t('platform=baijiahao 走未接入分支', !!(j1 && j1.results[0] && j1.results[0].platform === 'baijiahao' && j1.results[0].error.includes('尚未接入')), j1 && j1.results);
  t('日志标注目标平台', !!(j1 && j1.logs.some((x) => x.includes('百家号'))), j1 && j1.logs);
  const t2 = await post('/api/video/upload-task', {
    plan: [{ file: '头条-测试视频.mp4', platform: 'toutiao' }], autoPublish: false, moveAfter: false,
  });
  const j2 = await waitTask(t2.taskId);
  t('platform=toutiao 走头条登录检查', !!(j2 && j2.results[0] && j2.results[0].platform === 'toutiao' && j2.results[0].error.includes('未配置登录')), j2 && j2.results);

  console.log('== 5. 删除 ==');
  const del = await post('/api/video/file', { action: 'delete', dir: 'pending', file: '头条-测试视频.mp4' });
  t('删除成功', del.ok === true, del);
  const st2 = await api('/api/status');
  t('列表已清空', st2.videoFiles.length === 0, st2.videoFiles);

  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
