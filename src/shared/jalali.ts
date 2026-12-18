/* ---------- تاریخ شمسی: تبدیل و میان‌برهای بازه ---------- */
export const faToEn = (s: string) => s.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
  .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
export function jalaliParts(iso: string): { jy: number; jm: number; jd: number } {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(new Date(iso + 'T12:00:00'));
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value ?? 0);
  return { jy: get('year'), jm: get('month'), jd: get('day') };
}
const isJalaliLeap = (jy: number) => [1, 5, 9, 13, 17, 22, 26, 30].includes(((jy % 33) + 33) % 33);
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
  const m = faToEn(text).trim().match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return jalaliToIso(y, mo, d);
}
const addDays = (iso: string, days: number) =>
  new Date(new Date(iso + 'T12:00:00').getTime() + days * 86400000).toISOString().slice(0, 10);
export type RangeKey = 'today' | 'week' | 'month' | 'lastMonth' | 'fiscal' | 'all' | 'custom';
export function rangeOf(key: RangeKey, today = new Date().toISOString().slice(0, 10)): { from: string; to: string } {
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
