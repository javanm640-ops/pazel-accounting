// SQLite via Node's built-in node:sqlite (Node 24 / Electron 40+ (bundled Node 24)). No native addon to rebuild for Windows.
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import { DEFAULT_ROLES, flattenPermissions, legacyRoleKey } from '../shared/auth';
import { ensureDailyBackup, eventBackup, integrityCheck } from './dataSafety';
import { installLedgerGuards, LEDGER_GUARD_PREFIX } from './ledgerGuards';
import { seedFiscal } from './fiscal';
import { seedTreasury } from './treasuryDb';
import { ACCOUNT_ROLES, EXPENSE_CATEGORY_SEED, LEGACY_ACCOUNT_CODES, STANDARD_CHART, guessExpenseAccount, levelOfCode, parentCodeOf, statementLineFor } from './chartOfAccounts';

/** هر بار اسکیما عوض شد این عدد بالا می‌رود تا قبل از مهاجرت بکاپ گرفته شود. */
export const SCHEMA_REVISION = '2026-12-20-pos-guards';

export type Db = DatabaseSync;

export function openDb(path: string, opts?: { firstRunBootstrap?: boolean }): Db {
  const existing = path !== ':memory:' && fs.existsSync(path) && fs.statSync(path).size > 0;
  const db = new DatabaseSync(path);
  // WAL + synchronous=FULL: قطع برق وسط ثبت سند، سند را نصفه نمی‌کند.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (existing) {
    integrityCheck(db);
    // قبل از هر مهاجرت اسکیما، یک بکاپ کامل کنار دیتابیس گرفته می‌شود.
    let revision = '';
    try {
      const r = db.prepare("SELECT value FROM settings WHERE key='schema_revision'").get() as any;
      revision = String(r?.value ?? '');
    } catch { /* دیتابیس قدیمی بدون جدول تنظیمات */ }
    if (revision !== SCHEMA_REVISION) eventBackup(db, path, 'migration');
  }
  migrate(db);
  seedReference(db);
  // نصب تازهٔ برنامه (فایل دیتابیس نو، فقط وقتی main.ts صریح بگوید): راه‌اندازی
  // اول اجباری است؛ نفر اول با ورود موقت وارد می‌شود و مدیر اصلی خودش را می‌سازد.
  // دیتابیس موجود هیچ‌وقت این نشان را نمی‌گیرد تا نصب‌های فعلی و دادهٔ واقعی قفل نشوند.
  if (opts?.firstRunBootstrap && path !== ':memory:' && !existing)
    db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('first_run_bootstrap','pending')").run();
  seedChart(db);
  seedFiscal(db);
  seedTreasury(db);
  grantFiscalPermissionsOnce(db);
  // قفل دفتر در سطح دیتابیس: سند نهایی و ردیف‌های حسابداری/انبار/پرداخت قابل ویرایش یا حذف نیستند.
  installLedgerGuards(db);
  db.prepare("INSERT INTO settings(key,value) VALUES ('schema_revision',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(SCHEMA_REVISION);
  if (existing) ensureDailyBackup(db, path);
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

/** اگر CHECK جدول قدیمی مقادیر تازه را ندارد، جدول با همان ستون‌ها و داده بازسازی می‌شود. */
function rebuildIfCheckMissing(db: Db, table: string, needle: string): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as any;
  if (!row || String(row.sql).includes(needle)) return;
  // تریگرهای قفل دفتر قبل از بازسازی برداشته می‌شوند (بعد از مهاجرت دوباره ساخته می‌شوند)؛
  // وگرنه تغییر نام جدول به‌خاطر ارجاع تریگرها به جدول در حال بازسازی خطا می‌دهد.
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE ?").all(LEDGER_GUARD_PREFIX + '%') as any[])
    db.exec(`DROP TRIGGER IF EXISTS ${t.name}`);
  const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map(r => r.name);
  let sql = String(row.sql)
    // نام جدول بعد از یک بازسازی قبلی در sqlite_master داخل گیومه ذخیره می‌شود ("documents")؛ هر دو حالت پذیرفته می‌شود.
    .replace(new RegExp(`CREATE TABLE (IF NOT EXISTS )?["\`\\[]?${table}["\`\\]]?(?=[\\s(])`, 'i'), `CREATE TABLE ${table}_new`)
    .replace(/CHECK\(status IN \([^)]*\)\)/i, table === 'documents'
      ? "CHECK(status IN ('draft','posted','reversed','void','permanent'))"
      : "CHECK(status IN ('issued','paid','bounced','cancelled','lost','received','deposited','collected','endorsed'))")
    .replace(/CHECK\(method IN \([^)]*\)\)/i, "CHECK(method IN ('cash','card_reader','card_to_card','cheque','offset'))");
  const colList = cols.join(',');
  db.exec('PRAGMA foreign_keys=OFF; BEGIN;');
  try {
    db.exec(sql);
    db.exec(`INSERT INTO ${table}_new(${colList}) SELECT ${colList} FROM ${table};
      DROP TABLE ${table}; ALTER TABLE ${table}_new RENAME TO ${table}; COMMIT;`);
  } catch (e) { db.exec('ROLLBACK;'); throw e; }
  finally { db.exec('PRAGMA foreign_keys=ON;'); }
}

