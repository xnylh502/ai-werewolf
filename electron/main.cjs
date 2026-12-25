// Electron 主进程:打开一个独立窗口跑 AI 狼人杀。
// 打包态自动内嵌启动 Express 后端并托管前端静态资源，双击即用。

const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('node:path');

// ============================================================
// GPU / 性能开关
// ============================================================
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('force-gpu-rasterization');
app.commandLine.appendSwitch('enable-oop-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('enable-native-gpu-memory-buffers');
app.commandLine.appendSwitch('enable-features', 'CanvasOopRasterization,AcceleratedVideoDecodeLinuxGL');
app.commandLine.appendSwitch('enable-smooth-scrolling');

const DEV_URL = process.env.ELECTRON_DEV_URL || 'http://localhost:5173';
const isDev = !app.isPackaged;

let mainWindow = null;
let backendHandle = null;
let activeAppUrl = DEV_URL;

async function ensureBackend() {
  if (isDev) {
    activeAppUrl = DEV_URL;
    return;
  }
  const { startServer } = require(path.join(__dirname, '..', 'backend', 'dist', 'server.cjs'));
  const staticDir = path.join(process.resourcesPath, 'frontend-dist');
  const dataDir = path.join(app.getPath('userData'), 'data');
  backendHandle = await startServer({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    staticDir,
  });
  activeAppUrl = `http://127.0.0.1:${backendHandle.port}/`;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    title: '圆桌 · AI 狼人杀',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    backgroundColor: '#15151c',
    autoHideMenuBar: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadURL(activeAppUrl).catch((err) => {
    console.error('[electron] 加载页面失败:', err);
    dialog.showErrorBox(
      isDev ? '前端没启动' : '启动失败',
      isDev
        ? `无法连接 ${activeAppUrl}\n\n请先在另一个终端跑:\n  npm run dev\n\n然后重新打开 Electron。`
        : `无法连接本地服务 ${activeAppUrl}\n\n${err instanceof Error ? err.message : String(err)}`,
    );
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[electron] 渲染进程崩溃:', details.reason);
  });
}

function buildMenu() {
  const template = [
    {
      label: '游戏',
      submenu: [
        {
          label: '重新加载界面',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.reload(),
        },
        {
          label: '强制刷新',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => mainWindow?.webContents.reloadIgnoringCache(),
        },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'togglefullscreen', label: '全屏(F11)' },
        { type: 'separator' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { role: 'resetZoom', label: '重置缩放' },
      ],
    },
    {
      label: '诊断',
      submenu: [
        {
          label: '开发者工具',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => mainWindow?.webContents.toggleDevTools(),
        },
        {
          label: 'GPU 状态(chrome://gpu)',
          click: () => mainWindow?.loadURL('chrome://gpu'),
        },
        {
          label: 'GPU 特性列表',
          click: () => mainWindow?.loadURL('chrome://gpu/'),
        },
        { type: 'separator' },
        {
          label: '回到游戏',
          click: () => mainWindow?.loadURL(activeAppUrl),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  try {
    await ensureBackend();
  } catch (err) {
    dialog.showErrorBox(
      '内置后端启动失败',
      err instanceof Error ? err.stack || err.message : String(err),
    );
    app.quit();
    return;
  }

  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (backendHandle) {
    const h = backendHandle;
    backendHandle = null;
    h.close().catch(() => {});
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
