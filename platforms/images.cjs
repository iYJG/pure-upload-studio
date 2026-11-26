'use strict';
// stub: 独立运行环境无 Electron 图片存储，提供最小接口满足可选依赖
async function readImageBuffer() { throw new Error('本地图片存储不可用，请使用 data: 或 http(s): 图片'); }
module.exports = { readImageBuffer, SCHEME: 'wgh-image' };
