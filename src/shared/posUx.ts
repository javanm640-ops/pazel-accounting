// منطق خالص صندوق سریع فروش — بدون وابستگی به رابط، برای تست خودکار.
// همهٔ مبلغ‌ها ریالِ عدد صحیح‌اند؛ تومان فقط نمایش است.

/** باقی پول فروش نقدی: پرداختی ثبت‌شده هرگز از مبلغ فاکتور بیشتر نمی‌شود. */
export function cashChange(totalRials: number, receivedRials: number | null) {
  const total = Math.max(0, Math.round(totalRials));
  const received = receivedRials == null ? total : Math.max(0, Math.round(receivedRials));
  return {
    receivedRials: received,
    recordedRials: Math.min(received, total),
    changeRials: Math.max(0, received - total),
    remainingRials: Math.max(0, total - received),
  };
}

/** دکمه‌های سریع پول نقد: مبلغ دقیق + گردکردن رو به بالا به اسکناس‌های رایج (تومان). */
export function quickCashAmounts(totalRials: number): number[] {
  const total = Math.max(0, Math.round(totalRials));
  if (!total) return [];
  const notesToman = [50_000, 100_000, 500_000];
  const out = [total];
  for (const note of notesToman) {
    const step = note * 10; // تومان ← ریال
    const rounded = Math.ceil(total / step) * step;
    // فقط مبلغ‌هایی که مشتری واقعاً با یک اسکناس اضافه می‌دهد (تا ۵۰۰ هزار تومان بیشتر)
    if (rounded > total && rounded - total <= 5_000_000 && !out.includes(rounded)) out.push(rounded);
  }
  return out;
}

export interface HeldSaleLine { productId: number; qty: number }
export interface HeldSale {
  id: number;
  label: string;
  savedAt: string;
  lines: HeldSaleLine[];
  customerId: number;
  clubMobile?: string;
  discPct: number;
  discAmt: number;
  shipping: number;
  method: string;
  combined: boolean;
  parts: Record<string, number>;
}

export const HELD_SALES_KEY = 'pazel.heldSales.v1';

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** خواندن فاکتورهای نگه‌داشته از ذخیرهٔ محلی؛ دادهٔ خراب یا ناقص بی‌صدا کنار می‌رود. */
export function parseHeldSales(raw: string | null): HeldSale[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.flatMap((h: any) => {
      const lines = (Array.isArray(h?.lines) ? h.lines : [])
        .map((l: any) => ({ productId: Math.round(num(l?.productId)), qty: Math.round(num(l?.qty)) }))
        .filter((l: HeldSaleLine) => l.productId > 0 && l.qty > 0);
      if (!lines.length) return [];
      return [{
        id: Math.round(num(h.id)) || Date.now(),
        label: String(h.label ?? '').trim() || 'فاکتور نگه‌داشته',
        savedAt: String(h.savedAt ?? ''),
        lines,
        customerId: Math.round(num(h.customerId)),
        ...(h.clubMobile ? { clubMobile: String(h.clubMobile) } : {}),
        discPct: num(h.discPct),
        discAmt: Math.round(num(h.discAmt)),
        shipping: Math.round(num(h.shipping)),
        method: String(h.method ?? 'card_reader'),
        combined: Boolean(h.combined),
        parts: {
          cash: Math.round(num(h.parts?.cash)),
          card_reader: Math.round(num(h.parts?.card_reader)),
          card_to_card: Math.round(num(h.parts?.card_to_card)),
        },
      }];
    });
  } catch {
    return [];
  }
}

/**
 * تشخیص اسکنر بارکد از تایپ دستی: اسکنر حرف‌ها را خیلی سریع و پشت‌سرهم می‌فرستد
 * و با Enter تمام می‌کند؛ تایپ انسان کندتر است و نباید دزدیده شود.
 */
export function isScannerSequence(timestamps: number[], minLength = 4, maxGapMs = 50): boolean {
  if (timestamps.length < minLength) return false;
  for (let i = 1; i < timestamps.length; i++) {
    if (timestamps[i] - timestamps[i - 1] > maxGapMs) return false;
  }
  return true;
}

/** هشدار موجودی ردیف سبد: تمام‌شده یا بیشتر از موجودی. مجوز فروش نهایی با بک‌اند است. */
export function stockWarning(qty: number, stockQty: number): 'out' | 'over' | null {
  if (qty <= 0) return null;
  if (stockQty <= 0) return 'out';
  if (qty > stockQty) return 'over';
  return null;
}

