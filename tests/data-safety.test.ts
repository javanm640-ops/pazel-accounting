import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { backupInfo, ensureDailyBackup, eventBackup } from '../src/main/dataSafety';

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pazel-safety-'));
  return { dir, dbPath: path.join(dir, 'pazel-accounting.sqlite') };
}

describe('امنیت داده و پشتیبان خودکار', () => {
  it('بکاپ روزانه ساخته می‌شود و بازیابی از آن داده را برمی‌گرداند', () => {
    const { dir, dbPath } = tmpDb();
    const db = openDb(dbPath);
    const svc = new AccountingService(db, dbPath);
    svc.createCategory('دستهٔ تست ایمنی');
    const backup = ensureDailyBackup(db, dbPath)!;
    expect(fs.existsSync(backup)).toBe(true);
    // دادهٔ بعد از بکاپ نباید در نسخهٔ بازیابی‌شده باشد؛ دادهٔ قبلش باید باشد.
    svc.createCategory('بعد از بکاپ');
    db.close();
    const restored = openDb(backup);
    const names = (restored.prepare('SELECT name FROM categories').all() as any[]).map(r => r.name);
    expect(names).toContain('دستهٔ تست ایمنی');
    expect(names).not.toContain('بعد از بکاپ');
    restored.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('باز کردن دوبارهٔ دیتابیس موجود بکاپ روزانه می‌سازد و synchronous=FULL است', () => {
    const { dir, dbPath } = tmpDb();
    openDb(dbPath).close();
    const db = openDb(dbPath);
    expect(Number((db.prepare('PRAGMA synchronous').get() as any).synchronous)).toBe(2); // FULL
    expect(backupInfo(dbPath).count).toBeGreaterThanOrEqual(1);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('چرخش بکاپ‌ها سقف دارد', () => {
    const { dir, dbPath } = tmpDb();
    const db = openDb(dbPath);
    for (let i = 0; i < 12; i++) eventBackup(db, dbPath, 'test');
    const pre = fs.readdirSync(path.join(dir, 'backups')).filter(f => f.startsWith('pre-'));
    expect(pre.length).toBeLessThanOrEqual(10);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
