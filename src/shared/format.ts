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
export function formatRials(v: number): string { return v.toLocaleString('fa-IR') + ' ریال'; }
export function formatQty(qty: number, unit: 'count' | 'weight'): string {
  return unit === 'weight' ? (qty / 1000).toLocaleString('fa-IR', { maximumFractionDigits: 3 }) + ' کیلوگرم' : qty.toLocaleString('fa-IR') + ' عدد';
}
export function toShamsi(iso: string): string {
  const d = new Date(iso.length <= 10 ? iso + 'T12:00:00' : iso);
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
