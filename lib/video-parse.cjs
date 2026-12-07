'use strict';
/**
 * 视频作品解析器
 * 视频文件本身不含文字，平台识别与元信息全部来自「同名元数据文件」：
 *   video.mp4  +  video.json  /  video.md  /  video.txt
 * 元数据里用 platforms/平台 标注目标平台（复用 platform-detect.cjs 的识别规则）；
 * 没有元数据时退回视频文件名前缀兜底（如「头条-xxx.mp4」）。
 * 统一输出：{ videoPath, fileName, title, description, cover, platforms, detection, metaPath, size }
 */
const fs = require('fs');
const path = require('path');
const { detectPlatforms, detectFromFileName, platformName } = require('./platform-detect.cjs');

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.flv', '.m4v']);
const META_EXTS = ['.json', '.md', '.markdown', '.txt'];

function isVideoFile(file) {
  return VIDEO_EXTS.has(path.extname(String(file || '')).toLowerCase());
}

/** 找同名元数据文件：优先 .json，其次 .md/.markdown/.txt */
function findMetaFile(videoPath) {
  const stem = videoPath.slice(0, -path.extname(videoPath).length);
  for (const ext of META_EXTS) {
    const p = stem + ext;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return '';
}

/** 去掉文件名里的平台前缀，作为默认标题 */
function stripPlatformPrefix(fileName) {
  const base = String(fileName || '');
  const stem = base.slice(0, base.length - path.extname(base).length);
  const fn = detectFromFileName(base);
  if (fn && fn.raw) {
    const idx = stem.indexOf(fn.raw);
    if (idx >= 0) {
      const rest = stem.slice(idx + fn.raw.length).replace(/^[\s\-—–_－:：|｜\[\]【】（）()]+/, '').trim();
      if (rest) return rest;
    }
  }
  return stem.trim();
}

/** 解析封面：元数据声明 > 同名图片文件 */
function resolveCover(videoPath, declared) {
  const dir = path.dirname(videoPath);
  const stem = path.basename(videoPath, path.extname(videoPath));
  if (declared) {
    const p = path.isAbsolute(declared) ? declared : path.resolve(dir, declared);
    if (fs.existsSync(p)) return p;
  }
  for (const suffix of ['.cover.jpg', '.cover.png', '-封面.jpg', '_封面.jpg', '.jpg', '.png']) {
    const p = path.join(dir, stem + suffix);
    if (fs.existsSync(p)) return p;
  }
  return declared || '';
}

/**
 * 解析视频作品
 * @param {string} videoPath 视频文件绝对路径
 * @returns {{videoPath,fileName,title,description,cover,platforms,detection,metaPath,metaType,size}}
 */
function parseVideoWork(videoPath) {
  const abs = path.resolve(String(videoPath || ''));
  if (!fs.existsSync(abs)) throw new Error(`视频文件不存在: ${abs}`);
  if (!isVideoFile(abs)) throw new Error(`不支持的视频格式: ${path.extname(abs)}（支持 ${[...VIDEO_EXTS].join('/')}）`);

  const fileName = path.basename(abs);
  const metaPath = findMetaFile(abs);
  let title = '';
  let description = '';
  let cover = '';
  let detection;

  if (metaPath) {
    const ext = path.extname(metaPath).toLowerCase();
    const rawText = fs.readFileSync(metaPath, 'utf8');
    // 关键：把视频文件名一起传给识别器，元数据没标注时可用文件名前缀兜底
    detection = detectPlatforms(rawText, ext, fileName);
    if (ext === '.json') {
      try {
        const obj = JSON.parse(rawText);
        title = String(obj.title || obj['标题'] || '').trim();
        description = String(obj.description || obj.desc || obj['简介'] || obj.content || '').trim();
        cover = String(obj.cover || obj.coverImage || obj.coverImageUrl || obj['封面'] || '').trim();
      } catch (e) {
        throw new Error(`元数据 JSON 解析失败: ${e.message}`);
      }
    } else {
      // md/txt：frontmatter 里的 title/cover + 正文作简介（detection.cleaned 已剔除平台标注）
      const fm = rawText.match(/^\uFEFF?\s*---\s*\r?\n([\s\S]*?)\r?\n---/);
      if (fm) {
        const tm = fm[1].match(/^\s*(?:title|标题)\s*[:：]\s*(.+)$/im);
        if (tm) title = tm[1].trim().replace(/^["']|["']$/g, '');
        const cm = fm[1].match(/^\s*(?:cover|封面)\s*[:：]\s*(.+)$/im);
        if (cm) cover = cm[1].trim().replace(/^["']|["']$/g, '');
      }
      description = String(detection.cleaned || '').trim();
    }
  } else {
    // 完全没有元数据 → 只用文件名前缀识别
    detection = detectPlatforms('', '', fileName);
  }

  if (!title) title = stripPlatformPrefix(fileName) || path.basename(abs, path.extname(abs));

  return {
    videoPath: abs,
    fileName,
    title,
    description,
    cover: resolveCover(abs, cover),
    platforms: detection.platforms,
    detection: {
      status: detection.status,
      platforms: detection.platforms,
      names: detection.platforms.map(platformName),
      unknown: detection.unknown,
      markers: detection.markers,
      message: detection.message,
    },
    metaPath,
    metaType: metaPath ? path.extname(metaPath).slice(1) : '',
    size: fs.statSync(abs).size,
  };
}

module.exports = { parseVideoWork, findMetaFile, resolveCover, stripPlatformPrefix, isVideoFile, VIDEO_EXTS };
