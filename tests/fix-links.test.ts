import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import { fixLinkFor } from '../src/shared/fixLinks';

describe('خطاهای «اول فلان را بسازید» دکمهٔ رفتن به همان صفحه دارند', () => {
  it('maps setup errors to the page that fixes them', () => {
    expect(fixLinkFor('اول حساب بانکی خودتان را بسازید: چک‌ها ← بانک‌ها ← حساب بانکی ما')).toMatchObject({ page: 'cheques', intent: 'banks' });
    expect(fixLinkFor('اول صندوق نقدی را بسازید: چک‌ها ← بانک‌ها ← حساب بانکی ما')).toMatchObject({ page: 'cheques', intent: 'banks' });
    expect(fixLinkFor('کلید API سایت تنظیم نشده است؛ اول آن را در تنظیمات همگام‌سازی وارد کنید')).toMatchObject({ intent: 'site-sync' });
    expect(fixLinkFor('اجازهٔ «تغییر تاریخ سند» را ندارید')).toMatchObject({ page: 'settings', intent: 'users' });
    expect(fixLinkFor('ماه این تاریخ قفل است؛ اصلاح فقط با سند تازه در دورهٔ باز')).toMatchObject({ intent: 'ledger:fiscal' });
    expect(fixLinkFor('حساب پیش‌فرض «bank» تعریف نشده است')).toMatchObject({ intent: 'ledger:defaults' });
  });
  it('ordinary errors get no button', () => {
    expect(fixLinkFor('پول دریافتی از مبلغ فاکتور بیشتر است')).toBeNull();
    expect(fixLinkFor('اول وارد برنامه شوید')).toBeNull();
  });
  it('every target page exists in the menu', () => {
    const app = fs.readFileSync('src/renderer/App.tsx', 'utf8');
    for (const m of ['banks', 'site-sync', 'users', 'ledger:fiscal', 'ledger:defaults', 'ledger:treasury', 'suppliers', 'customers', 'books', 'ledger:opening'])
      expect(app).toContain(`intent: '${m}'`);
    expect(app).toContain('برو درستش کن');
  });
});
