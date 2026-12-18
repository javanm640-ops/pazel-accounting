import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const rendererFiles = [
  'src/renderer/App.tsx', 'src/renderer/ui.tsx', 'src/renderer/ShamsiDatePicker.tsx',
  ...readdirSync(join(process.cwd(), 'src/renderer/pages')).map(f => 'src/renderer/pages/' + f),
];
const purchase = read('src/renderer/pages/Purchase.tsx');
const app = read('src/renderer/App.tsx');
const css = read('src/renderer/styles.css');

describe('phase1 UI guards', () => {
  it('no browser date input anywhere in renderer; Shamsi picker used instead', () => {
    for (const f of rendererFiles) expect(read(f), f).not.toContain('type="date"');
    expect(purchase).toContain('ShamsiDatePicker');
    expect(read('src/renderer/pages/Treasury.tsx')).toContain('ShamsiDatePicker');
    expect(read('src/renderer/pages/Modules.tsx')).toContain('ShamsiDatePicker');
  });
  it('purchase: multi-part payment tiles, no preselected credit, balance before/after', () => {
    expect(purchase).toContain('روش پرداخت را مشخص کنید');
    expect(purchase).toContain('مانده تأمین‌کننده:');
    expect(purchase).toContain('بعد از این فاکتور');
    expect(purchase).toContain('جمع پرداخت‌ها:');
    expect(purchase).not.toContain("useState(saved?.payMethod ?? 'credit')");
  });
  it('purchase: sticky bar, quick start, details badge, drag&drop, undo/redo corner', () => {
    expect(purchase).toContain('purchase-sticky');
    expect(purchase).toContain('شروع سریع ⚡');
    expect(purchase).toContain('جزئیات بیشتر');
    expect(purchase).toContain('مورد</span>');
    expect(purchase).toContain('onDrop');
    expect(purchase).toContain('saveAttachmentFile');
    expect(css).toContain('.purchase-sticky{position:sticky;bottom:0');
    expect(css).toContain('.purchase-page .purchase-table-wrap{overflow:visible;max-height:none}');
  });
  it('purchase rows: placeholder, same-qty received, amount never dash', () => {
    expect(purchase).toContain('placeholder="بارکد یا نام کالا"');
    expect(purchase).toContain('dir="auto"');
    expect(purchase).toContain('همان مقدار');
    expect(purchase).toContain('{faMoney(lineAmount(l))}');
    expect(css).toContain('.product-search{unicode-bidi:plaintext}');
    expect(css).toContain('@media(max-width:1180px)');
  });
  it('controls placement: update out of shortcut strip, offline dot, help window, kbd ltr', () => {
    expect(app).not.toContain("['update', 'بررسی به‌روزرسانی'");
    expect(app).toContain('offline-dot');
    expect(app).not.toContain('حالت آفلاین — همگام‌سازی سایت هنوز فعال نیست</span>');
    expect(app).toContain('راهنمای میان‌برهای صفحه‌کلید');
    expect(purchase).not.toContain('میان‌برها: <span className="kbd">F2</span>');
    expect(css).toContain('.kbd{direction:ltr;unicode-bidi:isolate}');
  });
  it('attachments copied into app data via main-process IPC', () => {
    const main = read('src/main/main.ts');
    expect(main).toContain("ipcMain.handle('attachments:save'");
    expect(main).toContain("'attachments'");
    expect(read('src/main/preload.ts')).toContain('attachments');
  });
});
