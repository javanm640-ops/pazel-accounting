import { useCallback, useEffect, useRef, useState } from 'react';
import { api, faNum } from '../api';
import { Icon, Modal } from '../ui';
import { ShamsiDatePicker } from '../ShamsiDatePicker';
import { ReminderCalendarPicker, shamsiDayLabel } from '../ReminderCalendar';
import { formatJalaliInput, JALALI_MONTHS, JALALI_WEEKDAYS, jalaliParts, jalaliWeekday } from '../../shared/jalali';
import { effectiveRemindMs, isOverdue } from '../../shared/reminders';

const faDigits = (v: number | string) => String(v).replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
const pad = (n: number) => String(n).padStart(2, '0');
/** نمایش زمان یادآوری: «شنبه ۲۸ آذر ۱۴۰۵ — ساعت ۱۴:۳۰» */
export function remindLabel(ms: number): string {
  const d = new Date(ms);
  const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const { jy, jm, jd } = jalaliParts(iso);
  return `${JALALI_WEEKDAYS[jalaliWeekday(iso)]} ${faDigits(jd)} ${JALALI_MONTHS[jm - 1]} ${faDigits(jy)} — ساعت ${faDigits(pad(d.getHours()))}:${faDigits(pad(d.getMinutes()))}`;
}

/** صدای آلارم یادآوری: سه بوق واضح (WebAudio). */
let alarmCtx: AudioContext | null = null;
export function playAlarmSound() {
  try {
    alarmCtx ??= new (window.AudioContext || (window as any).webkitAudioContext)();
    void alarmCtx.resume();
    const t = alarmCtx.currentTime;
    [0, 0.28, 0.56].forEach(off => {
      const o = alarmCtx!.createOscillator(); const g = alarmCtx!.createGain();
      o.type = 'sine'; o.frequency.value = 1046;
      g.gain.setValueAtTime(0.0001, t + off);
      g.gain.exponentialRampToValueAtTime(0.22, t + off + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.24);
      o.connect(g).connect(alarmCtx!.destination);
      o.start(t + off); o.stop(t + off + 0.26);
    });
  } catch { /* صدا اختیاری است؛ پنجرهٔ آلارم خودش دیده می‌شود */ }
}

export interface NotesState { notes: any[]; overdueCount: number }

/**
 * دکمهٔ «یادداشت و یادآوری» در نوار میان‌بر بالا + پنجرهٔ فهرست/ساخت
 * + پنجرهٔ آلارم سراسری (در هر صفحه‌ای که باشد). سررسیدگذشته‌ها با نشان قرمز.
 */
