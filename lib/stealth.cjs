'use strict';
/**
 * 浏览器反自动化检测（无命令行警告版）
 *
 * 背景：Chrome 会把 --disable-blink-features=AutomationControlled 等参数
 * 标记为「不受支持的命令行标记」并在页面顶部显示警告条。
 * 该参数的核心作用只是隐藏 navigator.webdriver，用 addInitScript 注入即可等效实现，
 * 且完全不触发警告。
 *
 * 用法：context 创建后、打开页面前调用 await applyStealth(context)
 */
async function applyStealth(context) {
  if (!context || typeof context.addInitScript !== 'function') return false;
  try {
    await context.addInitScript(() => {
      // 隐藏最经典的自动化特征
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined, configurable: true });
      // 部分站点会看 window.chrome 是否存在（无头环境可能缺失）
      if (!window.chrome) {
        try { window.chrome = { runtime: {} }; } catch (_) {}
      }
    });
    return true;
  } catch (_) {
    // 注入失败不影响主流程（登录/发布仍可用，只是可能被识别为自动化）
    return false;
  }
}

module.exports = { applyStealth };