/** شماره موبایل ایران را یکدست می‌کند: رقم فارسی/عربی، +98 و 0098 و فاصله و خط تیره. نامعتبر = null. */
export function normalizeIranMobile(raw: string): string | null {
  let s = String(raw ?? '')
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[\s\-()]/g, '');
  if (s.startsWith('+98')) s = '0' + s.slice(3);
  else if (s.startsWith('0098')) s = '0' + s.slice(4);
  else if (/^98\d{10}$/.test(s)) s = '0' + s.slice(2);
  else if (/^9\d{9}$/.test(s)) s = '0' + s;
  return /^09\d{9}$/.test(s) ? s : null;
}

/**
 * قدم دکمه‌های + و − کنار مقدار ردیف فروش.
 * عددی: یک عدد؛ وزنی: نیم کیلو (۵۰۰ گرم، همان قدم اسکن). صفر یعنی ردیف حذف شود.
 */
export function stepQty(qty: number, unit: 'count' | 'weight', dir: 1 | -1): number {
  const step = unit === 'weight' ? 500 : 1;
  return Math.max(0, Math.round(qty) + dir * step);
}

/** کادر موبایل: فقط رقم (فارسی هم قبول)، +98 و 0098 به 0 تبدیل می‌شود، و بیشتر از ۱۱ رقم نمی‌پذیرد. */
export function cleanMobileInput(raw: string): string {
  let d = String(raw ?? '').replace(/[۰-۹]/g, c => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c)))
    .replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)));
  const plus = d.trim().startsWith('+');
  d = d.replace(/\D/g, '');
  if (plus && d.startsWith('98')) d = '0' + d.slice(2);
  else if (d.startsWith('0098')) d = '0' + d.slice(4);
  else if (d.startsWith('98') && d.length > 11) d = '0' + d.slice(2);
  else if (d.startsWith('9')) d = '0' + d;
  return d.slice(0, 11);
}
/** راهنمای زنده زیر کادر موبایل؛ null یعنی شماره کامل و درست است. */
export function mobileHint(m: string): string | null {
  if (!m) return null;
  if (!m.startsWith('09')) return 'شماره موبایل باید با ۰۹ شروع شود';
  if (m.length < 11) return `${11 - m.length} رقم دیگر مانده (شماره موبایل ۱۱ رقم است)`;
  return null;
}
/** تخفیف درصدی: بین ۰ تا ۱۰۰ و حداکثر دو رقم اعشار، تا صفحه و برنامه دقیقاً یکی حساب کنند. */
export const cleanPct = (v: number) => Math.min(100, Math.max(0, Math.round((Number.isFinite(v) ? v : 0) * 100) / 100));

/** پیام خطای IPC را تمیز می‌کند: «Error invoking remote method 'api:x': Error: متن» ← «متن». */
export function cleanIpcError(msg: string): string {
  return String(msg ?? '').replace(/^Error invoking remote method '[^']*':\s*/i, '').replace(/^(Error:\s*)+/i, '').trim();
}
/** روش‌هایی که پولشان به حساب بانکی می‌رود (کارتخوان و کارت‌به‌کارت). */
export function needsBankAccount(method: string, combined: boolean, parts: Record<string, number>): boolean {
  if (combined) return (parts.card_reader ?? 0) > 0 || (parts.card_to_card ?? 0) > 0;
  return method === 'card_reader' || method === 'card_to_card';
}
/** جمع تعداد سبد: چند قلم، چند عدد و چند گرم (کالای وزنی). */
export function cartCounts(lines: { qty: number; unit: 'count' | 'weight' }[]) {
  return {
    items: lines.length,
    countQty: lines.filter(l => l.unit === 'count').reduce((a, l) => a + l.qty, 0),
    weightGrams: lines.filter(l => l.unit === 'weight').reduce((a, l) => a + l.qty, 0),
  };
}

