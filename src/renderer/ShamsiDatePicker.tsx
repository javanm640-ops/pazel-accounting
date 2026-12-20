import { useEffect, useRef, useState } from 'react';
import {
  JALALI_MONTHS, addDaysIso, formatJalaliInput, jalaliAddMonths, jalaliCalendarGrid,
  jalaliParts, maskJalaliInput, parseShamsi,
} from '../shared/jalali';
import { Icon } from './ui';
import { localIsoDate } from '../shared/jalali';

// انتخاب‌گر تاریخ شمسی: تایپ با ارقام فارسی (۱۴۰۵/۰۹/۲۷) یا تقویم بازشونده.
// ذخیره همیشه ISO میلادی است؛ فقط نمایش و ورود شمسی است. بدون input مرورگر.
// کیبورد: ↑/↓ یک روز، Shift+↑/↓ یک هفته، Alt+↓ باز کردن تقویم، Esc بستن.
const WEEK_HEAD = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];
const faNum = (v: number) => v.toLocaleString('fa-IR', { useGrouping: false });

export function ShamsiDatePicker({ value, onChange, placeholder, ariaLabel }: {
  value: string; onChange: (iso: string) => void; placeholder?: string; ariaLabel?: string;
}) {
  const [text, setText] = useState(() => formatJalaliInput(value));
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const todayIso = localIsoDate();
  const base = value || todayIso;
  const [view, setView] = useState(() => { const p = jalaliParts(base); return { jy: p.jy, jm: p.jm }; });
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (document.activeElement !== inputRef.current) setText(formatJalaliInput(value)); }, [value]);
  useEffect(() => {
    if (!open) return;
    const p = jalaliParts(value || todayIso);
    setView({ jy: p.jy, jm: p.jm });
    const onDoc = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function commitText(t: string) {
    if (!t.trim()) { setInvalid(false); onChange(''); return; }
    const iso = parseShamsi(t);
    if (iso) { setInvalid(false); onChange(iso); setText(formatJalaliInput(iso)); }
    else setInvalid(true);
  }
  function pick(iso: string) {
    onChange(iso); setText(formatJalaliInput(iso)); setInvalid(false); setOpen(false);
    inputRef.current?.focus();
  }
  const grid = jalaliCalendarGrid(view.jy, view.jm);

  return (
    <div className="shamsi-picker" ref={wrapRef}>
      <input ref={inputRef} className={`input num shamsi-input ${invalid ? 'invalid' : ''}`} dir="ltr"
        inputMode="numeric" aria-label={ariaLabel} placeholder={placeholder ?? '۱۴۰۵/۰۹/۲۷'}
        title={invalid ? 'تاریخ شمسی معتبر نیست؛ مثل ۱۴۰۵/۰۹/۲۷' : 'تاریخ شمسی؛ ↑/↓ یک روز جابه‌جا می‌شود'}
        value={text}
        onChange={e => {
          const masked = maskJalaliInput(e.target.value);
          setText(masked);
          const iso = parseShamsi(masked);
          if (iso) { setInvalid(false); onChange(iso); }
          else if (!masked) { setInvalid(false); onChange(''); }
        }}
        onBlur={() => commitText(text)}
        onKeyDown={e => {
          if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); return; }
          if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); return; }
          if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && value) {
            e.preventDefault();
            const next = addDaysIso(value, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 7 : 1));
            onChange(next); setText(formatJalaliInput(next));
          }
        }} />
      <button type="button" className="shamsi-cal-btn" aria-label="باز کردن تقویم شمسی" title="تقویم شمسی"
        onMouseDown={e => e.preventDefault()} onClick={() => setOpen(o => !o)}>
        <Icon name="calendar" size={17} />
      </button>
      {open && (
        <div className="shamsi-pop glass-strong" role="dialog" aria-label="تقویم شمسی">
          <div className="shamsi-pop-head">
            <button type="button" className="icon-btn small" aria-label="ماه قبل"
              onClick={() => setView(v => jalaliAddMonths(v.jy, v.jm, -1))}>‹</button>
            <strong>{JALALI_MONTHS[view.jm - 1]} {faNum(view.jy)}</strong>
            <button type="button" className="icon-btn small" aria-label="ماه بعد"
              onClick={() => setView(v => jalaliAddMonths(v.jy, v.jm, 1))}>›</button>
          </div>
          <div className="shamsi-grid shamsi-week">{WEEK_HEAD.map(d => <span key={d}>{d}</span>)}</div>
          <div className="shamsi-grid">
            {Array.from({ length: grid.leadingBlanks }, (_, i) => <span key={'b' + i} />)}
            {grid.cells.map(c => (
              <button key={c.iso} type="button"
                className={`shamsi-day ${c.iso === value ? 'selected' : ''} ${c.iso === todayIso ? 'today' : ''} ${c.weekday === 6 ? 'friday' : ''}`}
                onClick={() => pick(c.iso)}>{faNum(c.jd)}</button>))}
          </div>
          <div className="shamsi-pop-foot">
            <button type="button" className="btn ghost" onClick={() => pick(todayIso)}>امروز</button>
            <button type="button" className="btn ghost danger" onClick={() => { onChange(''); setText(''); setOpen(false); }}>پاک کردن</button>
          </div>
        </div>)}
    </div>
  );
}
