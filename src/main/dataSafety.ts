// امنیت دادهٔ حسابداری: بکاپ خودکار روزانه، بکاپ قبل از مهاجرت/دریافت سایت و
// بررسی سلامت دیتابیس. بکاپ با VACUUM INTO ساخته می‌شود تا نسخهٔ یکدست و کامل
// (شامل داده‌های WAL) باشد؛ کپی سادهٔ فایل در حالت WAL می‌تواند ناقص باشد.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Db } from './db';

export const AUTO_BACKUP_KEEP_DAYS = 14;   // بکاپ روزانهٔ خودکار: ۱۴ روز آخر
export const EVENT_BACKUP_KEEP = 10;       // بکاپ رویدادی (قبل از مهاجرت/دریافت/بازیابی): ۱۰ تای آخر

export function backupsDir(dbPath: string): string {
  return path.join(path.dirname(path.resolve(dbPath)), 'backups');
}
function stamp(d = new Date()): string {
  return d.toISOString().replace(/[:.]/g, '-').slice(0, 19);
}
function todayStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** سلامت دیتابیس؛ اگر سالم نبود خطای فارسی می‌دهد و هیچ تغییری روی داده انجام نمی‌شود. */
export function integrityCheck(db: Db): void {
  const rows = db.prepare('PRAGMA integrity_check').all() as any[];
  const first = String(rows[0]?.integrity_check ?? rows[0]?.['integrity_check'] ?? '');
  if (rows.length !== 1 || first !== 'ok')
    throw new Error('دیتابیس حسابداری آسیب دیده است؛ برنامه برای جلوگیری از خرابی بیشتر باز نشد. از آخرین پشتیبان بازیابی کنید یا با پشتیبانی تماس بگیرید.');
  const fk = db.prepare('PRAGMA foreign_key_check').all() as any[];
  if (fk.length > 0)
    throw new Error('در دیتابیس حسابداری ناسازگاری رابطه‌ای پیدا شد؛ برنامه برای جلوگیری از خرابی بیشتر باز نشد. از آخرین پشتیبان بازیابی کنید یا با پشتیبانی تماس بگیرید.');
}

function vacuumInto(db: Db, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = target + '.tmp';
  try { fs.rmSync(tmp); } catch { /* نبود */ }
  db.prepare('VACUUM INTO ?').run(tmp);
  fs.renameSync(tmp, target);
}

function rotate(dir: string, prefix: string, keep: number): void {
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter(f => f.startsWith(prefix) && f.endsWith('.sqlite')); } catch { return; }
  files.sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep)))
    try { fs.rmSync(path.join(dir, f)); } catch { /* قفل بود؛ دفعهٔ بعد */ }
}

/** بکاپ روزانهٔ خودکار؛ روزی یک بار، ۱۴ روز آخر نگه داشته می‌شود. مسیر بکاپ امروز را برمی‌گرداند. */
export function ensureDailyBackup(db: Db, dbPath: string): string | null {
  if (!dbPath || dbPath === ':memory:') return null;
  const dir = backupsDir(dbPath);
  const target = path.join(dir, `auto-${todayStamp()}.sqlite`);
  if (!fs.existsSync(target)) vacuumInto(db, target);
  rotate(dir, 'auto-', AUTO_BACKUP_KEEP_DAYS);
  return target;
}

/** بکاپ فوری قبل از کار پرخطر (مهاجرت، دریافت از سایت، بازیابی). */
export function eventBackup(db: Db, dbPath: string, reason: string): string | null {
  if (!dbPath || dbPath === ':memory:') return null;
  const dir = backupsDir(dbPath);
  const target = path.join(dir, `pre-${reason}-${stamp()}.sqlite`);
  vacuumInto(db, target);
  rotate(dir, 'pre-', EVENT_BACKUP_KEEP);
  return target;
}

export interface BackupInfo { dir: string; count: number; lastAt: string | null; lastName: string | null }
export function backupInfo(dbPath: string): BackupInfo {
  if (!dbPath || dbPath === ':memory:') return { dir: '', count: 0, lastAt: null, lastName: null };
  const dir = backupsDir(dbPath);
  let files: { name: string; mtime: number }[] = [];
  try {
    files = fs.readdirSync(dir).filter(f => f.endsWith('.sqlite'))
      .map(f => ({ name: f, mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch { /* هنوز بکاپی نیست */ }
  return { dir, count: files.length,
    lastAt: files[0] ? new Date(files[0].mtime).toISOString() : null,
    lastName: files[0]?.name ?? null };
}
