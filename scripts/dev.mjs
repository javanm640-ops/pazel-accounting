// حالت توسعهٔ سریع: سرور Vite (هات‌ریلود رابط) + Electron روی همان سرور.
// تغییرات رابط کاربری (Renderer) ظرف چند ثانیه و بدون بستن برنامه دیده می‌شوند.
// تغییرات بخش اصلی (src/main) نیازمند بستن و اجرای دوبارهٔ همین دستور است.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5173;
const DEV_URL = `http://localhost:${PORT}`;
const children = [];
let shuttingDown = false;

function runNode(script, args, opts = {}) {
  const child = spawn(process.execPath, [path.join(root, script), ...args], {
    cwd: root, stdio: 'inherit', ...opts,
  });
  children.push(child);
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const c of children) { try { c.kill(); } catch { /* already gone */ } }
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function waitForVite(timeoutMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(DEV_URL);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

// ۱) ساخت بخش اصلی (Main) یک بار در شروع
console.log('در حال ساخت بخش اصلی برنامه…');
const tsc = runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.main.json']);
const tscCode = await new Promise((resolve) => tsc.on('exit', resolve));
if (tscCode !== 0) { console.error('ساخت بخش اصلی ناموفق بود.'); shutdown(1); }

// ۲) سرور توسعهٔ Vite با هات‌ریلود
if (!existsSync(path.join(root, 'node_modules', 'vite'))) {
  console.error('پوشهٔ node_modules کامل نیست؛ اول npm install را اجرا کنید.');
  shutdown(1);
}
console.log(`در حال اجرای سرور توسعه روی ${DEV_URL} …`);
const vite = runNode('node_modules/vite/bin/vite.js', ['--port', String(PORT), '--strictPort', '--force']);
vite.on('exit', (code) => { if (!shuttingDown) shutdown(code ?? 1); });

if (!(await waitForVite())) {
  console.error('سرور توسعه بالا نیامد؛ پورت 5173 شاید اشغال باشد.');
  shutdown(1);
}

// ۳) Electron روی سرور توسعه
console.log('در حال باز کردن برنامه… (تغییرات رابط خودکار تازه می‌شوند؛ برای بستن، پنجرهٔ برنامه را ببندید)');
const electron = runNode('node_modules/electron/cli.js', ['.'], {
  env: { ...process.env, VITE_DEV_SERVER_URL: DEV_URL },
});
electron.on('exit', (code) => shutdown(code ?? 0));
