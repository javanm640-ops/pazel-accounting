import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { dueAlarms, overdueCount, reminderMsFromIsoTime, snoozeUntilMs, sortNotes } from '../src/shared/reminders';

const NOW = new Date('2026-12-19T12:00:00').getTime();

describe('reminder alarm logic (pure)', () => {
  const base = { title: 'x', status: 'active' as const };
  it('due alarm fires once; missed alarm still fires; snoozed/done/future do not', () => {
    const notes = [
      { ...base, id: 1, remindAtMs: NOW - 60000 },                                  // سررسید گذشته، آلارم نزده
      { ...base, id: 2, remindAtMs: NOW - 3600000, lastAlarmedAtMs: NOW - 3500000 }, // قبلاً آلارم زده
      { ...base, id: 3, remindAtMs: NOW + 3600000 },                                 // آینده
      { ...base, id: 4, remindAtMs: NOW - 60000, snoozedUntilMs: NOW + 600000 },     // تعویق‌خورده
      { ...base, id: 5, remindAtMs: NOW - 60000, status: 'done' as const },          // انجام‌شده
      { ...base, id: 6, remindAtMs: null },                                          // بی‌آلارم
    ];
    expect(dueAlarms(notes, NOW).map(n => n.id)).toEqual([1]);
    expect(overdueCount(notes, NOW)).toBe(2); // ۱ و ۲ سررسید گذشتهٔ انجام‌نشده
    expect(snoozeUntilMs(NOW, 10)).toBe(NOW + 600000);
    expect(sortNotes(notes, NOW)[0].id).toBe(2); // قدیمی‌ترین سررسید اول
    expect(sortNotes(notes, NOW).at(-1)!.id).toBe(5); // انجام‌شده آخر
  });
});

describe('notes in DB (service)', () => {
  let s: AccountingService;
  beforeEach(() => { s = new AccountingService(openDb(':memory:')); });
  it('create → alarm due → marked once → snooze re-alarms → done → delete', () => {
    const n = s.createNote({ title: 'زنگ به تأمین‌کننده', body: 'عسل', remindAtMs: NOW - 1000 });
    expect(n.title).toBe('زنگ به تأمین‌کننده');
    const due = s.dueNoteAlarms(NOW);
    expect(due.alarms.map((a: any) => a.id)).toEqual([n.id]);
    expect(due.overdueCount).toBe(1);
    expect(s.dueNoteAlarms(NOW).alarms).toEqual([]); // تکرار نمی‌شود
    s.snoozeNote(n.id, 10, NOW);
    expect(s.dueNoteAlarms(NOW).alarms).toEqual([]);
    expect(s.listNotes(NOW).overdueCount).toBe(0);
    expect(s.dueNoteAlarms(NOW + 600000).alarms.map((a: any) => a.id)).toEqual([n.id]); // بعد از تعویق دوباره
    s.completeNote(n.id);
    expect(s.listNotes(NOW + 600000).overdueCount).toBe(0);
    expect(s.listNotes().notes[0].status).toBe('done');
    s.deleteNote(n.id);
    expect(s.listNotes().notes).toEqual([]);
  });
  it('empty title rejected; note without alarm never alarms', () => {
    expect(() => s.createNote({ title: '  ' })).toThrow();
    s.createNote({ title: 'یادداشت ساده' });
    expect(s.dueNoteAlarms(NOW + 86400000).alarms).toEqual([]);
    expect(s.listNotes().notes).toHaveLength(1);
  });
  it('survives restart: missed alarm shows on next startup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pazel-notes-'));
    const path = join(dir, 'db.sqlite');
    try {
      const db1 = openDb(path);
      const s1 = new AccountingService(db1);
      s1.createNote({ title: 'چک فردا', remindAtMs: NOW - 7200000 });
      db1.close(); // روی ویندوز فایل باز قفل می‌شود؛ قبل از باز شدن دوباره بسته شود
      const db2 = openDb(path);
      const s2 = new AccountingService(db2); // باز شدن دوبارهٔ برنامه
      const due = s2.dueNoteAlarms(NOW);
      expect(due.alarms.map((a: any) => a.title)).toEqual(['چک فردا']);
      expect(s2.listNotes(NOW).overdueCount).toBe(1);
      db2.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('top shortcut bar has notes button with overdue badge and global alarm popup', () => {
    const app = readFileSync('src/renderer/App.tsx', 'utf8');
    const notes = readFileSync('src/renderer/pages/Notes.tsx', 'utf8');
    expect(app).toContain('NotesShortcut');
    expect(notes).toContain('یادداشت و یادآوری');
    expect(notes).toContain('notes-count');
    expect(notes).toContain('dueNoteAlarms');
    expect(notes).toContain('playAlarmSound');
    expect(notes).toContain('ShamsiDatePicker');
    expect(notes).toContain('۱۰ دقیقه بعد');
  });
  it('calendar day picker replaces the one-hour button in dashboard and notes modal', () => {
    const dash = readFileSync('src/renderer/pages/Dashboard.tsx', 'utf8');
    const notes = readFileSync('src/renderer/pages/Notes.tsx', 'utf8');
    const cal = readFileSync('src/renderer/ReminderCalendar.tsx', 'utf8');
    expect(dash).not.toContain('یک ساعت دیگر');
    expect(notes).not.toContain('یک ساعت دیگر');
    expect(dash).toContain('ReminderCalendarPicker');
    expect(notes).toContain('ReminderCalendarPicker');
    expect(dash).toContain('انتخاب روز');
    expect(notes).toContain('انتخاب روز');
    expect(cal).toContain('jalaliCalendarGrid');
    expect(cal).toContain('تأیید این روز');
    // روز انتخابی + ساعت، دقیقاً همان زمان محلی را می‌سازد و ورودی خراب رد می‌شود.
    expect(reminderMsFromIsoTime('2026-12-25', '09:30'))
      .toBe(new Date(2026, 11, 25, 9, 30, 0, 0).getTime());
    expect(reminderMsFromIsoTime('2026-12-25', '25:00')).toBeNull();
    expect(reminderMsFromIsoTime('', '09:00')).toBeNull();
  });
});
