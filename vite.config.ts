import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';

function gitShort(): string {
  try { return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(); }
  catch { return 'نامشخص'; }
}

export default defineConfig({
  plugins: [react()],
  base: './',
  define: {
    __BUILD_COMMIT__: JSON.stringify(gitShort()),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
  },
  build: { outDir: 'dist/renderer' },
  server: { port: 5173, strictPort: true },
});
