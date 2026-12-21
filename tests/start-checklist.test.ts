import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import { EMPTY_STATES, PAGE_HELP, START_STEPS } from '../src/shared/help';
import { startStepDone, usersCustomized, type StartSignals } from '../src/shared/startChecklist';

const none: StartSignals = {
  storePhone: '', usersCustomized: false, hasBankAccount: false, productCount: 0,
  openingStockLines: 0, openingBalanceLines: 0, openCheques: 0, voidedSales: 0, backupCount: 0,
};

describe('چک‌لیست شروع کار', () => {
  it('برنامهٔ تازه هیچ تیکی ندارد و برنامهٔ کامل همه را دارد', () => {
    expect(Object.values(startStepDone(none))).toEqual(Array(8).fill(false));
    const full: StartSignals = {
      storePhone: '05130000000', usersCustomized: true, hasBankAccount: true, productCount: 10,
      openingStockLines: 3, openingBalanceLines: 2, openCheques: 0, voidedSales: 1, backupCount: 1,
    };
    expect(Object.values(startStepDone(full))).toEqual(Array(8).fill(true));
  });
  it('هر قدم فقط با نشانهٔ واقعی خودش تیک می‌خورد', () => {
    expect(startStepDone({ ...none, productCount: 1 }).products).toBe(true);
    expect(startStepDone({ ...none, productCount: 1 }).stock).toBe(false);
    expect(startStepDone({ ...none, openCheques: 1 }).balances).toBe(true);
    expect(startStepDone({ ...none, storePhone: '  ' }).store).toBe(false);
    expect(startStepDone({ ...none, backupCount: 2 }).backup).toBe(true);
  });
  it('کاربر پیش‌فرض دست‌نخورده تیک نمی‌خورد', () => {
    const defaults = [{ name: 'کاربر ۱' }, { name: 'کاربر ۲' }];
    expect(usersCustomized(defaults, false)).toBe(false);
    expect(usersCustomized([{ name: 'مهدی' }, { name: 'کاربر ۲' }], false)).toBe(true);
    expect(usersCustomized(defaults, true)).toBe(true);
    expect(usersCustomized([...defaults, { name: 'کاربر ۳' }], false)).toBe(true);
  });
  it('هشت قدم به ترتیب و مقصدهایشان صفحهٔ واقعی است', () => {
    expect(START_STEPS.map(s => s.id)).toEqual(
      ['store', 'users', 'bank', 'products', 'stock', 'balances', 'test-sale', 'backup']);
    for (const s of START_STEPS) expect(PAGE_HELP[s.page], s.id).toBeTruthy();
    expect(PAGE_HELP['start']).toBeTruthy();
  });
});

describe('صفحه‌های خالی', () => {
  it('متن‌ها کوتاه‌اند و در help.ts هستند', () => {
    for (const [k, v] of Object.entries(EMPTY_STATES)) {
      expect(v.text.split(/\s+/).length, k).toBeLessThan(15);
      expect(v.button.length, k).toBeGreaterThan(0);
    }
    for (const s of START_STEPS) expect(s.what.split(/\s+/).length, s.id).toBeLessThan(15);
  });
  it('صفحه‌های اصلی از EmptyState استفاده می‌کنند', () => {
    for (const f of ['Products', 'Modules', 'Treasury', 'Users', 'SiteSync', 'SiteSection']) {
      const src = fs.readFileSync(`src/renderer/pages/${f}.tsx`, 'utf8');
      expect(src, f).toContain('EmptyState');
      expect(src, f).toContain('EMPTY_STATES');
    }
    const app = fs.readFileSync('src/renderer/App.tsx', 'utf8');
    expect(app).toContain("key: 'start', label: 'شروع کار'");
    expect(app).toContain("page === 'start'");
  });
});
