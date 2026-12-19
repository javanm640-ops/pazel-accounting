// بخش «سایت» برنامه: شکل نرمال‌شدهٔ پاسخ‌های endpointهای حسابداری سایت
// (ارسال/مرجوعی/تخفیف/تسویه). پاسخ سایت ممکن است فیلد اختیاری کم داشته باشد یا
// نام جایگزین به کار ببرد؛ اینجا دفاعی خوانده می‌شود و دادهٔ ساختگی ساخته نمی‌شود.
// پول خروجی همیشه ریال صحیح است: فیلد *Rials همان ریال، فیلد *Toman و مبلغ
// عمومی سایت (amount/fee/net) تومان است و ×۱۰ می‌شود.

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  return s ? s : null;
};
const bool = (v: unknown): boolean | null =>
  v === true || v === 1 || v === '1' || v === 'true' ? true
    : v === false || v === 0 || v === '0' || v === 'false' ? false : null;

/** اولین فهرست موجود در پاسخ: خود پاسخ، یا یکی از کلیدهای نام‌برده. */
export function extractArray(data: any, keys: string[]): any[] {
  if (Array.isArray(data)) return data;
  for (const k of keys) if (Array.isArray(data?.[k])) return data[k];
  return [];
}

/**
 * مبلغ به ریال صحیح. اولویت: کلید ریالی، بعد کلید تومانی، بعد کلید عمومی
 * (مبلغ عمومی سایت تومان است). هیچ‌کدام نبود یعنی null، نه صفر ساختگی.
 */
export function moneyToRials(obj: any, rialsKeys: string[], tomanKeys: string[], genericKeys: string[] = []): number | null {
  for (const k of rialsKeys) { const n = num(obj?.[k]); if (n !== null) return Math.round(n); }
  for (const k of tomanKeys) { const n = num(obj?.[k]); if (n !== null) return Math.round(n * 10); }
  for (const k of genericKeys) { const n = num(obj?.[k]); if (n !== null) return Math.round(n * 10); }
  return null;
}

/** روش ارسال سفارش سایت به فارسی؛ مقدار ناشناخته همان متن سایت می‌ماند. */
export function shippingMethodFa(raw: unknown): string {
  const v = String(raw ?? '').trim();
  if (!v) return '—';
  const map: Record<string, string> = {
    post: 'پست پیشتاز', pishtaz: 'پست پیشتاز', post_pishtaz: 'پست پیشتاز', 'post-pishtaz': 'پست پیشتاز',
    courier: 'پیک مشهد', peyk: 'پیک مشهد', mashhad_courier: 'پیک مشهد', 'mashhad-courier': 'پیک مشهد',
    pickup: 'تحویل حضوری', in_person: 'تحویل حضوری', store_pickup: 'تحویل حضوری',
    tipax: 'تیپاکس',
  };
  return map[v.toLowerCase()] ?? v;
}

/** وضعیت سفارش/ارسال سایت به فارسی؛ مقدار ناشناخته همان متن سایت می‌ماند. */
export function siteOrderStatusFa(raw: unknown): string {
  const v = String(raw ?? '').trim();
  if (!v) return '—';
  const map: Record<string, string> = {
    pending: 'در انتظار', paid: 'پرداخت‌شده', processing: 'در حال آماده‌سازی',
    preparing: 'در حال آماده‌سازی', shipped: 'ارسال‌شده', delivered: 'تحویل‌شده',
    cancelled: 'لغو شده', canceled: 'لغو شده', refunded: 'بازپرداخت‌شده',
    returned: 'مرجوع‌شده', completed: 'تکمیل‌شده', failed: 'ناموفق',
    settled: 'تسویه‌شده', settling: 'در حال تسویه', requested: 'درخواست‌شده',
    approved: 'تأییدشده', rejected: 'ردشده', active: 'فعال', inactive: 'غیرفعال',
  };
  return map[v.toLowerCase()] ?? v;
}

// ---------- مرجوعی‌های سایت ----------
export interface SiteReturn {
  id: string; siteOrderId: string | null; customerName: string | null;
  customerPhone: string | null; status: string | null; reason: string | null;
  amountRials: number | null; itemsCount: number | null;
  createdAt: string | null; updatedAt: string | null;
}
export function normalizeSiteReturns(data: any): SiteReturn[] {
  return extractArray(data, ['returns', 'items', 'data', 'results']).map((r: any, i: number) => {
    const items = Array.isArray(r?.items) ? r.items : (Array.isArray(r?.lines) ? r.lines : null);
    return {
      id: String(r?.id ?? r?.returnId ?? r?.siteReturnId ?? i + 1),
      siteOrderId: str(r?.siteOrderId ?? r?.orderId ?? r?.order?.id ?? r?.orderNumber),
      customerName: str(r?.customerName ?? r?.customer?.name),
      customerPhone: str(r?.customerPhone ?? r?.customer?.phone ?? r?.customer?.mobile),
      status: str(r?.status),
      reason: str(r?.reason ?? r?.note ?? r?.description),
      amountRials: moneyToRials(r, ['amountRials', 'refundRials', 'totalRials'],
        ['amountToman', 'refundToman', 'totalToman'], ['amount', 'refundAmount', 'total']),
      itemsCount: items ? items.length : num(r?.itemsCount),
      createdAt: str(r?.createdAt ?? r?.requestedAt ?? r?.date),
      updatedAt: str(r?.updatedAt),
    };
  });
}

