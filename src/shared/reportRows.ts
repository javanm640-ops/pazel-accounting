/** محافظ شکل داده در مرز رابط: هر دادهٔ ناقص/قبلی/undefined به شکل امن تبدیل می‌شود، نه کرش `.map`. */
export const asArray = <T = any>(v: any): T[] => (Array.isArray(v) ? v : []);
export const asObject = (v: any): Record<string, any> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const num = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** همهٔ کلیدهای گزارش؛ تست‌ها برای هرکدام دادهٔ خالی/ناقص را امتحان می‌کنند. */
export const REPORT_KEYS = [
  'purchase-invoices', 'purchase-by-supplier', 'purchase-by-product', 'price-compare', 'purchase-returns',
  'supplier-balances', 'supplier-statement', 'unsettled', 'payments',
  'cheques-all', 'cheque-due', 'cheque-bounced', 'cheque-monthly', 'cheque-history',
  'stock', 'kardex', 'inventory-value', 'reorder', 'waste', 'stale',
  'sales-period', 'profit', 'best-low-margin', 'total-debt', 'cashflow', 'vat', 'audit', 'voided',
] as const;

const ARRAY_REPORTS = new Set([
  'purchase-invoices', 'purchase-by-supplier', 'purchase-by-product', 'price-compare', 'purchase-returns',
  'supplier-balances', 'total-debt', 'unsettled', 'cheques-all', 'cheque-monthly', 'reorder', 'stale',
  'sales-period', 'profit', 'best-low-margin', 'cashflow', 'audit', 'voided',
]);

/** خروجی همیشه شکلی دارد که صفحهٔ گزارش بدون بررسی اضافه بتواند رویش `.map` بزند. */
const ARRAY_FIELDS = ['rows', 'statement', 'purchases', 'payments', 'cheques', 'bounced', 'overdue',
  'discrepancies', 'adjustments', 'wasteDocs', 'nearCheques', 'supplierDebtors', 'lowStock', 'lastDocuments'];
/** هر فیلد آرایه‌ایِ شناخته‌شده که آرایه نیست، فهرست خالی می‌شود. */
export function sanitizeArrayFields<T extends Record<string, any>>(d: T): T {
  for (const f of ARRAY_FIELDS) if (f in d && !Array.isArray(d[f])) (d as any)[f] = [];
  return d;
}
function normalizeReportDataInner(key: string, data: any): any {
  if (data === null || data === undefined) return null;
  if (ARRAY_REPORTS.has(key)) return asArray(data);
  const d = asObject(data);
  switch (key) {
    case 'supplier-statement': return {
      ...d, supplier: asObject(d.supplier), balanceRials: num(d.balanceRials),
      statement: asArray(d.statement), purchases: asArray(d.purchases),
      payments: asArray(d.payments), cheques: asArray(d.cheques),
    };
    case 'payments': return { ...d, rows: asArray(d.rows), totalInRials: num(d.totalInRials), totalOutRials: num(d.totalOutRials) };
    case 'cheque-due': return { dash: normalizeChequeDashboard(d.dash), rows: asArray(d.rows) };
    case 'cheque-bounced': return { bounced: asArray(d.bounced), overdue: asArray(d.overdue) };
    case 'cheque-history': return { cheque: d.cheque ?? null, rows: asArray(d.rows) };
    case 'stock': case 'inventory-value': return { rows: asArray(d.rows), totalRials: num(d.totalRials) };
    case 'kardex': return {
      product: { name: '', unit: 'count', ...asObject(d.product) },
      rows: asArray(d.rows), closingQty: num(d.closingQty), valueRials: num(d.valueRials),
    };
    case 'waste': return {
      waste: { wasteRials: num(asObject(d.waste).wasteRials), returns: asArray(asObject(d.waste).returns) },
      discrepancies: asArray(d.discrepancies), adjustments: asArray(d.adjustments), wasteDocs: asArray(d.wasteDocs),
    };
    case 'vat': return {
      purchaseDocs: num(d.purchaseDocs), purchaseVatRials: num(d.purchaseVatRials),
      saleDocs: num(d.saleDocs), saleVatRials: num(d.saleVatRials), netVatRials: num(d.netVatRials),
    };
    default: return data;
  }
}

export function normalizeChequeDashboard(data: any) {
  const d = asObject(data);
  const bucket = (v: any) => ({ count: num(asObject(v).count), totalRials: num(asObject(v).totalRials) });
  return {
    ...d, today: bucket(d.today), next7: bucket(d.next7), next30: bucket(d.next30), overdue: bucket(d.overdue),
    payableOpen: bucket(d.payableOpen), receivableOpen: bucket(d.receivableOpen),
  };
}

export function normalizeDashboardCards(data: any) {
  if (data === null || data === undefined) return null;
  const d = asObject(data);
  return {
    ...d, supplierDebtRials: num(d.supplierDebtRials), nearCheques: asArray(d.nearCheques),
    supplierDebtors: asArray(d.supplierDebtors), lowStock: asArray(d.lowStock),
    lastDocuments: asArray(d.lastDocuments),
  };
}

/** ردیف‌های گزارش چک با محافظ شکل داده؛ دادهٔ ناقص/قبلی = فهرست خالی، نه کرش. */
export function chequeReportRows(key: string, data: any): any[] {
  if (key === 'cheques-all') return asArray(data);
  if (key === 'cheque-due') return asArray(asObject(data).rows);
  if (key === 'cheque-bounced') {
    const d = asObject(data);
    const bounced = asArray(d.bounced);
    const overdue = asArray(d.overdue).filter((c: any) => c?.status !== 'bounced');
    return [...bounced, ...overdue];
  }
  return [];
}

/** نرمال‌سازی گزارش + پاک‌سازی هر فیلد آرایه‌ایِ ناقصِ باقی‌مانده. */
export function normalizeReportData(key: string, data: any): any {
  const d = normalizeReportDataInner(key, data);
  return d && typeof d === 'object' && !Array.isArray(d) ? sanitizeArrayFields(d) : d;
}

/** استور رابط: هر فیلد فهرستیِ undefined/ناقص در مبدأ فهرست خالی می‌شود تا هیچ صفحه‌ای روی `.map` نیفتد. */
export const STORE_LIST_FIELDS = ['products', 'categories', 'customers', 'suppliers', 'banks', 'cheques', 'alerts',
  'lowStock', 'series', 'users', 'payments', 'journal', 'documents'] as const;
export function normalizeStoreData(data: any): Record<string, any> {
  const d = asObject(data);
  const out: Record<string, any> = { ...d, stats: asObject(d.stats) };
  for (const f of STORE_LIST_FIELDS) out[f] = asArray(d[f]);
  return out;
}
