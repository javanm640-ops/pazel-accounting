// یادداشت و یادآوری: منطق خالص زمان آلارم (قابل تست، بدون وابستگی به رابط/دیتابیس).
export interface NoteLike {
  id: number; title: string; body?: string | null;
  remindAtMs: number | null; status: 'active' | 'done';
  snoozedUntilMs?: number | null; lastAlarmedAtMs?: number | null;
}
/** زمان مؤثر آلارم: تعویق (snooze) بر زمان اصلی مقدم است. */
export const effectiveRemindMs = (n: NoteLike): number | null =>
  n.snoozedUntilMs ?? n.remindAtMs;
/** سررسیدشده و انجام‌نشده (برای نشان قرمز نوار بالا). */
export const isOverdue = (n: NoteLike, nowMs: number): boolean => {
  const t = effectiveRemindMs(n);
  return n.status === 'active' && t !== null && t <= nowMs;
};
export const overdueCount = (notes: NoteLike[], nowMs: number): number =>
  notes.filter(n => isOverdue(n, nowMs)).length;
/**
 * یادداشت‌هایی که همین حالا باید آلارم بزنند: سررسید گذشته، انجام‌نشده،
 * و برای این سررسید هنوز آلارم نزده‌اند (lastAlarmed قبل از زمان مؤثر است).
 * پس آلارمِ ازدست‌رفته هنگام باز شدن برنامه هم گرفته می‌شود و تکرار نمی‌شود.
 */
export const dueAlarms = (notes: NoteLike[], nowMs: number): NoteLike[] =>
  notes.filter(n => {
    const t = effectiveRemindMs(n);
    return isOverdue(n, nowMs) && t !== null && (n.lastAlarmedAtMs ?? 0) < t;
  }).sort((a, b) => (effectiveRemindMs(a) ?? 0) - (effectiveRemindMs(b) ?? 0));
/** زمان یادآوری از روز انتخابی تقویم شمسی (ISO میلادی) + ساعت «HH:MM» به وقت محلی. */
export function reminderMsFromIsoTime(iso: string, time: string): number | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  const tm = /^(\d{1,2}):(\d{2})$/.exec(time ?? '');
  if (!dm || !tm) return null;
  const hh = Number(tm[1]), mm = Number(tm[2]);
  if (hh > 23 || mm > 59) return null;
  return new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), hh, mm, 0, 0).getTime();
}
/** تعویق: از همین حالا به اندازهٔ دقیقه‌های خواسته‌شده جلو می‌افتد. */
export const snoozeUntilMs = (nowMs: number, minutes: number): number =>
  nowMs + Math.max(1, Math.round(minutes)) * 60000;
/** مرتب‌سازی فهرست: سررسیدگذشته اول، بعد نزدیک‌ترین یادآوری، بی‌زمان‌ها آخر، انجام‌شده‌ها ته فهرست. */
export const sortNotes = <T extends NoteLike>(notes: T[], nowMs: number): T[] =>
  [...notes].sort((a, b) => {
    if ((a.status === 'done') !== (b.status === 'done')) return a.status === 'done' ? 1 : -1;
    const ta = effectiveRemindMs(a), tb = effectiveRemindMs(b);
    if (ta === null && tb === null) return b.id - a.id;
    if (ta === null) return 1;
    if (tb === null) return -1;
    const oa = ta <= nowMs, ob = tb <= nowMs;
    if (oa !== ob) return oa ? -1 : 1;
    return ta - tb;
  });
