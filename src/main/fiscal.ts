/* سال مالی و دوره‌های ماهانه (مرحلهٔ ۲ استانداردسازی، ۲۸ آذر ۱۴۰۵)
 * سال مالی = ۱ فروردین تا آخر اسفند، با همان مبدل تاریخ خود برنامه (اسفند کبیسه درست حساب می‌شود).
 * تاریخ‌ها در دیتابیس میلادی ISO‌اند؛ نمایش شمسی با رابط است.
 */
import type { Db } from './db';
import { JALALI_MONTHS, jalaliMonthDays, jalaliParts, jalaliToIso } from '../shared/jalali';
import { localIsoDate } from '../shared/jalali';

export function fiscalYearRange(jy: number): { start: string; end: string } {
  return { start: jalaliToIso(jy, 1, 1), end: jalaliToIso(jy, 12, jalaliMonthDays(jy, 12)) };
}
export function fiscalMonths(jy: number): { month: number; name: string; start: string; end: string }[] {
  return Array.from({ length: 12 }, (_, i) => ({
    month: i + 1, name: JALALI_MONTHS[i],
    start: jalaliToIso(jy, i + 1, 1), end: jalaliToIso(jy, i + 1, jalaliMonthDays(jy, i + 1)),
  }));
}
/** سال شمسی یک تاریخ، هم‌خوان با بازهٔ fiscalYearRange (اگر دو روش تقویم در مرز سال یک روز اختلاف داشتند، بازه ملاک است). */
export function jalaliYearOf(iso: string): number {
  let jy = jalaliParts(iso).jy;
  for (let i = 0; i < 2; i++) {
    const r = fiscalYearRange(jy);
    if (iso < r.start) jy--; else if (iso > r.end) jy++; else break;
  }
  return jy;
}

export function fiscalTablesSql(): string {
  return `
  CREATE TABLE IF NOT EXISTS fiscal_years (id INTEGER PRIMARY KEY, jy INTEGER NOT NULL UNIQUE, title TEXT NOT NULL,
    start_iso TEXT NOT NULL, end_iso TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
    closed_at TEXT, closed_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS fiscal_periods (id INTEGER PRIMARY KEY, year_id INTEGER NOT NULL REFERENCES fiscal_years(id),
    month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12), name TEXT NOT NULL, start_iso TEXT NOT NULL, end_iso TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','locked')), locked_at TEXT, locked_by INTEGER,
    UNIQUE(year_id, month));
  CREATE INDEX IF NOT EXISTS idx_fiscal_periods_range ON fiscal_periods(start_iso, end_iso);
  -- شمارهٔ سند حسابداری سالانه؛ جدول جدا و فقط‌افزودنی تا خود دفتر دست نخورد.
  CREATE TABLE IF NOT EXISTS entry_numbers (entry_id INTEGER PRIMARY KEY REFERENCES journal_entries(id),
    fiscal_year_id INTEGER NOT NULL REFERENCES fiscal_years(id), number INTEGER NOT NULL, UNIQUE(fiscal_year_id, number));`;
}

/** سال مالی jy را (با ۱۲ دوره) می‌سازد اگر نباشد؛ شناسه را برمی‌گرداند. */
export function ensureFiscalYear(db: Db, jy: number): number {
  const r = fiscalYearRange(jy);
  db.prepare('INSERT OR IGNORE INTO fiscal_years(jy,title,start_iso,end_iso) VALUES (?,?,?,?)').run(jy, String(jy), r.start, r.end);
  const id = Number((db.prepare('SELECT id FROM fiscal_years WHERE jy=?').get(jy) as any).id);
  const ins = db.prepare('INSERT OR IGNORE INTO fiscal_periods(year_id,month,name,start_iso,end_iso) VALUES (?,?,?,?,?)');
  for (const m of fiscalMonths(jy)) ins.run(id, m.month, m.name, m.start, m.end);
  return id;
}

/** راه‌اندازی: جدول‌ها، سال‌های لازم برای اسناد موجود و امروز، و شماره‌گذاری اسناد قدیمی به ترتیب تاریخ. */
export function seedFiscal(db: Db): void {
  db.exec(fiscalTablesSql());
  const today = localIsoDate();
  const mm = db.prepare(`SELECT MIN(d) lo, MAX(d) hi FROM (SELECT date_iso d FROM journal_entries
    UNION ALL SELECT date_iso FROM documents WHERE status<>'draft')`).get() as any;
  const years = new Set<number>([jalaliYearOf(today)]);
  if (mm?.lo) for (let y = jalaliYearOf(mm.lo); y <= jalaliYearOf(mm.hi); y++) years.add(y);
  for (const jy of years) ensureFiscalYear(db, jy);
  // اسناد بدون شماره (قبل از این نسخه) به ترتیب تاریخ و شناسه شماره می‌گیرند.
  const missing = db.prepare(`SELECT je.id, je.date_iso FROM journal_entries je
    LEFT JOIN entry_numbers en ON en.entry_id=je.id WHERE en.entry_id IS NULL ORDER BY je.date_iso, je.id`).all() as any[];
  if (missing.length) {
    const yearOf = db.prepare('SELECT id FROM fiscal_years WHERE ? BETWEEN start_iso AND end_iso');
    const next = db.prepare('SELECT COALESCE(MAX(number),0)+1 n FROM entry_numbers WHERE fiscal_year_id=?');
    const ins = db.prepare('INSERT INTO entry_numbers(entry_id,fiscal_year_id,number) VALUES (?,?,?)');
    for (const e of missing) {
      let y = yearOf.get(e.date_iso) as any;
      if (!y) { ensureFiscalYear(db, jalaliYearOf(e.date_iso)); y = yearOf.get(e.date_iso); }
      ins.run(e.id, y.id, Number((next.get(y.id) as any).n));
    }
  }
}

