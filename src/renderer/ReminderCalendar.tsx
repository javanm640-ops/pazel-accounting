import { useMemo, useState } from 'react';
import {
  JALALI_MONTHS, JALALI_WEEKDAYS, jalaliAddMonths, jalaliCalendarGrid, jalaliParts, jalaliWeekday,
} from '../shared/jalali';
import { reminderMsFromIsoTime } from '../shared/reminders';
import { Icon, Modal } from './ui';

const faNum = (v: number | string) =>
  String(v).replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
const pad = (n: number) => String(n).padStart(2, '0');
export const localTodayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** برچسب کوتاه روز انتخابی: «شنبه ۵ دی ۱۴۰۵» */
export function shamsiDayLabel(iso: string): string {
  const { jy, jm, jd } = jalaliParts(iso);
  return `${JALALI_WEEKDAYS[jalaliWeekday(iso)]} ${faNum(jd)} ${JALALI_MONTHS[jm - 1]} ${faNum(jy)}`;
}

const TIME_CHIPS = ['۰۹:۰۰', '۱۲:۰۰', '۱۸:۰۰', '۲۱:۰۰'];
const chipToTime = (c: string) => c.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(':', ':');

/**
 * تقویم شمسی مدرن انتخاب روز یادآوری: با یک کلیک روی «انتخاب روز» باز می‌شود،
 * روز مورد نظر + ساعت انتخاب و تأیید می‌شود. روزهای گذشته غیرفعال‌اند.
 */
export function ReminderCalendarPicker({ initialIso, initialTime, onConfirm, onClose }: {
  initialIso?: string;
  initialTime?: string;
  onConfirm: (iso: string, time: string) => void;
  onClose: () => void;
}) {
  const todayIso = localTodayIso();
  const startIso = initialIso && initialIso >= todayIso ? initialIso : todayIso;
  const [selected, setSelected] = useState(startIso);
  const [time, setTime] = useState(initialTime || '09:00');
  const [view, setView] = useState(() => { const p = jalaliParts(startIso); return { jy: p.jy, jm: p.jm }; });
  const grid = useMemo(() => jalaliCalendarGrid(view.jy, view.jm), [view]);
  const remindMs = reminderMsFromIsoTime(selected, time);
  const inPast = remindMs !== null && remindMs <= Date.now();
  const goToday = () => {
    setSelected(todayIso);
    const p = jalaliParts(todayIso);
    setView({ jy: p.jy, jm: p.jm });
  };

  return (
    <Modal title="انتخاب روز یادآوری" onClose={onClose}>
      <div className="remind-cal">
        <div className="remind-cal-head">
          <button type="button" className="icon-btn remind-cal-nav" aria-label="ماه قبل"
            onClick={() => setView(v => jalaliAddMonths(v.jy, v.jm, -1))}>‹</button>
          <div className="remind-cal-title">
            <strong>{JALALI_MONTHS[view.jm - 1]} {faNum(view.jy)}</strong>
            <button type="button" className="btn ghost remind-cal-today" onClick={goToday}>امروز</button>
          </div>
          <button type="button" className="icon-btn remind-cal-nav" aria-label="ماه بعد"
            onClick={() => setView(v => jalaliAddMonths(v.jy, v.jm, 1))}>›</button>
        </div>
        <div className="remind-cal-grid remind-cal-week">
          {JALALI_WEEKDAYS.map(d => <span key={d} className={d === 'جمعه' ? 'friday' : ''}>{d}</span>)}
        </div>
        <div className="remind-cal-grid">
          {Array.from({ length: grid.leadingBlanks }, (_, i) => <span key={'b' + i} />)}
          {grid.cells.map(c => {
            const past = c.iso < todayIso;
            return (
              <button key={c.iso} type="button" disabled={past}
                aria-label={shamsiDayLabel(c.iso)}
                className={`remind-cal-day ${c.iso === selected ? 'selected' : ''} ${c.iso === todayIso ? 'today' : ''} ${c.weekday === 6 ? 'friday' : ''}`}
                onClick={() => setSelected(c.iso)}
                onDoubleClick={() => { if (!inPast) onConfirm(c.iso, time); }}>
                {faNum(c.jd)}
                {c.iso === todayIso && <small>امروز</small>}
              </button>);
          })}
        </div>
        <div className="remind-cal-time">
          <span className="remind-cal-time-label"><Icon name="bell" size={16} /> ساعت یادآوری</span>
          <input className="input num notes-time" type="time" dir="ltr" aria-label="ساعت یادآوری"
            value={time} onChange={e => setTime(e.target.value)} />
          <div className="tabs remind-cal-chips">
            {TIME_CHIPS.map(c => {
              const t = chipToTime(c);
              return <button key={c} type="button" className={time === t ? 'active' : ''}
                onClick={() => setTime(t)}>{c}</button>;
            })}
          </div>
        </div>
        <div className={`remind-cal-summary ${inPast ? 'past' : ''}`}>
          {inPast
            ? 'این ساعت گذشته است؛ ساعت دیگری انتخاب کنید.'
            : <>یادآوری: <strong>{shamsiDayLabel(selected)}</strong> — ساعت <strong>{faNum(time)}</strong></>}
        </div>
        <div className="row end" style={{ gap: 8 }}>
          <button type="button" className="btn ghost" onClick={onClose}>انصراف</button>
          <button type="button" className="btn primary" disabled={inPast || !time}
            onClick={() => onConfirm(selected, time)}>
            <Icon name="calendar" size={16} /> تأیید این روز
          </button>
        </div>
      </div>
    </Modal>
  );
}
