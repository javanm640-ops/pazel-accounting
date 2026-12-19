import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

describe('calculator floating window', () => {
  it('is removed from the bottom of the sale page', () => {
    const sale = read('src/renderer/pages/Sale.tsx');
    expect(sale).not.toContain('ماشین‌حساب فروش و درصد');
    expect(sale).not.toContain('SaleCalc');
    expect(sale).not.toContain('درج در');
  });
  it('has a top shortcut button on all pages with F11', () => {
    const app = read('src/renderer/App.tsx');
    expect(app).toContain('ماشین‌حساب<span className="kbd">F11</span>');
    expect(app).toContain("e.key === 'F11'");
    expect(app).toContain('<CalculatorWindow');
  });
  it('opens in its own draggable window without extra insert buttons', () => {
    const calc = read('src/renderer/Calculator.tsx');
    expect(calc).toContain('calc-window');
    expect(calc).toContain('onPointerDown={startDrag}');
    expect(calc).not.toContain('درج در');
    expect(calc).not.toContain('قیمت نهایی');
    expect(calc).not.toContain('مبلغ (تومان)');
    expect(calc).not.toContain('درصد تخفیف');
    expect(calc).toContain('حافظهٔ محاسبه‌ها');
    expect(calc).toContain('pazel.calcHistory');
    expect(calc).toContain('پاک کردن حافظه');
    expect(calc).toContain("'MC'");
    expect(calc).toContain("'MR'");
    expect(calc).toContain("'M+'");
    expect(calc).toContain('reuse(h.result)');
  });
  it('shows history only after equals, hides on new calculation', () => {
    const calc = read('src/renderer/Calculator.tsx');
    expect(calc).toContain('useState(false)');
    expect(calc).toContain('{showHistory && (<div className="calc-history">');
    expect(calc).toContain('setShowHistory(true)');
    expect(calc).toContain('setShowHistory(false)');
  });
});

import { persianAmountWords } from '../src/shared/calc';
describe('persian amount words', () => {
  it('converts up to 20 digits', () => {
    expect(persianAmountWords('0')).toBe('صفر');
    expect(persianAmountWords('990000')).toBe('نهصد و نود هزار');
    expect(persianAmountWords('12345678901234567890')).toContain('کوینتیلیون');
  });
});
