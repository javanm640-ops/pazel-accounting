import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, asArray, faMoney, faNum, parseNum, todayIso, type Store } from '../api';
import { Badge, Card, DataTable, Field, Icon, Modal, MoneyInput } from '../ui';
import { ShamsiDatePicker } from '../ShamsiDatePicker';
import { toShamsi } from '../../shared/format';

/* صفحهٔ «سند دوره‌ای و دارایی ثابت»: رابط APIهای هارک در service/schedule.ts.
 * الگوی دوره‌ای هر ماه در روز شمسی خودش سند می‌سازد (ثبت مستقیم یا یادداشت)؛
 * اجرای خودکار در شروع برنامه و هر ۶ ساعت است و نوبت جامانده/ناموفق اینجا دیده و ثبت می‌شود.
 * دارایی ثابت با استهلاک ماهانهٔ خودکار؛ فروش/کنارگذاشتن سود یا زیان را خودش حساب می‌کند. */

const TAFZILI_FA: Record<string, string> = { customer: 'مشتری', supplier: 'تأمین‌کننده', bank: 'بانک', person: 'شخص' };
const RUN_KIND: Record<string, string> = { posted: 'ok', drafted: 'info', missed: 'warn', failed: 'return' };
const MONTH_FA = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];

function usePerms(s: Store) {
  const perms: string[] = s.auth?.permissions ?? [];
  return (m: string, a: string) => !s.currentUser || perms.includes(`${m}.${a}`);
}

export function SchedulePage({ s, initialTab }: { s: Store; initialTab?: 'recurring' | 'assets' }) {
  const can = usePerms(s);
  const canEdit = can('accounting', 'approve');
  const [tab, setTab] = useState<'recurring' | 'assets'>(initialTab ?? 'recurring');
  useEffect(() => { if (initialTab) setTab(initialTab); }, [initialTab]);
  const [lastRun, setLastRun] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);

  const runNow = async () => {
    setBusy(true);
    try {
      const r = await api().runScheduledAccounting(todayIso());
      setLastRun(r);
      s.toast('اجرای سندهای خودکار انجام شد');
      setNonce(n => n + 1);
      await s.refresh();
    } catch (e: any) { s.toast(e.message, 'err'); } finally { setBusy(false); }
  };

  return (
    <div>
      <Card title="سند دوره‌ای و دارایی ثابت" icon="calendar"
        action={canEdit
          ? <button className="btn primary" disabled={busy} onClick={() => void runNow()}>اجرای الان سندهای خودکار</button>
          : undefined}>
        <p className="muted" style={{ marginTop: 0 }}>
          سندهای دوره‌ای و استهلاک دارایی‌ها خودکار در شروع برنامه و هر ۶ ساعت اجرا می‌شوند و هر نوبت فقط یک بار ساخته می‌شود.
          نوبتی که ماهش قفل باشد «جامانده» می‌شود تا در دورهٔ باز ثبتش کنید.
        </p>
        {lastRun && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className="chip">ثبت‌شده: <strong>{faNum(lastRun.posted ?? 0)}</strong></span>
            <span className="chip">یادداشت‌شده: {faNum(lastRun.drafted ?? 0)}</span>
            <span className="chip">جامانده: {faNum(lastRun.missed ?? 0)}</span>
            <span className="chip">ناموفق: {faNum(lastRun.failed ?? 0)}</span>
            <span className="chip">سند استهلاک: {faNum(lastRun.depreciationDocs ?? 0)}</span>
            {(lastRun.depreciationBlocked ?? 0) > 0 &&
              <Badge kind="warn">استهلاک جامانده در ماه قفل: {faNum(lastRun.depreciationBlocked)} دارایی</Badge>}
          </div>)}
      </Card>

      <div className="row" style={{ margin: '14px 0' }}>
        <button className={`btn ${tab === 'recurring' ? 'primary' : 'ghost'}`} onClick={() => setTab('recurring')}>سندهای دوره‌ای</button>
        <button className={`btn ${tab === 'assets' ? 'primary' : 'ghost'}`} onClick={() => setTab('assets')}>دارایی‌های ثابت</button>
      </div>

      {tab === 'recurring'
        ? <RecurringTab s={s} canEdit={canEdit} nonce={nonce} bump={() => setNonce(n => n + 1)} />
        : <AssetsTab s={s} canEdit={canEdit} nonce={nonce} bump={() => setNonce(n => n + 1)} />}
    </div>
  );
}