/** یکتایی «حساب + شمارهٔ چک» فقط برای چک‌های خودمان (پرداختی) معنا دارد. چک‌های دریافتی مشتریان همه زیر صندوق
 * ثبت می‌شوند و دو مشتری ممکن است چک هم‌شماره از دو بانک مختلف بدهند؛ قید قدیمی جدول جلوی ثبت را می‌گرفت.
 * جدول با همان ستون‌ها و داده بدون آن قید بازسازی می‌شود و یکتایی پرداختی با ایندکس جزئی می‌ماند. */
function relaxChequeNumberUnique(db: Db): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='cheques'").get() as any;
  const re = /,\s*UNIQUE\s*\(\s*bank_account_id\s*,\s*cheque_number\s*\)/i;
  if (!row || !re.test(String(row.sql))) return;
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE ?").all(LEDGER_GUARD_PREFIX + '%') as any[])
    db.exec(`DROP TRIGGER IF EXISTS ${t.name}`);
  const cols = (db.prepare('PRAGMA table_info(cheques)').all() as any[]).map(r => r.name).join(',');
  const sql = String(row.sql).replace(re, '')
    .replace(/CREATE TABLE (IF NOT EXISTS )?["`\[]?cheques["`\]]?(?=[\s(])/i, 'CREATE TABLE cheques_new');
  db.exec('PRAGMA foreign_keys=OFF; BEGIN;');
  try {
    db.exec(sql);
    db.exec(`INSERT INTO cheques_new(${cols}) SELECT ${cols} FROM cheques; DROP TABLE cheques; ALTER TABLE cheques_new RENAME TO cheques; COMMIT;`);
  } catch (e) { db.exec('ROLLBACK;'); throw e; }
  finally { db.exec('PRAGMA foreign_keys=ON;'); }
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
    total_rials INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('draft','posted','reversed','void','permanent')),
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
    method TEXT NOT NULL CHECK(method IN ('cash','card_reader','card_to_card','cheque','offset')),
    amount_rials INTEGER NOT NULL CHECK(amount_rials > 0), bank_account_id INTEGER REFERENCES bank_accounts(id),
    date_iso TEXT NOT NULL, note TEXT);
  CREATE TABLE IF NOT EXISTS cheques (
    id INTEGER PRIMARY KEY, bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id), cheque_number TEXT NOT NULL,
    amount_rials INTEGER NOT NULL CHECK(amount_rials > 0), due_date_iso TEXT NOT NULL, payee_type TEXT, payee_id INTEGER,
    document_id INTEGER REFERENCES documents(id), status TEXT NOT NULL DEFAULT 'issued' CHECK(status IN ('issued','paid','bounced','cancelled','lost','received','deposited','collected','endorsed')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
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
  addMissingColumns(db, 'users', { password_hash: 'TEXT', last_login_at: 'TEXT' });
  // ---- کاربران، نقش‌ها و مجوزهای ریزدانه (مهاجرت افزایشی، دادهٔ قبلی حفظ می‌شود) ----
  db.exec(`
  CREATE TABLE IF NOT EXISTS roles (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    description TEXT, is_system INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS role_permissions (role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    module TEXT NOT NULL, action TEXT NOT NULL, PRIMARY KEY(role_id, module, action));
  CREATE INDEX IF NOT EXISTS idx_role_perm ON role_permissions(role_id);
  `);
  addMissingColumns(db, 'users', { username: 'TEXT', role_id: 'INTEGER', last_activity_at: 'TEXT',
    max_discount_bp: 'INTEGER NOT NULL DEFAULT 0', max_payment_rials: 'INTEGER NOT NULL DEFAULT 0',
    max_invoice_rials: 'INTEGER NOT NULL DEFAULT 0' });
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username) WHERE username IS NOT NULL;');
  addMissingColumns(db, 'suppliers', PARTY_COLUMNS);
  addMissingColumns(db, 'customers', PARTY_COLUMNS);
  addMissingColumns(db, 'products', { category: 'TEXT', purchase_price_rials: 'INTEGER NOT NULL DEFAULT 0' });

  // ---- ماژول خرید و چک: جدول‌های تازه و ستون‌های گسترشی (مهاجرت افزایشی) ----
  db.exec(`
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT NOT NULL, entity_type TEXT NOT NULL,
    entity_id INTEGER, field TEXT, old_value TEXT, new_value TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity_type, entity_id, created_at);
  CREATE TABLE IF NOT EXISTS sync_events (id INTEGER PRIMARY KEY, event_uuid TEXT NOT NULL UNIQUE, event_type TEXT NOT NULL,
    entity_type TEXT NOT NULL, entity_id INTEGER, payload_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sent','acked','failed')),
    attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_at TEXT, acked_at TEXT, last_error TEXT);
  CREATE INDEX IF NOT EXISTS idx_sync_status ON sync_events(status, id);
  CREATE TABLE IF NOT EXISTS units (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK(kind IN ('count','weight','pack')), base_factor INTEGER NOT NULL CHECK(base_factor > 0),
    active INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS product_units (product_id INTEGER NOT NULL REFERENCES products(id), unit_id INTEGER NOT NULL REFERENCES units(id),
    is_purchase_default INTEGER NOT NULL DEFAULT 0, is_sale_default INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(product_id, unit_id));
  CREATE TABLE IF NOT EXISTS product_barcodes (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id),
    barcode TEXT NOT NULL UNIQUE, note TEXT);
  CREATE TABLE IF NOT EXISTS supplier_products (supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
    product_id INTEGER NOT NULL REFERENCES products(id), supplier_code TEXT,
    last_price_rials INTEGER, last_purchase_date_iso TEXT, PRIMARY KEY(supplier_id, product_id));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_supplier_code ON supplier_products(supplier_id, supplier_code) WHERE supplier_code IS NOT NULL;
  CREATE TABLE IF NOT EXISTS payment_allocations (id INTEGER PRIMARY KEY, payment_id INTEGER NOT NULL REFERENCES payments(id),
    document_id INTEGER NOT NULL REFERENCES documents(id), amount_rials INTEGER NOT NULL CHECK(amount_rials > 0),
    UNIQUE(payment_id, document_id));
  CREATE INDEX IF NOT EXISTS idx_alloc_doc ON payment_allocations(document_id);
  CREATE TABLE IF NOT EXISTS banks (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL DEFAULT 'private' CHECK(kind IN ('state','private','qard','credit','central')),
    merged_into_id INTEGER REFERENCES banks(id), active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS cheque_books (id INTEGER PRIMARY KEY, bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id),
    series TEXT, first_number TEXT NOT NULL, last_number TEXT NOT NULL, leaf_count INTEGER NOT NULL,
    received_date_iso TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS cheque_leaves (id INTEGER PRIMARY KEY, book_id INTEGER NOT NULL REFERENCES cheque_books(id),
    cheque_number TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'blank' CHECK(status IN ('blank','issued','cancelled','lost')),
    cheque_id INTEGER REFERENCES cheques(id), UNIQUE(book_id, cheque_number));
  CREATE TABLE IF NOT EXISTS cheque_events (id INTEGER PRIMARY KEY, cheque_id INTEGER NOT NULL REFERENCES cheques(id),
    event_type TEXT NOT NULL, from_status TEXT, to_status TEXT, date_iso TEXT NOT NULL, user_id INTEGER,
    reason TEXT, document_id INTEGER REFERENCES documents(id), party_type TEXT, party_id INTEGER, note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS price_suggestions (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id),
    document_id INTEGER REFERENCES documents(id), old_store_price_rials INTEGER, new_store_price_rials INTEGER,
    old_site_price_rials INTEGER, new_site_price_rials INTEGER, reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_by INTEGER, decided_at TEXT);
  `);
  addMissingColumns(db, 'documents', {
    supplier_invoice_no: 'TEXT', invoice_date_iso: 'TEXT', received_date_iso: 'TEXT', due_date_iso: 'TEXT',
    payment_terms: 'TEXT', vat_rials: 'INTEGER NOT NULL DEFAULT 0', attachment_path: 'TEXT',
    finalized_at: 'TEXT', finalized_by: 'INTEGER', void_reason: 'TEXT', voided_at: 'TEXT', voided_by: 'INTEGER', payload_json: 'TEXT',
    moadian_tax_id: 'TEXT', moadian_status: 'TEXT',
  });
  addMissingColumns(db, 'document_lines', {
    unit_id: 'INTEGER', qty_base: 'INTEGER', invoiced_qty: 'INTEGER', received_qty: 'INTEGER',
    vat_rate_bp: 'INTEGER NOT NULL DEFAULT 0', vat_rials: 'INTEGER NOT NULL DEFAULT 0',
  });
  addMissingColumns(db, 'products', {
    preferred_supplier_id: 'INTEGER', safety_stock: 'INTEGER NOT NULL DEFAULT 0', price_alert_threshold_bp: 'INTEGER',
  });
  // ---- فاز ۳: همگام‌سازی سایت — سفارش‌های دریافتی و ستون‌های تلاش دوباره ----
  db.exec(`
  CREATE TABLE IF NOT EXISTS site_orders (
    id INTEGER PRIMARY KEY, site_order_id TEXT NOT NULL UNIQUE, site_event_id TEXT,
    site_seq INTEGER, site_version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','needs_decision','converted','cancelled','dismissed')),
    order_status TEXT, payment_status TEXT, customer_name TEXT, customer_phone TEXT, customer_address TEXT,
    customer_id INTEGER REFERENCES customers(id), document_id INTEGER REFERENCES documents(id),
    total_rials INTEGER NOT NULL DEFAULT 0, shipping_rials INTEGER NOT NULL DEFAULT 0, discount_rials INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL DEFAULT '{}', note TEXT, decision_reason TEXT,
    site_created_at TEXT, site_updated_at TEXT,
    received_at TEXT NOT NULL DEFAULT (datetime('now')), converted_at TEXT);
  CREATE INDEX IF NOT EXISTS idx_site_orders_status ON site_orders(status, site_seq);
  CREATE TABLE IF NOT EXISTS site_order_lines (
    id INTEGER PRIMARY KEY, site_order_id INTEGER NOT NULL REFERENCES site_orders(id),
    site_line_id TEXT NOT NULL, product_id INTEGER REFERENCES products(id),
    site_product_id TEXT, barcode TEXT, name TEXT, qty INTEGER NOT NULL CHECK(qty > 0),
    unit_price_rials INTEGER NOT NULL DEFAULT 0, total_rials INTEGER NOT NULL DEFAULT 0,
    UNIQUE(site_order_id, site_line_id));
  `);
  // ---- دریافت کاتالوگ سایت: دسته‌بندی‌ها و شناسه/مشخصات سایت روی کالا (افزایشی؛ دادهٔ قبلی حفظ می‌شود) ----
  db.exec(`
  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY, site_category_id TEXT UNIQUE, name TEXT NOT NULL,
    slug TEXT, sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, image_url TEXT);
  CREATE INDEX IF NOT EXISTS idx_categories_sort ON categories(active, sort_order, name);
  `);
  addMissingColumns(db, 'products', {
    site_product_id: 'TEXT', site_category_id: 'TEXT', site_slug: 'TEXT',
    site_stock_qty: 'INTEGER', site_image_url: 'TEXT', site_unit_label: 'TEXT',
    site_compare_at_price_rials: 'INTEGER', site_synced_at: 'TEXT',
    local_image_path: 'TEXT', image_source_url: 'TEXT',
  });
  db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_products_site_product_id ON products(site_product_id)
    WHERE site_product_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_products_site_category ON products(site_category_id);
  `);
  addMissingColumns(db, 'categories', { local_image_path: 'TEXT', image_source_url: 'TEXT' });
  // دسته‌بندی ستون واقعی کالا است، نه متن آزاد: category_id + مهاجرت کالاهای موجود.
  addMissingColumns(db, 'products', { category_id: 'INTEGER REFERENCES categories(id)' });
  db.exec(`
  INSERT INTO categories(name,sort_order,active)
    SELECT DISTINCT TRIM(category), 900, 1 FROM products
    WHERE category IS NOT NULL AND TRIM(category)<>''
      AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.name=TRIM(products.category));
  UPDATE products SET category_id=(SELECT c.id FROM categories c
      WHERE c.site_category_id IS NOT NULL AND c.site_category_id=products.site_category_id)
    WHERE site_category_id IS NOT NULL AND site_category_id<>'';
  UPDATE products SET category_id=(SELECT c.id FROM categories c WHERE c.name=TRIM(products.category))
    WHERE category_id IS NULL AND category IS NOT NULL AND TRIM(category)<>'';
  UPDATE products SET category=(SELECT c.name FROM categories c WHERE c.id=products.category_id)
    WHERE category_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_products_category_id ON products(category_id);
  `);
  // یادداشت و یادآوری با آلارم: زمان‌ها میلی‌ثانیهٔ epoch (ساعت محلی کاربر در رابط ساخته می‌شود).
  db.exec(`
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT,
    remind_at_ms INTEGER, snoozed_until_ms INTEGER, last_alarmed_at_ms INTEGER,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','done')),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')), done_at TEXT);
  CREATE INDEX IF NOT EXISTS idx_notes_status_remind ON notes(status, remind_at_ms);
  `);
  addMissingColumns(db, 'sync_events', { next_retry_at: 'TEXT' });
  addMissingColumns(db, 'documents', { site_order_id: 'TEXT' });
  // جلوگیری از ثبت دوبارهٔ یک فاکتور صندوق (دوبار زدن دکمه / شبکهٔ کند): هر سبد یک شناسهٔ یکتا دارد.
  db.exec(`CREATE TABLE IF NOT EXISTS sale_requests (request_id TEXT PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')));`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_site_order ON documents(site_order_id)
    WHERE site_order_id IS NOT NULL;`);
  addMissingColumns(db, 'bank_accounts', { bank_id: 'INTEGER', branch_name: 'TEXT', branch_code: 'TEXT', iban: 'TEXT', account_holder: 'TEXT' });
  addMissingColumns(db, 'payments', { cheque_id: 'INTEGER', status: "TEXT NOT NULL DEFAULT 'posted'", created_by: 'INTEGER', created_at: 'TEXT' });
  addMissingColumns(db, 'cheques', {
    direction: "TEXT NOT NULL DEFAULT 'payable'", leaf_id: 'INTEGER', bank_id: 'INTEGER', branch_name: 'TEXT',
    account_number: 'TEXT', account_holder: 'TEXT', series: 'TEXT', sayad_id: 'TEXT', issue_date_iso: 'TEXT',
    beneficiary_name: 'TEXT', purpose: 'TEXT', attachment_path: 'TEXT', bounce_reason: 'TEXT',
  });
  // بازسازی جدول‌های قدیمی که CHECK محدود دارند (وضعیت سند/چک و روش پرداخت).
  rebuildIfCheckMissing(db, 'documents', "'permanent'");
  rebuildIfCheckMissing(db, 'cheques', "'received'");
  rebuildIfCheckMissing(db, 'payments', "'offset'");
  relaxChequeNumberUnique(db);
  db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_supplier_invoice ON documents(party_id, supplier_invoice_no)
    WHERE doc_type='purchase' AND supplier_invoice_no IS NOT NULL AND status <> 'void';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_cheque_sayad ON cheques(sayad_id) WHERE sayad_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_cheque_payable_number ON cheques(bank_account_id, cheque_number) WHERE direction='payable';
  CREATE INDEX IF NOT EXISTS idx_docs_party ON documents(party_type, party_id, date_iso);
  CREATE INDEX IF NOT EXISTS idx_docs_due ON documents(due_date_iso) WHERE status='posted';
  CREATE INDEX IF NOT EXISTS idx_lines_product ON document_lines(product_id);
  CREATE INDEX IF NOT EXISTS idx_moves_product ON stock_movements(product_id, id);
  CREATE INDEX IF NOT EXISTS idx_cheques_due ON cheques(status, due_date_iso);
  CREATE INDEX IF NOT EXISTS idx_payments_party ON payments(party_type, party_id, date_iso);
  UPDATE document_lines SET qty_base=qty WHERE qty_base IS NULL;
  INSERT OR IGNORE INTO product_barcodes(product_id, barcode) SELECT id, barcode FROM products WHERE barcode IS NOT NULL AND barcode<>'';
  INSERT OR IGNORE INTO payment_allocations(payment_id, document_id, amount_rials)
    SELECT p.id, p.document_id, p.amount_rials FROM payments p JOIN documents d ON d.id=p.document_id
    WHERE p.document_id IS NOT NULL AND d.doc_type IN ('purchase','sale');
  `);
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
    ['1060', 'اسناد دریافتنی (چک مشتری)', 'asset', 'customer'],
    ['2040', 'اعتبار مالیات بر ارزش افزوده خرید', 'asset', null],
  ];
  const ins = db.prepare('INSERT OR IGNORE INTO accounts(code,name,kind,tafzili_type) VALUES (?,?,?,?)');
  for (const a of accounts) ins.run(...a);
  db.prepare("INSERT OR IGNORE INTO users(id,name,role) VALUES (1,'کاربر ۱ (صاحب کار)','owner'),(2,'کاربر ۲ (صاحب کار)','owner')").run();
  // فقط صندوق نقدی پیش‌فرض است؛ حساب بانکی را خود کاربر می‌سازد (بانک اول/دوم حذف شدند).
  db.prepare("INSERT OR IGNORE INTO bank_accounts(id,name,kind) VALUES (3,'صندوق نقدی','cash')").run();
  // حذف امن حساب‌های جای‌نگهدار قدیمی: بی‌استفاده حذف، استفاده‌شده فقط غیرفعال (سندها دست نمی‌خورند).
  for (const ph of db.prepare("SELECT id FROM bank_accounts WHERE kind='bank' AND name IN ('بانک اول','بانک دوم')").all() as any[]) {
    const used = (db.prepare(`SELECT
      (SELECT COUNT(*) FROM payments WHERE bank_account_id=?) +
      (SELECT COUNT(*) FROM cheques WHERE bank_account_id=?) +
      (SELECT COUNT(*) FROM cheque_books WHERE bank_account_id=?) +
      (SELECT COUNT(*) FROM journal_lines WHERE tafzili_type='bank' AND tafzili_id=?) AS n`).get(ph.id, ph.id, ph.id, ph.id) as any).n;
    if (Number(used) === 0) db.prepare('DELETE FROM bank_accounts WHERE id=?').run(ph.id);
    else db.prepare('UPDATE bank_accounts SET active=0 WHERE id=?').run(ph.id);
  }
  // نقش‌های پیش‌فرض + مجوزها؛ فقط وقتی نقش تازه ساخته می‌شود مجوز کاشته می‌شود تا ویرایش مدیر برگردد.
  const insRole = db.prepare('INSERT OR IGNORE INTO roles(key,name,description,is_system) VALUES (?,?,?,1)');
  const insPerm = db.prepare('INSERT OR IGNORE INTO role_permissions(role_id,module,action) VALUES (?,?,?)');
  for (const r of DEFAULT_ROLES) {
    const res = insRole.run(r.key, r.name, r.description);
    const roleId = Number((db.prepare('SELECT id FROM roles WHERE key=?').get(r.key) as any).id);
    if (Number(res.changes) > 0)
      for (const k of flattenPermissions(r.permissions)) { const [m, a] = k.split('.'); insPerm.run(roleId, m, a); }
  }
  // نام تازهٔ نقش مالک؛ فقط اگر مدیر نام پیش‌فرض قبلی را عوض نکرده باشد.
  db.prepare("UPDATE roles SET name='مالک سیستم' WHERE key='system_admin' AND name='مدیر سیستم'").run();
  // مجوزهای حساس برای نقش‌های پیش‌فرضِ موجود، فقط یک بار (ویرایش بعدی مدیر برگردانده نمی‌شود).
  const rbacMarker = db.prepare("SELECT value FROM settings WHERE key='rbac_sensitive_v1'").get() as any;
  if (!rbacMarker) {
    for (const r of DEFAULT_ROLES) {
      const row = db.prepare('SELECT id FROM roles WHERE key=?').get(r.key) as any;
      if (row) for (const k of (r.permissions.sensitive ?? [])) insPerm.run(row.id, 'sensitive', k);
    }
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('rbac_sensitive_v1','1')").run();
  }
  // کاربران قبلی: نام کاربری و نقش تازه از روی نقش قدیمی؛ نام نمایشی همان قبلی می‌ماند.
  const legacyUsers = db.prepare('SELECT id, role, username, role_id FROM users').all() as any[];
  for (const u of legacyUsers) {
    const roleId = Number((db.prepare('SELECT id FROM roles WHERE key=?').get(legacyRoleKey(u.role)) as any).id);
    db.prepare('UPDATE users SET username=COALESCE(username,?), role_id=COALESCE(role_id,?) WHERE id=?')
      .run('user' + u.id, roleId, u.id);
  }

  const settings: [string, string][] = [
    ['schema_version', '2'], ['price_alert_threshold_bp', '500'], ['cheque_reminder_days', '3'],
    ['safety_stock_default', '2'], ['vat_default_bp', '0'], ['auto_lock_minutes', '0'],
    // همگام‌سازی سایت: پیش‌فرض غیرفعال؛ کلید API فقط وقتی کاربر وارد کند ساخته می‌شود.
    ['sync_enabled', '0'], ['sync_base_url', ''], ['sync_cursor', '0'],
    ['sync_last_at', ''], ['sync_last_status', ''], ['sync_last_error', ''], ['sync_last_error_kind', ''],
    ['sync_catalog_last_at', ''], ['sync_catalog_last_result', ''],
  ];
  const insS = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)');
  for (const [k, v] of settings) insS.run(k, v);
  const units: [string, string, number][] = [
    ['عدد', 'count', 1], ['گرم', 'weight', 1], ['کیلوگرم', 'weight', 1000],
    ['بسته', 'pack', 1], ['کارتن', 'pack', 1],
  ];
  const insU = db.prepare('INSERT OR IGNORE INTO units(name,kind,base_factor) VALUES (?,?,?)');
  for (const u of units) insU.run(...u);
  // بانک‌های مرجع؛ ادغام‌شده‌ها غیرفعال‌اند تا چک قدیمی قابل ثبت باشد ولی در انتخاب تازه نیایند.
  const banks: [string, string, number, string | null][] = [
    ['ملی ایران', 'state', 1, null], ['سپه', 'state', 1, null], ['صادرات ایران', 'state', 1, null],
    ['تجارت', 'state', 1, null], ['ملت', 'state', 1, null], ['رفاه کارگران', 'state', 1, null],
    ['مسکن', 'state', 1, null], ['کشاورزی', 'state', 1, null], ['توسعه صادرات ایران', 'state', 1, null],
    ['توسعه تعاون', 'state', 1, null], ['صنعت و معدن', 'state', 1, null], ['پست بانک ایران', 'state', 1, null],
    ['پارسیان', 'private', 1, null], ['پاسارگاد', 'private', 1, null], ['اقتصاد نوین', 'private', 1, null],
    ['سامان', 'private', 1, null], ['کارآفرین', 'private', 1, null], ['سینا', 'private', 1, null],
    ['شهر', 'private', 1, null], ['دی', 'private', 1, null], ['سرمایه', 'private', 1, null],
    ['گردشگری', 'private', 1, null], ['ایران زمین', 'private', 1, null], ['خاورمیانه', 'private', 1, null],
    ['ایران و ونزوئلا', 'private', 1, null], ['مهر ایران', 'qard', 1, null], ['قرض‌الحسنه رسالت', 'qard', 1, null],
    ['مؤسسه اعتباری ملل', 'credit', 1, null],
    ['انصار', 'private', 0, 'سپه'], ['حکمت ایرانیان', 'private', 0, 'سپه'], ['قوامین', 'private', 0, 'سپه'],
    ['مهر اقتصاد', 'credit', 0, 'سپه'], ['مؤسسه اعتباری کوثر', 'credit', 0, 'سپه'],
    ['آینده', 'private', 0, 'ملی ایران'], ['مؤسسه اعتباری نور', 'credit', 0, 'ملی ایران'],
    ['مؤسسه اعتباری عسکریه', 'credit', 0, null],
  ];
  const insB = db.prepare('INSERT OR IGNORE INTO banks(name,kind,active,sort_order) VALUES (?,?,?,?)');
  banks.forEach(([name, kind, active], i) => insB.run(name, kind, active, i + 1));
  const updB = db.prepare('UPDATE banks SET merged_into_id=(SELECT id FROM banks WHERE name=?) WHERE name=? AND merged_into_id IS NULL');
  for (const [name, , , into] of banks) if (into) updB.run(into, name);
}

