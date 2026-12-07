'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const tv = require('../platforms/toutiaoVideo.cjs');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓ ' + name); pass++; }
  catch (e) { console.log('  ✗ ' + name + ' → ' + e.message); fail++; }
}
async function at(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); pass++; }
  catch (e) { console.log('  ✗ ' + name + ' → ' + e.message); fail++; }
}

console.log('头条视频发布回归测试');
console.log('== 1. 纯函数 ==');
t('pickSelector 跳过已用', () => {
  assert.equal(tv.pickSelector(['a', 'b'], ['a']), 'b');
  assert.equal(tv.pickSelector(['a'], ['a']), '');
});
t('selector 候选表齐全', () => {
  ['fileInput', 'title', 'description', 'publishBtn', 'dismissTip'].forEach((k) => {
    assert.ok(tv.SEL[k] && tv.SEL[k].length > 0, k);
  });
  assert.ok(tv.VIDEO_PUBLISH_URL.includes('/xigua/upload-video'), '发布页已迁移到新地址');
});
t('上传超时按文件大小估算', () => {
  assert.ok(tv.uploadTimeoutFor(videoPathForTest()) >= 300000);
});
function videoPathForTest() { return path.join(os.tmpdir(), 'nonexistent-for-timeout.mp4'); }
t('发布成功判定 - URL', () => {
  const j = tv.judgePublish('https://mp.toutiao.com/profile_v4/video/manage', '');
  assert.equal(j.success, true); assert.equal(j.by, 'url');
});
t('发布成功判定 - 文案', () => {
  const j = tv.judgePublish('https://mp.toutiao.com/profile_v4/video/publish', '发布成功');
  assert.equal(j.success, true); assert.equal(j.by, 'toast');
});
t('未确认不误报成功', () => {
  assert.equal(tv.judgePublish('https://mp.toutiao.com/profile_v4/video/publish', '草稿').success, false);
});

console.log('== 2. 浏览器流程（mock） ==');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-test-'));
const video = path.join(tmp, 'a.mp4'); fs.writeFileSync(video, 'fake');
const cover = path.join(tmp, 'c.jpg'); fs.writeFileSync(cover, 'fake');

// 构造一个假 page：所有候选 selector 都可见，点发布后 URL 跳到管理页
function makePage(mode = 'auto') {
  const state = { url: tv.VIDEO_PUBLISH_URL, filled: {}, files: [], clicked: false, closed: false };
  const el = (sel) => {
    const e = {
      first: () => e,
      waitFor: async () => {},
      fill: async (v) => { state.filled[sel] = v; },
      setInputFiles: async (p) => { state.files.push(p); },
      click: async () => { state.clicked = true; if (mode === 'auto') state.url = 'https://mp.toutiao.com/profile_v4/video/manage'; },
    };
    return e;
  };
  const page = {
    setDefaultTimeout: () => {},
    goto: async () => {},
    waitForTimeout: async () => {},
    url: () => state.url,
    locator: (sel) => {
      if (sel === 'body') return { innerText: async () => (mode === 'auto' ? '发布成功' : '编辑中') };
      return el(sel);
    },
    screenshot: async () => {},
    content: async () => '<html>...</html>',
  };
  return { page, state };
}
function makeChromium(page, state) {
  return {
    launchPersistentContext: async () => ({
      pages: () => [page],
      addCookies: async () => {},
      close: async () => { state.closed = true; },
    }),
  };
}

(async () => {
  await at('自动发布成功链路', async () => {
    const { page, state } = makePage('auto');
    const r = await tv.publishVideo({
      videoPath: video, title: '标题', description: '简介', cover,
      dataRoot: tmp, __exe: 'fake.exe', __chromium: makeChromium(page, state),
      autoPublish: true, onLog: () => {},
    });
    assert.equal(r.success, true);
    assert.equal(r.method, 'publish');
    assert.equal(state.clicked, true);
    assert.ok(state.files.length >= 2, '视频+封面都应上传');
    assert.ok(Object.values(state.filled).includes('标题'));
    assert.equal(state.closed, true, '成功后应关闭浏览器');
  });

  await at('辅助模式保持浏览器打开', async () => {
    const { page, state } = makePage('assist');
    const r = await tv.publishVideo({
      videoPath: video, title: '标题', dataRoot: tmp,
      __exe: 'fake.exe', __chromium: makeChromium(page, state),
      autoPublish: false, headless: false, onLog: () => {},
    });
    assert.equal(r.success, true);
    assert.equal(r.method, 'assist');
    assert.equal(state.closed, false, '辅助模式必须保持浏览器打开');
  });

  await at('静默模式拒绝人工辅助', async () => {
    const { page, state } = makePage('assist');
    const r = await tv.publishVideo({
      videoPath: video, title: '标题', dataRoot: tmp,
      __exe: 'fake.exe', __chromium: makeChromium(page, state),
      autoPublish: false, headless: true, onLog: () => {},
    });
    assert.equal(r.success, false);
    assert.ok(/静默模式/.test(r.error));
  });

  await at('未确认时降级辅助且不误报成功', async () => {
    const { page, state } = makePage('assist');
    const r = await tv.publishVideo({
      videoPath: video, title: '标题', dataRoot: tmp,
      __exe: 'fake.exe', __chromium: makeChromium(page, state),
      autoPublish: true, headless: false, onLog: () => {},
    });
    assert.equal(r.success, true);
    assert.equal(r.method, 'assist');
    assert.equal(state.closed, false);
  });

  await at('缺视频/缺标题直接拒绝', async () => {
    const r1 = await tv.publishVideo({ videoPath: '', title: 'x' });
    const r2 = await tv.publishVideo({ videoPath: video, title: '' });
    assert.equal(r1.success, false);
    assert.equal(r2.success, false);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
