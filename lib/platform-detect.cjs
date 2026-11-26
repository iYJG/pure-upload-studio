'use strict';
/**
 * 作品目标平台自动识别
 * 只认「显式标注」，绝不从正文词汇猜测（正文里"全平台售罄"不算标注）。
 * 支持的标注写法：
 *   1) YAML 前置块（md 顶部）：
 *      ---
 *      平台: 百家号, 今日头条
 *      ---
 *   2) HTML 注释（html/md 均可）：
 *      <!-- 发布平台：百家号、小红书 -->
 *      <!-- platforms: baijiahao,toutiao -->
 *   3) 独立一行：
 *      发布平台：百家号 / 头条
 *      目标平台: 微信公众号
 *      platforms: xhs
 *   4) HTML 元素内的标注（从 <p>/<div>/<span> 等标签里识别并整块剔除）：
 *      <p class="meta">发布平台：百家号</p>
 *   5) JSON 作品根字段： "platforms": ["baijiahao","toutiao"]
 *   6) 文件名前缀兜底（仅当内容里没有任何显式标注时）：
 *      百家号-标题.html / 今日头条_标题.md / 公众号〔标题〕.html
 *
 * 优先级：内容里的显式标注 > 文件名前缀。文件名识别是兜底，不会覆盖正文标注。
 * 返回 { platforms:[id], status:'ok'|'none'|'ambiguous', markers:[...], unknown:[...], message, cleaned }
 *   ok        识别到至少一个合法平台
 *   none      完全没有标注
 *   ambiguous 有标注但解析不出合法平台（或含无法识别的 token）
 */

const PLATFORMS = {
  baijiahao: { name: '百家号', aliases: ['百家号', '百家', '百度百家', 'baijiahao', 'bjh', 'baidu'] },
  toutiao: { name: '今日头条', aliases: ['今日头条', '头条', '头条号', 'toutiao', 'tt'] },
  xhs: { name: '小红书', aliases: ['小红书', '红书', 'xiaohongshu', 'xhs'] },
  wechat: { name: '微信公众号', aliases: ['微信公众号', '公众号', '微信', 'wechat', 'weixin', 'wx'] },
};

// 标注键名（大小写不敏感）
const KEY_RE = '(?:发布平台|目标平台|发布至|投放平台|platforms?|平台)';