/* ---------- سند دوره‌ای ---------- */
interface VLine { accountCode: string; tafziliType: string | null; tafziliId: number | null; description: string; debitRials: number; creditRials: number; }
const emptyLine = (): VLine => ({ accountCode: '', tafziliType: null, tafziliId: null, description: '', debitRials: 0, creditRials: 0 });

function RecurringTab({ s, canEdit, nonce, bump }: any) {
  const [templates, setTemplates] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [persons, setPersons] = useState<any[]>([]);
  const [err, setErr] = useState('');
  const [form, setForm] = useState<any>(null);
  const [runFilter, setRunFilter] = useState<number>(0);
  const [missed, setMissed] = useState<any>(null);
  const [missedDate, setMissedDate] = useState(todayIso());
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [t, r, acc, per] = await Promise.all([
        api().listRecurring(), api().recurringRuns(runFilter || undefined),
        api().listAccounts(false).catch(() => []), api().listTafziliPersons(false).catch(() => []),
      ]);
      setTemplates(asArray(t)); setRuns(asArray(r)); setAccounts(asArray(acc)); setPersons(asArray(per)); setErr('');
    } catch (e: any) { setErr(e.message); }
  }, [runFilter, nonce]); // eslint-disable-line
  useEffect(() => { void reload(); }, [reload]);

  const act = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    try { const r = await fn(); s.toast(ok); setForm(null); setMissed(null); await reload(); bump(); await s.refresh(); return r; }
    catch (e: any) { s.toast(e.message, 'err'); } finally { setBusy(false); }
  };

  const pending = runs.filter(r => r.status === 'missed' || r.status === 'failed').length;
  return (
    <div className="grid" style={{ gap: 14 }}>
      <Card title="الگوهای سند دوره‌ای" icon="book"
        action={canEdit
          ? <button className="btn primary" onClick={() => setForm({})}><Icon name="plus" size={16} />الگوی تازه</button>
          : undefined}>
        {err && <div className="alert-strip" role="alert"><Icon name="alert" size={17} />{err}</div>}
        <p className="muted" style={{ marginTop: 0 }}>
          مثل اجاره و حقوق: ردیف‌های سند و روز ماه را یک بار تعریف کنید؛ هر ماه همان سند با تاریخ خودش ساخته می‌شود.
          «ثبت مستقیم» در دفتر می‌نشیند و «یادداشت» منتظر تأیید شما می‌ماند.
        </p>
        <DataTable rows={templates} emptyText="الگوی سند دوره‌ای ساخته نشده است" cols={[
          { key: 'name', title: 'الگو', render: t => (
            <span style={{ opacity: t.active ? 1 : .5 }}><strong>{t.name}</strong>
              {!t.active && ' (غیرفعال)'}
              {t.pendingCount > 0 && <> <Badge kind="warn">{faNum(t.pendingCount)} نوبت جامانده/ناموفق</Badge></>}
            </span>) },
          { key: 'day', title: 'روز ماه', render: t => t.dayOfMonth === 0 ? 'آخر ماه' : faNum(t.dayOfMonth) },
          { key: 'mode', title: 'حالت', render: t => t.mode === 'draft' ? 'یادداشت' : 'ثبت مستقیم' },
          { key: 'total', title: 'مبلغ هر نوبت', className: 'num-cell', sortVal: t => t.totalRials, render: t => faMoney(t.totalRials) },
          { key: 'range', title: 'بازه', render: t => `${toShamsi(t.startIso)}${t.endIso ? ' تا ' + toShamsi(t.endIso) : ' به بعد'}` },
          { key: 'next', title: 'نوبت بعد', render: t => t.nextDueIso ? toShamsi(t.nextDueIso) : '—' },
          { key: 'last', title: 'آخرین نوبت', render: t => t.lastRun
            ? <span>{toShamsi(t.lastRun.dueIso)} <Badge kind={RUN_KIND[t.lastRun.status]}>
                {({ posted: 'ثبت شد', drafted: 'یادداشت شد', missed: 'جامانده', failed: 'ناموفق' } as any)[t.lastRun.status]}</Badge></span>
            : '—' },
          { key: 'ops', title: '', render: t => canEdit ? (
            <span className="row" style={{ gap: 4 }}>
              <button className="btn ghost" disabled={busy}
                onClick={() => void act(() => api().setRecurringActive(t.id, !t.active),
                  t.active ? `الگوی «${t.name}» غیرفعال شد` : `الگوی «${t.name}» فعال شد`)}>
                {t.active ? 'غیرفعال کن' : 'فعال کن'}</button>
              <button className="icon-btn" title="ویرایش الگو" onClick={() => setForm(t)}><Icon name="edit" size={16} /></button>
            </span>) : null },
        ]} />
      </Card>

      <Card title="تاریخچهٔ نوبت‌ها" icon="calendar"
        action={pending > 0 ? <Badge kind="warn">{faNum(pending)} نوبت نیازمند ثبت</Badge> : undefined}>
        <div className="row" style={{ marginBottom: 12 }}>
          <Field label="الگو">
            <select className="input" value={runFilter || ''} onChange={e => setRunFilter(+e.target.value)}>
              <option value="">همهٔ الگوها</option>
              {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
        </div>
        <DataTable rows={runs} emptyText="هنوز نوبتی اجرا نشده است" cols={[
          { key: 'name', title: 'الگو', render: r => r.name },
          { key: 'due', title: 'تاریخ نوبت', sortVal: r => r.dueIso, render: r => toShamsi(r.dueIso) },
          { key: 'status', title: 'وضعیت', render: r => <Badge kind={RUN_KIND[r.status]}>{r.statusFa}</Badge> },
          { key: 'doc', title: 'سند', render: r => r.documentId ? faNum(r.documentId) : '—' },
          { key: 'note', title: 'توضیح', render: r => r.note ?? '—' },
          { key: 'ops', title: '', render: r => canEdit && (r.status === 'missed' || r.status === 'failed') ? (
            <button className="btn ghost" disabled={busy}
              onClick={() => { setMissed(r); setMissedDate(todayIso()); }}>ثبت در دورهٔ باز</button>) : null },
        ]} />
      </Card>

      {form && <RecurringForm s={s} template={form.id ? form : null} accounts={accounts} persons={persons} busy={busy}
        onClose={() => setForm(null)}
        onSave={(input: any) => void act(() => api().saveRecurring(input),
          form.id ? 'الگو ویرایش شد؛ فقط روی نوبت‌های آینده اثر دارد' : 'الگوی سند دوره‌ای ساخته شد')} />}

      {missed && <Modal title={`ثبت نوبت جاماندهٔ «${missed.name}»`} onClose={() => setMissed(null)}>
        <div className="grid" style={{ gap: 12 }}>
          <p style={{ margin: 0 }}>
            نوبت {toShamsi(missed.dueIso)} {missed.status === 'missed' ? 'در ماه قفل جامانده بود' : 'ناموفق بود'}
            {missed.note ? ` (${missed.note})` : ''}. با تاریخ انتخابی در دورهٔ باز به‌صورت سند موقت ثبت می‌شود.
          </p>
          <Field label="تاریخ ثبت">
            <ShamsiDatePicker value={missedDate} onChange={setMissedDate} ariaLabel="تاریخ ثبت نوبت جامانده" />
          </Field>
          <div className="row end">
            <button className="btn ghost" onClick={() => setMissed(null)}>انصراف</button>
            <button className="btn primary" disabled={busy}
              onClick={() => void act(() => api().postMissedRecurring(missed.id, missedDate), 'نوبت جامانده ثبت شد')}>
              ثبت کن</button>
          </div>
        </div>
      </Modal>}
    </div>
  );
}

