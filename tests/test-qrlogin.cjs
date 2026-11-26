'use strict';
/**
 * 扫码登录纯逻辑单测（不需要真机扫码）
 * 覆盖：成功判定（URL/Cookie 双路径）、token 提取、domain 过滤、四平台配置完整性
 * 运行：node test-qrlogin.cjs
 */
const assert = require('assert');
const {
  SITES, assessLogin, extractToken, filterCookies, buildCookie, cookieInDomain, VERIFY,
} = require('../lib/qrlogin.cjs');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓ ' + name); pass++; }
  catch (e) { console.error('  ✗ ' + name + '  → ' + e.message); fail++; }
}

console.log('== 1. 四平台配置完整性 ==');
t('四个平台都有扫码配置', () => {
  assert.deepStrictEqual(Object.keys(SITES).sort(), ['baijiahao', 'toutiao', 'wechat', 'xhs']);
});
t('每个平台都有 url / successRe / authKeys / domains', () => {
  for (const [id, s] of Object.entries(SITES)) {
    assert.ok(s.url && s.label, id + ' 缺 url/label');
    assert.ok(s.successRe instanceof RegExp, id + ' 缺 successRe');
    assert.ok(Array.isArray(s.authKeys) && s.authKeys.length, id + ' 缺 authKeys');
    assert.ok(Array.isArray(s.domains) && s.domains.length, id + ' 缺 domains');
  }
});
t('公众号标记为需要 token', () => assert.strictEqual(SITES.wechat.tokenNeeded, true));

console.log('== 2. 成功判定：URL 路径 ==');
t('百家号新版后台 URL 命中', () => {
  const r = assessLogin('https://baijiahao.baidu.com/builder/rc/index', [], SITES.baijiahao);
  assert.strictEqual(r.ok, true); assert.strictEqual(r.byUrl, true);
});
t('百家号 builder/cms 命中', () => {
  assert.strictEqual(assessLogin('https://baijiahao.baidu.com/builder/cms/go/main', [], SITES.baijiahao).ok, true);
});
t('头条 creator URL 命中', () => {
  assert.strictEqual(assessLogin('https://mp.toutiao.com/creator/home', [], SITES.toutiao).ok, true);
});
t('小红书 new/home 命中', () => {
  assert.strictEqual(assessLogin('https://creator.xiaohongshu.com/new/home', [], SITES.xhs).ok, true);
});
t('公众号 home?token URL 命中', () => {
  assert.strictEqual(assessLogin('https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=1234567890', [], SITES.wechat).ok, true);
});
t('未登录 URL 不命中', () => {
  const r = assessLogin('https://baijiahao.baidu.com/builder/theme/bjh/login', [], SITES.baijiahao);
  assert.strictEqual(r.ok, false);
});

console.log('== 3. 成功判定：Cookie 路径（扫码后 URL 未变也能识别）==');
t('百家号 BDUSS 命中', () => {
  const r = assessLogin('https://baijiahao.baidu.com/builder/theme/bjh/login', [{ name: 'BDUSS', value: 'x' }], SITES.baijiahao);
  assert.strictEqual(r.ok, true); assert.strictEqual(r.byCookie, true); assert.strictEqual(r.matchedKey, 'BDUSS');
});
t('百家号新键 BDUSS_BFESS 命中', () => {
  assert.strictEqual(assessLogin('', [{ name: 'BDUSS_BFESS', value: 'x' }], SITES.baijiahao).ok, true);
});
t('头条 sessionid 命中', () => {
  assert.strictEqual(assessLogin('', [{ name: 'sessionid', value: 'x' }], SITES.toutiao).ok, true);
});
t('小红书 web_session 命中', () => {
  assert.strictEqual(assessLogin('', [{ name: 'web_session', value: 'x' }], SITES.xhs).ok, true);
});
t('公众号 slave_sid 命中', () => {
  assert.strictEqual(assessLogin('', [{ name: 'slave_sid', value: 'x' }], SITES.wechat).ok, true);
});
t('无关 Cookie 不误判', () => {
  assert.strictEqual(assessLogin('https://example.com/', [{ name: 'PHPSESSID', value: 'x' }], SITES.baijiahao).ok, false);
});

console.log('== 3b. 回归：匿名设备 Cookie 不得判为已登录 ==');
t('头条 ttwid / s_v_web_id / csrf 不算登录凭证', () => {
  const anonymous = [
    { name: 's_v_web_id', value: 'verify_xxx' },
    { name: 'ttwid', value: '1%7Canonymous' },
    { name: 'passport_csrf_token', value: 'abc' },
    { name: 'passport_csrf_token_default', value: 'abc' },
  ];
  const r = assessLogin('https://mp.toutiao.com/auth/page/login', anonymous, SITES.toutiao);
  assert.strictEqual(r.ok, false, '未扫码就判成功，实际 cookie 里只有匿名标识');
});
t('头条真实登录 Cookie 仍可识别', () => {
  assert.strictEqual(assessLogin('', [{ name: 'sessionid', value: 'x' }], SITES.toutiao).ok, true);
  assert.strictEqual(assessLogin('', [{ name: 'sid_tt', value: 'x' }], SITES.toutiao).ok, true);
  assert.strictEqual(assessLogin('', [{ name: 'uid_tt', value: 'x' }], SITES.toutiao).ok, true);
});
t('头条配置了真实登录态校验接口', () => {
  assert.ok(VERIFY.toutiao && VERIFY.toutiao.url.includes('mp.toutiao.com'));
  assert.strictEqual(VERIFY.toutiao.ok({ code: 0 }), true);
  assert.strictEqual(VERIFY.toutiao.ok({ code: 100004, message: 'user not login' }), false);
});

console.log('== 4. token 提取 ==');
t('从公众号 URL 提取 10 位 token', () => {
  assert.strictEqual(extractToken('https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=1234567890&lang=zh_CN', []), '1234567890');
});
t('token 在首位也能提取', () => {
  assert.strictEqual(extractToken('https://mp.weixin.qq.com/cgi-bin/home?token=9876543210', []), '9876543210');
});
t('短 token 不被误提（微信临时 token）', () => {
  assert.strictEqual(extractToken('https://x.com/?token=abc', []), '');
});
t('URL 无 token 时从 Cookie 提取', () => {
  assert.strictEqual(extractToken('https://mp.weixin.qq.com/', [{ name: 'token', value: '1357924680' }]), '1357924680');
});
t('无 token 返回空串', () => {
  assert.strictEqual(extractToken('https://mp.weixin.qq.com/', []), '');
});

console.log('== 5. Cookie 域名过滤与拼接 ==');
t('百度的 .baidu.com Cookie 被保留', () => {
  const all = [
    { name: 'BDUSS', value: 'v', domain: '.baidu.com' },
    { name: 'other', value: 'v', domain: '.google.com' },
  ];
  const kept = filterCookies(all, SITES.baijiahao);
  assert.strictEqual(kept.length, 1); assert.strictEqual(kept[0].name, 'BDUSS');
});
t('拼接成标准 Cookie 头', () => {
  const s = buildCookie([{ name: 'a', value: '1' }, { name: 'b', value: '2' }]);
  assert.strictEqual(s, 'a=1; b=2');
});
t('公众号 mp.weixin.qq.com 域名命中', () => {
  assert.strictEqual(cookieInDomain({ domain: 'mp.weixin.qq.com' }, SITES.wechat.domains), true);
  assert.strictEqual(cookieInDomain({ domain: '.qq.com' }, SITES.wechat.domains), true);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
