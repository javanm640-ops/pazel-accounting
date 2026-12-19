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
