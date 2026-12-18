// منطق خالص تجربهٔ ثبت فاکتور خرید: نرمال‌سازی فارسی، جستجو، میان‌بر مقدار*قیمت،
// چسباندن از اکسل و تطبیق با فاکتور کاغذی. بدون وابستگی به React یا دیتابیس تا تست‌پذیر باشد.
import { parseTomanToRials } from './format';

/** ارقام فارسی/عربی به انگلیسی، ي/ى به ی، ك به ک، ة به ه، حذف نیم‌فاصله و اعراب و کشیدگی. */
export function normalizeFa(input: string): string {
  return String(input ?? '')
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/ي|ى|ئ/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/إ|أ|آ/g, 'ا')
    .replace(/[\u064B-\u0652\u0670\u0640\u200C\u200D]/g, '')
    .replace(/[٬,\s_-]+/g, ' ')
    .trim()
    .toLowerCase();
}

/** فقط رقم‌ها (برای بارکد و کد تأمین‌کننده). */
export function digitsOnly(input: string): string {
  return normalizeFa(input).replace(/\D/g, '');
}

export interface SearchableProduct {
  id: number; name: string; barcode?: string | null; barcodes?: string[];
  supplierCodes?: string[];
}

/**
 * جستجوی فوری کالا با نام/بارکد/کد تأمین‌کننده: نرمال‌سازی فارسی، وسط‌کلمه،
 * رتبه‌بندی: بارکد دقیق، بعد شروع نام/کد، بعد شامل‌شدن.
 */