/** سرفصل استاندارد چهارسطحی، حساب‌های پیش‌فرض، دسته‌های هزینه و تفصیلی اشخاص (مرحلهٔ ۱ استانداردسازی).
 * افزایشی است: هیچ ردیف دفتر یا سندی تغییر نمی‌کند؛ ۱۹ حساب قدیمی با همان کد زیر درخت می‌روند.
 * ساختار حساب‌های قدیمی فقط بار اول (وقتی level خالی است) پر می‌شود تا ویرایش‌های بعدی کاربر حفظ شود. */
function seedChart(db: Db): void {
  addMissingColumns(db, 'accounts', {
    level: 'INTEGER', parent_code: 'TEXT', nature: "TEXT NOT NULL DEFAULT 'both'", statement: "TEXT NOT NULL DEFAULT 'balance'",
    active: 'INTEGER NOT NULL DEFAULT 1', is_system: 'INTEGER NOT NULL DEFAULT 0', sort_order: 'INTEGER NOT NULL DEFAULT 0',
    statement_line: 'TEXT',
  });
  addMissingColumns(db, 'journal_lines', { description: 'TEXT' });
  addMissingColumns(db, 'expenses', { expense_category_id: 'INTEGER' });
  db.exec(`
  CREATE TABLE IF NOT EXISTS account_defaults (role TEXT PRIMARY KEY, account_code TEXT NOT NULL REFERENCES accounts(code),
    locked INTEGER NOT NULL DEFAULT 0, updated_at TEXT, updated_by INTEGER);
  CREATE TABLE IF NOT EXISTS expense_categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
    account_code TEXT NOT NULL REFERENCES accounts(code), active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS tafzili_persons (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'other' CHECK(kind IN ('employee','owner','other')), national_id TEXT, phone TEXT,
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE INDEX IF NOT EXISTS idx_accounts_parent ON accounts(parent_code);
  CREATE INDEX IF NOT EXISTS idx_jl_account ON journal_lines(account_code, tafzili_type, tafzili_id);
  `);
  const legacy = new Set(LEGACY_ACCOUNT_CODES);
  const roleCodes = new Set(ACCOUNT_ROLES.map(r => r.code));
  const ins = db.prepare(`INSERT OR IGNORE INTO accounts(code,name,kind,tafzili_type,level,parent_code,nature,statement,active,is_system,sort_order)
    VALUES (?,?,?,?,?,?,?,?,1,?,?)`);
  const fill = db.prepare(`UPDATE accounts SET level=?, parent_code=?, nature=?, statement=?, is_system=?, sort_order=? WHERE code=? AND level IS NULL`);
  STANDARD_CHART.forEach((n, i) => {
    const sys = legacy.has(n.code) || roleCodes.has(n.code) || n.level < 3 ? 1 : 0;
    ins.run(n.code, n.name, n.kind, n.tafzili ?? null, n.level, parentCodeOf(n.code), n.nature, n.statement, sys, i);
    fill.run(n.level, parentCodeOf(n.code), n.nature, n.statement, sys, i, n.code);
  });
  // ۴۰۲۰ از v0.43.9 فقط برگشت از فروش است (تخفیف در ۴۰۲۵)؛ فقط نام پیش‌فرض عوض می‌شود، نام دلخواه مدیر نه.
  db.prepare("UPDATE accounts SET name='برگشت از فروش' WHERE code='4020' AND name='برگشت از فروش و تخفیفات'").run();
  // نام قدیمی «هزینه‌ها» برای ۶۰۱۰ گمراه‌کننده است (حالا هر هزینه حساب خودش را دارد).
  db.prepare("UPDATE accounts SET name='سایر هزینه‌ها' WHERE code='6010' AND name='هزینه‌ها'").run();
  // هر حساب دیگری که بدون سطح مانده (ساخته‌شده خارج از سرفصل)، از روی کد جای خودش را می‌گیرد.
  for (const a of db.prepare('SELECT code FROM accounts WHERE level IS NULL').all() as any[]) {
    const lvl = levelOfCode(String(a.code));
    if (lvl) db.prepare('UPDATE accounts SET level=?, parent_code=? WHERE code=?').run(lvl, parentCodeOf(String(a.code)), a.code);
  }
  // خط صورت مالی هر حساب؛ فقط جایی که خالی است (انتخاب مدیر حفظ می‌شود).
  for (const a of db.prepare('SELECT code FROM accounts WHERE statement_line IS NULL').all() as any[])
    db.prepare('UPDATE accounts SET statement_line=? WHERE code=?').run(statementLineFor(String(a.code)), a.code);
  db.exec('CREATE INDEX IF NOT EXISTS idx_je_date ON journal_entries(date_iso, id)');
  // سرعت روی دادهٔ زیاد (چکاپ سلامت، دفاتر، برگشت سند)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_jl_entry ON journal_lines(entry_id);
    CREATE INDEX IF NOT EXISTS idx_je_doc ON journal_entries(document_id);
    CREATE INDEX IF NOT EXISTS idx_docs_type_date ON documents(doc_type, date_iso);
    CREATE INDEX IF NOT EXISTS idx_docs_date ON documents(date_iso, status);
    CREATE INDEX IF NOT EXISTS idx_cheques_doc ON cheques(document_id);`);
  const insDef = db.prepare('INSERT OR IGNORE INTO account_defaults(role,account_code,locked) VALUES (?,?,?)');
  for (const r of ACCOUNT_ROLES) insDef.run(r.role, r.code, r.locked ? 1 : 0);
  const insCat = db.prepare('INSERT OR IGNORE INTO expense_categories(name,account_code,sort_order) VALUES (?,?,?)');
  EXPENSE_CATEGORY_SEED.forEach((c, i) => insCat.run(c.name, c.code, i));
  // دسته‌های متنی هزینه‌های قبلی هم به جدول می‌آیند (فقط برای هزینه‌های آینده؛ سند قبلی دست نمی‌خورد).
  for (const r of db.prepare("SELECT DISTINCT TRIM(category) c FROM expenses WHERE category IS NOT NULL AND TRIM(category)<>''").all() as any[])
    insCat.run(String(r.c), guessExpenseAccount(String(r.c)), 500);
}

/** مجوزهای حساس تازهٔ سال مالی فقط یک بار به نقش‌های سیستمی‌ای داده می‌شود که در پیش‌فرض دارند؛
 * بعد از آن تصمیم مدیر (حذف یا دادن) حفظ می‌شود. */
function grantFiscalPermissionsOnce(db: Db): void {
  const done = db.prepare("SELECT value FROM settings WHERE key='perm_seed_fiscal'").get() as any;
  if (done?.value === '1') return;
  const ins = db.prepare("INSERT OR IGNORE INTO role_permissions(role_id,module,action) VALUES (?,'sensitive',?)");
  for (const r of DEFAULT_ROLES) {
    const role = db.prepare('SELECT id FROM roles WHERE key=?').get(r.key) as any;
    if (!role) continue;
    for (const k of ['lock_period', 'close_fiscal_year'])
      if ((r.permissions as any).sensitive?.includes(k)) ins.run(role.id, k);
  }
  db.prepare("INSERT INTO settings(key,value) VALUES ('perm_seed_fiscal','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
}
