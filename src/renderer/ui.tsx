import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { fmtInput, parseTomanToRials, readAttachment } from './api';
import { fieldHelp, fieldHelpIcon } from '../shared/help';

const paths: Record<string, string> = {
  dashboard: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  cart: 'M3 4h2l2.4 12.2A2 2 0 0 0 9.4 18h8.9a2 2 0 0 0 2-1.6L22 8H6M9 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm9 0a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  buy: 'M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  box: 'M12 3 3 8v8l9 5 9-5V8l-9-5zm0 0v10m0 0L3 8m9 5 9-5',
  warehouse: 'M3 21V9l9-6 9 6v12M7 21v-8h10v8M7 17h10',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm13 10v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  wallet: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM16 12h5v4h-5a2 2 0 0 1 0-4z',
  cheque: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M7 15h4',
  book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4a2 2 0 0 0-2-2H6.5A2.5 2.5 0 0 0 4 4.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5',
  chart: 'M4 20V10M10 20V4M16 20v-8M22 20H2',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7-3a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zm10 2-4.3-4.3',
  bell: 'M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8M10.3 21a2 2 0 0 0 3.4 0',
  plus: 'M12 5v14M5 12h14',
  trash: 'M3 6h18M8 6V4h8v2m1 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6',
  edit: 'M17 3a2.8 2.8 0 1 1 4 4L8 20l-5 1 1-5z',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  print: 'M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2m-12-3h12v6H6z',
  download: 'M12 3v12m0 0 4-4m-4 4-4-4M4 21h16',
  alert: 'M12 3 2 20h20L12 3zm0 7v4m0 3v.5',
  check: 'M20 6 9 17l-5-5',
  x: 'M18 6 6 18M6 6l12 12',
  barcode: 'M4 6v12M8 6v12M11 6v12M15 6v12M17 6v12M20 6v12',
  cash: 'M2 6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  card: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
  swap: 'M7 10l-4 4 4 4M3 14h14M17 6l4 4-4 4M21 10H7',
  shield: 'M12 22s8-3.6 8-10V5l-8-3-8 3v7c0 6.4 8 10 8 10z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  refresh: 'M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5',
  chevron: 'm6 9 6 6 6-6',
  trend: 'M3 17l6-6 4 4 8-8m0 0v5m0-5h-5',
  calendar: 'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm-1 5h16M8 3v4M16 3v4',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm0-15v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4',
  moon: 'M20 13.5A8.5 8.5 0 1 1 10.5 4a7 7 0 0 0 9.5 9.5z',
  volume: 'M4 9v6h4l5 4V5L8 9H4zm12.5 2.5a3.5 3.5 0 0 1 0 5m2.5-8a7 7 0 0 1 0 11',
  volumeOff: 'M4 9v6h4l5 4V5L8 9H4zm13 3 5 5m0-5-5 5',
  undo: 'M8 5 4 9l4 4M4 9h9a6 6 0 0 1 0 12h-3',
  redo: 'm16 5 4 4-4 4m4-4h-9a6 6 0 0 0 0 12h3',
  zap: 'M13 2 4 14h6l-1 8 9-12h-6l1-8z',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm-9-9h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18',
  truck: 'M2 6h12v10H2zM14 10h4l3 3v3h-7zM6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm11 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  tag: 'M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9zm4-5h.01',
  percent: 'M19 5 5 19M7 7a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm10 10a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  calc: 'M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm2 3v4h8V6H8zm0 7h.01M12 13h.01M16 13h.01M8 17h.01M12 17h.01M16 17h.01',
  image: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm0 13 5-5 3 3 4-4 5 5M9 9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
};
export const Icon = ({ name, size = 20 }: { name: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={paths[name] ?? paths.box} />
  </svg>
);

export const Card = ({ title, icon, children, className = '', action }: any) => (
  <section className={`glass card ${className}`}>
    {(title || action) && <div className="card-head">{title && <h3>{icon && <Icon name={icon} size={19} />}{title}</h3>}{action}</div>}
    {children}
  </section>
);

export const Empty = ({ text = 'داده‌ای ثبت نشده است' }: { text?: string }) => (
  <div className="empty"><Icon name="box" size={34} /><p>{text}</p></div>
);

/** صفحهٔ خالی: آیکون بزرگ خاکستری، یک جملهٔ کوتاه، یک دکمهٔ بزرگ برای اولین کار. متن از help.ts می‌آید. */
export const EmptyState = ({ icon = 'box', text, button, onAction }: {
  icon?: string; text: string; button?: string; onAction?: () => void;
}) => (
  <div className="empty-state">
    <span className="empty-state-icon"><Icon name={icon} size={52} /></span>
    <p>{text}</p>
    {button && onAction && (
      <button type="button" className="btn primary empty-state-btn" onClick={onAction}>
        <Icon name="plus" size={18} />{button}
      </button>)}
  </div>
);

export const Badge = ({ kind, children }: any) => <span className={`badge ${kind ?? ''}`}>{children}</span>;

/** value و onChange همیشه ریال صحیح‌اند؛ کاربر تومان می‌بیند و تومان وارد می‌کند. */
export function MoneyInput({ value, onChange, placeholder, autoFocus }: { value: number; onChange: (rials: number) => void; placeholder?: string; autoFocus?: boolean }) {
  return <input className="input num" inputMode="decimal" autoFocus={autoFocus} placeholder={placeholder ?? 'تومان'}
    value={fmtInput(value)} onChange={e => onChange(parseTomanToRials(e.target.value))} />;
}
// «؟» کنار خانه‌ها: پیش‌فرض روشن، در localStorage؛ «تنظیمات ← ظاهر و صدا» عوضش می‌کند.
export const FIELD_HELP_KEY = 'pazel.fieldHelp';
const FIELD_HELP_EVENT = 'pazel:field-help-changed';
export const fieldHelpEnabled = () => {
  try { return localStorage.getItem(FIELD_HELP_KEY) !== 'off'; } catch { return true; }
};
export function setFieldHelpEnabled(on: boolean) {
  try { localStorage.setItem(FIELD_HELP_KEY, on ? 'on' : 'off'); } catch { /* حافظهٔ مرورگر در دسترس نیست */ }
  window.dispatchEvent(new Event(FIELD_HELP_EVENT));
}
export function useFieldHelpEnabled(): boolean {
  const [on, setOn] = useState(fieldHelpEnabled);
  useEffect(() => {
    const sync = () => setOn(fieldHelpEnabled());
    window.addEventListener(FIELD_HELP_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(FIELD_HELP_EVENT, sync); window.removeEventListener('storage', sync); };
  }, []);
  return on;
}

export function Field({ label, children, tour }: any) {
  const helpOn = useFieldHelpEnabled();
  const [tipOpen, setTipOpen] = useState(false);
  const tip = helpOn && fieldHelpIcon(label) ? fieldHelp(label) : null;
  return (
    <div className="field" data-tour={tour} data-field-label={typeof label === 'string' ? label : undefined}>
      <div className="field-label-row">
        <span>{label}</span>
        {tip && (
          <span className="field-help-wrap">
            <button type="button" tabIndex={-1} className="field-help-btn"
              aria-label={`راهنمای ${typeof label === 'string' ? label : 'این خانه'}`}
              onMouseEnter={() => setTipOpen(true)} onMouseLeave={() => setTipOpen(false)}
              onFocus={() => setTipOpen(true)} onBlur={() => setTipOpen(false)}
              onClick={e => { e.preventDefault(); e.stopPropagation(); setTipOpen(o => !o); }}>؟</button>
            {tipOpen && <span className="field-help-tip" role="tooltip">{tip}</span>}
          </span>)}
      </div>
      {children}
    </div>);
}

const modalStack: symbol[] = [];
export function Modal({ title, onClose, children, wide }: any) {
  // Esc فقط پنجرهٔ رویی را می‌بندد (مثلاً تقویم روی پنجرهٔ یادداشت) تا هیچ پنجره‌ای گیر نکند.
  useEffect(() => {
    const id = Symbol('modal');
    modalStack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && modalStack[modalStack.length - 1] === id) { e.stopPropagation(); onClose(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      const i = modalStack.indexOf(id);
      if (i >= 0) modalStack.splice(i, 1);
    };
  }, [onClose]);
  // پورتال به بدنهٔ سند: پنجره داخل کارت شیشه‌ای (backdrop-filter) گیر نمی‌کند و همیشه کل صفحه را می‌پوشاند.
  return createPortal(
    <div className="modal-back" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal glass-strong ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h3>{title}</h3>
          <button className="icon-btn modal-close" onClick={onClose} aria-label="بستن" title="بستن (Esc)"><Icon name="x" size={18} /></button></div>
        <div className="modal-body">{children}</div>
      </div>
    </div>, document.body,
  );
}

export function Confirm({ text, onYes, onClose }: { text: string; onYes: () => void; onClose: () => void }) {
  return <Modal title="تأیید عملیات" onClose={onClose}>
    <p className="confirm-text">{text}</p>
    <div className="row end"><button className="btn ghost" onClick={onClose}>انصراف</button>
      <button className="btn primary" onClick={() => { onYes(); onClose(); }}>تأیید می‌کنم</button></div>
  </Modal>;
}

export interface Col<T> { key: string; title: string; render: (r: T) => React.ReactNode; sortVal?: (r: T) => number | string; className?: string; }
export function DataTable<T extends { id?: any }>({ cols, rows, emptyText, empty, rowClass, onRowDoubleClick }: { cols: Col<T>[]; rows: T[]; emptyText?: string; empty?: React.ReactNode; rowClass?: (r: T) => string; onRowDoubleClick?: (r: T) => void }) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = (Array.isArray(cols) ? cols : []).find(c => c.key === sort.key);
    if (!col?.sortVal) return rows;
    return [...rows].sort((a, b) => {
      const x = col.sortVal!(a), y = col.sortVal!(b);
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'fa')) * sort.dir;
    });
  }, [rows, sort, cols]);
  if (!Array.isArray(rows) || !rows.length) return <>{empty ?? <Empty text={emptyText} />}</>;
  return (
    <div className="table-wrap"><table className="table">
      <thead><tr>{(Array.isArray(cols) ? cols : []).map(c => (
        <th key={c.key} className={c.sortVal ? 'sortable' : ''}
          onClick={() => c.sortVal && setSort(s => ({ key: c.key, dir: s?.key === c.key ? (s.dir === 1 ? -1 : 1) : 1 }))}>
          {c.title}{sort?.key === c.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
        </th>))}</tr></thead>
      <tbody>{sorted.map((r, i) => <tr key={r.id ?? i} className={rowClass?.(r)} onDoubleClick={() => onRowDoubleClick?.(r)}>{(Array.isArray(cols) ? cols : []).map(c => <td key={c.key} className={c.className}>{c.render(r)}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

export const SearchBox = ({ value, onChange, placeholder }: any) => (
  <div className="search-box"><Icon name="search" size={17} />
    <input className="input" value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)} /></div>
);

/** بندانگشتی عکس کالا: اول فایل دانلودشده روی همین کامپیوتر (آفلاین)، بعد نشانی سایت. */
const thumbCache = new Map<string, Promise<string>>();
export function ProductThumb({ product, size = 40 }: {
  product?: { name?: string; localImagePath?: string | null; siteImageUrl?: string | null } | null;
  size?: number;
}) {
  const localPath = product?.localImagePath ?? null;
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setSrc(null);
    if (localPath) {
      if (!thumbCache.has(localPath))
        thumbCache.set(localPath, readAttachment(localPath).catch(() => ''));
      void thumbCache.get(localPath)!.then(v => { if (alive && v) setSrc(v); });
    }
    return () => { alive = false; };
  }, [localPath]);
  const shown = src || product?.siteImageUrl || null;
  return (
    <span className="product-thumb" style={{ width: size, height: size }} aria-hidden>
      {shown
        ? <img src={shown} alt="" loading="lazy" onError={() => setSrc(null)} />
        : <Icon name="image" size={Math.round(size * 0.55)} />}
    </span>);
}

/** انتخاب دسته‌بندی: جست‌وجوپذیر، فقط نام دسته (بدون عکس) و ساخت سریع دستهٔ تازه همان‌جا. */
export function CategorySelect({ categories, value, onChange, onCreated, allowAll, placeholder }: {
  categories: any[]; value: number; onChange: (id: number) => void;
  onCreated?: (c: any) => void; allowAll?: boolean; placeholder?: string;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const list = (categories ?? []).filter((c: any) => c.active !== 0);
  const selected = list.find((c: any) => c.id === value);
  const norm = (x: string) => x.trim().replace(/ي/g, 'ی').replace(/ك/g, 'ک');
  const shown = q.trim() ? list.filter((c: any) => norm(c.name).includes(norm(q))) : list;
  const exact = list.some((c: any) => norm(c.name) === norm(q));
  async function quickCreate() {
    const name = q.trim(); if (!name) return;
    try {
      const { api } = await import('./api');
      const created = await api().createCategory(name);
      onCreated?.(created); onChange(created.id); setQ(''); setOpen(false);
    } catch { /* خطا در لایهٔ بالاتر دیده می‌شود */ }
  }
  return (
    <div style={{ position: 'relative' }}>
      <div className="product-cell" style={{ gap: 8 }}>
        <input className="input" dir="auto" value={open ? q : (selected?.name ?? '')}
          placeholder={placeholder ?? (allowAll ? 'همهٔ دسته‌بندی‌ها' : 'دسته‌بندی را انتخاب کنید *')}
          onFocus={() => { setOpen(true); setQ(''); }}
          onBlur={() => setTimeout(() => setOpen(false), 180)}
          onChange={e => { setQ(e.target.value); setOpen(true); }} />
        {allowAll && value !== 0 && <button type="button" className="icon-btn" title="همهٔ دسته‌ها"
          onMouseDown={e => { e.preventDefault(); onChange(0); setQ(''); }}><Icon name="x" size={15} /></button>}
      </div>
      {open && (
        <div className="suggest-box" style={{ position: 'absolute', insetInline: 0, top: 'calc(100% + 4px)', zIndex: 60, maxHeight: 280, overflowY: 'auto' }}>
          {allowAll && <button type="button" className="suggest-item"
            onMouseDown={e => { e.preventDefault(); onChange(0); setQ(''); setOpen(false); }}>
            <span>همهٔ دسته‌بندی‌ها</span></button>}
          {shown.map((c: any) => (
            <button key={c.id} type="button" className={`suggest-item ${c.id === value ? 'hl' : ''}`}
              onMouseDown={e => { e.preventDefault(); onChange(c.id); setQ(''); setOpen(false); }}>
              <span>{c.name}</span>
              <span className="muted">{(c.productCount ?? 0).toLocaleString('fa-IR')} کالا</span>
            </button>))}
          {!shown.length && <div className="muted" style={{ padding: 10 }}>دسته‌ای پیدا نشد</div>}
          {q.trim() && !exact && <button type="button" className="suggest-item"
            onMouseDown={e => { e.preventDefault(); void quickCreate(); }}>
            <span>＋ ساخت دستهٔ تازه: «{q.trim()}»</span></button>}
        </div>)}
    </div>);
}
