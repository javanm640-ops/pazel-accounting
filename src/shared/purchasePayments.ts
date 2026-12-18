/* ---------- پرداخت چندبخشی فاکتور خرید (منطق خالص، قابل تست) ----------
   هر ردیف: روش + مبلغ + منبع (صندوق/حساب بانکی ما) + تاریخ.
   - نقد: از صندوق انتخابی، همان روز پرداخت می‌شود.
   - کارت‌به‌کارت/واریز: از حساب بانکی ما.
   - چک: فرم سریع چک که به ماژول چک‌ها وصل می‌شود (سررسید = تاریخ ردیف).
   - نسیه: فقط سررسید؛ مبلغش بدهی تأمین‌کننده می‌شود.
   مبلغ ردیف تازه پیش‌فرض «مانده» است و تا وقتی کاربر دستی عوضش نکرده
   (autoAmount) با تغییر جمع فاکتور خودش را با مانده هماهنگ می‌کند.
   نسیه هیچ‌وقت از پیش انتخاب نمی‌شود تا بدهی اشتباهی ساخته نشود. */

export type PayMethod = 'cash' | 'card' | 'cheque' | 'credit';

export interface PayRow {
  key: string;
  method: PayMethod;
  amountRials: number;      // مبلغ دستی (وقتی autoAmount خاموش است)
  autoAmount: boolean;      // مبلغ = ماندهٔ فاکتور
  bankAccountId: number;    // صندوق (نقد) یا حساب بانکی ما (کارت/چک)؛ نسیه ندارد
  dateIso: string;          // تاریخ پرداخت / سررسید چک / سررسید نسیه (ISO میلادی)
  chequeNumber: string;
  leafId: number;
  sayad: string;
}

let seq = 0;
export const newPayKey = () => 'pay' + (++seq) + '-' + Date.now().toString(36);

export function newPayRow(method: PayMethod, opts: Partial<PayRow> = {}): PayRow {
  return {
    key: newPayKey(), method, amountRials: 0, autoAmount: true,
    bankAccountId: 0, dateIso: '', chequeNumber: '', leafId: 0, sayad: '',
    ...opts,
  };
}

/**
 * انتخاب پیش‌فرض از شرایط پرداخت تأمین‌کننده:
 * نقدی ← یک ردیف نقد، چک ← یک ردیف چک، نسیه یا نامشخص ← هیچ ردیفی
 * (کاربر خودش روش را مشخص می‌کند؛ پیام «روش پرداخت را مشخص کنید»).
 */
export function initialPayRows(
  terms: string | null | undefined,
  opts: { cashBoxId?: number; bankAccountId?: number; todayIso?: string } = {},
): PayRow[] {
  if (terms === 'cash') return [newPayRow('cash', { bankAccountId: opts.cashBoxId ?? 0, dateIso: opts.todayIso ?? '' })];
  if (terms === 'cheque') return [newPayRow('cheque', { bankAccountId: opts.bankAccountId ?? 0 })];
  return [];
}

/** مبلغ مؤثر هر ردیف: ردیف‌های خودکار به ترتیب مانده را می‌گیرند. */
export function effectiveAmounts(rows: PayRow[], totalRials: number): number[] {
  const manual = rows.reduce((a, r) => a + (r.autoAmount ? 0 : Math.max(0, r.amountRials)), 0);
  let rest = Math.max(0, totalRials - manual);
  return rows.map(r => {
    if (!r.autoAmount) return Math.max(0, r.amountRials);
    const v = rest; rest = 0; return v;
  });
}

export interface PaySummary {
  amounts: number[];      // مبلغ مؤثر هم‌ردیف با rows
  paidNowRials: number;   // نقد + کارت (پول امروز از صندوق/بانک می‌رود)
  chequeRials: number;
  creditRials: number;    // نسیه (بدهی تأمین‌کننده)
  allocatedRials: number; // جمع همهٔ ردیف‌ها
  remainingRials: number; // تعیین‌تکلیف‌نشده (منفی = پرداخت اضافه)
  overpay: boolean;
}

export function paymentsSummary(rows: PayRow[], totalRials: number): PaySummary {
  const amounts = effectiveAmounts(rows, totalRials);
  const sum = (m: PayMethod) => rows.reduce((a, r, i) => a + (r.method === m ? amounts[i] : 0), 0);
  const paidNowRials = sum('cash') + sum('card');
  const chequeRials = sum('cheque');
  const creditRials = sum('credit');
  const allocatedRials = paidNowRials + chequeRials + creditRials;
  const remainingRials = totalRials - allocatedRials;
  return {
    amounts, paidNowRials, chequeRials, creditRials, allocatedRials,
    remainingRials, overpay: remainingRials < 0,
  };
}

/** ماندهٔ تأمین‌کننده بعد از این فاکتور: فقط بخش نسیه به بدهی اضافه می‌شود. */
export const supplierBalanceAfter = (beforeRials: number, summary: PaySummary) =>
  beforeRials + summary.creditRials;

/** شرایط پرداخت سند از روی ردیف‌ها (برای گزارش و سررسید). */
export function derivedTerms(rows: PayRow[]): 'cash' | 'credit' | 'cheque' {
  if (rows.some(r => r.method === 'credit')) return 'credit';
  if (rows.some(r => r.method === 'cheque')) return 'cheque';
  return 'cash';
}
