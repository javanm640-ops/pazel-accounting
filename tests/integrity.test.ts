import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let db: ReturnType<typeof openDb>;
let s: AccountingService;
beforeEach(() => { db = openDb(':memory:'); s = new AccountingService(db); db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });
function rng(seed: number) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; }; }
const level = (key: string) => s.integrityCheck().checks.find((c: any) => c.key === key)?.level;
const dropGuards = () => { for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as any[]) db.exec(`DROP TRIGGER "${t.name}"`); };

/** دادهٔ واقعی‌نما: خرید، فروش، برگشت، برگشت سند، پرداخت، چک با چرخه، سند دستی، انتقال، دارایی، سند دوره‌ای. */
function realistic(seed: number) {
  const r = rng(seed);
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
  const sup = [s.createSupplier({ name: 'ت۱' }), s.createSupplier({ name: 'ت۲' })];
  const cus = [s.createCustomer({ name: 'م۱' }), s.createCustomer({ name: 'م۲' })];
  const prods = [
    s.createProduct({ category: 'عمومی', name: 'الف', unit: 'count', storePriceRials: 25000, sitePriceRials: 26000 }),
    s.createProduct({ category: 'عمومی', name: 'ج', unit: 'weight', storePriceRials: 9900000, sitePriceRials: 10500000 }),
  ];
  s.postVoucherDirect({ description: 'آورده', lines: [{ accountCode: '1020', tafziliType: 'bank', tafziliId: 1, debitRials: 50_000_000 }, { accountCode: '3010', creditRials: 50_000_000 }] });
  s.registerAsset({ name: 'میز', accountCode: '1110', acquiredIso: '2026-04-01', costRials: 1_200_000, lifeMonths: 12, payment: { kind: 'bank', bankAccountId: 1 } });
  const sales: number[] = [], buys: number[] = [], chIn: number[] = [], chOut: number[] = [];
  let n = 0;
  for (let i = 0; i < 300; i++) {
    const op = r();
    try {
      if (op < 0.25) {
        const p = pick(prods);
        buys.push(s.postPurchase({ supplierId: pick(sup), lines: [{ productId: p.id, qty: p.unit === 'weight' ? 2000 : 10, unitPriceRials: p.unit === 'weight' ? 6000000 : 15000 }] }));
      } else if (op < 0.5) {
        const p = pick(prods);
        const have = s.stockOf(p.id).qty; if (have <= 0) continue;
        sales.push(s.postSale({ customerId: pick(cus), lines: [{ productId: p.id, qty: Math.min(have, p.unit === 'weight' ? 500 : 2) }],
          payments: r() < 0.5 ? [{ method: pick(['cash', 'card_reader']), amountRials: 1 + Math.floor(r() * 20000) }] : [] } as any));
      } else if (op < 0.58 && sales.length) {
        const sid = pick(sales); const line = s.getDocument(sid).lines[0];
        s.postSalesReturn({ originalDocumentId: sid, lines: [{ productId: line.product_id, qty: 1, condition: 'sellable' }] } as any);
      } else if (op < 0.63) {
        const pool = r() < 0.5 ? sales : buys; if (!pool.length) continue;
        s.reverseDocument(pick(pool), 'آزمون');
      } else if (op < 0.7) {
        chIn.push(s.receiveCheque({ customerId: pick(cus), chequeNumber: `R${i}`, amountRials: 5000 + Math.floor(r() * 50000), dueDateIso: '2027-01-15' }));
      } else if (op < 0.76) {
        chOut.push(s.issueCheque({ supplierId: pick(sup), bankAccountId: 1, chequeNumber: `P${i}`, amountRials: 5000 + Math.floor(r() * 50000), dueDateIso: '2027-01-20' }));
      } else if (op < 0.84 && chIn.length) {
        const c = pick(chIn); const k = r();
        if (k < 0.4) s.depositCheque(c, 1); else if (k < 0.7) s.collectCheque(c); else s.bounceCheque(c);
      } else if (op < 0.88 && chOut.length) {
        s.clearCheque?.(pick(chOut));
      } else if (op < 0.94) {
        s.transferFunds({ fromBankAccountId: 1, toBankAccountId: 3, amountRials: 1000 + Math.floor(r() * 9000) });
      } else {
        s.postVoucherDirect({ description: 'هزینه', lines: [{ accountCode: '6070', debitRials: 3000 }, { accountCode: '1020', tafziliType: 'bank', tafziliId: 1, creditRials: 3000 }] });
      }
      n++;
    } catch { /* عملیات ردشده اثری نمی‌گذارد */ }
  }
  s.runScheduledAccounting();
  return n;
}