function RecurringForm({ s, template, accounts, persons, busy, onClose, onSave }: any) {
  const moein = accounts.filter((a: any) => a.level === 3 && a.active);
  const [name, setName] = useState(template?.name ?? '');
  const [description, setDescription] = useState(template?.description ?? '');
  const [dayOfMonth, setDayOfMonth] = useState<number>(template?.dayOfMonth ?? 1);
  const [startIso, setStartIso] = useState(template?.startIso ?? todayIso());
  const [hasEnd, setHasEnd] = useState(!!template?.endIso);
  const [endIso, setEndIso] = useState(template?.endIso ?? todayIso());
  const [mode, setMode] = useState<'post' | 'draft'>(template?.mode ?? 'post');
  const [lines, setLines] = useState<VLine[]>(template?.lines?.length
    ? template.lines.map((l: any) => ({ accountCode: l.accountCode, tafziliType: l.tafziliType ?? null, tafziliId: l.tafziliId ?? null, description: l.description ?? '', debitRials: l.debitRials ?? 0, creditRials: l.creditRials ?? 0 }))
    : [emptyLine(), emptyLine()]);
  const tafziliOptions = (type: string | null) => type === 'customer' ? s.customers : type === 'supplier' ? s.suppliers
    : type === 'bank' ? s.banks : type === 'person' ? persons : [];
  const setLine = (i: number, patch: Partial<VLine>) => setLines(ls => ls.map((l, j) => j === i ? { ...l, ...patch } : l));
  const pickAccount = (i: number, code: string) => {
    const a = moein.find((x: any) => x.code === code);
    setLine(i, { accountCode: code, tafziliType: a?.tafziliType ?? null, tafziliId: null });
  };
  const totalD = lines.reduce((t, l) => t + (l.debitRials || 0), 0);
  const totalC = lines.reduce((t, l) => t + (l.creditRials || 0), 0);
  const balanced = totalD > 0 && totalD === totalC;
  const valid = name.trim() && description.trim() && balanced
    && lines.every(l => l.accountCode && (l.debitRials > 0) !== (l.creditRials > 0));
  const save = () => onSave({
    ...(template?.id ? { id: template.id } : {}),
    name: name.trim(), description: description.trim(), dayOfMonth, startIso,
    endIso: hasEnd ? endIso : null, mode,
    lines: lines.map(l => ({ ...l, description: l.description || null })),
  });
  return (
    <Modal wide title={template ? `ویرایش الگوی «${template.name}»` : 'الگوی سند دوره‌ای تازه'} onClose={onClose}>
      <div className="grid" style={{ gap: 12 }}>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
          <div style={{ flex: 1, minWidth: 180 }}><Field label="نام الگو *">
            <input className="input" autoFocus value={name} placeholder="مثلاً اجارهٔ مغازه"
              onChange={e => setName(e.target.value)} /></Field></div>
          <div style={{ flex: 1, minWidth: 180 }}><Field label="شرح سند *">
            <input className="input" value={description} placeholder="شرحی که در دفتر می‌نشیند"
              onChange={e => setDescription(e.target.value)} /></Field></div>
        </div>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
          <Field label="روز ماه شمسی">
            <select className="input" value={dayOfMonth} onChange={e => setDayOfMonth(+e.target.value)}>
              <option value={0}>آخر ماه</option>
              {Array.from({ length: 29 }, (_, i) => i + 1).map(d =>
                <option key={d} value={d}>{faNum(d)} ماه</option>)}
            </select></Field>
          <Field label="از تاریخ">
            <ShamsiDatePicker value={startIso} onChange={setStartIso} ariaLabel="تاریخ شروع الگو" /></Field>
          <label className="row" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={hasEnd} onChange={e => setHasEnd(e.target.checked)} /> تاریخ پایان دارد</label>
          {hasEnd && <Field label="تا تاریخ">
            <ShamsiDatePicker value={endIso} onChange={setEndIso} ariaLabel="تاریخ پایان الگو" /></Field>}
          <Field label="حالت هر نوبت">
            <select className="input" value={mode} onChange={e => setMode(e.target.value as any)}>
              <option value="post">ثبت مستقیم در دفتر (موقت)</option>
              <option value="draft">یادداشت، منتظر تأیید من</option>
            </select></Field>
        </div>
        {lines.map((l, i) => {
          const acc = moein.find((a: any) => a.code === l.accountCode);
          return (
            <div key={i} className="row" style={{ alignItems: 'end' }}>
              <div style={{ flex: 2, minWidth: 220 }}><Field label={i === 0 ? 'حساب معین' : ''}>
                <select className="input" value={l.accountCode} onChange={e => pickAccount(i, e.target.value)}>
                  <option value="">حساب را انتخاب کنید…</option>
                  {moein.map((a: any) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
                </select></Field></div>
              {acc?.tafziliType && <div style={{ flex: 1, minWidth: 150 }}><Field label={TAFZILI_FA[acc.tafziliType]}>
                <select className="input" value={l.tafziliId ?? ''} onChange={e => setLine(i, { tafziliId: e.target.value ? +e.target.value : null })}>
                  <option value="">انتخاب کنید…</option>
                  {tafziliOptions(acc.tafziliType).map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select></Field></div>}
              <div style={{ flex: 1, minWidth: 130 }}><Field label={i === 0 ? 'بدهکار (تومان)' : ''}>
                <MoneyInput value={l.debitRials} onChange={v => setLine(i, { debitRials: v, creditRials: v ? 0 : l.creditRials })} /></Field></div>
              <div style={{ flex: 1, minWidth: 130 }}><Field label={i === 0 ? 'بستانکار (تومان)' : ''}>
                <MoneyInput value={l.creditRials} onChange={v => setLine(i, { creditRials: v, debitRials: v ? 0 : l.debitRials })} /></Field></div>
              <button className="icon-btn" title="حذف ردیف" disabled={lines.length <= 2}
                onClick={() => setLines(ls => ls.filter((_, j) => j !== i))}><Icon name="trash" size={16} /></button>
            </div>);
        })}
        <div className="row" style={{ alignItems: 'center' }}>
          <button className="btn ghost" onClick={() => setLines(ls => [...ls, emptyLine()])}><Icon name="plus" size={15} />ردیف تازه</button>
          <span style={{ flex: 1 }} />
          <span className={balanced ? 'badge ok' : 'badge warn'}>
            جمع بدهکار {faMoney(totalD)} — جمع بستانکار {faMoney(totalC)}{balanced ? ' — تراز است ✓' : ` — اختلاف ${faMoney(Math.abs(totalD - totalC))}`}
          </span>
        </div>
        {template && <p className="muted" style={{ margin: 0 }}>ویرایش الگو فقط روی نوبت‌های آینده اثر دارد؛ سندهای ساخته‌شده دست نمی‌خورند.</p>}
        <div className="row end">
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn primary" disabled={busy || !valid} title={balanced ? '' : 'سند باید تراز باشد'} onClick={save}>
            ذخیرهٔ الگو</button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------- دارایی ثابت ---------- */
function AssetsTab({ s, canEdit, nonce, bump }: any) {
  const [register, setRegister] = useState<any>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [err, setErr] = useState('');
  const [form, setForm] = useState(false);
  const [dispose, setDispose] = useState<any>(null);
  const [schedule, setSchedule] = useState<any>(null); // {asset, rows}
  const [asOf, setAsOf] = useState(todayIso());
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [reg, acc] = await Promise.all([
        api().assetRegister(asOf), api().listAccounts(false).catch(() => []),
      ]);
      setRegister(reg); setAccounts(asArray(acc)); setErr('');
    } catch (e: any) { setErr(e.message); }
  }, [asOf, nonce]); // eslint-disable-line
  useEffect(() => { void reload(); }, [reload]);

  const act = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    try { const r = await fn(); s.toast(ok); setForm(false); setDispose(null); await reload(); bump(); await s.refresh(); return r; }
    catch (e: any) { s.toast(e.message, 'err'); } finally { setBusy(false); }
  };

  const rows = asArray(register?.rows);
  const diffCost = register?.costDifference ?? 0;
  const diffAccum = register?.accumulatedDifference ?? 0;
  return (
    <Card title="دفتر دارایی‌های ثابت" icon="shield"
      action={canEdit
        ? <button className="btn primary" onClick={() => setForm(true)}><Icon name="plus" size={16} />دارایی تازه</button>
        : undefined}>
      {err && <div className="alert-strip" role="alert"><Icon name="alert" size={17} />{err}</div>}
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end', marginBottom: 12 }}>
        <Field label="تا تاریخ">
          <ShamsiDatePicker value={asOf} onChange={setAsOf} ariaLabel="تاریخ دفتر دارایی" /></Field>
        <span className="chip">بهای تمام‌شده: <strong>{faMoney(register?.totalCost ?? 0)}</strong></span>
        <span className="chip">استهلاک انباشته: {faMoney(register?.totalAccumulated ?? 0)}</span>
        <span className="chip">ارزش دفتری: <strong>{faMoney(register?.totalBook ?? 0)}</strong></span>
        {diffCost === 0 && diffAccum === 0
          ? <Badge kind="ok">با دفتر کل می‌خواند ✓</Badge>
          : <Badge kind="warn">اختلاف با دفتر کل: بها {faMoney(diffCost)} — استهلاک {faMoney(diffAccum)}</Badge>}
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        استهلاک آخر هر ماه شمسی خودکار ثبت می‌شود؛ اگر خرید تا روز ۱۵ ماه باشد همان ماه کامل حساب می‌شود، وگرنه از ماه بعد.
        دارایی افتتاحیه سند خرید نمی‌سازد و استهلاک قبلی‌اش را همان‌جا وارد می‌کنید.
      </p>
      <DataTable rows={rows} emptyText="دارایی ثابتی ثبت نشده است" cols={[
        { key: 'name', title: 'دارایی', render: a => (
          <span style={{ opacity: a.status === 'active' ? 1 : .5 }}><strong>{a.name}</strong>
            {a.source === 'opening' && <span className="muted"> (افتتاحیه)</span>}</span>) },
        { key: 'acc', title: 'حساب', render: a => a.accountCode },
        { key: 'acq', title: 'تاریخ خرید', sortVal: a => a.acquiredIso, render: a => toShamsi(a.acquiredIso) },
        { key: 'method', title: 'روش استهلاک', render: a => a.method === 'straight'
          ? `خط مستقیم — ${faNum(a.lifeMonths ?? 0)} ماه`
          : `نزولی — ${faNum((a.rateBp ?? 0) / 100)}٪ سالانه` },
        { key: 'cost', title: 'بها', className: 'num-cell', sortVal: a => a.costRials, render: a => faMoney(a.costRials) },
        { key: 'accum', title: 'استهلاک انباشته', className: 'num-cell', render: a => faMoney(a.accumulatedRials) },
        { key: 'book', title: 'ارزش دفتری', className: 'num-cell', render: a => <strong>{faMoney(a.bookValueRials)}</strong> },
        { key: 'status', title: 'وضعیت', render: a => (
          <Badge kind={a.status === 'active' ? 'ok' : 'final'}>{a.statusFa}</Badge>) },
        { key: 'ops', title: '', render: a => (
          <span className="row" style={{ gap: 4 }}>
            <button className="btn ghost" disabled={busy} onClick={async () => {
              try { setSchedule({ asset: a, rows: asArray(await api().depreciationSchedule(a.id)) }); }
              catch (e: any) { s.toast(e.message, 'err'); }
            }}>جدول استهلاک</button>
            {canEdit && a.status === 'active' &&
              <button className="btn ghost" disabled={busy} onClick={() => setDispose(a)}>فروش / کنارگذاشتن</button>}
          </span>) },
      ]} />

      {form && <AssetForm s={s} accounts={accounts} busy={busy} onClose={() => setForm(false)}
        onSave={(input: any) => void act(() => api().registerAsset(input), 'دارایی ثبت شد')} />}
      {dispose && <DisposeForm s={s} asset={dispose} busy={busy} onClose={() => setDispose(null)}
        onSave={(input: any) => void act(() => api().disposeAsset(dispose.id, input),
          'دارایی کنار گذاشته شد و سود یا زیانش در دفتر نشست')} />}
      {schedule && <Modal wide title={`جدول استهلاک «${schedule.asset.name}»`} onClose={() => setSchedule(null)}>
        <p className="muted" style={{ marginTop: 0 }}>
          بها {faMoney(schedule.asset.costRials)} — ارزش اسقاط {faMoney(schedule.asset.salvageRials)}.
          ردیف‌های ثبت‌نشده پیش‌بینی‌اند و سر وقت خودکار سند می‌شوند.
        </p>
        <DataTable rows={(schedule.rows as any[]).slice(0, 240).map((r: any, i: number) => ({ ...r, id: i })) as any[]}
          emptyText="استهلاکی برای این دارایی نیست" cols={[
            { key: 'month', title: 'ماه', render: r => `${MONTH_FA[r.jm - 1]} ${faNum(r.jy)}` },
            { key: 'date', title: 'تاریخ سند', render: r => toShamsi(r.dateIso) },
            { key: 'amount', title: 'استهلاک ماه', className: 'num-cell', render: r => faMoney(r.amountRials) },
            { key: 'accum', title: 'انباشته', className: 'num-cell', render: r => faMoney(r.accumulatedRials) },
            { key: 'book', title: 'ارزش دفتری', className: 'num-cell', render: r => faMoney(r.bookValueRials) },
            { key: 'posted', title: 'وضعیت', render: r => r.posted
              ? <Badge kind="ok">ثبت شده{r.documentId ? ` — سند ${faNum(r.documentId)}` : ''}</Badge>
              : <Badge kind="info">آینده</Badge> },
          ]} />
        {schedule.rows.length > 240 &&
          <p className="muted">فقط ۲۴۰ ماه اول نشان داده شد؛ جمع ردیف‌ها {faNum(schedule.rows.length)} ماه است.</p>}
      </Modal>}
    </Card>
  );
}

function AssetForm({ s, accounts, busy, onClose, onSave }: any) {
  const assetAccounts = useMemo(
    () => accounts.filter((a: any) => a.level === 3 && a.active && a.statementLine === 'noncurrent_assets'),
    [accounts]);
  const [name, setName] = useState('');
  const [accountCode, setAccountCode] = useState('');
  const [acquiredIso, setAcquiredIso] = useState(todayIso());
  const [cost, setCost] = useState(0);
  const [salvage, setSalvage] = useState(0);
  const [method, setMethod] = useState<'straight' | 'declining'>('straight');
  const [lifeMonths, setLifeMonths] = useState('');
  const [ratePercent, setRatePercent] = useState('');
  const [payKind, setPayKind] = useState<'bank' | 'supplier' | 'opening'>('bank');
  const [bankAccountId, setBankAccountId] = useState(0);
  const [supplierId, setSupplierId] = useState(0);
  const [openingAccum, setOpeningAccum] = useState(0);
  const [depStart, setDepStart] = useState(todayIso());
  useEffect(() => { if (!accountCode && assetAccounts.length) setAccountCode(assetAccounts[0].code); }, [assetAccounts, accountCode]);

  const valid = name.trim() && accountCode && cost > 0 && salvage >= 0 && salvage < cost
    && (method === 'straight' ? parseNum(lifeMonths) > 0 : parseNum(ratePercent) > 0 && parseNum(ratePercent) <= 100)
    && (payKind === 'bank' ? !!bankAccountId : payKind === 'supplier' ? !!supplierId : openingAccum >= 0 && openingAccum <= cost - salvage);
  const save = () => onSave({
    name: name.trim(), accountCode, acquiredIso, costRials: cost, salvageRials: salvage, method,
    lifeMonths: method === 'straight' ? Math.round(parseNum(lifeMonths)) : null,
    rateBp: method === 'declining' ? Math.round(parseNum(ratePercent) * 100) : undefined,
    payment: payKind === 'bank' ? { kind: 'bank', bankAccountId }
      : payKind === 'supplier' ? { kind: 'supplier', supplierId }
        : { kind: 'opening', openingAccumRials: openingAccum, depreciationStartIso: depStart },
  });
  return (
    <Modal title="دارایی ثابت تازه" onClose={onClose}>
      <div className="grid" style={{ gap: 12 }}>
        <Field label="نام دارایی *">
          <input className="input" autoFocus value={name} placeholder="مثلاً یخچال ویترینی"
            onChange={e => setName(e.target.value)} /></Field>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
          <div style={{ flex: 1, minWidth: 200 }}><Field label="حساب دارایی ثابت">
            <select className="input" value={accountCode} onChange={e => setAccountCode(e.target.value)}>
              {assetAccounts.map((a: any) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
            </select></Field></div>
          <Field label="تاریخ خرید">
            <ShamsiDatePicker value={acquiredIso} onChange={setAcquiredIso} ariaLabel="تاریخ خرید دارایی" /></Field>
        </div>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
          <div style={{ flex: 1, minWidth: 160 }}><Field label="بهای تمام‌شده (تومان)">
            <MoneyInput value={cost} onChange={setCost} /></Field></div>
          <div style={{ flex: 1, minWidth: 160 }}><Field label="ارزش اسقاط (تومان)">
            <MoneyInput value={salvage} onChange={setSalvage} /></Field></div>
        </div>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
          <Field label="روش استهلاک">
            <select className="input" value={method} onChange={e => setMethod(e.target.value as any)}>
              <option value="straight">خط مستقیم</option>
              <option value="declining">نزولی</option>
            </select></Field>
          {method === 'straight'
            ? <Field label="عمر مفید (ماه)">
                <input className="input num" inputMode="numeric" value={lifeMonths} placeholder="مثلاً ۶۰"
                  onChange={e => setLifeMonths(e.target.value)} /></Field>
            : <Field label="نرخ نزولی سالانه (٪)">
                <input className="input num" inputMode="decimal" value={ratePercent} placeholder="مثلاً ۲۵"
                  onChange={e => setRatePercent(e.target.value)} /></Field>}
        </div>
        <Field label="نحوهٔ ثبت">
          <select className="input" value={payKind} onChange={e => setPayKind(e.target.value as any)}>
            <option value="bank">خرید با پرداخت از صندوق/بانک</option>
            <option value="supplier">خرید نسیه از تأمین‌کننده</option>
            <option value="opening">دارایی افتتاحیه (از قبل بوده)</option>
          </select></Field>
        {payKind === 'bank' && <Field label="صندوق یا بانک پرداخت">
          <select className="input" value={bankAccountId || ''} onChange={e => setBankAccountId(+e.target.value)}>
            <option value="">انتخاب کنید…</option>
            {s.banks.map((b: any) => <option key={b.id} value={b.id}>{b.name}{b.kind === 'cash' ? ' (صندوق)' : ''}</option>)}
          </select></Field>}
        {payKind === 'supplier' && <Field label="تأمین‌کننده">
          <select className="input" value={supplierId || ''} onChange={e => setSupplierId(+e.target.value)}>
            <option value="">انتخاب کنید…</option>
            {s.suppliers.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select></Field>}
        {payKind === 'opening' && <>
          <div className="alert-strip"><Icon name="alert" size={17} />
            برای دارایی افتتاحیه سند خرید ساخته نمی‌شود؛ بها و استهلاک انباشته‌اش باید در ماندهٔ افتتاحیه هم آمده باشد تا دفتر دارایی با دفتر کل بخواند.</div>
          <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
            <div style={{ flex: 1, minWidth: 180 }}><Field label="استهلاک انباشتهٔ قبلی (تومان)">
              <MoneyInput value={openingAccum} onChange={setOpeningAccum} /></Field></div>
            <Field label="شروع استهلاک از">
              <ShamsiDatePicker value={depStart} onChange={setDepStart} ariaLabel="شروع استهلاک دارایی افتتاحیه" /></Field>
          </div>
        </>}
        <div className="row end">
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn primary" disabled={busy || !valid} onClick={save}>ثبت دارایی</button>
        </div>
      </div>
    </Modal>
  );
}

function DisposeForm({ s, asset, busy, onClose, onSave }: any) {
  const [dateIso, setDateIso] = useState(todayIso());
  const [sale, setSale] = useState(0);
  const [bankAccountId, setBankAccountId] = useState(0);
  const [note, setNote] = useState('');
  const result = sale - asset.bookValueRials;
  const valid = sale >= 0 && (sale === 0 || !!bankAccountId);
  return (
    <Modal title={`فروش / کنارگذاشتن «${asset.name}»`} onClose={onClose}>
      <div className="grid" style={{ gap: 12 }}>
        <p style={{ margin: 0 }}>
          بها {faMoney(asset.costRials)}، استهلاک انباشته {faMoney(asset.accumulatedRials)} و
          ارزش دفتری امروز <strong>{faMoney(asset.bookValueRials)}</strong> است.
          استهلاک تا پایان ماه قبل از فروش اول ثبت می‌شود و سود یا زیان خودش در دفتر می‌نشیند؛ این کار برگشت ندارد.
        </p>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
          <Field label="تاریخ فروش / کنارگذاشتن">
            <ShamsiDatePicker value={dateIso} onChange={setDateIso} ariaLabel="تاریخ کنارگذاشتن دارایی" /></Field>
          <div style={{ flex: 1, minWidth: 170 }}><Field label="مبلغ فروش (تومان) — صفر یعنی کنارگذاشتن">
            <MoneyInput value={sale} onChange={setSale} /></Field></div>
        </div>
        {sale > 0 && <Field label="صندوق یا بانک دریافت">
          <select className="input" value={bankAccountId || ''} onChange={e => setBankAccountId(+e.target.value)}>
            <option value="">انتخاب کنید…</option>
            {s.banks.map((b: any) => <option key={b.id} value={b.id}>{b.name}{b.kind === 'cash' ? ' (صندوق)' : ''}</option>)}
          </select></Field>}
        <span className={`badge ${result >= 0 ? 'ok' : 'warn'}`}>
          نتیجهٔ تقریبی: {result >= 0 ? 'سود' : 'زیان'} {faMoney(Math.abs(result))}
        </span>
        <Field label="توضیح (اختیاری)">
          <input className="input" value={note} onChange={e => setNote(e.target.value)} /></Field>
        <div className="row end">
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn primary" disabled={busy || !valid}
            onClick={() => onSave({ dateIso, saleRials: sale, bankAccountId: sale > 0 ? bankAccountId : undefined, note: note.trim() || undefined })}>
            {sale > 0 ? 'فروش را ثبت کن' : 'کنار بگذار'}</button>
        </div>
      </div>
    </Modal>
  );
}
