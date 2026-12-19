/* ماشین‌حساب سادهٔ فروش: چهار عمل اصلی و درصد. بدون ریاضی پیچیده. */
export type CalcOp = '+' | '-' | '*' | '/';

export function applyOp(a: number, op: CalcOp, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  switch (op) {
    case '+': return a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/': return b === 0 ? 0 : a / b;
  }
}

/** چند درصد از مبلغ: مثلاً ۱۰٪ از ۵۰۰٬۰۰۰ = ۵۰٬۰۰۰ */
export const percentOf = (amount: number, pct: number) =>
  Number.isFinite(amount) && Number.isFinite(pct) ? amount * pct / 100 : 0;

/** قیمت نهایی بعد از تخفیف درصدی و مبلغ تخفیف. */
export function discountFinal(amount: number, pct: number): { discount: number; final: number } {
  const discount = percentOf(amount, pct);
  return { discount, final: amount - discount };
}

/** گرد کردن نمایشی: حداکثر ۲ رقم اعشار، بدون صفر اضافی. */
export const roundCalc = (v: number) => Math.round(v * 100) / 100;

const ONES = ['', 'یک', 'دو', 'سه', 'چهار', 'پنج', 'شش', 'هفت', 'هشت', 'نه'];
const TEENS = ['ده', 'یازده', 'دوازده', 'سیزده', 'چهارده', 'پانزده', 'شانزده', 'هفده', 'هجده', 'نوزده'];
const TENS = ['', '', 'بیست', 'سی', 'چهل', 'پنجاه', 'شصت', 'هفتاد', 'هشتاد', 'نود'];
const HUNDREDS = ['', 'صد', 'دویست', 'سیصد', 'چهارصد', 'پانصد', 'ششصد', 'هفتصد', 'هشتصد', 'نهصد'];
const SCALES = ['', 'هزار', 'میلیون', 'میلیارد', 'تریلیون', 'کوادریلیون', 'کوینتیلیون'];

function threeDigits(n: number): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100), rest = n % 100;
  if (h) parts.push(HUNDREDS[h]);
  if (rest >= 10 && rest < 20) parts.push(TEENS[rest - 10]);
  else {
    if (Math.floor(rest / 10)) parts.push(TENS[Math.floor(rest / 10)]);
    if (rest % 10) parts.push(ONES[rest % 10]);
  }
  return parts.join(' و ');
}

/** مبلغ صحیح (رشتهٔ رقم، تا ۲۰ رقم) به حروف فارسی. */
export function persianAmountWords(intDigits: string): string {
  const clean = intDigits.replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');
  if (!clean || clean === '0') return 'صفر';
  const groups: string[] = [];
  for (let i = clean.length, s = 0; i > 0; i -= 3, s++) {
    const g = Number(clean.slice(Math.max(0, i - 3), i));
    if (g) groups.unshift(threeDigits(g) + (SCALES[s] ? ' ' + SCALES[s] : ''));
  }
  return groups.join(' و ');
}
