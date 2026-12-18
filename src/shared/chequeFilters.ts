import { jalaliCalendarGrid, jalaliParts } from './jalali';

/* فیلتر و تقویم سررسید چک — منطق خالص، هم در رابط و هم در تست استفاده می‌شود. */
export interface ChequeFilter {
  direction?: string; status?: string;
  bankId?: number; bankAccountId?: number;
  partyType?: string; partyId?: number;
  fromIso?: string; toIso?: string;
  minAmountRials?: number; maxAmountRials?: number;
  q?: string; // شماره چک، شناسه صیادی یا نام ذی‌نفع/طرف
}
const faDigitsToEn = (s: string) => s.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
  .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

export function filterCheques<T extends Record<string, any>>(rows: T[], f: ChequeFilter,
  partyNameOf?: (c: T) => string | undefined): T[] {
  const q = faDigitsToEn((f.q ?? '').trim());
  return rows.filter(c => {
    if (f.direction && (c.direction ?? 'payable') !== f.direction) return false;
    if (f.status && f.status !== 'all' && c.status !== f.status) return false;
    if (f.bankId && Number(c.bank_id ?? 0) !== f.bankId) return false;
    if (f.bankAccountId && Number(c.bank_account_id ?? 0) !== f.bankAccountId) return false;
    if (f.partyType && c.payee_type !== f.partyType) return false;
    if (f.partyId && Number(c.payee_id ?? 0) !== f.partyId) return false;
    if (f.fromIso && c.due_date_iso < f.fromIso) return false;
    if (f.toIso && c.due_date_iso > f.toIso) return false;
    if (f.minAmountRials && Number(c.amount_rials) < f.minAmountRials) return false;
    if (f.maxAmountRials && Number(c.amount_rials) > f.maxAmountRials) return false;
    if (q) {
      const hay = [c.cheque_number, c.sayad_id, c.beneficiary_name, partyNameOf?.(c)]
        .filter(Boolean).map(x => faDigitsToEn(String(x))).join(' ');
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** چک‌های سررسید هر روز ISO (برای تقویم و کلیک روی روز). */
export function chequesByIsoDay<T extends Record<string, any>>(rows: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const c of rows) {
    const day = String(c.due_date_iso ?? '').slice(0, 10);
    if (!day) continue;
    const list = map.get(day) ?? [];
    list.push(c);
    map.set(day, list);
  }
  return map;
}

export interface ChequeCalendarCell {
  jd: number; iso: string; weekday: number;
  cheques: any[]; totalRials: number; openCount: number;
}
/** خانه‌های تقویم یک ماه شمسی با چک‌های سررسید همان روز. */
export function chequeCalendarMonth(rows: any[], jy: number, jm: number):
  { leadingBlanks: number; cells: ChequeCalendarCell[]; monthTotalRials: number; monthCount: number } {
  const byDay = chequesByIsoDay(rows.filter(c => {
    const p = jalaliParts(String(c.due_date_iso));
    return p.jy === jy && p.jm === jm;
  }));
  const { leadingBlanks, cells } = jalaliCalendarGrid(jy, jm);
  const open = ['issued', 'received', 'deposited'];
  const out = cells.map(cell => {
    const cheques = byDay.get(cell.iso) ?? [];
    return { ...cell, cheques,
      totalRials: cheques.reduce((s, c) => s + Number(c.amount_rials ?? 0), 0),
      openCount: cheques.filter(c => open.includes(c.status)).length };
  });
  return { leadingBlanks, cells: out,
    monthTotalRials: out.reduce((s, c) => s + c.totalRials, 0),
    monthCount: out.reduce((s, c) => s + c.cheques.length, 0) };
}
