// Electron 启动器:无论调用环境是否设了 ELECTRON_RUN_AS_NODE,
// 这里都会清掉它,确保 electron 进入"GUI 主进程"模式而不是退化成 Node。

const { spawn } = require('node:child_process');
const path = require('node:path');
const electronBin = require('electron'); // 这里返回的是 electron.exe 路径

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const rootDir = path.resolve(__dirname, '..');

const child = spawn(electronBin, ['.', ...process.argv.slice(2)], {
  stdio: 'inherit',
  cwd: rootDir,
  env,
});

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
