'use strict';
/**
 * 图片格式兼容层 —— 上传前把平台不接受的图片格式统一转成 jpeg
 * 背景：百家号 uploadProxy 不接受 webp/avif 等，报「暂不支持该媒资类型」。
 * 策略：
 *   - Electron 环境：用内置 Chromium 的 canvas 转（app 自带，用户无需装 Python）
 *   - 纯 Node 环境：回退到系统 Python + Pillow（开发/命令行用）
 *   - jpeg / png 原样返回，不做无谓转换
 */

let sharedWin = null;

function isElectron() {
  try { return !!(process.versions && process.versions.electron); } catch { return false; }
}

function needConvert(contentType) {
  const mime = String(contentType || '').toLowerCase();
  if (!mime.startsWith('image/')) return false;
  // 百家号稳定支持 jpeg / png；其余（webp/avif/gif/bmp...）统一转 jpeg
  return !(mime.includes('jpeg') || mime.includes('jpg') || mime.includes('png'));
}

async function viaCanvas(buf, mime) {
  const { BrowserWindow } = require('electron');
  if (!sharedWin || sharedWin.isDestroyed()) {
    sharedWin = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true },
    });
    await sharedWin.loadURL('data:text/html,<html><body></body></html>');
  }
  const b64 = buf.toString('base64');
  const js = `(async()=>{
    const img = new Image();
    img.src = 'data:${mime};base64,${b64}';
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/jpeg', 0.92).split(',')[1];
  })()`;
  const out = await sharedWin.webContents.executeJavaScript(js);
  return Buffer.from(out, 'base64');
}

function viaPillow(buf, mime) {
  const fs = require('fs');
  const os = require('os');
  const { execFileSync } = require('child_process');
  const tmp = fs.mkdtempSync(require('path').join(os.tmpdir(), 'imgconv-'));
  let ext = (mime.split('/')[1] || 'webp').split(';')[0];
  if (ext === 'jpeg') ext = 'jpg';
  const inFile = require('path').join(tmp, 'in.' + ext);
  const outFile = require('path').join(tmp, 'out.jpg');
  fs.writeFileSync(inFile, buf);
  const code = "from PIL import Image\nimport sys\nim=Image.open(sys.argv[1]).convert('RGB')\nim.save(sys.argv[2],'JPEG',quality=92)";
  let lastErr;
  for (const py of ['python', 'python3']) {
    try {
      execFileSync(py, ['-c', code, inFile, outFile], { stdio: 'pipe', timeout: 60000 });
      const out = fs.readFileSync(outFile);
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
      return out;
    } catch (e) { lastErr = e; }
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  throw lastErr || new Error('Pillow 图片转换失败');
}

/**
 * 归一化图片：需要转换则转 jpeg，否则原样返回
 * @returns {Promise<{buf:Buffer, contentType:string, converted:boolean}>}
 */
async function normalizeImage(buf, contentType) {
  const mime = String(contentType || 'image/jpeg').toLowerCase();
  if (!needConvert(mime)) return { buf, contentType: mime, converted: false };
  if (!buf || !buf.length) throw new Error('图片内容为空，无法转换');

  let out;
  if (isElectron()) {
    try {
      out = await viaCanvas(buf, mime);
    } catch (e) {
      try {
        out = viaPillow(buf, mime);
      } catch (e2) {
        throw new Error(`图片格式转换失败（浏览器: ${e.message}; Pillow: ${e2.message}）`);
      }
    }
  } else {
    out = viaPillow(buf, mime);
  }
  return { buf: out, contentType: 'image/jpeg', converted: true };
}

module.exports = { normalizeImage, needConvert };