export function searchProducts<T extends SearchableProduct>(products: T[], query: string, limit = 8): T[] {
  const q = normalizeFa(query);
  if (!q) return [];
  const qd = digitsOnly(query);
  const scored: { p: T; score: number }[] = [];
  for (const p of products) {
    const name = normalizeFa(p.name);
    const codes = [p.barcode ?? '', ...(p.barcodes ?? []), ...(p.supplierCodes ?? [])].filter(Boolean);
    let score = -1;
    for (const c of codes) {
      const cn = normalizeFa(c); const cd = digitsOnly(c);
      if (cn === q || (qd && cd === qd)) score = Math.max(score, 100);
      else if (cn.startsWith(q) || (qd && cd.startsWith(qd))) score = Math.max(score, 70);
      else if (cn.includes(q) || (qd.length >= 3 && cd.includes(qd))) score = Math.max(score, 40);
    }
    if (name === q) score = Math.max(score, 95);
    else if (name.startsWith(q)) score = Math.max(score, 80);
    else if (name.split(' ').some(w => w.startsWith(q))) score = Math.max(score, 60);
    else if (name.includes(q)) score = Math.max(score, 50);
    if (score >= 0) scored.push({ p, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.p.name.localeCompare(b.p.name, 'fa'))
    .slice(0, limit).map(x => x.p);
}

export function exactBarcodeMatch<T extends SearchableProduct>(products: T[], query: string): T | undefined {
  const q = normalizeFa(query); const qd = digitsOnly(query);
  if (!q) return undefined;
  return products.find(p => [p.barcode ?? '', ...(p.barcodes ?? []), ...(p.supplierCodes ?? [])]
    .some(c => c && (normalizeFa(c) === q || (qd.length >= 3 && digitsOnly(c) === qd))));
}

export interface QuickCreatePrefill { name: string; barcode: string; }

/**
 * متن تایپ‌شده در ردیف فاکتور برای ساخت سریع کالا آماده می‌شود:
 * اگر فقط عدد بلند باشد بارکد است (با رقم انگلیسی ذخیره می‌شود)،
 * وگرنه نام کالاست؛ مثل «عسل ۵۰۰ گرمی» که نام است نه بارکد.
 */
export function quickCreatePrefill(query: string): QuickCreatePrefill {
  const q = String(query ?? '').trim();
  const digits = digitsOnly(q);
  const isBarcode = digits.length >= 6 && /^[\d۰-۹٠-٩\s-]+$/.test(q);
  return isBarcode ? { name: '', barcode: digits } : { name: q, barcode: '' };
}

export type SearchEnterAction<T> =
  | { action: 'pick'; product: T }
  | { action: 'create'; prefill: QuickCreatePrefill }
  | { action: 'none' };

/**
 * Enter در کادر جستجوی ردیف خرید چه کند:
 * بارکد دقیق یا گزینهٔ برجستهٔ فهرست انتخاب می‌شود؛ اگر هیچ کالایی
 * هم‌خوان نیست، یا کاربر روی گزینهٔ «ساخت کالای جدید» (highlight برابر
 * تعداد نتایج) است، یا Shift+Enter زده، ساخت سریع همان‌جا باز می‌شود.
 * پس کالای تازه هیچ‌وقت با پیام «پیدا نشد» بن‌بست نمی‌شود.
 */
export function resolveSearchEnter<T extends SearchableProduct>(
  products: T[], query: string, highlight = 0, forceCreate = false,
): SearchEnterAction<T> {
  if (!String(query ?? '').trim()) return { action: 'none' };
  if (forceCreate) return { action: 'create', prefill: quickCreatePrefill(query) };
  const exact = exactBarcodeMatch(products, query);
  if (exact) return { action: 'pick', product: exact };
  const matches = searchProducts(products, query, 8);
  if (matches.length && highlight < matches.length) {
    return { action: 'pick', product: matches[Math.max(0, highlight)] };
  }
  return { action: 'create', prefill: quickCreatePrefill(query) };
}

/** عدد آزاد با ارقام فارسی و جداکنندهٔ هزارگان و اعشار فارسی. */
export function parseFaNumber(input: string): number {
  const en = String(input ?? '')
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[٬,،\s_]/g, '')
    .replace(/[٫٭]/g, '.')
    .replace(/[^\d.\-]/g, '');
  const n = Number(en);
  return Number.isFinite(n) ? n : 0;
}

export interface QtyPrice { qty: number; priceToman: number; priceRials: number; }

/**
 * میان‌بر «مقدار*قیمت» در یک فیلد: «۱۰*۲۵۰۰۰۰» یا «2.5×180000» یا «10*250,000».
 * قیمت تومان است و به ریال صحیح تبدیل می‌شود. اگر الگو نباشد null.
 */
export function parseQtyPriceShorthand(input: string): QtyPrice | null {
  const raw = String(input ?? '').trim();
  const m = raw.match(/^(.+?)\s*[*×xX]\s*(.+)$/);
  if (!m) return null;
  const qty = parseFaNumber(m[1]);
  const priceRials = parseTomanToRials(m[2]);
  if (!(qty > 0) || !(priceRials > 0)) return null;
  return { qty, priceToman: priceRials / 10, priceRials };
}

export interface PasteRow { key: string; qty: number; priceRials: number; }

/**
 * چسباندن ردیف‌ها از اکسل/کلیپ‌بورد: هر خط یک ردیف، ستون‌ها با Tab.
 * قالب‌های پذیرفته: «نام/بارکد/کد ␉ مقدار ␉ قیمت(تومان)»، «نام ␉ مقدار*قیمت»،
 * «بارکد ␉ مقدار» و با ویرگول/نقطه‌ویرگول هم کار می‌کند. خط سرستون نادیده گرفته می‌شود.
 */
export function parsePasteRows(text: string): PasteRow[] {
  const rows: PasteRow[] = [];
  for (const lineRaw of String(text ?? '').split(/\r?\n/)) {
    const line = lineRaw.trim();
    if (!line) continue;
    const cols = line.split(/\t|;|،/).map(c => c.trim()).filter(c => c !== '');
    // ویرگول فقط وقتی جداکننده است که Tab نباشد و سه بخش عددی/متنی بسازد؛
    // جداکنندهٔ هزارگان داخل قیمت نباید ردیف را بشکند.
    const parts = cols.length > 1 ? cols : line.split(/\s{2,}/).map(c => c.trim()).filter(Boolean);
    if (!parts.length) continue;
    const key = parts[0];
    if (/^(نام|کالا|شرح|بارکد|کد|ردیف)$/.test(normalizeFa(key))) continue; // سرستون اکسل
    let qty = 1; let priceRials = 0;
    const rest = parts.slice(1);
    const short = rest.map(r => parseQtyPriceShorthand(r)).find(Boolean)
      ?? parseQtyPriceShorthand(key.includes('*') || key.includes('×') ? '' : rest.join('*'));
    if (short && rest.length === 1) { qty = short.qty; priceRials = short.priceRials; }
    else {
      if (rest[0] !== undefined) qty = parseFaNumber(rest[0]) || 1;
      if (rest[1] !== undefined) priceRials = parseTomanToRials(rest[1]);
    }
    rows.push({ key, qty: qty > 0 ? qty : 1, priceRials });
  }
  return rows;
}

export interface Reconciliation { paperRials: number; totalRials: number; diffRials: number; matched: boolean; entered: boolean; }

/** تطبیق با فاکتور کاغذی: اختلاف = جمع برنامه − جمع کاغذی؛ صفر یعنی سبز و تیک. */
export function reconcilePaperTotal(totalRials: number, paperInput: string): Reconciliation {
  const entered = String(paperInput ?? '').trim() !== '';
  const paperRials = entered ? parseTomanToRials(paperInput) : 0;
  const diffRials = totalRials - paperRials;
  return { paperRials, totalRials, diffRials, matched: entered && diffRials === 0, entered };
}

/** درصد تغییر قیمت خرید نسبت به خرید قبلی (مثبت = گران‌تر) و حاشیه سود فروشگاه. */
export function priceChange(prevRials: number, newRials: number): { pct: number; direction: 'up' | 'down' | 'same' | 'none' } {
  if (!(prevRials > 0) || !(newRials > 0)) return { pct: 0, direction: 'none' };
  const pct = ((newRials - prevRials) * 100) / prevRials;
  return { pct, direction: pct > 0.05 ? 'up' : pct < -0.05 ? 'down' : 'same' };
}

export function marginPct(saleRials: number, costRials: number): number {
  if (!(saleRials > 0)) return 0;
  return ((saleRials - costRials) * 100) / saleRials;
}

export interface LineAmountInput {
  qtyText?: string; priceText?: string; qty?: number; priceRials?: number;
  discountRials?: number; vatRateBp?: number;
}
export interface LineAmount { qty: number; priceRials: number; grossRials: number; vatRials: number; amountRials: number; }

/**
 * محاسبهٔ زندهٔ مبلغ ردیف خرید از متن خام فیلدها (هنگام تایپ، بدون Enter/blur).
 * میان‌بر «مقدار*قیمت» در هرکدام از دو فیلد باشد همان لحظه اعمال می‌شود.
 * داخلی ریال صحیح؛ قیمت ورودی تومان است. ورودی نامعتبر = ۰.
 * مبلغ = (مقدار×قیمت) − تخفیف + مالیات؛ مالیات = (مقدار×قیمت − تخفیف) × نرخ٪
 */
export function computeLineAmount(input: LineAmountInput): LineAmount {
  const short = parseQtyPriceShorthand(input.qtyText ?? '') ?? parseQtyPriceShorthand(input.priceText ?? '');
  const qty = short ? short.qty : (input.qtyText !== undefined ? parseFaNumber(input.qtyText) : (input.qty ?? 0));
  const priceRials = short ? short.priceRials
    : (input.priceText !== undefined && String(input.priceText).trim() !== '' ? parseTomanToRials(input.priceText) : (input.priceRials ?? 0));
  const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0;
  const safePrice = Number.isFinite(priceRials) && priceRials > 0 ? Math.round(priceRials) : 0;
  const discount = Math.max(0, Math.round(input.discountRials ?? 0));
  const grossRials = Math.round(safeQty * safePrice);
  const taxable = Math.max(0, grossRials - discount);
  const vatRials = Math.round((taxable * Math.max(0, input.vatRateBp ?? 0)) / 10000);
  return { qty: safeQty, priceRials: safePrice, grossRials, vatRials, amountRials: taxable + vatRials };
}

/** جمع زندهٔ فاکتور: جمع ردیف‌ها دقیقاً با جمع کل برابر است. */
export function computePurchaseTotals(lines: LineAmountInput[], headerDiscountRials = 0, freightRials = 0) {
  const amounts = lines.map(computeLineAmount);
  const rowsTotalRials = amounts.reduce((a, l) => a + l.amountRials, 0);
  const vatTotalRials = amounts.reduce((a, l) => a + l.vatRials, 0);
  const discountTotalRials = lines.reduce((a, l) => a + Math.max(0, Math.round(l.discountRials ?? 0)), 0);
  const totalRials = rowsTotalRials - Math.max(0, Math.round(headerDiscountRials)) + Math.max(0, Math.round(freightRials));
  return { amounts, rowsTotalRials, vatTotalRials, discountTotalRials, totalRials };
}
