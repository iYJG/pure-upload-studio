'use strict';
/**
 * 端到端 mock 测试：本地假服务器模拟百家号四个接口，验证发布流程逻辑。
 * 不访问真实百度接口，不需要有效 cookie。
 */
const http = require('http');
const bjh = require('../lib/bjh.cjs');

const seen = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://localhost');
    seen.push({ path: url.pathname, headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/pcui/home/dealtoken') {
      res.setHeader('token', 'MOCK_TOKEN_123');
      res.end(JSON.stringify({ errno: 0, data: { token: 'MOCK_TOKEN_123' } }));
    } else if (url.pathname === '/materialui/picture/uploadProxy') {
      res.end(JSON.stringify({ errno: 0, ret: { bos_url: 'https://mock-cdn.example.com/img1.jpg' } }));
    } else if (url.pathname === '/pcui/article/save') {
      res.end('bjhdraft(' + JSON.stringify({ errno: 0, ret: { article_id: 'MOCK_ARTICLE_999' } }) + ')');
    } else if (url.pathname === '/pcui/article/publish') {
      res.end('bjhpublish(' + JSON.stringify({ errno: 0, ret: { id: 'MOCK_ARTICLE_999' } }) + ')');
    } else {
      res.end(JSON.stringify({ errno: 1, errmsg: 'unknown path' }));
    }
  });
});

// 临时把 bjh.cjs 里的百度域名替换为本地（通过 monkey patch fetch）
const originalFetch = global.fetch;
global.fetch = async (url, opts) => {
  const u = String(url).replace('https://baijiahao.baidu.com', 'http://127.0.0.1:18765');
  return originalFetch(u, opts);
};

const fs = require('fs');
const os = require('os');
const path = require('path');
const tmpImg = path.join(os.tmpdir(), 'bjh-mock-test.jpg');
fs.writeFileSync(tmpImg, Buffer.from('ffd8ffe000104a46494600', 'hex'));

server.listen(18765, '127.0.0.1', async () => {
  try {
    const result = await bjh.publishArticle(
      'BDUSS=mock; bjhStoken=stk123',
      {
        title: '测试标题',
        content: `<p>正文<img src="${tmpImg}" /></p>`,
        coverImageUrl: '',
        bjhTtv: true, bjhAiTts: false, bjhAigc: false, saveDraftOnly: false,
      },
      (m) => console.log('LOG:', m),
      '',
    );
    console.log('RESULT:', JSON.stringify(result));
    console.log('=== 请求序列 ===');
    for (const s of seen) {
      console.log(s.path, '| token头:', s.headers.token || '(无)', '| Acs-Token:', s.headers['acs-token'] || '(无)');
      if (s.path.includes('/save') || s.path.includes('/publish')) {
        const params = new URLSearchParams(s.body);
        console.log('   title:', params.get('title'), '| article_id:', params.get('article_id') || '(无)');
        console.log('   content含替换URL:', (params.get('content') || '').includes('mock-cdn.example.com'));
        console.log('   BJH_FE_NOUNCE:', params.get('BJH_FE_NOUNCE') ? '已生成' : '(无)');
      }
    }
    const ok = result.success && seen.length === 4 &&
      seen.map((s) => s.path).join(',') === '/pcui/home/dealtoken,/materialui/picture/uploadProxy,/pcui/article/save,/pcui/article/publish';
    console.log(ok ? '✅ MOCK 端到端测试通过' : '❌ MOCK 测试失败');
    process.exitCode = ok ? 0 : 1;
  } catch (e) {
    console.error('测试异常:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    global.fetch = originalFetch;
    try { fs.unlinkSync(tmpImg); } catch { /* ignore */ }
  }
});
