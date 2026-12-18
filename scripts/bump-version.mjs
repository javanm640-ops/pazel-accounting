#!/usr/bin/env node
// افزایش نسخهٔ معنایی (SemVer) — منبع واحد حقیقت: package.json
// استفاده: node scripts/bump-version.mjs patch|minor|major ["توضیح تغییر"]
// کارها: به‌روز کردن package.json، افزودن بخش تازه به CHANGELOG.md،
// کامیت و ساخت تگ گیت vX.Y.Z (اگر مخزن گیت و درخت تمیز باشد).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

const kind = process.argv[2];
const note = process.argv[3] || '';
if (!['patch', 'minor', 'major'].includes(kind)) {
  console.error('استفاده: node scripts/bump-version.mjs patch|minor|major ["توضیح"]');
  process.exit(1);
}
const pkgPath = new URL('../package.json', import.meta.url);
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const [maj, min, pat] = pkg.version.split('.').map(Number);
const next = kind === 'major' ? `${maj + 1}.0.0` : kind === 'minor' ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
pkg.version = next;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

const today = new Date().toISOString().slice(0, 10);
const entry = `## [${next}] — ${today}\n\n- ${note || 'تغییرات این نسخه اینجا نوشته شود.'}\n\n`;
const clPath = new URL('../CHANGELOG.md', import.meta.url);
let cl = existsSync(clPath) ? readFileSync(clPath, 'utf8') : '# تغییرات\n\n';
const idx = cl.indexOf('## [');
cl = idx === -1 ? cl + entry : cl.slice(0, idx) + entry + cl.slice(idx);
writeFileSync(clPath, cl);
console.log(`نسخه: ${next}`);

try {
  const root = new URL('..', import.meta.url).pathname;
  execSync('git rev-parse --is-inside-work-tree', { cwd: root, stdio: 'pipe' });
  execSync('npm install --package-lock-only --ignore-scripts', { cwd: root, stdio: 'pipe' });
  execSync('git add package.json package-lock.json CHANGELOG.md', { cwd: root });
  execSync(`git commit -m "release: v${next}"`, { cwd: root });
  execSync(`git tag -a v${next} -m "نسخهٔ ${next}"`, { cwd: root });
  console.log(`کامیت و تگ v${next} ساخته شد. برای انتشار: git push && git push --tags`);
} catch {
  console.log('مخزن گیت آماده نبود؛ فقط package.json و CHANGELOG.md به‌روز شدند.');
}
