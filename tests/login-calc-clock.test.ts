import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { applyOp, percentOf, discountFinal } from '../src/shared/calc';
import { jalaliCalendarGrid, jalaliParts } from '../src/shared/jalali';

describe('login wrong password', () => {
  let s: AccountingService;
  beforeEach(() => { s = new AccountingService(openDb(':memory:')); });
  it('wrong password throws and does not log in; correct password works', () => {
    s.changePassword(1, '', '1111');
    s.setLoginRequired(true);
    s.logout();
    expect(() => s.login('user1', '9999')).toThrow();
    expect(s.authStatus().currentUser).toBeNull();
    expect(() => s.login('nope', '1111')).toThrow();
    expect(s.authStatus().currentUser).toBeNull();
    s.login('user1', '1111');
    expect(s.authStatus().currentUser.id).toBe(1);
  }, 90000);
  it('login screen shows inline Persian error (not only a toast outside the screen)', () => {
    const app = readFileSync('src/renderer/App.tsx', 'utf8');
    expect(app).toContain('نام کاربری یا کلمه عبور اشتباه است');
    expect(app).toContain('auth-error');
    expect(app).toContain("setPassword('')");
  });
});

describe('simple sale calculator', () => {
  it('four operations', () => {
    expect(applyOp(500000, '+', 250000)).toBe(750000);
    expect(applyOp(500000, '-', 125000)).toBe(375000);
    expect(applyOp(120000, '*', 3)).toBe(360000);
    expect(applyOp(360000, '/', 3)).toBe(120000);
    expect(applyOp(100, '/', 0)).toBe(0);
  });
  it('percent and discount final price', () => {
    expect(percentOf(500000, 10)).toBe(50000);
    expect(discountFinal(500000, 10)).toEqual({ discount: 50000, final: 450000 });
    expect(discountFinal(250000, 20)).toEqual({ discount: 50000, final: 200000 });
  });
});

describe('dashboard clock (calendar removed at owner request)', () => {
  it('calendar grid covers the current Shamsi month with today inside', () => {
    const today = new Date().toISOString().slice(0, 10);
    const { jy, jm, jd } = jalaliParts(today);
    const { leadingBlanks, cells } = jalaliCalendarGrid(jy, jm);
    expect(cells.length).toBeGreaterThanOrEqual(29);
    expect(cells.some(c => c.jd === jd && c.iso === today)).toBe(true);
    expect(leadingBlanks).toBe(cells[0].weekday);
  });
  it('dashboard renders analog clock with weekday+date, no calendar, no categories card', () => {
    const dash = readFileSync('src/renderer/pages/Dashboard.tsx', 'utf8');
    expect(dash).toContain('AnalogClock');
    expect(dash).toContain('fill="#ffffff"');
    expect(dash).toContain('clock-date');
    expect(dash).not.toContain('ShamsiCalendar');
    expect(dash).not.toContain('تقویم شمسی');
    expect(dash).not.toContain('دسته‌بندی‌ها');
  });
});
