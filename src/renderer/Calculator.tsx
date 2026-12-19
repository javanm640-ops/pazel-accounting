import { useEffect, useRef, useState } from 'react';
import { parseNum } from './api';
import { Icon } from './ui';
import { applyOp, percentOf, persianAmountWords, roundCalc, type CalcOp } from '../shared/calc';

type HistoryItem = { expr: string; result: number; at: number };
const HISTORY_KEY = 'pazel.calcHistory';
const MEMORY_KEY = 'pazel.calcMemory';
const HISTORY_LIMIT = 50;

function loadHistory(): HistoryItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter(h => h && typeof h.expr === 'string' && Number.isFinite(h.result)).slice(0, HISTORY_LIMIT) : [];
  } catch { return []; }
}

/** پنجرهٔ شناور ماشین‌حساب: در همهٔ صفحه‌ها با میان‌بر بالا یا F11 باز می‌شود،
 *  با جابه‌جایی بین صفحه‌ها می‌ماند و با کشیدن سربرگش جابه‌جا می‌شود.
 *  هر محاسبه در حافظهٔ تاریخچه ذخیره می‌شود و با کلیک دوباره قابل استفاده است. */
export function CalculatorWindow({ onClose }: { onClose: () => void }) {
  const [display, setDisplay] = useState('0');
  const [acc, setAcc] = useState<number | null>(null);
  const [op, setOp] = useState<CalcOp | null>(null);
  const [fresh, setFresh] = useState(true);
  const [history, setHistory] = useState<HistoryItem[]>(loadHistory);
  const [memory, setMemory] = useState<number>(() => {
    const v = Number(localStorage.getItem(MEMORY_KEY));
    return Number.isFinite(v) ? v : 0;
  });
  const [showHistory, setShowHistory] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  const value = parseNum(display);
  const fa = (v: number) => roundCalc(v).toLocaleString('fa-IR', { maximumFractionDigits: 2 });
  const opLabel = (o: CalcOp) => o === '*' ? '×' : o === '/' ? '÷' : o === '-' ? '−' : '+';
  const faDigits = (t: string) => t.replace(/[0-9]/g, c => '۰۱۲۳۴۵۶۷۸۹'[Number(c)]);
  const [intPartRaw, decPart] = display.split('.');
  const intDigits = intPartRaw.replace('-', '');
  const grouped = intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, '٬');
  const displayText = faDigits((display.startsWith('-') ? '−' : '') + grouped + (decPart !== undefined ? '٫' + decPart : ''))
    + (op ? ` ${opLabel(op)}` : '');
  const displayFont = displayText.length <= 13 ? 24 : displayText.length <= 17 ? 20
    : displayText.length <= 22 ? 17 : displayText.length <= 28 ? 14 : 12;
  const amountWords = (display.startsWith('-') ? 'منفی ' : '') + persianAmountWords(intDigits)
    + (decPart && Number(decPart) ? ` و ${faDigits(decPart)} صدم` : '');

  useEffect(() => { rootRef.current?.focus(); }, []);
  useEffect(() => { try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch { /* حافظهٔ مرورگر پر است */ } }, [history]);
  useEffect(() => { try { localStorage.setItem(MEMORY_KEY, String(memory)); } catch { /* نادیده */ } }, [memory]);

  const record = (a: number, o: CalcOp, b: number, result: number) => {
    const item: HistoryItem = { expr: `${fa(a)} ${opLabel(o)} ${fa(b)}`, result: roundCalc(result), at: Date.now() };
    setHistory(h => [item, ...h].slice(0, HISTORY_LIMIT));
  };

  const digit = (d: string) => {
    if (!fresh && d !== '.' && display.replace(/[^0-9]/g, '').length >= 20) return;
    setShowHistory(false);
    setDisplay(fresh || display === '0' ? (d === '.' ? '0.' : d) : display + d);
    setFresh(false);
  };
  const pressOp = (next: CalcOp) => {
    setShowHistory(false);
    let cur = value;
    if (acc !== null && op && !fresh) {
      cur = applyOp(acc, op, value);
      record(acc, op, value, cur);
    }
    setAcc(cur); setOp(next); setDisplay(String(roundCalc(cur))); setFresh(true);
  };
  const equals = () => {
    if (acc === null || !op) return;
    const result = applyOp(acc, op, value);
    record(acc, op, value, result);
    setDisplay(String(roundCalc(result)));
    setAcc(null); setOp(null); setFresh(true);
    setShowHistory(true);
  };
  const percentKey = () => { setShowHistory(false); // درصد از عدد قبلی، مثل ماشین‌حساب ساده: ۵۰۰۰۰۰ + ۱۰٪
    const base = acc ?? value;
    setDisplay(String(roundCalc(percentOf(base, value)))); setFresh(true);
  };
  const clear = () => { setShowHistory(false); setDisplay('0'); setAcc(null); setOp(null); setFresh(true); };
  const backspace = () => setDisplay(display.length > 1 ? display.slice(0, -1) : '0');
  const reuse = (result: number) => { setShowHistory(false); setDisplay(String(result)); setFresh(true); rootRef.current?.focus(); };

  const memKeys: [string, () => void, string][] = [
    ['MC', () => setMemory(0), 'پاک کردن حافظه'],
    ['MR', () => reuse(memory), 'آوردن عدد حافظه'],
    ['M+', () => setMemory(m => roundCalc(m + value)), 'افزودن به حافظه'],
    ['M−', () => setMemory(m => roundCalc(m - value)), 'کم کردن از حافظه'],
  ];

  const onKey = (e: React.KeyboardEvent) => {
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
      <div className="calc-display" dir="ltr" style={{ fontSize: displayFont }}>{displayText}</div>
      <div className="calc-words">{amountWords} تومان</div>
      <div className="calc-memory" dir="ltr">
        {memKeys.map(([label, fn, title]) => (
          <button key={label} type="button" className="calc-mem-key" title={title} disabled={(label === 'MC' || label === 'MR') && memory === 0}
            onClick={fn} onMouseUp={() => rootRef.current?.focus()}>{label}</button>))}
        {memory !== 0 && <span className="calc-mem-value" title="عدد حافظه">M: {fa(memory)}</span>}
      </div>
      <div className="calc-keys">
        {keys.map(([label, fn, cls]) => (
          <button key={label} type="button" className={`calc-key ${cls ?? ''}`}
            onClick={fn} onMouseUp={() => rootRef.current?.focus()}>{label}</button>))}
      </div>
      {showHistory && (<div className="calc-history">
        <div className="calc-history-head">
          <span>حافظهٔ محاسبه‌ها</span>
          {history.length > 0 && (
            <button type="button" className="calc-history-clear" onClick={() => setHistory([])}
              onMouseUp={() => rootRef.current?.focus()}>پاک کردن حافظه</button>)}
        </div>
        {history.length === 0
          ? <div className="calc-history-empty">هنوز محاسبه‌ای ذخیره نشده است.</div>
          : (
            <div className="calc-history-list">
              {history.map((h, i) => (
                <button key={`${h.at}-${i}`} type="button" className="calc-history-item" dir="ltr"
                  title="کلیک کن تا نتیجه دوباره استفاده شود" onClick={() => reuse(h.result)}>
                  <span className="calc-history-expr">{h.expr} =</span>
                  <strong>{fa(h.result)}</strong>
                </button>))}
            </div>)}
      </div>)}
    </div>
  );
}