export function NotesShortcut({ toast }: { toast: (m: string, k?: 'ok' | 'err') => void }) {
  const [state, setState] = useState<NotesState>({ notes: [], overdueCount: 0 });
  const [open, setOpen] = useState(false);
  const [alarms, setAlarms] = useState<any[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [dateIso, setDateIso] = useState('');
  const [time, setTime] = useState('09:00');
  const [withAlarm, setWithAlarm] = useState(true);
  const [calOpen, setCalOpen] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => {
    try { setState(await api().listNotes()); } catch { /* قبل از ورود/بدون دسترسی */ }
  }, []);
  // بررسی آلارم هنگام باز شدن برنامه (ازدست‌رفته‌ها) و بعد هر ۲۰ ثانیه، در هر صفحه.
  useEffect(() => {
    let alive = true;
    const check = async () => {
      try {
        const r = await api().dueNoteAlarms();
        if (!alive) return;
        if (r.alarms?.length) { setAlarms(prev => [...prev, ...r.alarms]); playAlarmSound(); }
        setState(s => ({ ...s, overdueCount: r.overdueCount ?? s.overdueCount }));
      } catch { /* هنوز وارد نشده */ }
    };
    void reload(); void check();
    const t = setInterval(() => { void check(); }, 20000);
    return () => { alive = false; clearInterval(t); };
  }, [reload]);
  useEffect(() => { if (open) { void reload(); requestAnimationFrame(() => titleRef.current?.focus()); } }, [open, reload]);

  const quickSet = (kind: 'tomorrow' | 'evening') => {
    const d = new Date();
    if (kind === 'tomorrow') { d.setDate(d.getDate() + 1); d.setHours(9, 0); }
    else d.setHours(18, 0);
    setWithAlarm(true);
    setDateIso(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
    setTime(`${pad(d.getHours())}:${pad(d.getMinutes())}`);
  };
  const create = async () => {
    if (!title.trim()) { toast('متن یادداشت را بنویسید', 'err'); return; }
    let remindAtMs: number | null = null;
    if (withAlarm) {
      if (!dateIso) { toast('تاریخ یادآوری را انتخاب کنید', 'err'); return; }
      const [y, mo, da] = dateIso.split('-').map(Number);
      const [hh, mm] = time.split(':').map(Number);
      remindAtMs = new Date(y, mo - 1, da, hh || 0, mm || 0).getTime();
    }
    try {
      await api().createNote({ title: title.trim(), body: body.trim(), remindAtMs });
      setTitle(''); setBody(''); setDateIso('');
      toast(remindAtMs ? 'یادداشت با یادآوری ثبت شد' : 'یادداشت ثبت شد');
      await reload();
    } catch (e: any) { toast(e.message, 'err'); }
  };
  const act = async (fn: () => Promise<any>, msg?: string) => {
    try { const r = await fn(); if (r?.notes) setState(r); else await reload(); if (msg) toast(msg); }
    catch (e: any) { toast(e.message, 'err'); }
  };
  const now = Date.now();
  return (<>
    <button className="shortcut-btn notes-shortcut" onClick={() => setOpen(true)}
      title="یادداشت و یادآوری با آلارم">
      <Icon name="bell" size={16} />یادداشت و یادآوری
      {state.overdueCount > 0 && <span className="count notes-count">{faNum(state.overdueCount)}</span>}
    </button>
    {open && (
      <Modal wide title="یادداشت و یادآوری" onClose={() => setOpen(false)}>
        <div className="notes-form">
          <input ref={titleRef} className="input" placeholder="یادداشت چیست؟ مثلاً: زنگ به تأمین‌کنندهٔ عسل"
            value={title} onChange={e => setTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void create(); }} />
          <input className="input" placeholder="توضیح بیشتر (اختیاری)" value={body}
            onChange={e => setBody(e.target.value)} />
          <label className="notes-alarm-toggle">
            <input type="checkbox" checked={withAlarm} onChange={e => setWithAlarm(e.target.checked)} />
            آلارم یادآوری داشته باشد
          </label>
          {withAlarm && (<>
            <div className="notes-when">
              <ShamsiDatePicker value={dateIso} onChange={setDateIso} ariaLabel="تاریخ یادآوری" />
              <input className="input num notes-time" type="time" dir="ltr" aria-label="ساعت یادآوری"
                value={time} onChange={e => setTime(e.target.value)} />
            </div>
            <div className="row" style={{ gap: 7 }}>
              <button className="btn ghost" title="تقویم شمسی باز می‌شود تا روز مورد نظر را انتخاب کنید"
                onClick={() => setCalOpen(true)}>
                <Icon name="calendar" size={15} /> انتخاب روز
              </button>
              <button className="btn ghost" onClick={() => quickSet('evening')}>امروز ساعت ۱۸</button>
              <button className="btn ghost" onClick={() => quickSet('tomorrow')}>فردا ساعت ۹</button>
              {dateIso && <span className="muted">{shamsiDayLabel(dateIso)} ({formatJalaliInput(dateIso)}) — ساعت {faDigits(time)}</span>}
            </div>
            {calOpen && (
              <ReminderCalendarPicker initialIso={dateIso} initialTime={time}
                onClose={() => setCalOpen(false)}
                onConfirm={(iso, t) => {
                  setWithAlarm(true); setDateIso(iso); setTime(t); setCalOpen(false);
                }} />)}
          </>)}
          <button className="btn primary" onClick={() => void create()}>ثبت یادداشت</button>
        </div>
        <div className="notes-list">
          {state.notes.length === 0 && <p className="muted" style={{ textAlign: 'center' }}>یادداشتی نیست.</p>}
          {state.notes.map(n => {
            const t = effectiveRemindMs(n);
            const overdue = isOverdue(n, now);
            return (
              <div key={n.id} className={`note-row ${n.status === 'done' ? 'done' : ''} ${overdue ? 'overdue' : ''}`}>
                <div className="note-main">
                  <strong>{n.title}</strong>
                  {n.body && <div className="muted">{n.body}</div>}
                  {t !== null && n.status !== 'done' &&
                    <div className={overdue ? 'note-overdue-text' : 'muted'}>
                      {overdue ? '⏰ سررسید گذشته: ' : 'یادآوری: '}{remindLabel(t)}
                    </div>}
                  {n.status === 'done' && <div className="muted">انجام شده</div>}
                </div>
                {n.status !== 'done' && (<>
                  <button className="btn ghost" onClick={() => void act(() => api().completeNote(n.id), 'انجام شد')}>انجام شد</button>
                  {t !== null && <button className="btn ghost" title="۱۰ دقیقه دیگر دوباره یادآوری کن"
                    onClick={() => void act(() => api().snoozeNote(n.id, 10), '۱۰ دقیقه دیگر یادآوری می‌کنم')}>۱۰ دقیقه بعد</button>}
                </>)}
                <button className="btn ghost danger" onClick={() => void act(() => api().deleteNote(n.id), 'حذف شد')}>حذف</button>
              </div>);
          })}
        </div>
      </Modal>)}
    {alarms.length > 0 && (
      <Modal title="⏰ یادآوری" onClose={() => setAlarms([])}>
        <div className="notes-list">
          {alarms.map(n => (
            <div key={n.id} className="note-row overdue">
              <div className="note-main">
                <strong>{n.title}</strong>
                {n.body && <div className="muted">{n.body}</div>}
                {effectiveRemindMs(n) !== null && <div className="note-overdue-text">{remindLabel(effectiveRemindMs(n)!)}</div>}
              </div>
              <button className="btn primary" onClick={() => {
                setAlarms(a => a.filter(x => x.id !== n.id));
                void act(() => api().completeNote(n.id), 'انجام شد');
              }}>انجام شد</button>
              <button className="btn ghost" onClick={() => {
                setAlarms(a => a.filter(x => x.id !== n.id));
                void act(() => api().snoozeNote(n.id, 10), '۱۰ دقیقه دیگر یادآوری می‌کنم');
              }}>۱۰ دقیقه بعد</button>
            </div>))}
        </div>
        <div className="row end" style={{ marginTop: 12 }}>
          <button className="btn ghost" onClick={() => setAlarms([])}>بستن (در فهرست یادداشت‌ها می‌ماند)</button>
        </div>
      </Modal>)}
  </>);
}
