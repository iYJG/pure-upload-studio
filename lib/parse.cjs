'use strict';
/**
 * 作品文件解析器
 * 支持三种格式：.md（按万稿汇 articleBlocks 规则转 HTML）、.html（正文原样）、.json（精确控制）
 * 统一输出：{ title, content, coverImageUrl, options, baseDir }
 */
const fs = require('fs');
const path = require('path');
const { detectPlatforms, PLATFORMS: PLATFORM_META } = require('./platform-detect.cjs');

function escapeHtml(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 行内 Markdown：图片、粗体、链接（图片保留原 src，交由上传模块替换） */
function inline(text = '') {
  let s = escapeHtml(text);
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt, src) => `<img src="${src}" alt="${alt}" />`);
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return s;
}

/**
 * Markdown → blocks（复刻 article-text.cjs:14-70 的 articleBlocks）
 */
function articleBlocks(text) {
  const lines = String(text)
    .trim()
    .replace(/^```(?:markdown|md|text)?\s*\n/i, '')
    .replace(/\n```\s*$/, '')
    .split(/\r?\n/);
  const blocks = [];
  let list = [];
  const flush = () => {
    if (list.length) { blocks.push({ type: 'list', items: list }); list = []; }
  };
  for (const line of lines) {
    const value = line.trim();
    if (!value) { flush(); continue; }
    const bullet = value.match(/^(?:[-*•]|\d+[.)、])\s+(.+)$/);
    if (bullet) { list.push(bullet[1]); continue; }
    flush();
    const heading = value.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      blocks.push({
        type: heading[1].length === 1 && !blocks.some((b) => b.type === 'title') ? 'title' : 'h2',
        text: heading[2],
      });
      continue;
    }
    if (/^[-*_]{3,}$/.test(value)) { blocks.push({ type: 'divider' }); continue; }
    if (/^>\s?/.test(value)) { blocks.push({ type: 'quote', text: value.replace(/^>\s?/, '') }); continue; }
    blocks.push({
      type: blocks.length === 0 && value.length <= 80 && !/[。！？]$/.test(value) ? 'title' : 'p',
      text: value,
    });
  }
  flush();
  return blocks;
}

function blocksToHtml(blocks) {
  const parts = [];
  let title = '';
  for (const b of blocks) {
    switch (b.type) {
      case 'title':
        if (!title) title = b.text;
        break;
      case 'h2': parts.push(`<h2>${inline(b.text)}</h2>`); break;
      case 'list': parts.push(`<ul>${b.items.map((i) => `<li>${inline(i)}</li>`).join('')}</ul>`); break;
      case 'divider': parts.push('<hr/>'); break;
      case 'quote': parts.push(`<blockquote>${inline(b.text)}</blockquote>`); break;
      case 'p':
      default: parts.push(`<p>${inline(b.text)}</p>`); break;
    }
  }
  return { title, content: parts.join('\n') };
}

/** 解析单个作品文件 */
function parseWork(file, defaults = {}) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`文件不存在: ${abs}`);
  const ext = path.extname(abs).toLowerCase();
  const baseDir = path.dirname(abs);
  let result;

  let detection = { platforms: [], status: 'none', message: '', cleaned: '' };

  if (ext === '.json') {
    const rawText = fs.readFileSync(abs, 'utf8');
    detection = detectPlatforms(rawText, ext, path.basename(abs));
    const raw = JSON.parse(rawText);
    if (!raw.title || !raw.content) throw new Error('JSON 必须包含 title 和 content 字段');
    result = {
      title: String(raw.title).trim(),
      content: String(raw.content).trim(),
      coverImageUrl: raw.coverImageUrl || raw.cover || '',
      options: {
        bjhTtv: raw.bjhTtv ?? defaults.bjhTtv,
        bjhAiTts: raw.bjhAiTts ?? defaults.bjhAiTts,
        bjhAigc: raw.bjhAigc ?? defaults.bjhAigc,
        bjhAutoGoods: raw.bjhAutoGoods ?? defaults.bjhAutoGoods,
        saveDraftOnly: raw.saveDraftOnly ?? defaults.saveDraftOnly,
        toutiaoWtt: raw.toutiaoWtt ?? defaults.toutiaoWtt ?? false,
      },
      baseDir: raw.baseDir ? path.resolve(baseDir, raw.baseDir) : baseDir,
      detection,
    };
  } else if (ext === '.html' || ext === '.htm') {
    detection = detectPlatforms(fs.readFileSync(abs, 'utf8'), ext, path.basename(abs));
    const html = detection.cleaned;
    const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i) || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    let title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : '';
    if (!title) title = path.basename(abs, ext);
    let content = html;
    if (/<body[^>]*>/i.test(html)) {
      content = (html.match(/<body[^>]*>([\s\S]*?)<\/body>/i) || [])[1] || html;
    }
    result = { title, content: content.trim(), coverImageUrl: '', options: { ...defaults }, baseDir, detection };
  } else if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
    detection = detectPlatforms(fs.readFileSync(abs, 'utf8'), ext, path.basename(abs));
    const blocks = articleBlocks(detection.cleaned);
    const { title, content } = blocksToHtml(blocks);
    if (!title) throw new Error('Markdown 缺少标题：请用 # 标题 开头，或首行为短标题');
    result = { title, content, coverImageUrl: '', options: { ...defaults }, baseDir, detection };
  } else {
    throw new Error(`不支持的文件格式: ${ext}（支持 .md/.html/.json/.txt）`);
  }

  // 正文首图自动作为封面（与 baijiahao.cjs 行为一致）
  if (!result.coverImageUrl) {
    const m = result.content.match(/<img[^>]+src="([^"]+)"/i);
    if (m) result.coverImageUrl = m[1];
  }
  return result;
}

module.exports = { parseWork, articleBlocks, blocksToHtml, escapeHtml, inline };