// ---------- تسویهٔ زرین‌پال ----------
export interface SiteSettlement {
  id: string; date: string | null; reference: string | null; status: string | null;
  amountRials: number | null; feeRials: number | null; netRials: number | null;
  orderCount: number | null;
}
export interface SiteSettlementsResult {
  settlements: SiteSettlement[];
  totals: { count: number; amountRials: number; feeRials: number; netRials: number };
}
const settlementMoney = (r: any, base: string): number | null =>
  moneyToRials(r, [`${base}Rials`], [`${base}Toman`], [base]);
export function normalizeSiteSettlements(data: any): SiteSettlementsResult {
  const settlements = extractArray(data, ['settlements', 'items', 'data', 'results']).map((r: any, i: number) => {
    const amountRials = settlementMoney(r, 'amount') ?? settlementMoney(r, 'totalAmount');
    const feeRials = settlementMoney(r, 'fee') ?? settlementMoney(r, 'commission');
    let netRials = settlementMoney(r, 'net') ?? settlementMoney(r, 'netAmount') ?? settlementMoney(r, 'payout');
    // خالص اگر سایت نداده ولی مبلغ و کارمزد هست، از همان دو عدد حساب می‌شود.
    if (netRials === null && amountRials !== null && feeRials !== null) netRials = amountRials - feeRials;
    return {
      id: String(r?.id ?? r?.settlementId ?? r?.reference ?? i + 1),
      date: str(r?.settledAt ?? r?.date ?? r?.createdAt ?? r?.paidAt),
      reference: str(r?.reference ?? r?.trackingCode ?? r?.authority ?? r?.settlementId),
      status: str(r?.status),
      amountRials, feeRials, netRials,
      orderCount: num(r?.orderCount ?? r?.ordersCount ?? r?.transactionCount),
    };
  });
  const t = (!Array.isArray(data) && data?.totals && typeof data.totals === 'object') ? data.totals : null;
  const sum = (k: 'amountRials' | 'feeRials' | 'netRials') =>
    settlements.reduce((acc, x) => acc + (x[k] ?? 0), 0);
  return {
    settlements,
    totals: {
      count: num(t?.count) ?? settlements.length,
      amountRials: (t ? settlementMoney(t, 'amount') ?? settlementMoney(t, 'totalAmount') : null) ?? sum('amountRials'),
      feeRials: (t ? settlementMoney(t, 'fee') ?? settlementMoney(t, 'commission') : null) ?? sum('feeRials'),
      netRials: (t ? settlementMoney(t, 'net') ?? settlementMoney(t, 'netAmount') : null) ?? sum('netRials'),
    },
  };
}

