import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ARTICLES, CONFUSING_FIELDS, EMPTY_STATES, FIELD_HELP, HELP_TOP_TASKS, PAGE_HELP, START_STEPS, TOURS, articleById, fieldHelp, fieldHelpIcon, fieldKey, pageHelp, searchHelp } from '../src/shared/help';

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.tsx') ? [path.join(dir, e.name)] : []);
}
const app = fs.readFileSync('src/renderer/App.tsx', 'utf8');
const navPages = [...new Set([...app.matchAll(/key: '([a-z-]+)', label:/g)].map(m => m[1]))];
const subs = [...app.matchAll(/page: '([a-z-]+)', intent: '([a-z:-]+)'/g)].map(m => [m[1], m[2]] as const);
const routed = [...new Set([...app.matchAll(/page === '([a-z-]+)' \?/g)].map(m => m[1]))];

describe('هر صفحه راهنما دارد', () => {
  it('every menu page and routed page', () => {
    const missing = [...navPages, ...routed, 'settings'].filter(p => !PAGE_HELP[p]);
    expect(missing).toEqual([]);
  });
  it('every menu sub-item resolves to help (its own or its page)', () => {
    const missing = subs.filter(([p, i]) => !pageHelp(p, i)).map(([p, i]) => `${p}:${i}`);
    expect(missing).toEqual([]);
  });
  it('sub-help overrides page help', () => {
    expect(pageHelp('ledger-std', 'ledger:fiscal')?.title).toBe('سال مالی');
    expect(pageHelp('ledger-std', 'unknown')?.title).toBe('حسابداری');
  });
});

describe('هر خانه «؟» دارد', () => {
  it('every static Field label in the app has help text', () => {
    const labels = new Set<string>();
    for (const f of walk('src/renderer')) for (const m of fs.readFileSync(f, 'utf8').matchAll(/Field label="([^"]+)"/g)) labels.add(fieldKey(m[1]));
    const missing = [...labels].filter(l => !FIELD_HELP[l]);
    expect(missing).toEqual([]);
    expect(labels.size).toBeGreaterThan(150);
  });
  it('star is ignored, non-string labels give nothing', () => {
    expect(fieldHelp('شرح سند *')).toBe(FIELD_HELP['شرح سند']);
    expect(fieldHelp(undefined)).toBeNull();
  });
});

describe('آموزش‌ها', () => {
  it('ids unique, links valid, steps present', () => {
    expect(new Set(ARTICLES.map(a => a.id)).size).toBe(ARTICLES.length);
    for (const a of ARTICLES) {
      expect(a.steps.length).toBeGreaterThan(0);
      if (a.goTo) expect(PAGE_HELP[a.goTo.page], a.id).toBeTruthy();
      if (a.goTo?.intent && a.goTo.page !== 'reports') expect(subs.some(([p, i]) => p === a.goTo!.page && i === a.goTo!.intent), `${a.id} ${a.goTo.intent}`).toBe(true);
    }
    for (const [k, p] of Object.entries(PAGE_HELP)) for (const id of p.articles ?? []) expect(articleById(id), `${k} -> ${id}`).toBeTruthy();
  });
  it('search finds by plain words, Arabic letters and digits', () => {
    expect(searchHelp('مرجوعی')[0].id).toBe('customer-return');
    expect(searchHelp('چك برگشت')[0].id).toBe('cheque-bounce');
    expect(searchHelp('پرينتر')[0].id).toBe('receipt-printer');
    expect(searchHelp('اشتباه')[0].id).toBe('fix-mistake');
    expect(searchHelp('xyzqq')).toEqual([]);
    expect(searchHelp('')).toEqual([]);
  });
  it('plain language: no English jargon, money in toman, no rial', () => {
    const all = JSON.stringify([FIELD_HELP, PAGE_HELP, ARTICLES]);
    expect(all).not.toMatch(/ریال|database|journal|ledger entry|IPC|API key/i);
  });
});

describe('خلوت کردن راهنما و خوانایی متن‌ها', () => {
  it('«؟» فقط کنار خانه‌های گیج‌کننده است', () => {
    expect(fieldHelpIcon('تخفیف درصدی ٪')).toBe(true);
    expect(fieldHelpIcon('سررسید چک')).toBe(true);
    expect(fieldHelpIcon('شناسه صیادی (۱۶ رقم)')).toBe(true);
    expect(fieldHelpIcon('نام')).toBe(false);
    expect(fieldHelpIcon('موبایل')).toBe(false);
    expect(fieldHelpIcon('تلفن')).toBe(false);
    for (const f of CONFUSING_FIELDS) expect(FIELD_HELP[f], f).toBeTruthy();
    expect(CONFUSING_FIELDS.length).toBeLessThan(Object.keys(FIELD_HELP).length / 2);
  });
  it('پنج کار پرتکرار صفحهٔ آموزش به صفحهٔ واقعی می‌روند', () => {
    expect(HELP_TOP_TASKS.map(t => t.label)).toEqual(['فروش', 'خرید', 'ثبت چک', 'پشتیبان‌گیری', 'گزارش فروش']);
    for (const t of HELP_TOP_TASKS) expect(PAGE_HELP[t.page], t.id).toBeTruthy();
  });
  it('هر جملهٔ راهنما کمتر از ۱۵ کلمه است', () => {
    const texts: string[] = [
      ...Object.values(FIELD_HELP),
      ...Object.values(PAGE_HELP).flatMap(p => [p.what, ...p.steps, ...(p.tips ?? [])]),
      ...ARTICLES.flatMap(a => [...a.steps, ...(a.tips ?? [])]),
      ...Object.values(EMPTY_STATES).map(e => e.text),
      ...START_STEPS.map(x => x.what),
      ...TOURS.flatMap(t => t.steps.map(x => x.text)),
    ];
    const bad: string[] = [];
    for (const t of texts) for (const sent of t.split(/[.!؟]/)) {
      const words = sent.trim().split(/\s+/).filter(Boolean);
      if (words.length >= 15) bad.push(`${words.length}: ${sent.trim()}`);
    }
    expect(bad).toEqual([]);
  });
});
