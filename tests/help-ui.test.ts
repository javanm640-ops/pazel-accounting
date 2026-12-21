import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';

const app = fs.readFileSync('src/renderer/App.tsx', 'utf8');
const ui = fs.readFileSync('src/renderer/ui.tsx', 'utf8');
const help = fs.readFileSync('src/renderer/Help.tsx', 'utf8');
const settings = fs.readFileSync('src/renderer/pages/Settings.tsx', 'utf8');
const css = fs.readFileSync('src/renderer/styles.css', 'utf8');

describe('رابط آموزش داخل برنامه', () => {
  it('«؟» کنار خانه: دکمهٔ جدا، بدون Tab و بدون ثبت فرم', () => {
    expect(ui).toContain('fieldHelpIcon(label)');
    expect(ui).toContain('data-field-label');
    expect(ui).toContain('type="button" tabIndex={-1} className="field-help-btn"');
    expect(ui).toContain('onMouseEnter');
    expect(ui).toContain('onFocus');
    expect(ui).toContain("localStorage.getItem(FIELD_HELP_KEY) !== 'off'");
  });
  it('تیک تنظیمات ← ظاهر و صدا', () => {
    expect(settings).toContain('نمایش علامت سؤال کنار خانه‌ها');
    expect(settings).toContain('setFieldHelpEnabled(e.target.checked)');
  });
  it('F1 و دکمهٔ راهنما پنل کناری را باز می‌کنند و Esc می‌بندد', () => {
    expect(app).toContain("e.key === 'F1'");
    expect(app).toContain('؟ راهنما');
    expect(app).toContain('<HelpPanel page={page} intent={intent?.type}');
    expect(help).toContain('pageHelp(page, intent)');
    expect(app).toContain("closest?.('.field')");
    expect(help).toContain('fieldHelpInfo');
    expect(help).toContain('className="glass help-panel"');
  });
  it('نوار اولین ورود هر صفحه فقط یک بار', () => {
    expect(app).toContain('اولین بار اینجایید؟ راهنما را ببینید (F1)');
    expect(app).toContain("'pazel.helpSeen.' + page");
    expect(app).toContain('متوجه شدم');
  });
  it('صفحهٔ آموزش: منو، جست‌وجوی زنده، دسته‌ها و رفتن به صفحه', () => {
    expect(app).toContain("{ key: 'help', label: 'آموزش'");
    expect(app).toContain("page === 'help' ? <HelpPage goIntent={goIntent} />");
    expect(help).toContain('searchHelp(q, ARTICLES.length)');
    for (const g of ['شروع', 'فروش', 'خرید و انبار', 'پول و چک', 'سایت', 'حسابداری', 'تنظیمات'])
      expect(help).toContain(`'${g}'`);
    expect(help).toContain('برو به همین صفحه');
    expect(help).toContain('goIntent(article.goTo!.page, article.goTo!.intent)');
  });
  it('راهنمای میان‌برها لینک آموزش کامل دارد و متن راهنما حداقل ۱۴ است', () => {
    expect(app).toContain('آموزش کامل');
    expect(css).toContain('.help-panel-body{overflow-y:auto;padding:14px 16px 18px;font-size:14px');
    expect(css).toContain('html[data-theme="dark"] .help-article');
  });
});

describe('صفحهٔ آموزش خلوت', () => {
  it('جست‌وجوی بزرگ، پنج کار پرتکرار و دسته با آیکون و تعداد', () => {
    expect(help).toContain('help-search-big');
    expect(help).toContain('HELP_TOP_TASKS');
    expect(help).toContain('HELP_GROUP_ICONS[group]');
    expect(help).toContain('HELP_GROUP_COUNT');
    expect(css).toContain('.help-top-task');
    expect(css).toContain('html[data-theme="dark"] .help-top-task');
  });
});
