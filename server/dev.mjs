import { spawn } from 'node:child_process';

const isWin = process.platform === 'win32';
const viteBin = isWin ? 'npx.cmd' : 'npx';

console.log('Starting PackRide API/WebSocket server + Vite dev server...');

const api = spawn(process.execPath, ['server/index.mjs'], {
  stdio: 'inherit',
  env: { ...process.env, PORT: process.env.PORT || '3001' },
});

const vite = spawn(viteBin, ['vite', '--host'], {
  stdio: 'inherit',
  shell: isWin,
  env: process.env,
});

function shutdown() {
  api.kill('SIGTERM');
  vite.kill('SIGTERM');
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
api.on('exit', (code) => {
  if (code !== 0 && code !== null) {
    vite.kill('SIGTERM');
    process.exit(code);
  }
});
vite.on('exit', (code) => {
  api.kill('SIGTERM');
  process.exit(code ?? 0);
});
