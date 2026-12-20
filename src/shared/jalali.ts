/* ---------- تاریخ شمسی: تبدیل و میان‌برهای بازه ---------- */
export const faToEn = (s: string) => s.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
  .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
export function jalaliParts(iso: string): { jy: number; jm: number; jd: number } {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(new Date(iso + 'T12:00:00'));
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value ?? 0);
  return { jy: get('year'), jm: get('month'), jd: get('day') };
}
export const isJalaliLeap = (jy: number) => [1, 5, 9, 13, 17, 22, 26, 30].includes(((jy % 33) + 33) % 33);
export const JALALI_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
export const JALALI_WEEKDAYS = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'];
export function jalaliMonthDays(jy: number, jm: number): number {
  if (jm >= 1 && jm <= 6) return 31;
  if (jm >= 7 && jm <= 11) return 30;
  return isJalaliLeap(jy) ? 30 : 29; // اسفند
}
export const isValidJalali = (jy: number, jm: number, jd: number) =>
  Number.isInteger(jy) && jy >= 1200 && jy <= 1600 && jm >= 1 && jm <= 12 && jd >= 1 && jd <= jalaliMonthDays(jy, jm);
/** تبدیل تاریخ جلالی به میلادی؛ مبدأ: ۱ فروردین ۱۴۰۳ = 2024-03-20 (۱۴۰۳ کبیسه است). */
export function jalaliToIso(jy: number, jm: number, jd: number): string {
  let offset = 0;
  if (jy >= 1403) for (let y = 1403; y < jy; y++) offset += isJalaliLeap(y) ? 366 : 365;
  else for (let y = jy; y < 1403; y++) offset -= isJalaliLeap(y) ? 366 : 365;
  const monthDays = [31, 31, 31, 31, 31, 31, 30, 30, 30, 30, 30, 29];
  offset += monthDays.slice(0, jm - 1).reduce((a, b) => a + b, 0) + jd - 1;
  const base = new Date('2024-03-20T12:00:00').getTime();
  return new Date(base + offset * 86400000).toISOString().slice(0, 10);
}
export function parseShamsi(text: string): string | null {
  const en = faToEn(text).trim();
  const m = en.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/) ?? en.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (!isValidJalali(y, mo, d)) return null; // مثلاً ۳۰ اسفند سال غیرکبیسه یا ۳۱ مهر معتبر نیست
  return jalaliToIso(y, mo, d);
}
export const addDaysIso = (iso: string, days: number) =>
  new Date(new Date(iso + 'T12:00:00').getTime() + days * 86400000).toISOString().slice(0, 10);
const addDays = addDaysIso;
const faDigits = (s: string) => s.replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
/** نمایش ورودی تاریخ: «۱۴۰۵/۰۹/۲۷» با ارقام فارسی؛ ذخیره همیشه ISO میلادی است. */
export function formatJalaliInput(iso: string): string {
  if (!iso) return '';
  const { jy, jm, jd } = jalaliParts(iso);
  return faDigits(`${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`);
}
/** ماسک تایپ: فقط رقم‌ها را نگه می‌دارد و «/» خودکار می‌گذارد (۱۴۰۵/۰۹/۲۷). */
export function maskJalaliInput(text: string): string {
  const digits = faToEn(text).replace(/\D/g, '').slice(0, 8);
  const parts = [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 8)].filter(Boolean);
  return faDigits(parts.join('/'));
}
/** شنبه=۰ … جمعه=۶ (تقویم فارسی از شنبه شروع می‌شود). */
export function jalaliWeekday(iso: string): number {
  const jsDay = new Date(iso + 'T12:00:00').getDay(); // یکشنبه=۰ در جاوااسکریپت
  return (jsDay + 1) % 7;
}
export function jalaliAddMonths(jy: number, jm: number, delta: number): { jy: number; jm: number } {
  const idx = jy * 12 + (jm - 1) + delta;
  return { jy: Math.floor(idx / 12), jm: (idx % 12) + 1 };
}
export interface JalaliCell { jd: number; iso: string; weekday: number }
/** خانه‌های تقویم یک ماه شمسی برای انتخاب‌گر تاریخ. */
export function jalaliCalendarGrid(jy: number, jm: number): { leadingBlanks: number; cells: JalaliCell[] } {
  const days = jalaliMonthDays(jy, jm);
  const cells = Array.from({ length: days }, (_, i) => {
    const iso = jalaliToIso(jy, jm, i + 1);
    return { jd: i + 1, iso, weekday: jalaliWeekday(iso) };
  });
  return { leadingBlanks: cells[0]?.weekday ?? 0, cells };
}
export type RangeKey = 'today' | 'week' | 'month' | 'lastMonth' | 'fiscal' | 'all' | 'custom';
export function rangeOf(key: RangeKey, today = localIsoDate()): { from: string; to: string } {
  const { jy, jm } = jalaliParts(today);
  switch (key) {
    case 'today': return { from: today, to: today };
    case 'week': return { from: addDays(today, -6), to: today };
    case 'month': return { from: jalaliToIso(jy, jm, 1), to: today };
    case 'lastMonth': {
      const pm = jm === 1 ? 12 : jm - 1, py = jm === 1 ? jy - 1 : jy;
      const lastDay = pm === 12 ? (isJalaliLeap(py) ? 30 : 29) : pm <= 6 ? 31 : 30;
      return { from: jalaliToIso(py, pm, 1), to: jalaliToIso(py, pm, lastDay) };
    }
    case 'fiscal': return { from: jalaliToIso(jy, 1, 1), to: today };
    default: return { from: '0000-01-01', to: '9999-12-31' };
  }
}

/** تاریخ امروز (YYYY-MM-DD) به ساعت همین کامپیوتر (تهران)، نه ساعت جهانی.
 * toISOString() تاریخ لندن را می‌دهد و از نیمه‌شب تا ۳:۳۰ بامداد تهران تاریخ دیروز را برمی‌گرداند. */
export function localIsoDate(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
