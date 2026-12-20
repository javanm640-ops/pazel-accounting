// فیش حرارتی ۸۰ میلی‌متری: فقط نمایش. هیچ محاسبهٔ حسابداری اینجا عوض نمی‌شود؛
// اعداد از خود فاکتور ثبت‌شده خوانده می‌شوند و فقط جمع‌شان برای اطمینان چک می‌شود.
import { lineAmountRials } from './format';

export interface ReceiptLine {
  name: string; qty: number; unit: 'count' | 'weight'; unitPriceRials: number; grossRials: number;
  discountRials: number; discountLabel?: string | null; discountPct?: number | null;
}
export interface ReceiptData {
  docType: string; docNumber: number; dateIso: string; time: string | null;
  cashier: string | null; customer: string | null; storePhone: string | null;
  lines: ReceiptLine[];
  grossRials: number; lineDiscountRials: number; invoiceDiscountRials: number; invoiceDiscountLabel: string | null;
  shippingRials: number | null; totalRials: number;
  methods: string[]; paidRials: number;
  points: { earned: number; balance: number } | null;
  sample?: boolean;
}

const FA = '۰۱۲۳۴۵۶۷۸۹';
export const faDigits = (v: string | number) => String(v).replace(/\d/g, d => FA[+d]);
/** مبلغ ریال ← تومان با جداکنندهٔ «٬» و رقم فارسی؛ منفی با «−». */
export function rcptMoney(rials: number): string {
  const t = Math.round(rials / 10);
  const s = Math.abs(t).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '٬');
  return (t < 0 ? '−' : '') + faDigits(s);
}
/** مقدار: عددی ساده، وزنی زیر یک کیلو «گرم»، بالاتر «کیلو» با ممیز فارسی. */
export function rcptQty(qty: number, unit: 'count' | 'weight'): string {
  if (unit !== 'weight') return faDigits(qty);
  if (qty < 1000) return faDigits(qty) + ' گرم';
  return faDigits(String(Math.round(qty) / 1000).replace('.', '٫')) + ' کیلو';
}
export const METHOD_FA: Record<string, string> = {
  cash: 'نقدی', card_reader: 'کارتخوان', card_to_card: 'کارت‌به‌کارت', cheque: 'چک', offset: 'تهاتر', online: 'آنلاین',
};
export function methodLabel(methods: string[]): string {
  const u = [...new Set(methods)];
  if (!u.length) return 'نسیه';
  if (u.length > 1) return 'ترکیبی: ' + u.map(m => METHOD_FA[m] ?? m).join(' + ');
  return METHOD_FA[u[0]] ?? u[0];
}
export const isReturnDoc = (t: string) => t === 'sales_return';

export interface ReceiptCheck { ok: boolean; discountRials: number; payableRials: number; error?: string }
/** جمع کالاها − تخفیف + ارسال باید دقیقاً قابل پرداخت باشد؛ اگر نبود چاپ نمی‌شود. */
export function checkReceipt(r: ReceiptData): ReceiptCheck {
  const linesGross = r.lines.reduce((a, l) => a + l.grossRials, 0);
  const discount = r.lineDiscountRials + r.invoiceDiscountRials;
  const payable = r.grossRials - discount + (r.shippingRials ?? 0);
  const badLine = r.lines.find(l => lineAmountRials(l.qty, l.unitPriceRials, l.unit) !== l.grossRials);
  if (badLine) return { ok: false, discountRials: discount, payableRials: payable, error: `جمع ردیف «${badLine.name}» با تعداد × فی نمی‌خواند` };
  if (linesGross !== r.grossRials) return { ok: false, discountRials: discount, payableRials: payable, error: 'جمع ردیف‌ها با جمع فاکتور نمی‌خواند' };
  if (payable !== r.totalRials) return { ok: false, discountRials: discount, payableRials: payable, error: 'جمع کالاها − تخفیف + ارسال با مبلغ قابل پرداخت برابر نیست' };
  if (discount < 0) return { ok: false, discountRials: discount, payableRials: payable, error: 'تخفیف منفی است' };
  return { ok: true, discountRials: discount, payableRials: payable };
}
/** وضعیت پرداخت روی فیش. */
export function payStatus(r: ReceiptData): string {
  if (isReturnDoc(r.docType)) return r.paidRials > 0 ? 'برگشت داده شد' : 'به حساب مشتری';
  const rest = r.totalRials - r.paidRials;
  return rest <= 0 ? 'پرداخت‌شده' : 'مانده: ' + rcptMoney(rest) + ' تومان';
}
/** پخش متن آدرس در دو خط متعادل (بدون یک کلمهٔ تنها در خط آخر). */
export function balanceLines(text: string): [string, string] {
  const parts = text.split('، ');
  if (parts.length < 2) return [text, ''];
  let best = 1, diff = Infinity;
  for (let i = 1; i < parts.length; i++) {
    const a = parts.slice(0, i).join('، ').length, b = parts.slice(i).join('، ').length;
    if (Math.abs(a - b) < diff) { diff = Math.abs(a - b); best = i; }
  }
  return [parts.slice(0, best).join('، ') + '،', parts.slice(best).join('، ')];
}
export const STORE_ADDRESS = 'مشهد، شهرک غرب، فلاحی ۳۲، نبش راستین ۴';

/* ---------- بارکد Code128-B برای شمارهٔ فاکتور (بدون کتابخانه) ---------- */
const C128 = ['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];
/** نوارهای Code128-B: آرایهٔ پهنای نوار/فاصله به ترتیب (اولی نوار سیاه). */
export function code128B(text: string): number[] {
  const codes = [104];
  for (const ch of text) { const c = ch.charCodeAt(0) - 32; if (c < 0 || c > 94) throw new Error('بارکد فقط حروف لاتین'); codes.push(c); }
  let sum = codes[0];
  for (let i = 1; i < codes.length; i++) sum += codes[i] * i;
  codes.push(sum % 103, 106);
  return codes.flatMap(c => C128[c].split('').map(Number));
}
export const receiptBarcodeText = (r: Pick<ReceiptData, 'docType' | 'docNumber'>) => (isReturnDoc(r.docType) ? 'R' : 'S') + r.docNumber;
