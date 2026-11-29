'use strict';
/**
 * 微信公众号发布回归测试（不访问真实平台，用模块注入 mock）：
 *  1. 草稿创建失败时 publish 必须直接返回错误，不得拿 undefined appmsgid 去发布
 *  2. 默认策略：草稿成功即成功（method=draft），不尝试直接发布
 *  3. 显式 wechatPublish 时：草稿成功后尝试发布；发布失败仍说明草稿已存
 *  4. 200003 已加入可读错误字典
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓ ' + name); pass++; }
  catch (e) { console.log('  ✗ ' + name + ' → ' + e.message); fail++; }
}

const WECHAT_PATH = require.resolve('../platforms/wechatMp.cjs');
const UPLOAD_PATH = require.resolve('../upload.js');

function loadUploadWithMock(draftResult, pubResult) {
  const calls = [];
  const wechatMock = {
    DEFAULT_FINGERPRINT: 'F',
    createDraft: async () => { calls.push('createDraft'); return draftResult; },
    publishWithFallback: async (...args) => { calls.push(['publish', args[2]]); return pubResult; },
    verifySession: async () => ({ ok: true, valid: true }),
  };
  const origResolve = Module._resolveFilename;
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === './platforms/wechatMp.cjs' || request === '../platforms/wechatMp.cjs') return wechatMock;
    return origLoad.apply(this, arguments);
  };
  delete require.cache[UPLOAD_PATH];
  const upload = require(UPLOAD_PATH);
  Module._load = origLoad;
  return { upload, calls };
}

const tmp = path.join(os.tmpdir(), 'wechat-draft-test.html');
fs.writeFileSync(tmp, '<html><head><title>微信测试</title></head><body><p>正文</p></body></html>');

(async () => {
  console.log('微信公众号草稿/发布回归测试');
  const work = require('../upload.js').parseWork(tmp);
  const account = { cookie: 'mock=1', token: '1234567890' };
  const logs = [];
  const log = (m) => logs.push(m);

  // 1) 草稿失败（200003）→ 直接返回错误，不调用发布
  {
    const { upload, calls } = loadUploadWithMock(
      { success: false, error: '登录会话已失效（200003 invalid session）', errorCode: 200003 },
      { success: true },
    );
    const r = await upload.publish('wechat', work, account, log);
    t('草稿失败时不拿 undefined 继续发布', () => {
      assert.strictEqual(r.ok, false);
      assert.match(r.error, /200003|会话/);
      assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'publish'), '不应调用发布接口');
    });
  }

  // 2) 默认：草稿成功即成功，不尝试发布
  {
    const { upload, calls } = loadUploadWithMock(
      { success: true, appmsgid: 'A1' }, { success: false, error: 'publish should not be called' },
    );
    const work2 = Object.assign({}, work, { options: Object.assign({}, work.options, { wechatPublish: false }) });
    const r = await upload.publish('wechat', work2, account, log);
    t('默认存草稿即成功且不发布', () => {
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.method, 'draft');
      assert.strictEqual(r.articleId, 'A1');
      assert.ok(r.note && /草稿箱/.test(r.note));
      assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'publish'), '不应调用发布接口');
    });
  }

  // 3) 显式发布：草稿成功后调用发布；失败仍提示草稿已存
  {
    const { upload, calls } = loadUploadWithMock(
      { success: true, appmsgid: 'A2' }, { success: false, error: '发布/群发未通过（720006）' },
    );
    const work3 = Object.assign({}, work, { options: Object.assign({}, work.options, { wechatPublish: true }) });
    const r = await upload.publish('wechat', work3, account, log);
    t('显式发布失败仍提示草稿已存', () => {
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.method, 'publish');
      assert.strictEqual(r.draftSaved, true);
      assert.match(r.error, /草稿/);
      assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'publish' && c[1] === 'A2'), '应以真实 appmsgid 发布');
    });
  }

  // 4) 错误字典
  {
    const src = fs.readFileSync(WECHAT_PATH, 'utf8');
    t('200003 已加入可读错误字典', () => assert.match(src, /200003:\s*'登录会话已失效/));
    t('saveDraft 含 200003 会话重试', () => assert.match(src, /isSessionError && !retried/));
  }

  try { fs.unlinkSync(tmp); } catch {}
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e.stack); process.exitCode = 1; });
