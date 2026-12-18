import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(__dirname, '..');
const read = (f: string) => readFileSync(path.join(root, f), 'utf8');

describe('startup white-screen guards', () => {
  it('wraps whole App in ErrorBoundary', () => {
    expect(read('src/renderer/main.tsx')).toContain('<ErrorBoundary><App /></ErrorBoundary>');
  });
  it('index.html shows Persian fallback instead of white screen', () => {
    const html = read('index.html');
    expect(html).toContain('برنامه در شروع با خطا روبه‌رو شد');
    expect(html).toContain('childElementCount === 0');
  });
  it('dev server forces fresh dep optimization and separate session cache', () => {
    expect(read('scripts/dev.mjs')).toContain("'--force'");
    expect(read('src/main/main.ts')).toContain('dev-session');
  });
});
