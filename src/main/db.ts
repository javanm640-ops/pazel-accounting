// SQLite via Node's built-in node:sqlite (Node 24 / Electron 40+ (bundled Node 24)). No native addon to rebuild for Windows.
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  migrate(db);
  seedReference(db);
  return db;
}

const PARTY_COLUMNS: Record<string, string> = {
  party_type: "TEXT NOT NULL DEFAULT 'individual'", registration_number: 'TEXT', city: 'TEXT',
  postal_code: 'TEXT', mobile: 'TEXT', email: 'TEXT', contact_name: 'TEXT', iban: 'TEXT',
  account_number: 'TEXT', payment_terms: "TEXT NOT NULL DEFAULT 'cash'",
  payment_term_days: 'INTEGER NOT NULL DEFAULT 0', notes: 'TEXT', active: 'INTEGER NOT NULL DEFAULT 1',
};
function addMissingColumns(db: Db, table: string, cols: Record<string, string>): void {
  const existing = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map(r => r.name));
  for (const [name, def] of Object.entries(cols))
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
}

function migrate(db: Db): void {
  db.exec(`
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'owner', active INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS bank_accounts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('bank','cash')), account_number TEXT, active INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, barcode TEXT UNIQUE, unit TEXT NOT NULL CHECK(unit IN ('count','weight')),
    store_price_rials INTEGER NOT NULL CHECK(store_price_rials >= 0), site_price_rials INTEGER NOT NULL CHECK(site_price_rials >= 0),
    min_stock INTEGER NOT NULL DEFAULT 2, tax_id TEXT, vat_rate_bp INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, address TEXT, national_id TEXT, economic_code TEXT, credit_limit_rials INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS suppliers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, address TEXT, national_id TEXT, economic_code TEXT, credit_limit_rials INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY, doc_type TEXT NOT NULL, doc_number INTEGER NOT NULL, date_iso TEXT NOT NULL,
    party_type TEXT, party_id INTEGER, gross_rials INTEGER NOT NULL DEFAULT 0, discount_percent_bp INTEGER NOT NULL DEFAULT 0,
    discount_amount_rials INTEGER NOT NULL DEFAULT 0, shipping_rials INTEGER NOT NULL DEFAULT 0, freight_rials INTEGER NOT NULL DEFAULT 0,
    total_rials INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','reversed')),
    reversal_of INTEGER REFERENCES documents(id), reversed_by INTEGER REFERENCES documents(id),
    created_by INTEGER REFERENCES users(id), note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(doc_type, doc_number));
  CREATE TABLE IF NOT EXISTS document_lines (
    id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id), product_id INTEGER NOT NULL REFERENCES products(id),
    qty INTEGER NOT NULL CHECK(qty > 0), unit_price_rials INTEGER NOT NULL, gross_rials INTEGER NOT NULL,
    discount_rials INTEGER NOT NULL DEFAULT 0, net_rials INTEGER NOT NULL, cost_rials INTEGER NOT NULL DEFAULT 0,
    freight_rials INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS stock_movements (
    id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), document_id INTEGER NOT NULL REFERENCES documents(id),
    document_line_id INTEGER NOT NULL REFERENCES document_lines(id), qty INTEGER NOT NULL, unit_cost_scaled INTEGER NOT NULL,
    amount_rials INTEGER NOT NULL, movement_type TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(document_id, document_line_id));
  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY, document_id INTEGER REFERENCES documents(id), party_type TEXT, party_id INTEGER,
    method TEXT NOT NULL CHECK(method IN ('cash','card_reader','card_to_card','cheque')),
    amount_rials INTEGER NOT NULL CHECK(amount_rials > 0), bank_account_id INTEGER REFERENCES bank_accounts(id),
    date_iso TEXT NOT NULL, note TEXT);
  CREATE TABLE IF NOT EXISTS cheques (
    id INTEGER PRIMARY KEY, bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id), cheque_number TEXT NOT NULL,
    amount_rials INTEGER NOT NULL CHECK(amount_rials > 0), due_date_iso TEXT NOT NULL, payee_type TEXT, payee_id INTEGER,
    document_id INTEGER REFERENCES documents(id), status TEXT NOT NULL DEFAULT 'issued' CHECK(status IN ('issued','paid','bounced','cancelled')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(bank_account_id, cheque_number));
  CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id), category TEXT NOT NULL,
    amount_rials INTEGER NOT NULL CHECK(amount_rials > 0), date_iso TEXT NOT NULL, note TEXT);
  CREATE TABLE IF NOT EXISTS accounts (code TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, tafzili_type TEXT);
  CREATE TABLE IF NOT EXISTS journal_entries (
    id INTEGER PRIMARY KEY, document_id INTEGER REFERENCES documents(id), date_iso TEXT NOT NULL, description TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS journal_lines (
    id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL REFERENCES journal_entries(id), account_code TEXT NOT NULL REFERENCES accounts(code),
    tafzili_type TEXT, tafzili_id INTEGER, debit_rials INTEGER NOT NULL DEFAULT 0, credit_rials INTEGER NOT NULL DEFAULT 0,
    CHECK(debit_rials >= 0 AND credit_rials >= 0 AND NOT (debit_rials > 0 AND credit_rials > 0)));
  `);
  addMissingColumns(db, 'suppliers', PARTY_COLUMNS);
  addMissingColumns(db, 'customers', PARTY_COLUMNS);
  addMissingColumns(db, 'products', { category: 'TEXT', purchase_price_rials: 'INTEGER NOT NULL DEFAULT 0' });
}

function seedReference(db: Db): void {
  const accounts: [string, string, string, string | null][] = [
    ['1010', 'صندوق', 'asset', 'bank'], ['1020', 'بانک', 'asset', 'bank'],
    ['1030', 'حساب‌های دریافتنی مشتریان', 'asset', 'customer'], ['1040', 'موجودی کالا', 'asset', null],
    ['1050', 'مطالبات از درگاه پرداخت', 'asset', null],
    ['2010', 'حساب‌های پرداختنی تأمین‌کنندگان', 'liability', 'supplier'], ['2020', 'اسناد پرداختنی (چک)', 'liability', 'supplier'],
    ['2030', 'پیش‌دریافت مشتریان', 'liability', 'customer'],
    ['3010', 'سرمایه / افتتاحیه', 'equity', null],
    ['4010', 'فروش', 'income', null], ['4020', 'برگشت از فروش و تخفیفات', 'contra_income', null],
    ['4030', 'درآمد کرایه حمل', 'income', null],
    ['5010', 'بهای تمام‌شده کالای فروش‌رفته', 'expense', null], ['6010', 'هزینه‌ها', 'expense', null],
    ['6020', 'هزینه کارمزد درگاه', 'expense', null], ['6030', 'کسری و ضایعات انبار', 'expense', null],
    ['7010', 'اصلاح موجودی انبار', 'income', null],
  ];
  const ins = db.prepare('INSERT OR IGNORE INTO accounts(code,name,kind,tafzili_type) VALUES (?,?,?,?)');
  for (const a of accounts) ins.run(...a);
  db.prepare("INSERT OR IGNORE INTO users(id,name,role) VALUES (1,'کاربر ۱ (صاحب کار)','owner'),(2,'کاربر ۲ (صاحب کار)','owner')").run();
  db.prepare("INSERT OR IGNORE INTO bank_accounts(id,name,kind) VALUES (1,'بانک اول','bank'),(2,'بانک دوم','bank'),(3,'صندوق نقدی','cash')").run();
}
