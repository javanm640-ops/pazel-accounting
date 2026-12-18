import { describe, expect, it } from 'vitest';
import {
  addDaysIso, formatJalaliInput, isValidJalali, jalaliAddMonths, jalaliCalendarGrid,
  jalaliMonthDays, jalaliParts, jalaliToIso, jalaliWeekday, maskJalaliInput, parseShamsi,
} from '../src/shared/jalali';

describe('jalali date picker logic', () => {
  it('round-trips Jalali <-> ISO across leap and normal years', () => {
    for (const [jy, jm, jd] of [[1403, 12, 30], [1404, 1, 1], [1405, 9, 27], [1400, 6, 31], [1399, 12, 30]] as const) {
      const iso = jalaliToIso(jy, jm, jd);
      expect(jalaliParts(iso)).toEqual({ jy, jm, jd });
    }
    expect(jalaliToIso(1403, 1, 1)).toBe('2024-03-20');
    expect(jalaliToIso(1404, 1, 1)).toBe('2025-03-21'); // ۱۴۰۳ کبیسه
  });
  it('validates month lengths incl. Esfand leap rule', () => {
    expect(jalaliMonthDays(1403, 12)).toBe(30);
    expect(jalaliMonthDays(1404, 12)).toBe(29);
    expect(isValidJalali(1404, 12, 30)).toBe(false);
    expect(isValidJalali(1405, 7, 31)).toBe(false); // مهر ۳۰ روز است
    expect(isValidJalali(1405, 6, 31)).toBe(true);
    expect(parseShamsi('۱۴۰۴/۱۲/۳۰')).toBeNull();
    expect(parseShamsi('1405/13/01')).toBeNull();
  });
  it('parses Persian/Arabic digits, slashes, dashes and compact form; storage stays ISO', () => {
    expect(parseShamsi('۱۴۰۵/۰۹/۲۷')).toBe(jalaliToIso(1405, 9, 27));
    expect(parseShamsi('1405-9-27')).toBe(jalaliToIso(1405, 9, 27));
    expect(parseShamsi('14050927')).toBe(jalaliToIso(1405, 9, 27));
    expect(parseShamsi('٢٧')).toBeNull();
    expect(parseShamsi('')).toBeNull();
  });
  it('formats input with Persian digits and masks typing', () => {
    expect(formatJalaliInput(jalaliToIso(1405, 9, 7))).toBe('۱۴۰۵/۰۹/۰۷');
    expect(formatJalaliInput('')).toBe('');
    expect(maskJalaliInput('14050927')).toBe('۱۴۰۵/۰۹/۲۷');
    expect(maskJalaliInput('۱۴۰۵/۰۹')).toBe('۱۴۰۵/۰۹');
    expect(maskJalaliInput('abc1405x09y27777')).toBe('۱۴۰۵/۰۹/۲۷');
  });
  it('calendar grid: Saturday-first blanks, month lengths, weekday', () => {
    const esfandLeap = jalaliCalendarGrid(1403, 12);
    expect(esfandLeap.cells).toHaveLength(30);
    expect(esfandLeap.leadingBlanks).toBe(esfandLeap.cells[0].weekday);
    expect(jalaliCalendarGrid(1404, 12).cells).toHaveLength(29);
    // 2024-03-20 چهارشنبه بود => شنبه=۰ پس چهارشنبه=۴
    expect(jalaliWeekday('2024-03-20')).toBe(4);
    for (const c of esfandLeap.cells) expect(jalaliParts(c.iso).jd).toBe(c.jd);
  });
  it('month navigation and day stepping (keyboard arrows)', () => {
    expect(jalaliAddMonths(1405, 12, 1)).toEqual({ jy: 1406, jm: 1 });
    expect(jalaliAddMonths(1405, 1, -1)).toEqual({ jy: 1404, jm: 12 });
    expect(addDaysIso(jalaliToIso(1403, 12, 30), 1)).toBe(jalaliToIso(1404, 1, 1));
    expect(addDaysIso(jalaliToIso(1405, 9, 27), -7)).toBe(jalaliToIso(1405, 9, 20));
  });
});
