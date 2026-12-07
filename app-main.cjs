'use strict';
/**
 * 纯上传台 —— Electron 桌面应用主进程
 * 职责：设置可写数据目录 → 内嵌启动现有网页服务 → 打开独立应用窗口 → 托盘/生命周期
 * 底层上传逻辑（upload.js / platforms/*.cjs）完全不改动。
 */
const { app, BrowserWindow, Tray, Menu, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

// 数据目录：放在用户 AppData，与只读的安装目录分离
const DATA_DIR = path.join(app.getPath('userData'), 'data');
const PENDING_DIR = path.join(DATA_DIR, '待发布');
const PORT = 18772; // 与开发时的 18770 区分，避免端口冲突
process.env.BJH_DATA_DIR = DATA_DIR;
process.env.UI_PORT = String(PORT);

let mainWindow = null;
let tray = null;
let serverStarted = false;

function initDataDir() {
  for (const d of [DATA_DIR, PENDING_DIR, path.join(DATA_DIR, '已发布'), path.join(DATA_DIR, '失败'), path.join(DATA_DIR, 'logs'),
    path.join(DATA_DIR, '视频待发布'), path.join(DATA_DIR, '视频已发布'), path.join(DATA_DIR, '视频失败')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  // 首次启动：从安装目录复制示例作品过去，方便用户参考格式
  const exampleSrc = path.join(__dirname, '待发布', '示例作品.md');
  const exampleDst = path.join(PENDING_DIR, '示例作品.md');
  if (fs.existsSync(exampleSrc) && !fs.existsSync(exampleDst)) {
    try { fs.copyFileSync(exampleSrc, exampleDst); } catch {}
  }
}

function startServer() {
  if (serverStarted) return;
  // 内嵌启动网页服务（它会读取 BJH_DATA_DIR / UI_PORT 环境变量）
  require('./ui-server.cjs');
  serverStarted = true;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 940,
    minHeight: 680,
    title: '纯上传台',
    backgroundColor: '#f7f8fa',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  mainWindow.setMenu(null);
  mainWindow.loadURL(`http://127.0.0.1:${PORT}/`);
  // 外部链接用系统浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

function createTray() {
  try {
    const icon = path.join(__dirname, 'assets', 'tray.png');
    if (!fs.existsSync(icon)) return; // 没有图标则跳过托盘，不影响主窗口
    tray = new Tray(icon);
    tray.setToolTip('纯上传台');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开纯上传台', click: () => { if (mainWindow) mainWindow.show(); else createWindow(); } },
      { type: 'separator' },
      { label: '打开数据目录', click: () => shell.openPath(DATA_DIR) },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]));
    tray.on('double-click', () => { if (mainWindow) mainWindow.show(); });
  } catch (e) {
    // 托盘图标缺失不影响主功能
  }
}

// 单实例：重复双击不启动第二个
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // 用户再次双击桌面图标：无论旧实例处于「窗口已关（驻留托盘，mainWindow=null）」
    // 还是「窗口隐藏/最小化」状态，都必须把窗口重新显示出来。
    // 旧实现在 mainWindow=null 时什么都不做，导致新进程被单实例锁挡掉后闪退、
    // 旧进程又没窗口 —— 表现就是「打不开、一直闪退」。
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    initDataDir();
    startServer();
    // 等服务监听起来再加载页面
    await new Promise((r) => setTimeout(r, 600));
    createWindow();
    createTray();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    // 关窗口即退出：避免进程驻留托盘但无窗口，导致再次双击被单实例锁挡掉、
    // 表现为「打不开/闪退」。托盘保留仅用于快速打开数据目录等辅助操作。
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    // 兜底：确保子进程/浏览器句柄释放由各模块自行处理
  });
}
