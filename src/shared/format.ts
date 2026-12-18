export const COST_SCALE = 10000;
export function assertInt(v: number, name: string): void { if (!Number.isInteger(v)) throw new Error(`${name} must be an integer`); }
export function lineAmountRials(qty: number, unitPriceRials: number, unit: 'count' | 'weight'): number {
  assertInt(qty, 'qty'); assertInt(unitPriceRials, 'unitPriceRials');
  const divisor = unit === 'weight' ? 1000 : 1; // weight price is per kg, qty is grams
  return Math.round((qty * unitPriceRials) / divisor);
}
export function scaledCostPerQty(unitPriceRials: number, unit: 'count' | 'weight'): number {
  const divisor = unit === 'weight' ? 1000 : 1;
  return Math.round((unitPriceRials * COST_SCALE) / divisor);
}
// پول در دیتابیس همیشه ریال صحیح است؛ تومان فقط لایهٔ نمایش/ورودی کاربر است (۱ تومان = ۱۰ ریال).
export const RIALS_PER_TOMAN = 10;
export function rialsToToman(rials: number): number { return rials / RIALS_PER_TOMAN; }
export function tomanToRials(toman: number): number { return Math.round(toman * RIALS_PER_TOMAN); }
const faDigits = (s: string) => s.replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
/** نمایش ریال ذخیره‌شده به تومان؛ باقی‌ماندهٔ ریالی با یک رقم اعشار دقیق نشان داده می‌شود. */
export function formatToman(rials: number): string {
  const v = Math.round(rials); const sign = v < 0 ? '-' : ''; const abs = Math.abs(v);
  const whole = Math.floor(abs / RIALS_PER_TOMAN); const rem = abs % RIALS_PER_TOMAN;
  return sign + whole.toLocaleString('fa-IR') + (rem ? '٫' + faDigits(String(rem)) : '') + ' تومان';
}
/** مقدار داخل کادر ورود پول: تومان، با جداکنندهٔ هزارگان و اعشار ریالی در صورت نیاز. */
export function formatTomanInput(rials: number): string {
  if (!rials) return '';
  const v = Math.round(rials); const sign = v < 0 ? '-' : ''; const abs = Math.abs(v);
  const whole = Math.floor(abs / RIALS_PER_TOMAN); const rem = abs % RIALS_PER_TOMAN;
  return sign + whole.toLocaleString('fa-IR') + (rem ? '٫' + faDigits(String(rem)) : '');
}
/** خواندن ورودی تومان (ارقام فارسی/عربی، جداکنندهٔ هزارگان، اعشار) و تبدیل دقیق به ریال صحیح، بدون خطای اعشاری. */
export function parseTomanToRials(input: string): number {
  const en = String(input)
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[٬,،\s_]/g, '')
    .replace('٫', '.');
  const m = en.match(/^(-?)(\d*)(?:\.(\d*))?/);
  if (!m || (!m[2] && !m[3])) return 0;
  const whole = Number(m[2] || '0') * RIALS_PER_TOMAN;
  const frac = m[3] ?? '';
  let rem = frac ? Number(frac[0]) : 0;
  if (frac.length > 1 && Number(frac[1]) >= 5) rem += 1; // گرد کردن نیم‌ریال به بالا
  const total = whole + rem;
  return m[1] === '-' ? -total : total;
}
/** سازگاری قدیمی: ورودی ریال است ولی نمایش کاربر تومان. */
export function formatRials(v: number): string { return formatToman(v); }
export function formatQty(qty: number, unit: 'count' | 'weight'): string {
  return unit === 'weight' ? (qty / 1000).toLocaleString('fa-IR', { maximumFractionDigits: 3 }) + ' کیلوگرم' : qty.toLocaleString('fa-IR') + ' عدد';
}
export function toShamsi(iso: string): string {
  const d = new Date(iso.length <= 10 ? iso + 'T12:00:00' : iso);
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
