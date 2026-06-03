// Electron 主进程:打开一个独立窗口跑 AI 狼人杀。
// 跟用户浏览器隔离 —— 自己一套 Chromium、自己一套 GPU 通道,不受浏览器是否开硬件加速影响。

const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('node:path');

// ============================================================
// GPU / 性能开关
// ============================================================
// 即使 Windows 把 GPU 列在黑名单也强制启用，同时强制开启 GPU 硬件加速光栅化与 OOP 越级光栅化，彻底榨干显卡性能并拉高渲染优先级
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('force-gpu-rasterization');
app.commandLine.appendSwitch('enable-oop-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('enable-native-gpu-memory-buffers');
// 让 canvas 也走 GPU
app.commandLine.appendSwitch('enable-features', 'CanvasOopRasterization,AcceleratedVideoDecodeLinuxGL');
// 提高交互优先级
app.commandLine.appendSwitch('enable-smooth-scrolling');

const DEV_URL = process.env.ELECTRON_DEV_URL || 'http://localhost:5173';
const isDev = !app.isPackaged;

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    title: 'AI 狼人杀 · 上帝视角',
    backgroundColor: '#15151c',
    autoHideMenuBar: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false, // 禁用后台挂起限制，让游戏在失去焦点或最小化时依然享有高优先级 GPU 渲染
      // 默认就是开的,这里写出来当文档
      // hardwareAcceleration via app.disableHardwareAcceleration() — 不要调用即保持启用
    },
  });

  if (isDev) {
    mainWindow.loadURL(DEV_URL).catch((err) => {
      console.error('[electron] 加载 dev URL 失败:', err);
      dialog.showErrorBox(
        '前端没启动',
        `无法连接 ${DEV_URL}\n\n请先在另一个终端跑:\n  npm run dev\n\n然后重新打开 Electron。`,
      );
    });
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'frontend', 'dist', 'index.html'));
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // 外部链接 → 系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // 渲染进程崩了给点提示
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
          click: () => {
            if (isDev) mainWindow?.loadURL(DEV_URL);
            else mainWindow?.loadFile(path.join(__dirname, '..', 'frontend', 'dist', 'index.html'));
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
