'use strict';
/**
 * 百家号发布核心模块
 * 复刻自万稿汇 app.asar /electron/baijiahao.cjs（学习研究用途）
 * 差异：去掉 Electron/wgh-image:// 依赖，图片支持本地文件路径 / data: / http(s):
 */
const fs = require('fs');
const path = require('path');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function normalizeCookie(raw = '') {
  const text = String(raw || '').trim();
  if (!text) return '';
  const cleaned = text
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/[\r\n\t]+/g, '; ')
    .replace(/;\s*;+/g, ';')
    .trim();
  if (cleaned.includes(';')) return cleaned;
  if (cleaned.includes(',')) {
    return cleaned.split(',').map((s) => s.trim()).filter(Boolean).join('; ');
  }
  return cleaned;
}

function toForm(data = {}) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(data)) {
    params.set(k, v === undefined || v === null ? '' : String(v));
  }
  return params.toString();
}

function parseJsonp(text) {
  if (!text) return null;
  const trimmed = String(text).trim();
  try { return JSON.parse(trimmed); } catch { /* fallthrough */ }
  const m = trimmed.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { return null; } }
  return null;
}

function contentTypeFromExt(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  return 'image/jpeg';
}

/** 解析图片来源：本地路径 / data: / http(s): → {buf, contentType} */
async function resolveImage(src, baseDir = '') {
  const s = String(src || '').trim();
  let buf, contentType;
  if (/^data:/i.test(s)) {
    const m = s.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
    if (!m) throw new Error('非法 data URL');
    buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
    contentType = m[1] || 'image/jpeg';
  } else if (/^https?:\/\//i.test(s)) {
    const resp = await fetch(s, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
    if (!resp.ok) throw new Error(`下载图片失败 HTTP ${resp.status}`);
    buf = Buffer.from(await resp.arrayBuffer());
    contentType = resp.headers.get('content-type') || 'image/jpeg';
  } else {
    // 本地文件：相对 baseDir 解析
    const abs = path.isAbsolute(s) ? s : path.resolve(baseDir, s);
    if (!fs.existsSync(abs)) throw new Error(`本地图片不存在: ${abs}`);
    buf = fs.readFileSync(abs);
    contentType = contentTypeFromExt(abs);
  }
  if (!buf || !buf.length) throw new Error('图片内容为空');
  return { buf, contentType };
}

async function getToken(cookie) {
  const cookieStr = normalizeCookie(cookie);
  if (!cookieStr) throw new Error('缺少百家号 cookie');
  const headers = {
    Cookie: cookieStr,
    Referer: 'https://baijiahao.baidu.com/builder/rc/author',
    'User-Agent': UA,
    Accept: 'application/json, text/plain, */*',
    Origin: 'https://baijiahao.baidu.com',
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  const bjhStoken = (cookieStr.match(/bjhStoken=([^;]+)/) || [])[1] || '';
  const devStoken = (cookieStr.match(/devStoken=([^;]+)/) || [])[1] || '';
  if (bjhStoken) headers.bjh = bjhStoken;
  if (devStoken) headers.dev = devStoken;
  const resp = await fetch('https://baijiahao.baidu.com/pcui/home/dealtoken', {
    method: 'POST', headers, body: '', signal: AbortSignal.timeout(20000),
  });
  const headerToken = String(resp.headers.get('token') || resp.headers.get('Token') || resp.headers.get('TOKEN') || '').trim();
  const data = await resp.json().catch(() => null);
  const token = headerToken || data?.data?.token || data?.token || '';
  if (!token) throw new Error('获取百家号 token 失败（cookie 可能已失效）');
  return token;
}

async function uploadImage(cookie, token, src, baseDir = '') {
  const cookieStr = normalizeCookie(cookie);
  const { buf, contentType } = await resolveImage(src, baseDir);
  const ext = (contentType.split('/')[1] || 'jpg').split(';')[0];
  const form = new FormData();
  form.append('media', new Blob([buf], { type: contentType }), `image.${ext}`);
  const uploadResp = await fetch('https://baijiahao.baidu.com/materialui/picture/uploadProxy', {
    method: 'POST',
    headers: {
      Cookie: cookieStr, token,
      Origin: 'https://baijiahao.baidu.com',
      Referer: 'https://baijiahao.baidu.com/builder/rc/edit?type=news&is_from_cms=1',
      'User-Agent': UA,
      Accept: 'application/json, text/plain, */*',
    },
    body: form,
    signal: AbortSignal.timeout(60000),
  });
  const data = await uploadResp.json().catch(() => null);
  if (Number(data?.errno) !== 0) throw new Error(`图片上传失败: ${data?.errmsg || 'unknown'}`);
  const bosUrl = data?.ret?.bos_url || data?.ret?.url || '';
  if (!bosUrl) throw new Error('图片上传未返回 URL');
  return bosUrl.replace(/^http:\/\//, 'https://');
}

function buildDraftPayload(title, safeContent, opts = {}, coverSrc) {
  const contentLen = safeContent.length;
  const autoMountGoods = opts.bjhAutoGoods ? 1 : 0;
  const coverImageObj = coverSrc
    ? { src: coverSrc, cropData: {}, machine_chooseimg: 0, isLegal: 0, cover_source_tag: 'text' }
    : null;
  const coverImages = coverSrc ? JSON.stringify([coverImageObj]) : '[]';
  const coverImagesMap = coverSrc
    ? JSON.stringify([{ src: coverSrc, origin_src: opts._originalCoverSrc || coverSrc }])
    : '[]';
  return {
    type: 'news', title, content: safeContent,
    'event_spec[pos]': '', 'event_spec[time]': '',
    auto_mount_goods: autoMountGoods, news_mount: '', len: contentLen,
    'activity_list[0][id]': 'ttv',
    'activity_list[0][is_checked]': opts.bjhTtv == null ? 1 : opts.bjhTtv ? 1 : 0,
    'activity_list[1][id]': 'ai_tts',
    'activity_list[1][is_checked]': opts.bjhAiTts == null ? 1 : opts.bjhAiTts ? 1 : 0,
    'activity_list[2][id]': 'telphone', 'activity_list[2][is_checked]': 0,
    'activity_list[3][id]': 'reward', 'activity_list[3][is_checked]': 1,
    'activity_list[4][id]': 'aigc_bjh_status',
    'activity_list[4][is_checked]': opts.bjhAigc == null ? 0 : opts.bjhAigc ? 1 : 0,
    'cover_image_source[wide_cover_image_source]': 'text',
    abstract_from: 1, isBeautify: false, usingImgFilter: false,
    first_exclusive_publish_v2: 3,
    cover_layout: coverSrc ? 'one' : '',
    cover_images: coverSrc ? coverImages : '[]',
    _cover_images_map: coverSrc ? coverImagesMap : '[]',
    source: 'upload', cover_source: coverSrc ? 'upload' : '',
    subtitle: '', bjhtopic_id: '', bjhtopic_info: '',
  };
}

/**
 * 发布文章（两步：先存草稿拿 article_id，再发布）
 * @param {string} cookie 百家号 cookie
 * @param {object} payload {title, content, coverImageUrl, saveDraftOnly, bjhTtv, bjhAiTts, bjhAigc, bjhAutoGoods}
 * @param {function} onLog 日志回调
 * @param {string} baseDir 图片相对路径基准目录
 */
async function publishArticle(cookie, payload = {}, onLog = () => {}, baseDir = '') {
  const log = (m) => { try { onLog(m); } catch { /* ignore */ } };
  const cookieStr = normalizeCookie(cookie);
  if (!cookieStr) return { success: false, error: '缺少百家号 cookie' };
  const title = String(payload.title || '').trim();
  const content = String(payload.content || '').trim();
  if (!title || !content) return { success: false, error: '缺少标题或正文' };

  try {
    log('① 获取 token...');
    let token;
    try { token = await getToken(cookieStr); }
    catch (e) { return { success: false, error: e.message }; }

    log('② 上传正文图片...');
    let safeContent = content;
    const imgTagRegex = /<img[^>]+src="([^"]+)"[^>]*>/gi;
    const imgUrls = [];
    let m;
    while ((m = imgTagRegex.exec(content)) !== null) imgUrls.push(m[1]);
    const imgUrlMap = {};
    for (const imgUrl of imgUrls) {
      try {
        imgUrlMap[imgUrl] = await uploadImage(cookieStr, token, imgUrl, baseDir);
        log(`   已上传: ${imgUrl.slice(0, 60)}`);
      } catch (e) {
        return { success: false, error: `正文图片无法上传: ${imgUrl} — ${e.message}` };
      }
    }
    for (const [orig, proxy] of Object.entries(imgUrlMap)) {
      if (proxy !== orig) safeContent = safeContent.split(orig).join(proxy);
    }

    let coverSrc = '';
    let originalCoverSrc = '';
    if (imgUrls.length > 0) {
      coverSrc = imgUrlMap[imgUrls[0]] || '';
      originalCoverSrc = imgUrls[0];
    }
    if (!coverSrc && String(payload.coverImageUrl || '').trim()) {
      originalCoverSrc = String(payload.coverImageUrl).trim();
      try { coverSrc = await uploadImage(cookieStr, token, originalCoverSrc, baseDir); }
      catch (e) { log(`   封面上传失败: ${e.message}`); }
    }
    if (!originalCoverSrc) originalCoverSrc = coverSrc;

    const opts = { ...payload, _originalCoverSrc: originalCoverSrc };
    const draftPayload = buildDraftPayload(title, safeContent, opts, coverSrc);

    log('③ 保存草稿...');
    const saveResp = await fetch('https://baijiahao.baidu.com/pcui/article/save?callback=bjhdraft', {
      method: 'POST',
      headers: {
        Cookie: cookieStr,
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://baijiahao.baidu.com',
        Referer: 'https://baijiahao.baidu.com/builder/rc/edit?type=news&is_from_cms=1',
        'User-Agent': UA,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        token,
      },
      body: toForm(draftPayload),
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
    });
    const saveToken = String(saveResp.headers.get('token') || saveResp.headers.get('Token') || '').trim();
    if (saveToken) token = saveToken;
    const saveData = parseJsonp(await saveResp.text());
    if (Number(saveData?.errno) !== 0) {
      return { success: false, error: `${saveData?.errmsg || '草稿保存失败'} | errno=${saveData?.errno}` };
    }
    const articleId =
      saveData?.ret?.article_id || saveData?.data?.article_id || saveData?.ret?.id || '';
    log(`   草稿成功 article_id=${articleId}`);
    if (!articleId) {
      const nid = saveData?.ret?.nid || '';
      if (nid) return { success: true, articleId: nid, method: 'draft' };
      return { success: false, error: '未获取到 article_id' };
    }
    if (payload.saveDraftOnly === true) return { success: true, articleId, method: 'draft' };

    log('④ 正式发布...');
    const bjhFeNounce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
    const imageEditPoint = JSON.stringify([
      { img_type: 'cover', img_num: { template: 0, font: 0, filter: 0, paster: 0, cut: 0, any: 0 } },
      { img_type: 'body', img_num: { template: 0, font: 0, filter: 0, paster: 0, cut: 0, any: 0 } },
    ]);
    const publishPayload = {
      ...draftPayload,
      'activity_list[3][id]': 'aigc_bjh_status',
      'activity_list[3][is_checked]': opts.bjhAigc == null ? 0 : opts.bjhAigc ? 1 : 0,
      'activity_list[4][id]': 'reward',
      'activity_list[4][is_checked]': 1,
      clue: '', bjhmt: '', order_id: '',
      BJH_FE_NOUNCE: bjhFeNounce,
      aigc_rebuild: '', image_edit_point: imageEditPoint,
      article_id: articleId, token,
    };
    const ts1 = Date.now();
    const ts2 = ts1 - Math.floor(Math.random() * 1000000);
    const acsToken = `${ts2}_${ts1}_${Buffer.from(String(ts2)).toString('base64').replace(/=/g, '')}`;
    const publishResp = await fetch(
      'https://baijiahao.baidu.com/pcui/article/publish?type=news&callback=bjhpublish',
      {
        method: 'POST',
        headers: {
          Cookie: cookieStr,
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://baijiahao.baidu.com',
          Referer: `https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=${articleId}`,
          'User-Agent': UA,
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          token, 'Acs-Token': acsToken,
        },
        body: toForm(publishPayload),
        signal: AbortSignal.timeout(30000),
      },
    );
    const publishData = parseJsonp(await publishResp.text());
    if (Number(publishData?.errno) !== 0) {
      return { success: false, error: `${publishData?.errmsg || '百家号发布失败'} | errno=${publishData?.errno}` };
    }
    log('   发布成功');
    return { success: true, articleId, method: 'publish' };
  } catch (err) {
    return { success: false, error: err.message || '发布失败' };
  }
}

async function verifyLogin(cookie) {
  try { await getToken(cookie); return { ok: true, valid: true }; }
  catch (err) { return { ok: true, valid: false, error: err.message }; }
}

module.exports = { publishArticle, verifyLogin, getToken, uploadImage, normalizeCookie };
