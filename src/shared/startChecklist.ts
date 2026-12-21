// تیک قدم‌های «شروع کار» فقط از داده و رویداد واقعی برنامه می‌آید؛ هیچ تیکی ساختگی نیست.
// این تابع خالص است تا با تست پوشش داده شود؛ صفحه فقط نشانه‌های واقعی را جمع می‌کند.

export interface StartSignals {
  /** تلفن فروشگاه روی فیش ثبت شده (چاپ آزمایشی رویداد ذخیره‌شده ندارد). */
  storePhone: string;
  /** کاربران از حالت پیش‌فرض «کاربر ۱/۲» درآمده‌اند: نام عوض شده، رمز دارد یا کاربر تازه ساخته شده. */
  usersCustomized: boolean;
  /** دست‌کم یک حساب بانکی فعال هست (صندوق نقدی پیش‌فرض همیشه هست و کافی نیست). */
  hasBankAccount: boolean;
  productCount: number;
  /** ردیف موجودی کالا در ماندهٔ افتتاحیه هست. */
  openingStockLines: number;
  /** ردیف مانده (مشتری/تأمین‌کننده/چک/صندوق و بانک/سایر) در ماندهٔ افتتاحیه هست. */
  openingBalanceLines: number;
  /** چک باز (پاس‌نشده یا وصول‌نشده) در برنامه هست. */
  openCheques: number;
  /** سند فروش باطل یا برگشت‌خورده هست؛ یعنی فروش آزمایشی زده و باطل شده. */
  voidedSales: number;
  /** تعداد فایل‌های پشتیبان خودکار روی همین کامپیوتر. */
  backupCount: number;
}

export type StartStepId = 'store' | 'users' | 'bank' | 'products' | 'stock' | 'balances' | 'test-sale' | 'backup';

export function startStepDone(s: StartSignals): Record<StartStepId, boolean> {
  return {
    store: s.storePhone.trim().length > 0,
    users: s.usersCustomized,
    bank: s.hasBankAccount,
    products: s.productCount > 0,
    stock: s.openingStockLines > 0,
    balances: s.openingBalanceLines > 0 || s.openCheques > 0,
    'test-sale': s.voidedSales > 0,
    backup: s.backupCount > 0,
  };
}

/** کاربر پیش‌فرض دست‌نخورده یعنی فقط «کاربر ۱» و «کاربر ۲» بدون رمز. */
export function usersCustomized(users: { name?: string; has_password?: unknown }[], authEnabled: boolean): boolean {
  if (authEnabled) return true;
  const list = Array.isArray(users) ? users : [];
  if (list.length > 2) return true;
  return list.some(u => u.has_password || !['کاربر ۱', 'کاربر ۲'].includes(String(u.name ?? '').trim()));
}
