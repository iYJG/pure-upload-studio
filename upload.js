'use strict';
/**
 * 统一上传调度器（万稿汇"纯上传测试版"）
 * 复用万稿汇原始上传模块，底层发布逻辑不变；只换输入方式（用户提供 HTML/规定格式）。
 * 支持平台：baijiahao / toutiao / xhs / wechat
 */
const fs = require('fs');
const path = require('path');
const bjh = require('./platforms/baijiahao.cjs');
const toutiao = require('./platforms/toutiao.cjs');
const xhs = require('./platforms/xhs.cjs');
const wechat = require('./platforms/wechatMp.cjs');
const { parseWork } = require('./lib/parse.cjs');

const PLATFORMS = ['baijiahao', 'toutiao', 'xhs', 'wechat'];

/**
 * 统一发布入口
 * @param {string} platform 平台标识
 * @param {object} work parseWork() 的输出 {title, content, coverImageUrl, options, baseDir}
 * @param {object} account {cookie, token?, images?, username?}
 * @param {function} onLog 日志回调
 */
async function publish(platform, work, account, onLog = () => {}) {
  const log = (m) => { try { onLog(`[${platform}] ${m}`); } catch {} };
  const cookie = String(account.cookie || '').trim();
  if (!cookie) return { ok: false, error: '缺少该平台 cookie' };

  switch (platform) {
    case 'baijiahao': {
      const r = await bjh.publishArticle(cookie, {
        title: work.title,
        content: work.content,
        coverImageUrl: work.coverImageUrl,
        bjhTtv: work.options.bjhTtv,
        bjhAiTts: work.options.bjhAiTts,
        bjhAigc: work.options.bjhAigc,
        bjhAutoGoods: work.options.bjhAutoGoods,
        saveDraftOnly: work.options.saveDraftOnly,
      }, log);
      return r.success ? { ok: true, articleId: r.articleId, method: r.method } : { ok: false, error: r.error };
    }

    case 'toutiao': {
      const r = await toutiao.publishArticle(cookie, {
        title: work.title,
        content: work.content,
        coverImageUrl: work.coverImageUrl,
        claimExclusive: work.options.claimExclusive,
        contentDeclaration: work.options.contentDeclaration,
        tuwenWttTransfer: work.options.toutiaoWtt !== undefined ? work.options.toutiaoWtt : work.options.tuwenWttTransfer,
        saveDraftOnly: work.options.saveDraftOnly,
      }, log);
      return r.success ? { ok: true, articleId: r.articleId, method: r.method } : { ok: false, error: r.error };
    }

    case 'xhs': {
      // 小红书是图文笔记：需要至少 1 张图片
      const images = Array.isArray(account.images) && account.images.length
        ? account.images
        : extractImages(work);
      if (!images.length) return { ok: false, error: '小红书需要至少 1 张图片（在作品 JSON 的 images 字段或正文 img 标签中提供）' };
      const desc = stripHtml(work.content) + (work.options.xhsTopics || '');
      try {
        const r = await xhs.publishXhsNote({
          cookie,
          title: work.title,
          desc,
          images,
          topics: work.options.xhsTopics ? String(work.options.xhsTopics).split(/[,\s#]+/).filter(Boolean) : [],
          original: work.options.xhsOriginal,
          contentDeclaration: work.options.xhsContentDeclaration,
        });
        return { ok: true, articleId: r.noteId, link: r.shareLink, method: 'publish' };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'wechat': {
      // 微信需要 token（公众号后台 URL 的 token 参数）
      const token = String(account.token || '').trim();
      if (!token) return { ok: false, error: '微信公众号需要 token（后台 URL 中 token= 的值）' };
      try {
        const draft = await wechat.createDraft(token, cookie, wechat.DEFAULT_FINGERPRINT, {
          title: work.title,
          content: work.content,
          cover: work.coverImageUrl || '',
          postType: work.options.postType || 'article',
          images: work.options.images || [],
          digest: work.options.digest || '',
        });
        log(`草稿创建: appmsgid=${draft.appmsgid}`);
        if (work.options.saveDraftOnly) return { ok: true, articleId: draft.appmsgid, method: 'draft' };
        const pub = await wechat.publishWithFallback(token, cookie, draft.appmsgid, wechat.DEFAULT_FINGERPRINT);
        return pub.success
          ? { ok: true, articleId: draft.appmsgid, method: 'publish' }
          : { ok: false, error: pub.error };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    default:
      return { ok: false, error: `不支持的平台: ${platform}（支持 ${PLATFORMS.join('/')}）` };
  }
}

function stripHtml(html = '') {
  return String(html).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
}

function extractImages(work) {
  const out = [];
  const re = /<img[^>]+src="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = re.exec(work.content)) !== null) {
    const src = m[1];
    out.push(path.isAbsolute(src) ? src : path.resolve(work.baseDir, src));
  }
  return out;
}

async function verify(platform, account) {
  const cookie = String(account.cookie || '').trim();
  if (!cookie) return { valid: false, error: '缺少 cookie' };
  switch (platform) {
    case 'baijiahao': return bjh.verifyLogin(cookie);
    case 'toutiao': return toutiao.verifyLogin(cookie);
    case 'xhs': return { valid: true, note: '小红书无独立验证接口，发布时校验' };
    case 'wechat': return wechat.verifySession(account.token, cookie);
    default: return { valid: false, error: '不支持的平台' };
  }
}

module.exports = { publish, verify, PLATFORMS, parseWork, stripHtml, extractImages };
