// قرارداد و قواعد مشترک همگام‌سازی سایت (فاز ۳).
// جزئیات کامل قرارداد سرور: docs/site-sync-contract.md
export type SyncState = 'disabled' | 'offline' | 'syncing' | 'uptodate' | 'error';
export const SYNC_STATE_FA: Record<SyncState, string> = {
  disabled: 'غیرفعال', offline: 'آفلاین', syncing: 'در حال همگام‌سازی', uptodate: 'به‌روز', error: 'خطا',
};
/** موجودی قابل فروش سایت: موجودی فیزیکی منهای موجودی اطمینان؛ هرگز منفی نیست. */
export const sellableQty = (stockQty: number, safetyStock: number): number =>
  Math.max(0, Math.trunc(stockQty) - Math.max(0, Math.trunc(safetyStock)));
/** نمایش ماسک‌شدهٔ کلید API؛ خود کلید هرگز به رابط برنمی‌گردد. */
export const maskApiKey = (key: string | null | undefined): string => {
  const k = String(key ?? '');
  if (!k) return '';
  return k.length <= 4 ? '••••' : '••••••••' + k.slice(-4);
};
/** تأخیر تلاش دوباره: نمایی با سقف ۵ دقیقه (۱، ۲، ۴، ۸… ثانیه). */
export const backoffMs = (attempt: number, baseMs = 1000): number =>
  Math.min(5 * 60 * 1000, baseMs * 2 ** Math.max(0, Math.min(20, attempt - 1)));
/**
 * نشانی پایهٔ API سایت. HTTPS الزامی است؛ HTTP فقط برای localhost
 * (تست و سرور آزمایشی محلی) پذیرفته می‌شود تا کلید روی شبکهٔ باز نرود.
 */
export function normalizeBaseUrl(raw: string): string {
  const s = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!s) return '';
  let u: URL;
  try { u = new URL(s); } catch { throw new Error('نشانی API سایت معتبر نیست؛ مثل https://pazelsalamati.ir'); }
  const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local))
    throw new Error('نشانی API سایت باید HTTPS باشد (HTTP فقط برای localhost مجاز است)');
  if (u.username || u.password) throw new Error('نام کاربری و رمز را داخل نشانی نگذارید؛ کلید API جدا وارد می‌شود');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}
export const SYNC_API_KEY_SETTING = 'sync_api_key';
export const isSecretSetting = (key: string): boolean => key === SYNC_API_KEY_SETTING;
export const DEFAULT_SYNC_BASE_URL = 'https://pazelsalamati.ir';

// ---------- کاتالوگ سایت (دریافت دسته‌بندی و کالا) ----------
export interface SiteCatalogCategory {
  siteCategoryId: string | number; name: string; slug?: string | null;
  sortOrder?: number | null; isActive?: boolean | null; imageUrl?: string | null;
}
export interface SiteCatalogProduct {
  siteProductId: string | number; name: string; slug?: string | null;
  sitePriceToman?: number | null; compareAtPriceToman?: number | null;
  stockQuantity?: number | null; unit?: string | null; weightGrams?: number | null;
  siteCategoryId?: string | number | null; categoryName?: string | null;
  barcode?: string | null; imageUrl?: string | null;
  isActive?: boolean | null; isPuzzleTime?: boolean | null; updatedAt?: string | null;
}
export interface CatalogStockDiff { name: string; siteStock: number; localStock: number; }
export interface CatalogImportResult {
  ok: true; syncedAt: string; serverTime: string | null; version: string | null;
  categoriesCreated: number; categoriesUpdated: number; categoriesUnchanged: number;
  productsCreated: number; productsUpdated: number; productsLinked: number; linked: number;
  productsUnchanged: number; inactive: number; productsInactive: number;
  /** تعداد کالاهایی که موجودی برنامه‌شان با سند تعدیل به موجودی سایت رسید. */
  stockDiffCount: number; stockDiffExamples: CatalogStockDiff[]; warnings: string[];
  stockUpdated: number; stockUnchangedCount: number; stockAdjustmentDocId: number | null;
  imagesDownloaded: number; imagesSkipped: number; imagesFailed: number;
  categoryImagesDownloaded: number; categoryImagesSkipped: number; categoryImagesFailed: number;
  imageFailExamples: string[];
}
/**
 * نرمال‌سازی نام برای وصل کردن کالای موجودِ بدون شناسهٔ سایت:
 * ي/ك عربی ← ی/ک فارسی، ارقام فارسی/عربی ← لاتین، نیم‌فاصله و فاصله‌های اضافه یکی می‌شوند.
 */
export function normalizeCatalogName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/ي/g, 'ی').replace(/ى/g, 'ی').replace(/ك/g, 'ک').replace(/ة/g, 'ه')
    .replace(/[ً-ٰٟ]/g, '').replace(/ـ/g, '')
    .replace(/[\u200c\u00a0]/g, ' ')
    .trim().replace(/\s+/g, ' ')
    .toLowerCase();
}
/** واحد سایت: فقط «کیلوگرم» وزنی است؛ بقیه (عدد، بسته، …) عددی حساب می‌شوند. */
export const catalogUnitKind = (unitLabel: unknown): 'count' | 'weight' =>
  normalizeCatalogName(unitLabel) === 'کیلوگرم' ? 'weight' : 'count';
/** تومان سایت ← ریال صحیح برنامه (×۱۰). مقدار نامعتبر/منفی یعنی null تا قیمت قبلی پاک نشود. */
export function tomanToRials(toman: unknown): number | null {
  if (toman === null || toman === undefined || toman === '') return null;
  const n = Number(toman);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 10);
}

/**
 * موجودی سایت ← موجودی برنامه (واحد پایه).
 * کالای وزنی سایت با واحد کیلوگرم می‌آید و برنامه گرم نگه می‌دارد (×۱۰۰۰)؛
 * بقیه همان عددند. موجودی منفی سایت هرگز وارد برنامه نمی‌شود (کف صفر).
 */
export function siteStockToLocalQty(siteStock: number, siteUnitLabel: unknown, localUnit: string): number {
  const n = Math.max(0, Math.trunc(Number(siteStock) || 0));
  return localUnit === 'weight' && catalogUnitKind(siteUnitLabel) === 'weight' ? n * 1000 : n;
}