/** قفل دوره و سال در خود دیتابیس (با installLedgerGuards نصب می‌شود). کلید فرایند بستن سال در settings. */
export const FISCAL_CLOSING_KEY = 'fiscal_closing_year';
export function fiscalGuardSql(prefix: string): string {
  const closing = (d: string) => `EXISTS (SELECT 1 FROM settings s JOIN fiscal_years y ON s.value = CAST(y.id AS TEXT)
      WHERE s.key='${FISCAL_CLOSING_KEY}' AND ${d} BETWEEN y.start_iso AND y.end_iso)`;
  const noYear = (d: string) => `NOT EXISTS (SELECT 1 FROM fiscal_years y WHERE y.status='open' AND ${d} BETWEEN y.start_iso AND y.end_iso)`;
  const locked = (d: string) => `EXISTS (SELECT 1 FROM fiscal_periods p WHERE p.status='locked' AND ${d} BETWEEN p.start_iso AND p.end_iso)`;
  const MSG_YEAR = 'تاریخ سند در هیچ سال مالی بازی نیست';
  const MSG_LOCK = 'ماه این تاریخ قفل است؛ اصلاح فقط با سند تازه در دورهٔ باز';
  const pair = (name: string, on: string, when: string, d: string) => `
  CREATE TRIGGER ${prefix}${name}_year ${on} WHEN ${when ? when + ' AND ' : ''}${noYear(d)} AND NOT ${closing(d)}
  BEGIN SELECT RAISE(ABORT, '${MSG_YEAR}'); END;
  CREATE TRIGGER ${prefix}${name}_lock ${on} WHEN ${when ? when + ' AND ' : ''}${locked(d)} AND NOT ${closing(d)}
  BEGIN SELECT RAISE(ABORT, '${MSG_LOCK}'); END;`;
  return [
    pair('fiscal_je', 'BEFORE INSERT ON journal_entries', '', 'NEW.date_iso'),
    pair('fiscal_doc_insert', 'BEFORE INSERT ON documents', "NEW.status <> 'draft'", 'NEW.date_iso'),
    pair('fiscal_doc_post', 'BEFORE UPDATE OF status ON documents', "OLD.status = 'draft' AND NEW.status <> 'draft'", 'NEW.date_iso'),
    `
  CREATE TRIGGER ${prefix}fiscal_entry_number AFTER INSERT ON journal_entries BEGIN
    INSERT INTO entry_numbers(entry_id, fiscal_year_id, number)
    SELECT NEW.id, y.id, COALESCE((SELECT MAX(number) FROM entry_numbers WHERE fiscal_year_id = y.id), 0) + 1
    FROM fiscal_years y WHERE NEW.date_iso BETWEEN y.start_iso AND y.end_iso; END;
  CREATE TRIGGER ${prefix}fiscal_year_closed BEFORE UPDATE ON fiscal_years WHEN OLD.status = 'closed'
  BEGIN SELECT RAISE(ABORT, 'قفل دفتر: سال مالی بسته دوباره باز نمی‌شود'); END;
  CREATE TRIGGER ${prefix}fiscal_year_delete BEFORE DELETE ON fiscal_years
  BEGIN SELECT RAISE(ABORT, 'قفل دفتر: سال مالی حذف نمی‌شود'); END;
  CREATE TRIGGER ${prefix}fiscal_period_closed BEFORE UPDATE ON fiscal_periods
  WHEN (SELECT status FROM fiscal_years WHERE id = OLD.year_id) = 'closed'
  BEGIN SELECT RAISE(ABORT, 'قفل دفتر: دورهٔ سال بسته تغییر نمی‌کند'); END;
  CREATE TRIGGER ${prefix}fiscal_period_delete BEFORE DELETE ON fiscal_periods
  BEGIN SELECT RAISE(ABORT, 'قفل دفتر: دورهٔ مالی حذف نمی‌شود'); END;`,
  ].join('\n');
}
