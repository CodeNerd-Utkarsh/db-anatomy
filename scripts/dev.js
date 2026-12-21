// `npm run dev`: start the API server and the Vite dev server together.
// Ctrl+C stops both.
import { spawn } from 'node:child_process';

const shell = process.platform === 'win32'; // npm is npm.cmd on Windows
const children = ['dev:server', 'dev:web'].map((script) =>
  spawn('npm', ['run', script], { stdio: 'inherit', shell }),
);

function stopAll() {
  for (const child of children) child.kill();
}

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
// If either one exits (or crashes), stop the other too.
for (const child of children) child.on('exit', stopAll);
