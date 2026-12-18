import { describe, it, expect } from 'vitest';
import { formatToman, formatTomanInput, parseTomanToRials, rialsToToman, tomanToRials } from '../src/shared/format';

// ذخیره داخلی همیشه ریال صحیح است؛ تومان فقط نمایش/ورودی کاربر (۱ تومان = ۱۰ ریال).
describe('toman display/input over rial storage', () => {
  it('existing rial prices display in toman', () => {
    expect(formatToman(4_455_000)).toBe('۴۴۵٬۵۰۰ تومان');
    expect(formatToman(0)).toBe('۰ تومان');
    expect(formatToman(-1_000_000)).toBe('-۱۰۰٬۰۰۰ تومان');
  });

  it('non-multiple-of-10 rials keep exact one-decimal toman', () => {
    expect(formatToman(4_455_005)).toBe('۴۴۵٬۵۰۰٫۵ تومان');
    expect(formatTomanInput(15)).toBe('۱٫۵');
    expect(formatTomanInput(0)).toBe('');
  });

  it('toman input parses to exact integer rials (Persian digits, separators)', () => {
    expect(parseTomanToRials('445500')).toBe(4_455_000);
    expect(parseTomanToRials('۴۴۵٬۵۰۰')).toBe(4_455_000);
    expect(parseTomanToRials('445,500')).toBe(4_455_000);
    expect(parseTomanToRials('۴۴۵٬۵۰۰٫۵')).toBe(4_455_005);
    expect(parseTomanToRials('')).toBe(0);
    expect(parseTomanToRials('-۱۰۰۰')).toBe(-10_000);
  });

  it('round-trip rials -> toman text -> rials is lossless', () => {
    for (const rials of [0, 1, 9, 10, 15, 99, 100, 4_455_000, 4_455_005, 123_456_789, -50_005]) {
      expect(parseTomanToRials(formatTomanInput(rials) || '0')).toBe(rials);
    }
    for (const toman of [0, 1, 445_500, 1_000_000]) {
      expect(rialsToToman(tomanToRials(toman))).toBe(toman);
    }
  });
});
