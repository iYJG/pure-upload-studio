'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { parseVideoWork, findMetaFile, isVideoFile } = require('../lib/video-parse.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-test-'));
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓ ' + name); pass++; }
  catch (e) { console.log('  ✗ ' + name + ' → ' + e.message); fail++; }
}

console.log('视频作品解析回归测试');
console.log('== 1. 基础 ==');
t('视频格式识别', () => {
  assert.equal(isVideoFile('a.mp4'), true);
  assert.equal(isVideoFile('a.MOV'), true);
  assert.equal(isVideoFile('a.md'), false);
});
t('同名元数据查找顺序 json 优先', () => {
  const d = path.join(tmp, 'p1'); fs.mkdirSync(d, { recursive: true });
  const v = path.join(d, 'x.mp4'); fs.writeFileSync(v, 'x');
  fs.writeFileSync(path.join(d, 'x.md'), 'md');
  fs.writeFileSync(path.join(d, 'x.json'), '{}');
  assert.equal(path.extname(findMetaFile(v)), '.json');
});

console.log('== 2. JSON 元数据 ==');
const d2 = path.join(tmp, 'p2'); fs.mkdirSync(d2, { recursive: true });
const v2 = path.join(d2, '头条-星空.mp4'); fs.writeFileSync(v2, 'fake-video');
fs.writeFileSync(path.join(d2, '头条-星空.json'), JSON.stringify({
  title: '星空标题', description: '简介正文', platforms: ['toutiao'],
}));
const r2 = parseVideoWork(v2);
t('JSON 标题/简介/封面', () => {
  assert.equal(r2.title, '星空标题');
  assert.equal(r2.description, '简介正文');
  assert.equal(r2.metaType, 'json');
});
t('JSON 平台识别', () => {
  assert.deepEqual(r2.platforms, ['toutiao']);
  assert.equal(r2.detection.status, 'ok');
});

console.log('== 3. Markdown 元数据 ==');
const d3 = path.join(tmp, 'p3'); fs.mkdirSync(d3, { recursive: true });
const v3 = path.join(d3, '视频.mp4'); fs.writeFileSync(v3, 'fake-video');
fs.writeFileSync(path.join(d3, '视频.md'),
  '---\ntitle: "MD 标题"\n平台: 今日头条\ncover: cover.jpg\n---\n这是简介第一行\n第二行\n');
const r3 = parseVideoWork(v3);
t('MD frontmatter 标题与简介', () => {
  assert.equal(r3.title, 'MD 标题');
  assert.ok(r3.description.includes('简介第一行'));
  assert.ok(!r3.description.includes('平台')); // 标注被剔除
});
t('MD 平台识别', () => assert.deepEqual(r3.platforms, ['toutiao']));

console.log('== 4. 文件名前缀兜底 ==');
const d4 = path.join(tmp, 'p4'); fs.mkdirSync(d4, { recursive: true });
const v4 = path.join(d4, '百家号-默认标题.mp4'); fs.writeFileSync(v4, 'fake');
const r4 = parseVideoWork(v4);
t('无元数据时按文件名识别平台', () => assert.deepEqual(r4.platforms, ['baijiahao']));
t('标题去掉平台前缀', () => assert.equal(r4.title, '默认标题'));

console.log('== 5. 边界 ==');
t('无标注返回 none', () => {
  const d = path.join(tmp, 'p5'); fs.mkdirSync(d, { recursive: true });
  const v = path.join(d, '普通视频.mp4'); fs.writeFileSync(v, 'fake');
  const r = parseVideoWork(v);
  assert.equal(r.detection.status, 'none');
  assert.equal(r.title, '普通视频');
});
t('JSON 非法时明确报错', () => {
  const d = path.join(tmp, 'p6'); fs.mkdirSync(d, { recursive: true });
  const v = path.join(d, '坏.json.mp4'); fs.writeFileSync(v, 'fake');
  fs.writeFileSync(path.join(d, '坏.json.mp4').replace('.mp4', '.json') || path.join(d, '坏.json'), '{bad json');
  // 同名元数据应为 坏.json.mp4.json —— 上面写法不可靠，直接重建
  const vv = path.join(d, 'bad.mp4'); fs.writeFileSync(vv, 'fake');
  fs.writeFileSync(path.join(d, 'bad.json'), '{bad json');
  assert.throws(() => parseVideoWork(vv), /JSON/);
});
t('视频不存在抛错', () => assert.throws(() => parseVideoWork(path.join(tmp, 'nope.mp4')), /不存在/));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