/** 把单个 token 归一到平台 id，识别不出返回 null */
function tokenToPlatform(token) {
  const t = String(token).trim().toLowerCase().replace(/^[@#\s]+|[@#\s]+$/g, '');
  if (!t) return null;
  for (const [id, meta] of Object.entries(PLATFORMS)) {
    for (const a of meta.aliases) {
      const la = a.toLowerCase();
      if (t === la) return id;
    }
  }
  // 允许包含匹配：如 "百家号官方" 命中 百家号（仅对较长的中文别名）
  for (const [id, meta] of Object.entries(PLATFORMS)) {
    for (const a of meta.aliases) {
      const la = a.toLowerCase();
      if (la.length >= 2 && t.includes(la)) return id;
    }
  }
  return null;
}

/** 拆分标注值 → { ids, unknown } */
function parseValue(value) {
  const ids = [];
  const unknown = [];
  const tokens = String(value || '')
    .split(/[,，、;；/|｜\s]+/)
    .map((x) => x.replace(/^\[|\]$|"|'/g, '').trim())
    .filter(Boolean);
  for (const tk of tokens) {
    const id = tokenToPlatform(tk);
    if (id) { if (!ids.includes(id)) ids.push(id); }
    else if (!/^(和|与|及|等|or|and)$/i.test(tk)) unknown.push(tk);
  }
  return { ids, unknown };
}

/**
 * 文件名前缀兜底识别：只认开头是平台名的写法，避免把正文式标题误判成标注。
 * 例：百家号-标题.html / 今日头条_标题.md / 公众号（标题）.html / 百家号+小红书-标题.md
 */
function detectFromFileName(fileName) {
  const base = String(fileName == null ? '' : fileName).replace(/^.*[\\/]/, '').trim();
  if (!base) return null;
  const stem = base.replace(/\.[a-z0-9]+$/i, '').trim();
  const m = stem.match(/^[\[\]【】（(]?\s*([^\-—–_－:：|｜\[\]【】（）()]{1,32})/);
  let prefix = (m ? m[1] : stem).trim();
  // 第一段整体不是平台别名时，退一步只看最前面的短 token（如「百家号 标题」）
  if (!tokenToPlatform(prefix)) {
    const first = prefix.split(/\s+/)[0];
    if (!tokenToPlatform(first)) return null;
    prefix = first;
  }
  const r = parseValue(prefix);
  if (!r.ids.length) return null;
  return { ids: r.ids, unknown: r.unknown, raw: prefix };
}

/** 从原始文本里抽取所有标注，并生成剔除标注后的正文 */
function detectPlatforms(raw, ext = '', fileName = '') {
  const text = String(raw == null ? '' : raw);
  const markers = [];
  const ids = [];
  const unknown = [];
  let cleaned = text;

  // 0) JSON 作品：根字段 platforms / platform / 目标平台
  if (String(ext).toLowerCase() === '.json' || /^\s*\{[\s\S]*"content"\s*:/.test(text)) {
    try {
      const obj = JSON.parse(text);
      const v = obj.platforms ?? obj.platform ?? obj['目标平台'];
      if (v !== undefined) {
        const arr = Array.isArray(v) ? v : [v];
        const r = parseValue(arr.join(','));
        markers.push({ type: 'json', raw: JSON.stringify(v), ids: r.ids, unknown: r.unknown });
        r.ids.forEach((x) => { if (!ids.includes(x)) ids.push(x); });
        r.unknown.forEach((x) => { if (!unknown.includes(x)) unknown.push(x); });
      }
    } catch {}
  }

  // 1) HTML 注释标注：<!-- 发布平台：... -->
  const commentRe = new RegExp('<!--\\s*' + KEY_RE + '\\s*[:：]?\\s*([\\s\\S]*?)\\s*-->', 'gi');
  cleaned = cleaned.replace(commentRe, (m, val) => {
    const r = parseValue(val);
    if (r.ids.length || r.unknown.length) {
      markers.push({ type: 'comment', raw: m, ids: r.ids, unknown: r.unknown });
      r.ids.forEach((x) => { if (!ids.includes(x)) ids.push(x); });
      r.unknown.forEach((x) => { if (!unknown.includes(x)) unknown.push(x); });
      return ''; // 从正文剔除标注
    }
    return m; // 不含合法标注，保留原文
  });

  // 2) YAML 前置块（仅 md/txt，且必须在文件最开头）
  const fmMatch = cleaned.match(/^\uFEFF?\s*---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  if (fmMatch) {
    const lineRe = new RegExp('^\\s*' + KEY_RE + '\\s*[:：]\\s*(.+)$', 'gim');
    let found = false;
    fmMatch[1].replace(lineRe, (m, val) => {
      const r = parseValue(val);
      if (r.ids.length || r.unknown.length) {
        found = true;
        markers.push({ type: 'frontmatter', raw: m, ids: r.ids, unknown: r.unknown });
        r.ids.forEach((x) => { if (!ids.includes(x)) ids.push(x); });
        r.unknown.forEach((x) => { if (!unknown.includes(x)) unknown.push(x); });
      }
      return m;
    });
    if (found) cleaned = cleaned.replace(fmMatch[0], '');
  }

  // 3) 独立一行标注（不能在长段落中间）
  const lineMarkerRe = new RegExp('^[ \\t]*' + KEY_RE + '\\s*[:：]\\s*([^\\r\\n]{1,120})$', 'gim');
  cleaned = cleaned.replace(lineMarkerRe, (m, val) => {
    const r = parseValue(val);
    if (r.ids.length || r.unknown.length) {
      markers.push({ type: 'line', raw: m, ids: r.ids, unknown: r.unknown });
      r.ids.forEach((x) => { if (!ids.includes(x)) ids.push(x); });
      r.unknown.forEach((x) => { if (!unknown.includes(x)) unknown.push(x); });
      return ''; // 剔除
    }
    return m;
  });

  // 4) HTML 元素里的标注：<p class="meta">发布平台：百家号</p>
  const tagMarkerRe = new RegExp('<(p|div|span|li|h[1-6]|strong|b)\\b[^>]*>\\s*' + KEY_RE + '\\s*[:：]\\s*([^<]{1,120}?)\\s*</\\1>', 'gi');
  cleaned = cleaned.replace(tagMarkerRe, (m, tag, val) => {
    const r = parseValue(val);
    if (r.ids.length || r.unknown.length) {
      markers.push({ type: 'tag', raw: m, ids: r.ids, unknown: r.unknown });
      r.ids.forEach((x) => { if (!ids.includes(x)) ids.push(x); });
      r.unknown.forEach((x) => { if (!unknown.includes(x)) unknown.push(x); });
      return ''; // 整块剔除，避免把「发布平台：xxx」发到正文里
    }
    return m;
  });

  // 5) 文件名前缀兜底：仅当正文完全没有标注时才用
  if (!ids.length && !markers.length && fileName) {
    const fn = detectFromFileName(fileName);
    if (fn && fn.ids.length) {
      fn.ids.forEach((x) => { if (!ids.includes(x)) ids.push(x); });
      markers.push({ type: 'filename', raw: fn.raw, ids: fn.ids, unknown: fn.unknown });
    }
  }

  // 状态判定
  let status, message;
  if (ids.length) {
    status = 'ok';
    const names = ids.map((id) => PLATFORMS[id].name).join('、');
    const byFileName = markers.some((m) => m.type === 'filename');
    if (byFileName) {
      message = `已按文件名识别目标平台：${names}（正文没有找到平台标注）`;
    } else if (unknown.length) {
      message = `已标注：${names}；另有无法识别的标注「${unknown.join('、')}」已忽略`;
    } else {
      message = `已识别目标平台：${names}`;
    }
  } else if (markers.length) {
    status = 'ambiguous';
    message = `检测到平台标注，但无法识别平台名（${[...new Set(markers.map((m) => m.raw.trim()))].slice(0, 2).join(' / ')}）。支持：百家号、今日头条、小红书、微信公众号`;
  } else {
    status = 'none';
    message = '作品未标注目标平台，请在发布前手动选择（在作品上点「指定平台」）';
  }

  return {
    platforms: ids,
    status,
    markers,
    unknown,
    message,
    cleaned: cleaned.replace(/^\s*\n/, ''),
  };
}

/** 给展示用的平台名 */
function platformName(id) { return (PLATFORMS[id] || {}).name || id; }

module.exports = {
  detectPlatforms,
  detectFromFileName,
  parseValue,
  tokenToPlatform,
  platformName,
  PLATFORMS,
};