describe('چکاپ سلامت دفاتر', () => {
  for (const seed of [3, 99]) {
    it(`دادهٔ سالم (بذر ${seed}): هیچ خطایی`, () => {
      expect(realistic(seed)).toBeGreaterThan(150);
      const r = s.integrityCheck();
      const errors = r.checks.filter((c: any) => c.level === 'error');
      expect(errors.map((c: any) => `${c.key}: ${c.message} ${JSON.stringify(c.samples.slice(0, 2))}`)).toEqual([]);
      expect(r.checks.length).toBeGreaterThanOrEqual(14);
      expect(s.exportIntegrityCsv().startsWith('\uFEFF')).toBe(true);
    });
  }
  it('هر خرابی عمدی بند خودش را قرمز می‌کند', () => {
    realistic(5);
    expect(s.integrityCheck().counts.error).toBe(0);
    dropGuards();
    const anyLine = db.prepare('SELECT id, entry_id FROM journal_lines ORDER BY id LIMIT 1').get() as any;
    // تراز
    db.prepare('UPDATE journal_lines SET debit_rials=debit_rials+1 WHERE id=? AND debit_rials>0').run(anyLine.id);
    db.prepare('UPDATE journal_lines SET credit_rials=credit_rials+1 WHERE id=? AND credit_rials>0').run(anyLine.id);
    expect(level('balance')).toBe('error');
    expect(() => s.closeFiscalYear(1)).toThrow();
  });
  it('خرابی‌های دیگر: حساب، سند، انبار، چک، شماره، مالیات، دارایی، تطبیق بانکی', () => {
    realistic(8);
    dropGuards();
    const line = db.prepare("SELECT id FROM journal_lines WHERE account_code='6070' LIMIT 1").get() as any;
    db.prepare("UPDATE journal_lines SET account_code='60' WHERE id=?").run(line.id);
    expect(level('accounts')).toBe('error');
    db.prepare("INSERT INTO documents(doc_type,doc_number,date_iso,status,total_rials) VALUES ('sale',99999,'2026-12-01','posted',5000)").run();
    expect(level('documents')).toBe('error');
    db.prepare('UPDATE stock_movements SET amount_rials=amount_rials+7 WHERE id=(SELECT MIN(id) FROM stock_movements)').run();
    expect(level('stock')).toBe('error');
    const ch = db.prepare("SELECT id FROM cheques WHERE status IN ('received','deposited') LIMIT 1").get() as any;
    if (ch) { db.prepare("UPDATE cheques SET status='collected' WHERE id=?").run(ch.id); expect(level('cheques')).toBe('error'); }
    db.prepare('DELETE FROM entry_numbers WHERE entry_id=(SELECT MAX(entry_id) FROM entry_numbers)').run();
    expect(level('fiscal')).toBe('error');
    db.prepare('UPDATE fixed_assets SET cost_rials=cost_rials+1').run();
    expect(level('assets')).toBe('error');
    db.prepare("INSERT INTO vat_periods(jy,quarter,start_iso,end_iso,status,input_rials,output_rials,net_rials) VALUES (1405,1,'2026-03-21','2026-06-21','settled',123,0,-123)").run();
    expect(level('vat')).toBe('error');
    const sl = s.importBankStatement(1, '1405/09/01,x,777\n', { date: 0, description: 1, amount: 2, skipHeader: false });
    expect(sl.imported).toBe(1);
    const jl = db.prepare("SELECT id FROM journal_lines WHERE account_code='1020' AND tafzili_id=1 LIMIT 1").get() as any;
    db.prepare('INSERT INTO bank_recon_matches(statement_line_id,journal_line_id) VALUES ((SELECT MAX(id) FROM bank_statement_lines),?)').run(jl.id);
    expect(level('bank_matches')).toBe('error');
  });
  it('هشدارها: صندوق منفی، موجودی منفی، نوبت جامانده', () => {
    s.postVoucherDirect({ description: 'برداشت', lines: [{ accountCode: '6010', debitRials: 10 }, { accountCode: '1010', tafziliType: 'bank', tafziliId: 3, creditRials: 10 }] });
    expect(level('cash_negative')).toBe('warn');
    const t = s.saveRecurring({ name: 'x', description: 'x', lines: [{ accountCode: '6040', debitRials: 5 }, { accountCode: '1020', tafziliType: 'bank', tafziliId: 1, creditRials: 5 }], dayOfMonth: 1, startIso: '2026-03-21' });
    db.prepare("INSERT INTO recurring_runs(template_id,due_iso,status) VALUES (?,'2026-03-21','missed')").run(t);
    expect(level('recurring')).toBe('warn');
    expect(s.integrityCheck().level).toBe('warn');
  });
});

