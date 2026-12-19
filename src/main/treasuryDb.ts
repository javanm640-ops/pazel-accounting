/* جدول‌های مرحلهٔ ۴: دوره‌های مالیات بر ارزش افزوده و مغایرت‌گیری بانکی. */
import type { Db } from './db';

export function seedTreasury(db: Db): void {
  db.exec(`
  CREATE TABLE IF NOT EXISTS vat_periods (id INTEGER PRIMARY KEY, jy INTEGER NOT NULL, quarter INTEGER NOT NULL CHECK(quarter BETWEEN 1 AND 4),
    start_iso TEXT NOT NULL, end_iso TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'settled' CHECK(status IN ('settled','paid')),
    input_rials INTEGER NOT NULL, output_rials INTEGER NOT NULL, net_rials INTEGER NOT NULL,
    settle_doc_id INTEGER REFERENCES documents(id), pay_doc_id INTEGER REFERENCES documents(id),
    settled_at TEXT, settled_by INTEGER, paid_at TEXT, UNIQUE(jy, quarter));
  CREATE TABLE IF NOT EXISTS bank_statement_lines (id INTEGER PRIMARY KEY, bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id),
    date_iso TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', amount_rials INTEGER NOT NULL CHECK(amount_rials <> 0),
    ref TEXT NOT NULL DEFAULT '', batch_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(bank_account_id, date_iso, amount_rials, ref, description));
  CREATE TABLE IF NOT EXISTS bank_recon_matches (id INTEGER PRIMARY KEY,
    statement_line_id INTEGER NOT NULL UNIQUE REFERENCES bank_statement_lines(id),
    journal_line_id INTEGER NOT NULL UNIQUE REFERENCES journal_lines(id),
    auto INTEGER NOT NULL DEFAULT 0, matched_by INTEGER, matched_at TEXT NOT NULL DEFAULT (datetime('now')));
  -- ماندهٔ افتتاحیهٔ شروع کار (پیش‌نویس قابل ویرایش + اجرای ثبت‌شده)
  CREATE TABLE IF NOT EXISTS opening_draft_lines (id INTEGER PRIMARY KEY,
    section TEXT NOT NULL CHECK(section IN ('money','customer','supplier','cheque_in','cheque_out','stock','other')),
    ref_id INTEGER, account_code TEXT, tafzili_type TEXT, tafzili_id INTEGER, qty INTEGER, amount_rials INTEGER NOT NULL,
    cheque_json TEXT, note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS opening_runs (id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
    date_iso TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','reversed')),
    cheque_ids TEXT NOT NULL DEFAULT '[]', cheque_doc_ids TEXT NOT NULL DEFAULT '[]', created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), reversed_at TEXT, reverse_reason TEXT);`);
  const cols = (db.prepare('PRAGMA table_info(bank_accounts)').all() as any[]).map(r => r.name);
  if (!cols.includes('statement_opening_rials')) db.exec('ALTER TABLE bank_accounts ADD COLUMN statement_opening_rials INTEGER NOT NULL DEFAULT 0');
}

/** CSV ساده با گیومه، BOM و جداکنندهٔ «,» یا «;» یا تب. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = [',', ';', '\t'].map(c => [c, firstLine.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c.trim() !== '')) rows.push(row);
  return rows.map(r => r.map(c => c.trim()));
}
/** مبلغ متنی بانک: رقم فارسی/عربی، جداکنندهٔ هزارگان، منفی با - یا پرانتز. */
export function parseAmount(text: string): number | null {
  let s = String(text ?? '').trim().replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[,،٬\s]/g, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (s.endsWith('-')) { neg = !neg; s = s.slice(0, -1); }
  if (!s) return null;
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? (neg ? -n : n) : null;
}
