// «برو درستش کن»: وقتی خطا یعنی «یک چیز هنوز تنظیم نشده»، کنار پیام یک دکمه می‌آید
// که کاربر را مستقیم به همان صفحه می‌برد. فقط متن پیام نگاه می‌شود؛ بک‌اند عوض نمی‌شود.
export interface FixLink { label: string; page: string; intent?: string }

const RULES: { test: RegExp; fix: FixLink }[] = [
  { test: /حساب بانکی/, fix: { label: 'ساخت حساب بانکی', page: 'cheques', intent: 'banks' } },
  { test: /صندوق نقدی/, fix: { label: 'ساخت صندوق', page: 'cheques', intent: 'banks' } },
  { test: /(API|کلید) سایت/, fix: { label: 'تنظیمات همگام‌سازی سایت', page: 'settings', intent: 'site-sync' } },
  { test: /رمز بگذارید|اجازهٔ «/, fix: { label: 'کاربران و دسترسی', page: 'settings', intent: 'users' } },
  { test: /حساب پیش‌فرض/, fix: { label: 'حساب‌های پیش‌فرض', page: 'ledger-std', intent: 'ledger:defaults' } },
  { test: /ماه این تاریخ قفل|سال مالی|ماه .*قفل|قفل کنید|باز کنید/, fix: { label: 'سال مالی', page: 'ledger-std', intent: 'ledger:fiscal' } },
  { test: /فصل را تسویه|مالیات/, fix: { label: 'خزانه و مالیات', page: 'ledger-std', intent: 'ledger:treasury' } },
  { test: /تأمین‌کننده وجود ندارد/, fix: { label: 'تأمین‌کنندگان', page: 'parties', intent: 'suppliers' } },
  { test: /مشتری وجود ندارد/, fix: { label: 'مشتریان', page: 'parties', intent: 'customers' } },
  { test: /دسته‌چک|برگ چک/, fix: { label: 'دسته‌چک‌ها', page: 'cheques', intent: 'books' } },
  { test: /افتتاحیه/, fix: { label: 'ماندهٔ افتتاحیه', page: 'ledger-std', intent: 'ledger:opening' } },
];

export function fixLinkFor(message: string): FixLink | null {
  const m = String(message ?? '');
  if (/وارد برنامه شوید/.test(m)) return null;
  for (const r of RULES) if (r.test.test(m)) return r.fix;
  return null;
}