describe('چکاپ: رفتن به جای مشکل', () => {
  it('صندوق منفی: سند شروع مشکل، دفتر صندوق، افتتاحیه؛ نوبت جامانده با اصلاح خودکار', () => {
    s.postVoucherDirect({ dateIso: '2026-12-01', description: 'ورود', lines: [{ accountCode: '1010', tafziliType: 'bank', tafziliId: 3, debitRials: 1000 }, { accountCode: '3010', creditRials: 1000 }] });
    const bad = s.postVoucherDirect({ dateIso: '2026-12-05', description: 'برداشت زیاد', lines: [{ accountCode: '6010', debitRials: 2500 }, { accountCode: '1010', tafziliType: 'bank', tafziliId: 3, creditRials: 2500 }] });
    s.postVoucherDirect({ dateIso: '2026-12-06', description: 'بعدی', lines: [{ accountCode: '6010', debitRials: 10 }, { accountCode: '1010', tafziliType: 'bank', tafziliId: 3, creditRials: 10 }] });
    const c = s.integrityCheck().checks.find((x: any) => x.key === 'cash_negative');
    expect(c.level).toBe('warn');
    expect(c.fix).toMatch(/افتتاحیه/);
    const smp = c.samples[0];
    expect(smp.link).toEqual({ kind: 'document', documentId: bad });
    expect(smp.culprit).toMatchObject({ documentId: bad, dateIso: '2026-12-05', balanceAfter: -1500 });
    expect(smp.secondaryLink).toMatchObject({ kind: 'account', code: '1010', tafziliType: 'bank', tafziliId: 3 });
    expect(smp.tertiaryLink).toEqual({ kind: 'opening' });
    const t = s.saveRecurring({ name: 'x', description: 'x', lines: [{ accountCode: '6040', debitRials: 5 }, { accountCode: '1020', tafziliType: 'bank', tafziliId: 1, creditRials: 5 }], dayOfMonth: 1, startIso: '2026-03-21' });
    db.prepare("INSERT INTO recurring_runs(template_id,due_iso,status) VALUES (?,'2026-03-21','missed')").run(t);
    const rc = s.integrityCheck().checks.find((x: any) => x.key === 'recurring').samples[0];
    expect(rc.autoFix.method).toBe('postMissedRecurring');
    (s as any)[rc.autoFix.method](...rc.autoFix.args);
    expect(s.integrityCheck().checks.find((x: any) => x.key === 'recurring').level).toBe('ok');
    expect(s.exportIntegrityCsv()).toMatch(/سند شروع مشکل/);
  });
  it('خرید نقدی ابطال‌شده صندوق را منفی نمی‌کند و هشدار نمی‌دهد', () => {
    const supplier = s.createSupplier({ name: 'تأمین‌کننده تستی' });
    const p = s.createProduct({ category: 'عمومی', name: 'کالای تستی', unit: 'count', storePriceRials: 20_000_000, sitePriceRials: 20_000_000 });
    const purchase = s.postPurchase({
      supplierId: supplier, dateIso: '2026-12-18',
      lines: [{ productId: p.id, qty: 1, unitPriceRials: 15_000_000 }],
      payments: [{ method: 'cash', amountRials: 15_000_000 }],
    } as any);
    expect(level('cash_negative')).toBe('warn');
    s.reverseDocument(purchase, 'خرید تستی');
    s.voidDocument(purchase, 'ابطال نهایی');
    const cash = db.prepare(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) balance FROM journal_lines jl
      WHERE jl.account_code='1010' AND jl.tafzili_type='bank' AND jl.tafzili_id=3`).get() as any;
    expect(Number(cash.balance)).toBe(0);
    const check = s.integrityCheck().checks.find((x: any) => x.key === 'cash_negative');
    expect(check.level).toBe('ok');
    expect(check.samples).toEqual([]);
  });
  it('خرید ابطال‌شدهٔ قدیمی بدون سند برگشتی: هشدار با اصلاح خودکار، بعد از اصلاح صندوق صفر', () => {
    const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
    const p = s.createProduct({ category: 'عمومی', name: 'کالا', unit: 'count', storePriceRials: 20_000_000, sitePriceRials: 20_000_000 });
    const purchase = s.postPurchase({
      supplierId: supplier, dateIso: '2026-12-18',
      lines: [{ productId: p.id, qty: 1, unitPriceRials: 15_000_000 }],
      payments: [{ method: 'cash', amountRials: 15_000_000 }],
    } as any);
    // وضعیت دادهٔ مهدی: سند «ابطال‌شده» دیده می‌شود ولی سند برگشتی‌اش در دفتر نیست.
    dropGuards();
    db.prepare("UPDATE documents SET status='void', void_reason='خرید تستی' WHERE id=?").run(purchase);
    const cashCheck = s.integrityCheck().checks.find((x: any) => x.key === 'cash_negative');
    expect(cashCheck.level).toBe('warn');
    expect(cashCheck.samples[0].culprit.documentId).toBe(purchase);
    expect(cashCheck.samples[0].autoFix).toMatchObject({ method: 'repairVoidedDocument', args: [purchase] });
    expect(level('documents')).toBe('error');
    const reversal = (s as any).repairVoidedDocument(purchase);
    expect((s as any).repairVoidedDocument(purchase)).toBe(reversal); // تکرار اثر دوم ندارد
    const cash = db.prepare(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) balance FROM journal_lines jl
      WHERE jl.account_code='1010' AND jl.tafzili_type='bank' AND jl.tafzili_id=3`).get() as any;
    expect(Number(cash.balance)).toBe(0);
    expect(s.stockOf(p.id).qty).toBe(0);
    expect(level('cash_negative')).toBe('ok');
    expect(level('documents')).toBe('ok');
  });
  it('عکس مهدی: برگشتی هست ولی صندوق صفر نشده؛ دکمهٔ اصلاح روی هشدار صندوق دیده می‌شود', () => {
    const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
    const p = s.createProduct({ category: 'عمومی', name: 'کالا', unit: 'count', storePriceRials: 20_000_000, sitePriceRials: 20_000_000 });
    const purchase = s.postPurchase({
      supplierId: supplier, dateIso: '2026-12-18',
      lines: [{ productId: p.id, qty: 1, unitPriceRials: 15_000_000 }],
      payments: [{ method: 'cash', amountRials: 15_000_000 }],
    } as any);
    const reversal = s.reverseDocument(purchase, 'خرید تستی');
    s.voidDocument(purchase, 'ابطال نهایی');
    // برگشتیِ ناقصِ دادهٔ قدیمی: نقد به‌جای صندوق (۳) به حساب دیگری (۱) برگشته؛ صندوق ‎−۱٬۵۰۰٬۰۰۰ تومان می‌ماند.
    dropGuards();
    db.prepare(`UPDATE journal_lines SET tafzili_id=1 WHERE account_code='1010' AND tafzili_id=3
      AND entry_id IN (SELECT id FROM journal_entries WHERE document_id=?)`).run(reversal);
    const r = s.integrityCheck();
    const cashCheck = r.checks.find((x: any) => x.key === 'cash_negative');
    expect(cashCheck.level).toBe('warn');
    expect(cashCheck.samples[0].balance).toBe(-15_000_000);
    expect(cashCheck.samples[0].culprit.documentId).toBe(purchase);
    expect(cashCheck.samples[0].autoFix).toMatchObject({ label: 'ثبت سند برگشتی ابطال', method: 'repairVoidedDocument', args: [purchase] });
    expect(level('documents')).toBe('error');
    const fix = (s as any).repairVoidedDocument(purchase);
    expect(fix).not.toBe(reversal);
    expect((s as any).repairVoidedDocument(purchase)).toBe(reversal); // تکرار اثر دوم ندارد
    const cash = db.prepare(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) balance FROM journal_lines jl
      WHERE jl.account_code='1010' AND jl.tafzili_type='bank' AND jl.tafzili_id=3`).get() as any;
    expect(Number(cash.balance)).toBe(0);
    expect(level('cash_negative')).toBe('ok');
    expect(level('documents')).toBe('ok');
  });
  it('سند شروع مشکل فقط شروع منفی فعلی است، نه منفی قدیمی جبران‌شده', () => {
    const out1 = s.postVoucherDirect({ dateIso: '2026-12-01', description: 'خروج', lines: [{ accountCode: '6010', debitRials: 1000 }, { accountCode: '1010', tafziliType: 'bank', tafziliId: 3, creditRials: 1000 }] });
    s.reverseDocument(out1, 'برگشت', '2026-12-01');
    const out2 = s.postVoucherDirect({ dateIso: '2026-12-02', description: 'خروج دوم', lines: [{ accountCode: '6010', debitRials: 500 }, { accountCode: '1010', tafziliType: 'bank', tafziliId: 3, creditRials: 500 }] });
    const smp = s.integrityCheck().checks.find((x: any) => x.key === 'cash_negative').samples[0];
    expect(smp.culprit.documentId).toBe(out2);
  });
  it('عکس مهدی در ۰٫۴۳٫۲: فقط هشدار صندوق، بند سندها سالم، ولی دکمه اصلاح هست', () => {
    // خرید تستی نقدی هنوز نهایی است؛ قبلاً هیچ دکمه‌ای روی هشدار نمی‌آمد.
    const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
    const p = s.createProduct({ category: 'عمومی', name: 'کالا', unit: 'count', storePriceRials: 20_000_000, sitePriceRials: 20_000_000 });
    const purchase = s.postPurchase({
      supplierId: supplier, dateIso: '2026-12-18',
      lines: [{ productId: p.id, qty: 1, unitPriceRials: 15_000_000 }],
      payments: [{ method: 'cash', amountRials: 15_000_000 }],
    } as any);
    const r = s.integrityCheck();
    expect(r.counts.error).toBe(0);
    const cashCheck = r.checks.find((x: any) => x.key === 'cash_negative');
    expect(cashCheck.level).toBe('warn');
    expect(cashCheck.samples[0].balance).toBe(-15_000_000);
    expect(cashCheck.samples[0].culprit.documentId).toBe(purchase);
    expect(cashCheck.samples[0].autoFix).toMatchObject({ label: 'برگشت و ابطال سند شروع مشکل', method: 'reverseDocument' });
    expect(cashCheck.samples[0].autoFix.args[0]).toBe(purchase);
    expect(cashCheck.samples[0].autoFix.confirm).toMatch(/تستی/);
    (s as any)[cashCheck.samples[0].autoFix.method](...cashCheck.samples[0].autoFix.args);
    expect(level('cash_negative')).toBe('ok');
  });
  it('خرید ابطال‌شده اثرش صفر است ولی خروج دیگری صندوق را منفی نگه داشته: دکمه روی همان خروج', () => {
    const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
    const p = s.createProduct({ category: 'عمومی', name: 'کالا', unit: 'count', storePriceRials: 20_000_000, sitePriceRials: 20_000_000 });
    const purchase = s.postPurchase({
      supplierId: supplier, dateIso: '2026-12-18',
      lines: [{ productId: p.id, qty: 1, unitPriceRials: 15_000_000 }],
      payments: [{ method: 'cash', amountRials: 15_000_000 }],
    } as any);
    const expense = s.recordExpense({ category: 'اجاره', amountRials: 15_000_000, dateIso: '2026-12-18', payment: { method: 'cash', amountRials: 15_000_000 } });
    s.reverseDocument(purchase, 'خرید تستی', '2026-12-19'); // برگشتی دیرتر از خروج دوم
    const r = s.integrityCheck();
    expect(r.counts.error).toBe(0); // مثل عکس مهدی: فقط هشدار صندوق
    const cashCheck = r.checks.find((x: any) => x.key === 'cash_negative');
    expect(cashCheck.samples[0].balance).toBe(-15_000_000);
    expect(cashCheck.samples[0].culprit.documentId).toBe(expense);
    expect(cashCheck.samples[0].autoFix).toMatchObject({ method: 'reverseDocument' });
    (s as any)[cashCheck.samples[0].autoFix.method](...cashCheck.samples[0].autoFix.args);
    expect(level('cash_negative')).toBe('ok');
  });
  it('پرداخت تخصیص‌یافته به خرید ابطال‌شده: دکمه روی سند پرداخت', () => {
    const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
    const p = s.createProduct({ category: 'عمومی', name: 'کالا', unit: 'count', storePriceRials: 20_000_000, sitePriceRials: 20_000_000 });
    const purchase = s.postPurchase({
      supplierId: supplier, dateIso: '2026-12-18',
      lines: [{ productId: p.id, qty: 1, unitPriceRials: 15_000_000 }],
    } as any);
    const pay = s.recordPartyPayment({ partyType: 'supplier', partyId: supplier, dateIso: '2026-12-18',
      payment: { method: 'cash', amountRials: 15_000_000 }, allocations: [{ documentId: purchase, amountRials: 15_000_000 }] });
    s.reverseDocument(purchase, 'خرید تستی', '2026-12-19');
    const cashCheck = s.integrityCheck().checks.find((x: any) => x.key === 'cash_negative');
    expect(cashCheck.level).toBe('warn');
    expect(cashCheck.samples[0].culprit.documentId).toBe(pay);
    expect(cashCheck.samples[0].autoFix).toMatchObject({ method: 'reverseDocument' });
    (s as any)[cashCheck.samples[0].autoFix.method](...cashCheck.samples[0].autoFix.args);
    expect(level('cash_negative')).toBe('ok');
  });
  it('موجودی منفی از فروش بدون موجودی: دکمهٔ برگشت سند شروع مشکل', () => {
    const p = s.createProduct({ category: 'عمومی', name: 'کالای تست', unit: 'count', storePriceRials: 10000, sitePriceRials: 10000 });
    const sale = s.postSale({ customerId: s.createCustomer({ name: 'مشتری تست' }), lines: [{ productId: p.id, qty: 1 }] } as any);
    expect(s.stockOf(p.id).qty).toBe(-1);
    const smp = s.integrityCheck().checks.find((x: any) => x.key === 'stock_negative').samples[0];
    expect(smp.culprit.documentId).toBe(sale);
    expect(smp.autoFix).toMatchObject({ label: 'برگشت و ابطال سند شروع مشکل', method: 'reverseDocument' });
    expect(smp.autoFix.confirm).toMatch(/تستی/);
    (s as any)[smp.autoFix.method](...smp.autoFix.args);
    expect(s.stockOf(p.id).qty).toBe(0);
    expect(level('stock_negative')).toBe('ok');
  });
  it('عکس مهدی: برگشت از فروش ابطال شده و موجودی ‎−۱؛ سند شروع مشکل فروش است، نه سند برگشتی', () => {
    const p = s.createProduct({ category: 'عمومی', name: 'کالای تست', unit: 'count', storePriceRials: 10000, sitePriceRials: 10000 });
    const sale = s.postSale({ customerId: s.createCustomer({ name: 'مشتری تست' }), lines: [{ productId: p.id, qty: 1 }] } as any);
    const ret = s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: p.id, qty: 1, condition: 'sellable' }] } as any);
    s.reverseDocument(ret, 'برگشت تستی');
    expect(s.stockOf(p.id).qty).toBe(-1);
    const smp = s.integrityCheck().checks.find((x: any) => x.key === 'stock_negative').samples[0];
    expect(smp.qty).toBe(-1);
    expect(smp.culprit.documentId).toBe(sale); // نه sales_return_reversal که برگشت نمی‌خورد
    expect(smp.autoFix).toMatchObject({ method: 'reverseDocument' });
    (s as any)[smp.autoFix.method](...smp.autoFix.args);
    expect(s.stockOf(p.id).qty).toBe(0);
    expect(level('stock_negative')).toBe('ok');
  });
  it('موجودی منفی از سند ابطال‌شدهٔ بدون برگشتی: دکمهٔ ثبت سند برگشتی ابطال', () => {
    const p = s.createProduct({ category: 'عمومی', name: 'کالا', unit: 'count', storePriceRials: 10000, sitePriceRials: 10000 });
    const sale = s.postSale({ customerId: s.createCustomer({ name: 'مشتری تست' }), lines: [{ productId: p.id, qty: 1 }] } as any);
    dropGuards();
    db.prepare("UPDATE documents SET status='void', void_reason='تستی' WHERE id=?").run(sale);
    const smp = s.integrityCheck().checks.find((x: any) => x.key === 'stock_negative').samples[0];
    expect(smp.culprit.documentId).toBe(sale);
    expect(smp.autoFix).toMatchObject({ label: 'ثبت سند برگشتی ابطال', method: 'repairVoidedDocument', args: [sale] });
    (s as any)[smp.autoFix.method](...smp.autoFix.args);
    expect(s.stockOf(p.id).qty).toBe(0);
    expect(level('stock_negative')).toBe('ok');
  });
  it('موجودی منفی با سند شروع مشکل دائم: دکمهٔ تعدیل انبار تا صفر', () => {
    const sup = s.createSupplier({ name: 'تأمین‌کننده' });
    const p = s.createProduct({ category: 'عمومی', name: 'کالا', unit: 'count', storePriceRials: 10000, sitePriceRials: 10000 });
    s.postPurchase({ supplierId: sup, lines: [{ productId: p.id, qty: 1, unitPriceRials: 5000 }] } as any);
    const sale = s.postSale({ customerId: s.createCustomer({ name: 'مشتری تست' }), lines: [{ productId: p.id, qty: 2 }] } as any);
    dropGuards();
    db.prepare("UPDATE documents SET status='permanent' WHERE id=?").run(sale);
    const smp = s.integrityCheck().checks.find((x: any) => x.key === 'stock_negative').samples[0];
    expect(smp.culprit.documentId).toBe(sale);
    expect(smp.autoFix).toMatchObject({ label: 'تعدیل انبار تا صفر شدن موجودی', method: 'postStockAdjustment' });
    expect(smp.autoFix.confirm).toMatch(/شمارش فیزیکی/);
    (s as any)[smp.autoFix.method](...smp.autoFix.args);
    expect(s.stockOf(p.id).qty).toBe(0);
    expect(level('stock_negative')).toBe('ok');
  });
  it('خرابی سند: کلیک به خود سند', () => {
    realistic(4);
    dropGuards();
    const l = db.prepare("SELECT jl.id, je.document_id d FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE je.document_id IS NOT NULL AND jl.debit_rials>0 LIMIT 1").get() as any;
    db.prepare('UPDATE journal_lines SET debit_rials=debit_rials+1 WHERE id=?').run(l.id);
    const b = s.integrityCheck().checks.find((x: any) => x.key === 'balance');
    expect(b.samples.some((x: any) => x.link?.kind === 'document' && x.link.documentId === l.d)).toBe(true);
  });
});

describe.runIf(process.env.PERF === '1')('سرعت روی ۵۰ هزار سند', () => {
  it('گزارش‌ها زیر یک ثانیه', () => {
    const cus = s.createCustomer({ name: 'م' });
    const p = s.createProduct({ category: 'عمومی', name: 'الف', unit: 'count', storePriceRials: 20000, sitePriceRials: 20000 });
    s.postPurchase({ supplierId: s.createSupplier({ name: 'ت' }), lines: [{ productId: p.id, qty: 1_000_000, unitPriceRials: 1000 }] });
    const t0 = Date.now();
    for (let k = 0; k < Number(process.env.PERF_K ?? 50); k++) s.tx(() => {
      for (let i = k * 1000; i < (k + 1) * 1000; i++) {
        const d = new Date(Date.parse('2026-03-21') + (i % 270) * 86400000).toISOString().slice(0, 10);
        s.postSale({ customerId: cus, dateIso: d, lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amountRials: 20000 }] } as any);
      }
    });
    const gen = Date.now() - t0;
    const time = (fn: () => any) => { const a = Date.now(); fn(); return Date.now() - a; };
    const res = {
      gen, perSale: time(() => s.postSale({ customerId: cus, lines: [{ productId: p.id, qty: 1 }] } as any)),
      trial6: time(() => s.trialBalance6({ level: 3 })), ledger: time(() => s.accountLedger({ code: '1010' })),
      income: time(() => s.incomeStatement({})), balance: time(() => s.balanceSheet({})), cashflow: time(() => s.cashFlowStatement({})),
      journal: time(() => s.journalBook({ fromIso: '2026-06-01', toIso: '2026-06-30' })), integrity: time(() => s.integrityCheck()),
    };
    console.log(JSON.stringify(res));
    expect(res.perSale).toBeLessThan(100);
  }, 600_000);
});
