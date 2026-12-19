import { useEffect, useRef, useState } from 'react';
import { parseNum } from './api';
import { Icon } from './ui';
import { applyOp, discountFinal, percentOf, roundCalc, type CalcOp } from '../shared/calc';

/** پنجرهٔ شناور ماشین‌حساب: در همهٔ صفحه‌ها با میان‌بر بالا یا F11 باز می‌شود،
 *  با جابه‌جایی بین صفحه‌ها می‌ماند و با کشیدن سربرگش جابه‌جا می‌شود. */
export function CalculatorWindow({ onClose }: { onClose: () => void }) {
  const [display, setDisplay] = useState('0');
  const [acc, setAcc] = useState<number | null>(null);
  const [op, setOp] = useState<CalcOp | null>(null);
  const [fresh, setFresh] = useState(true);
  const [pctAmount, setPctAmount] = useState('');
  const [pct, setPct] = useState('');
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  const value = parseNum(display);
  const amount = parseNum(pctAmount);
  const pctVal = parseNum(pct);
  const { discount, final } = discountFinal(amount, pctVal);
  const fa = (v: number) => roundCalc(v).toLocaleString('fa-IR', { maximumFractionDigits: 2 });

  useEffect(() => { rootRef.current?.focus(); }, []);

  const digit = (d: string) => {
    setDisplay(fresh || display === '0' ? (d === '.' ? '0.' : d) : display + d);
    setFresh(false);
  };
  const pressOp = (next: CalcOp) => {
    const cur = acc !== null && op && !fresh ? applyOp(acc, op, value) : value;
    setAcc(cur); setOp(next); setDisplay(String(roundCalc(cur))); setFresh(true);
  };
  const equals = () => {
    if (acc === null || !op) return;
    setDisplay(String(roundCalc(applyOp(acc, op, value))));
    setAcc(null); setOp(null); setFresh(true);
  };
  const percentKey = () => { // درصد از عدد قبلی، مثل ماشین‌حساب ساده: ۵۰۰۰۰۰ + ۱۰٪
    const base = acc ?? value;
    setDisplay(String(roundCalc(percentOf(base, value)))); setFresh(true);
  };
  const clear = () => { setDisplay('0'); setAcc(null); setOp(null); setFresh(true); };
  const backspace = () => setDisplay(display.length > 1 ? display.slice(0, -1) : '0');
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return; // فیلدهای درصد کیبورد خودشان را دارند
    if (/^[0-9.]$/.test(e.key)) digit(e.key);
    else if (['+', '-', '*', '/'].includes(e.key)) pressOp(e.key as CalcOp);
    else if (e.key === 'Enter' || e.key === '=') equals();
    else if (e.key === '%') percentKey();
    else if (e.key === 'Escape') { onClose(); return; }
    else if (e.key === 'Backspace') backspace();
    else return;
    e.preventDefault();
  };

  const startDrag = (e: React.PointerEvent) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDrag = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const w = rootRef.current?.offsetWidth ?? 320;
    setPos({
      x: Math.min(Math.max(4, e.clientX - dragRef.current.dx), window.innerWidth - w - 4),
      y: Math.min(Math.max(4, e.clientY - dragRef.current.dy), window.innerHeight - 60),
    });
  };
  const endDrag = () => { dragRef.current = null; };

  const keys: [string, () => void, string?][] = [
    ['C', clear, 'calc-clear'], ['٪', percentKey], ['÷', () => pressOp('/')], ['×', () => pressOp('*')],
    ['۷', () => digit('7')], ['۸', () => digit('8')], ['۹', () => digit('9')], ['−', () => pressOp('-')],
    ['۴', () => digit('4')], ['۵', () => digit('5')], ['۶', () => digit('6')], ['+', () => pressOp('+')],
    ['۱', () => digit('1')], ['۲', () => digit('2')], ['۳', () => digit('3')], ['=', equals, 'calc-eq'],
    ['۰', () => digit('0')], ['.', () => digit('.')], ['⌫', backspace],
  ];
  return (
    <div ref={rootRef} className="calc-window" tabIndex={0} onKeyDown={onKey} role="dialog" aria-label="ماشین‌حساب"
      style={pos ? { left: pos.x, top: pos.y, insetInlineStart: 'auto' } : undefined}>
      <div className="calc-head" onPointerDown={startDrag} onPointerMove={onDrag} onPointerUp={endDrag}>
        <span><Icon name="calc" size={17} />ماشین‌حساب</span>
        <button type="button" className="icon-btn" aria-label="بستن ماشین‌حساب" title="بستن (F11)"
          onPointerDown={e => e.stopPropagation()} onClick={onClose}><Icon name="x" size={16} /></button>
      </div>
      <div className="calc-display" dir="ltr">{fa(value)}{op ? ` ${op === '*' ? '×' : op === '/' ? '÷' : op}` : ''}</div>
      <div className="calc-keys">
        {keys.map(([label, fn, cls]) => (
          <button key={label} type="button" className={`calc-key ${cls ?? ''}`}
            onClick={fn} onMouseUp={() => rootRef.current?.focus()}>{label}</button>))}
      </div>
      <div className="calc-pct">
        <label className="field"><span>مبلغ (تومان)</span>
          <input className="input num" inputMode="decimal" placeholder="۰" value={pctAmount}
            onChange={e => setPctAmount(e.target.value)} /></label>
        <label className="field"><span>درصد تخفیف ٪</span>
          <input className="input num" inputMode="decimal" placeholder="۰" value={pct}
            onChange={e => setPct(e.target.value)} /></label>
      </div>
      <div className="summary-line"><span>مبلغ تخفیف</span><strong>{fa(discount)} تومان</strong></div>
      <div className="summary-line"><span>قیمت نهایی</span><strong>{fa(final)} تومان</strong></div>
    </div>
  );
}
