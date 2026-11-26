'use strict';
const assert = require('assert');
const { detectPlatforms, tokenToPlatform } = require('../lib/platform-detect.cjs');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + e.message); }
}

console.log('== 1. 别名归一 ==');
t('中文别名', () => {
  assert.strictEqual(tokenToPlatform('百家号'), 'baijiahao');
  assert.strictEqual(tokenToPlatform('头条'), 'toutiao');
  assert.strictEqual(tokenToPlatform('小红书'), 'xhs');
  assert.strictEqual(tokenToPlatform('公众号'), 'wechat');
});
t('英文别名与大小写', () => {
  assert.strictEqual(tokenToPlatform('BJH'), 'baijiahao');
  assert.strictEqual(tokenToPlatform('Toutiao'), 'toutiao');
  assert.strictEqual(tokenToPlatform('XHS'), 'xhs');
  assert.strictEqual(tokenToPlatform('wechat'), 'wechat');
});
t('未知 token 返回 null', () => assert.strictEqual(tokenToPlatform('抖音'), null));

console.log('== 2. 四种标注格式 ==');
t('HTML 注释中文', () => {
  const r = detectPlatforms('<!-- 发布平台：百家号、今日头条 -->\n<h1>标题</h1>', '.html');
  assert.deepStrictEqual(r.platforms, ['baijiahao', 'toutiao']);
  assert.strictEqual(r.status, 'ok');
  assert.ok(!r.cleaned.includes('发布平台'), '标注应从正文剔除');
  assert.ok(r.cleaned.includes('标题'));
});
t('HTML 注释英文 platforms:', () => {
  const r = detectPlatforms('<!-- platforms: baijiahao,toutiao -->\n<p>正文</p>', '.html');
  assert.deepStrictEqual(r.platforms, ['baijiahao', 'toutiao']);
});
t('md YAML 前置块', () => {
  const r = detectPlatforms('---\n平台: 小红书, 头条\n---\n# 标题\n正文', '.md');
  assert.deepStrictEqual(r.platforms, ['xhs', 'toutiao']);
  assert.strictEqual(r.status, 'ok');
  assert.ok(!r.cleaned.includes('---'));
});
t('独立一行', () => {
  const r = detectPlatforms('# 标题\n目标平台: 微信公众号\n正文', '.md');
  assert.deepStrictEqual(r.platforms, ['wechat']);
  assert.ok(!r.cleaned.includes('目标平台'));
});
t('JSON 字段', () => {
  const r = detectPlatforms(JSON.stringify({ title: 't', content: '<p>x</p>', platforms: ['baijiahao', 'xhs'] }), '.json');
  assert.deepStrictEqual(r.platforms, ['baijiahao', 'xhs']);
});

console.log('== 3. 三态判定 ==');
t('无标注 → none', () => {
  const r = detectPlatforms('# 标题\n正文平台认的报告，全平台售罄', '.md');
  assert.strictEqual(r.status, 'none');
  assert.deepStrictEqual(r.platforms, []);
});
t('标注不可识别 → ambiguous', () => {
  const r = detectPlatforms('发布平台：抖音', '.md');
  assert.strictEqual(r.status, 'ambiguous');
  assert.ok(r.message.includes('支持'));
});
t('混合合法+未知 → ok 且有 unknown', () => {
  const r = detectPlatforms('发布平台：百家号、抖音', '.md');
  assert.strictEqual(r.status, 'ok');
  assert.deepStrictEqual(r.platforms, ['baijiahao']);
  assert.deepStrictEqual(r.unknown, ['抖音']);
});
t('正文词汇不误判', () => {
  const samples = [
    '交不出一份平台认的报告，洞等于白挖',
    '16GB版本已经在全平台售罄',
    '京东还跟星芒签了战略合作',
    '平台经济监管趋严',
  ];
  for (const s of samples) {
    const r = detectPlatforms('<p>' + s + '</p>', '.html');
    assert.strictEqual(r.status, 'none', '误判：' + s);
  }
});
t('去重与顺序稳定', () => {
  const r = detectPlatforms('发布平台：头条、百家号、头条', '.md');
  assert.deepStrictEqual(r.platforms, ['toutiao', 'baijiahao']);
});

console.log('== 4. 文件名前缀与 HTML 元素标注 ==');
t('文件名前缀：百家号-标题.html', () => {
  const r = detectPlatforms('<h1>标题</h1><p>正文</p>', '.html', '百家号-不会剪视频.html');
  assert.strictEqual(r.status, 'ok');
  assert.deepStrictEqual(r.platforms, ['baijiahao']);
  assert.ok(r.message.includes('按文件名识别'));
  assert.ok(r.cleaned.includes('标题'));
});
t('文件名前缀：今日头条_标题.md / 公众号（标题）.html', () => {
  assert.deepStrictEqual(detectPlatforms('# 标题\n正文', '.md', '今日头条_标题.md').platforms, ['toutiao']);
  assert.deepStrictEqual(detectPlatforms('<h1>标题</h1>', '.html', '公众号（标题）.html').platforms, ['wechat']);
});
t('HTML 元素里的标注整块剔除', () => {
  const r = detectPlatforms('<meta charset="utf-8"><p class="meta">发布平台：百家号</p><h1>标题</h1><p>正文</p>', '.html');
  assert.strictEqual(r.status, 'ok');
  assert.deepStrictEqual(r.platforms, ['baijiahao']);
  assert.ok(!r.cleaned.includes('发布平台'));
  assert.ok(!r.cleaned.includes('<p class="meta">'));
  assert.ok(r.cleaned.includes('标题'));
});
t('正文显式标注优先于文件名前缀', () => {
  const r = detectPlatforms('<!-- 发布平台：小红书 -->\n<h1>标题</h1>', '.html', '百家号-标题.html');
  assert.deepStrictEqual(r.platforms, ['xhs']);
  assert.ok(!r.message.includes('按文件名识别'));
});
t('无平台前缀的文件名不误判', () => {
  const r = detectPlatforms('<p>全平台售罄</p>', '.html', 'preview-visual (14).html');
  assert.strictEqual(r.status, 'none');
  assert.deepStrictEqual(r.platforms, []);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