/** تنظیمات صندوق (چرخ‌دندهٔ صفحهٔ فروش)؛ روی همین کامپیوتر ذخیره می‌شود. */
export interface PosSettings {
  defaultMethod: 'card_reader' | 'cash' | 'card_to_card' | 'credit';
  submitKey: 'F2' | 'F9';
  confirmBeforeSave: boolean;
  autoPrint: boolean;
  printCopies: number;
  quickCashButtons: boolean;
  stockWarnings: boolean;
  /** نام چاپگر فیش؛ خالی یعنی چاپگر پیش‌فرض ویندوز. */
  printerName: string;
  /** بعد از ثبت، اول پیش‌نمایش فیش بیاید و با تأیید چاپ شود (به‌جای چاپ مستقیم). */
  previewBeforePrint: boolean;
  /** کادر «سود شما» معکوس (سفید روی سیاه)؛ خاموش = کادر دوخطی برای چاپگری که معکوس نمی‌زند. */
  invertSavings: boolean;
  /** نحوهٔ نمایش: هر بخش صفحهٔ فروش که false باشد از صفحه برداشته می‌شود. */
  show: Record<PosSectionKey, boolean>;
}
export type PosSectionKey = 'heldList' | 'thumbs' | 'clubMobile' | 'customer' | 'discountPct' | 'discountAmt' | 'shipping'
  | 'holdBox' | 'countLine' | 'summaryLines' | 'combined' | 'shortcutsHelp'
  | 'method_cash' | 'method_card_reader' | 'method_card_to_card' | 'method_credit';
export const POS_SECTIONS: { key: PosSectionKey; label: string }[] = [
  { key: 'thumbs', label: 'عکس کوچک کالا' },
  { key: 'heldList', label: 'فهرست فاکتورهای نگه‌داشته' },
  { key: 'holdBox', label: 'کادر و دکمهٔ نگه‌داشتن فاکتور' },
  { key: 'clubMobile', label: 'شماره موبایل باشگاه مشتریان' },
  { key: 'customer', label: 'انتخاب مشتری' },
  { key: 'discountPct', label: 'تخفیف درصدی' },
  { key: 'discountAmt', label: 'تخفیف مبلغی' },
  { key: 'shipping', label: 'کرایه حمل' },
  { key: 'countLine', label: 'خط تعداد اقلام' },
  { key: 'summaryLines', label: 'خطوط جمع، تخفیف و کرایه' },
  { key: 'method_card_reader', label: 'دکمهٔ کارتخوان' },
  { key: 'method_cash', label: 'دکمهٔ نقدی' },
  { key: 'method_card_to_card', label: 'دکمهٔ کارت‌به‌کارت' },
  { key: 'method_credit', label: 'دکمهٔ نسیه' },
  { key: 'combined', label: 'پرداخت ترکیبی' },
  { key: 'shortcutsHelp', label: 'راهنمای میان‌برها' },
];
const ALL_SHOWN = Object.fromEntries(POS_SECTIONS.map(x => [x.key, true])) as Record<PosSectionKey, boolean>;
export const POS_SETTINGS_KEY = 'pazel.posSettings.v1';
export const DEFAULT_POS_SETTINGS: PosSettings = {
  defaultMethod: 'card_reader', submitKey: 'F2', confirmBeforeSave: true, autoPrint: true,
  printCopies: 1, quickCashButtons: true, stockWarnings: true, printerName: '', previewBeforePrint: false, invertSavings: true, show: { ...ALL_SHOWN },
};
/** خواندن تنظیمات؛ مقدار خراب یا ناشناخته به پیش‌فرض برمی‌گردد. */
export function parsePosSettings(raw: string | null): PosSettings {
  let o: any = {};
  try { o = raw ? JSON.parse(raw) : {}; } catch { o = {}; }
  if (!o || typeof o !== 'object') o = {};
  const d = DEFAULT_POS_SETTINGS;
  const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  const out: PosSettings = {
    defaultMethod: ['card_reader', 'cash', 'card_to_card', 'credit'].includes(o.defaultMethod) ? o.defaultMethod : d.defaultMethod,
    submitKey: o.submitKey === 'F9' ? 'F9' : 'F2',
    confirmBeforeSave: bool(o.confirmBeforeSave, d.confirmBeforeSave),
    autoPrint: bool(o.autoPrint, d.autoPrint),
    printCopies: Math.min(3, Math.max(1, Math.round(Number(o.printCopies) || 1))),
    quickCashButtons: bool(o.quickCashButtons, d.quickCashButtons),
    stockWarnings: bool(o.stockWarnings, d.stockWarnings),
    printerName: typeof o.printerName === 'string' ? o.printerName.slice(0, 200) : '',
    previewBeforePrint: bool(o.previewBeforePrint, d.previewBeforePrint),
    invertSavings: bool(o.invertSavings, d.invertSavings),
    show: Object.fromEntries(POS_SECTIONS.map(x => [x.key, bool(o.show?.[x.key], true)])) as Record<PosSectionKey, boolean>,
  };
  // دکمهٔ روش پرداخت پیش‌فرض هیچ‌وقت پنهان نمی‌شود.
  out.show[('method_' + out.defaultMethod) as PosSectionKey] = true;
  return out;
}