// ---------- تخفیف‌های سایت ----------
export interface SiteDiscountProduct {
  siteProductId: string; name: string; categoryName: string | null;
  /** قیمت فروش سایت، تومان. */ priceToman: number | null;
  /** قیمت خط‌خوردهٔ سایت، تومان؛ null یعنی تخفیف خط‌خورده ندارد. */
  compareAtPriceToman: number | null;
  isPuzzleTime: boolean; isActive: boolean | null; stockQuantity: number | null;
}
export interface SiteCoupon {
  id: string | null; code: string;
  /** percent = درصدی، fixed = مبلغی (تومان). */
  type: 'percent' | 'fixed';
  /** درصدی: عدد درصد؛ مبلغی: تومان. */
  value: number | null;
  minOrderToman: number | null; maxDiscountToman: number | null;
  usageLimit: number | null; usedCount: number | null;
  startsAt: string | null; expiresAt: string | null; isActive: boolean;
}
export interface SitePuzzleCategory { id: string; name: string; selected: boolean; }
export interface SitePuzzleTime { mode: string; categories: SitePuzzleCategory[]; }
export interface SiteDiscounts {
  products: SiteDiscountProduct[]; coupons: SiteCoupon[]; puzzleTime: SitePuzzleTime;
}
export const PUZZLE_TIME_MODES: { value: string; label: string }[] = [
  { value: 'selected-categories', label: 'فقط دسته‌های انتخاب‌شده' },
  { value: 'all', label: 'همهٔ دسته‌ها' },
  { value: 'flagged', label: 'فقط کالاهای نشان‌دار پازل تایم' },
];
const couponType = (r: any): 'percent' | 'fixed' => {
  const v = String(r?.type ?? r?.discountType ?? r?.kind ?? '').toLowerCase();
  if (['percent', 'percentage', 'percent_off'].includes(v)) return 'percent';
  if (['fixed', 'amount', 'fixed_amount', 'flat'].includes(v)) return 'fixed';
  if (num(r?.percent) !== null || num(r?.discountPercent) !== null) return 'percent';
  return 'fixed';
};
export function normalizeSiteDiscounts(data: any): SiteDiscounts {
  const root = (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
  const products = extractArray(root, ['products', 'items']).map((p: any, i: number) => ({
    siteProductId: String(p?.siteProductId ?? p?.productId ?? p?.id ?? i + 1),
    name: str(p?.name ?? p?.title) ?? 'کالای سایت',
    categoryName: str(p?.categoryName ?? p?.category?.name),
    priceToman: num(p?.priceToman ?? p?.sitePriceToman ?? p?.price ?? p?.salePrice),
    compareAtPriceToman: num(p?.compareAtPriceToman ?? p?.compareAtPrice),
    isPuzzleTime: bool(p?.isPuzzleTime ?? p?.puzzleTime) ?? false,
    isActive: bool(p?.isActive ?? p?.active),
    stockQuantity: num(p?.stockQuantity ?? p?.stock),
  }));
  const coupons = extractArray(root, ['coupons', 'discountCodes']).map((c: any) => {
    const type = couponType(c);
    return {
      id: c?.id === undefined || c?.id === null ? null : String(c.id),
      code: str(c?.code) ?? '',
      type,
      value: num(c?.value ?? c?.amount ?? c?.percent ?? c?.discountPercent ?? c?.discountAmount),
      minOrderToman: num(c?.minOrderToman ?? c?.minOrderAmount ?? c?.minOrder ?? c?.minimumAmount),
      maxDiscountToman: num(c?.maxDiscountToman ?? c?.maxDiscountAmount ?? c?.maxDiscount),
      usageLimit: num(c?.usageLimit ?? c?.maxUses ?? c?.limit),
      usedCount: num(c?.usedCount ?? c?.usageCount ?? c?.used),
      startsAt: str(c?.startsAt ?? c?.startDate),
      expiresAt: str(c?.expiresAt ?? c?.endDate ?? c?.validUntil),
      isActive: bool(c?.isActive ?? c?.active) ?? true,
    };
  });
  const pt = (root.puzzleTime && typeof root.puzzleTime === 'object') ? root.puzzleTime : {};
  const selectedIds = new Set<string>(
    extractArray(pt, ['categoryIds', 'selectedCategoryIds']).map((x: any) => String(x?.id ?? x)));
  const rawCats = Array.isArray(pt.categories) ? pt.categories
    : (Array.isArray(root.categories) ? root.categories : []);
  const categories: SitePuzzleCategory[] = rawCats.map((c: any) => {
    if (c === null || typeof c !== 'object')
      return { id: String(c), name: String(c), selected: selectedIds.has(String(c)) };
    const id = String(c.id ?? c.siteCategoryId ?? c.categoryId ?? c.name ?? '');
    return {
      id,
      name: str(c.name ?? c.title) ?? id,
      selected: bool(c.selected ?? c.isSelected) ?? selectedIds.has(id),
    };
  }).filter((c: SitePuzzleCategory) => c.id);
  // سایت فهرست همهٔ دسته‌ها را نمی‌فرستد؛ از کالاها ساخته می‌شود.
  const nameById = new Map<string,string>();
  extractArray(pt, ['categoryNames']).forEach((n:any,i:number)=>{ const id=[...selectedIds][i]; if(id) nameById.set(id,String(n)); });
  for (const p of extractArray(root, ['products','items'])) {
    const id = String(p?.siteCategoryId ?? p?.categoryId ?? ''); const name = str(p?.categoryName ?? p?.category?.name);
    if (id && name && !categories.some(c=>c.id===id)) categories.push({id,name,selected:selectedIds.has(id)});
  }
  for (const id of selectedIds)
    if (!categories.some(c => c.id === id)) categories.push({ id, name: nameById.get(id) ?? id, selected: true });
  for (const c of categories) if (nameById.has(c.id) && c.name===c.id) c.name = nameById.get(c.id)!;
  return {
    products, coupons,
    puzzleTime: { mode: (str(pt.mode) === 'selected' ? 'selected-categories' : str(pt.mode)) ?? 'selected-categories', categories },
  };
}
