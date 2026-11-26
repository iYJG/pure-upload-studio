'use strict';
/**
 * 验证"纯上传测试版"的调度器能正确调用万稿汇原始上传模块。
 * 用本地 mock 服务器替换域名，不访问真实平台。
 */
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { publish, parseWork } = require('../upload.js');

const seen = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://localhost');
    seen.push({ path: url.pathname, body });
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/pcui/home/dealtoken') {
      res.setHeader('token', 'T');
      res.end('{"errno":0,"data":{"token":"T"}}');
    } else if (url.pathname.includes('uploadProxy')) {
      res.end('{"errno":0,"ret":{"bos_url":"https://cdn.example/x.jpg"}}');
    } else if (url.pathname.includes('/save')) {
      res.end('bjhdraft({"errno":0,"ret":{"article_id":"A1"}})');
    } else if (url.pathname.includes('/publish')) {
      res.end('bjhpublish({"errno":0})');
    } else {
      res.end('{"errno":0}');
    }
  });
});

const orig = global.fetch;
global.fetch = async (url, opts) => {
  let u = String(url);
  u = u.replace('https://baijiahao.baidu.com', 'http://127.0.0.1:18767');
  u = u.replace('https://mp.toutiao.com', 'http://127.0.0.1:18767');
  return orig(u, opts);
};

// 造一个最小的作品
const tmp = path.join(os.tmpdir(), 'mock-work.html');
fs.writeFileSync(tmp, '<html><head><title>Mock标题</title></head><body><p>正文内容</p></body></html>');

server.listen(18767, '127.0.0.1', async () => {
  try {
    const work = parseWork(tmp);
    const r = await publish('baijiahao', work, { cookie: 'BDUSS=mock; bjhStoken=s' }, (m) => console.log('LOG:', m));
    console.log('RESULT:', JSON.stringify(r));
    console.log('请求序列:', seen.map((s) => s.path).join(' → '));
    const ok = r.ok === true && seen.some((s) => s.path.includes('/save')) && seen.some((s) => s.path.includes('/publish'));
    console.log(ok ? '✅ 调度器→原始模块链路通过' : '❌ 失败');
    process.exitCode = ok ? 0 : 1;
  } catch (e) {
    console.error('异常:', e.stack);
    process.exitCode = 1;
  } finally {
    server.close();
    global.fetch = orig;
    try { fs.unlinkSync(tmp); } catch {}
  }
});
