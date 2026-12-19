import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, asArray, faMoney, faNum, parseNum, todayIso, type Store } from '../api';
import { Badge, Card, Confirm, DataTable, Field, Icon, Modal, MoneyInput } from '../ui';
import { ShamsiDatePicker } from '../ShamsiDatePicker';
import { toShamsi } from '../../shared/format';

/* صفحهٔ «ماندهٔ افتتاحیه»: رابط APIهای هارک در service/opening.ts.
 * پیش‌نویس بخش‌به‌بخش ویرایش می‌شود؛ سرمایه رقم تراز‌کننده است.
 * ثبت فقط با پیش‌نمایش سالم و هشدار قوی؛ اصلاح بعد از ثبت فقط با برگشت کامل. */

type Section = 'money' | 'customer' | 'supplier' | 'cheque_in' | 'cheque_out' | 'stock' | 'other';
const SECTIONS: [Section, string, string][] = [
  ['money', 'صندوق و بانک', 'موجودی هر صندوق و بانک در روز شروع؛ اگر حساب بدهکار به بانک است مبلغ را منفی بزنید.'],
  ['customer', 'مشتریان', 'مثبت یعنی مشتری به ما بدهکار است؛ منفی یعنی از مشتری پیش‌دریافت داریم.'],
  ['supplier', 'تأمین‌کنندگان', 'مثبت یعنی به تأمین‌کننده بدهکاریم؛ منفی یعنی پیش‌پرداخت داده‌ایم.'],
  ['cheque_in', 'چک‌های دریافتی', 'چک‌های وصول‌نشده‌ای که در دست داریم؛ با ثبت افتتاحیه وارد چرخهٔ چک می‌شوند.'],
  ['cheque_out', 'چک‌های پرداختی', 'چک‌های پاس‌نشده‌ای که داده‌ایم؛ با ثبت افتتاحیه وارد چرخهٔ چک می‌شوند.'],
  ['stock', 'موجودی کالا', 'تعداد یا وزن هر کالا و ارزش کل آن؛ میانگین بها از همین ارزش ساخته می‌شود.'],
  ['other', 'سایر حساب‌ها', 'فقط حساب‌های ترازنامه‌ایِ بدون بخش جدا؛ مثبت بدهکار و منفی بستانکار.'],
];
const SECTION_FA = Object.fromEntries(SECTIONS.map(([k, l]) => [k, l]));
const TAFZILI_FA: Record<string, string> = { customer: 'مشتری', supplier: 'تأمین‌کننده', bank: 'بانک', person: 'شخص' };

function usePerms(s: Store) {
  const perms: string[] = s.auth?.permissions ?? [];
  return (m: string, a: string) => !s.currentUser || perms.includes(`${m}.${a}`);
}

export function OpeningPage({ s }: { s: Store }) {
  const can = usePerms(s);
  const canEdit = can('accounting', 'approve');
  const [draft, setDraft] = useState<any>(null);
  const [preview, setPreview] = useState<any>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [persons, setPersons] = useState<any[]>([]);
  const [err, setErr] = useState('');
  const [section, setSection] = useState<Section>('money');
  const [dateIso, setDateIso] = useState('');
  const [edit, setEdit] = useState<any>(null); // ردیف در حال ساخت/ویرایش
  const [confirmRemove, setConfirmRemove] = useState<any>(null);
  const [confirmPost, setConfirmPost] = useState(false);
  const [reverseReason, setReverseReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [d, pv, acc, per] = await Promise.all([
        api().getOpeningDraft(), api().previewOpening(),
        api().listAccounts(false).catch(() => []), api().listTafziliPersons().catch(() => []),
      ]);
      setDraft(d); setPreview(pv); setAccounts(asArray(acc)); setPersons(asArray(per));
      setDateIso(d?.dateIso || ''); setErr('');
    } catch (e: any) { setErr(e.message); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const run = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    try { await fn(); s.toast(ok); setEdit(null); setConfirmPost(false); setReverseReason(null); await reload(); await s.refresh(); }
    catch (e: any) { s.toast(e.message, 'err'); } finally { setBusy(false); }
  };

  const lines: any[] = asArray(draft?.lines);
  const posted = draft?.posted ?? null;
  const sectionLines = lines.filter(l => l.section === section);
  const countOf = (sec: Section) => lines.filter(l => l.section === sec).length;
  const totalOf = (sec: Section) => lines.filter(l => l.section === sec).reduce((t, l) => t + (l.amountRials ?? 0), 0);
  const debit = asArray(preview?.lines).reduce((t: number, l: any) => t + (l.debit ?? 0), 0);
  const credit = asArray(preview?.lines).reduce((t: number, l: any) => t + (l.credit ?? 0), 0);
  const balanced = debit === credit;

  const lineDetail = (l: any) => {
    if (l.section === 'stock') {
      const p = s.products.find((x: any) => x.id === l.refId);
      return `${faNum(l.qty ?? 0)} ${p?.unit === 'weight' ? 'گرم' : 'عدد'}`;
    }
    if (l.section === 'cheque_in' || l.section === 'cheque_out')
      return `چک ${l.cheque?.chequeNumber ?? '—'} — سررسید ${l.cheque?.dueDateIso ? toShamsi(l.cheque.dueDateIso) : '—'}`;
    if (l.section === 'other') return `${l.accountCode ?? ''}${l.note ? ' — ' + l.note : ''}`;
    return l.note ?? '';
  };

  return (
    <div>
      {err && <div className="alert-strip" role="alert"><Icon name="alert" size={17} />{err}</div>}

      <Card title="ماندهٔ افتتاحیهٔ شروع کار" icon="book"
        action={posted
          ? <Badge kind="ok">ثبت‌شده ✓ — {toShamsi(posted.dateIso)}</Badge>
          : <Badge kind="warn">پیش‌نویس — هنوز ثبت نشده</Badge>}>
        <p className="muted" style={{ marginTop: 0 }}>
          مانده‌های روز شروع کار را بخش‌به‌بخش وارد کنید؛ پیش‌نویس ذخیره می‌شود و تا ثبت نهایی آزادانه ویرایش می‌شود.
          سرمایه خودکار رقم تراز‌کننده است. ثبت نهایی یک سند افتتاحیه، حرکت انبار و چک‌ها را با هم می‌سازد و قبلش بکاپ گرفته می‌شود.
        </p>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end', gap: 12 }}>
          <Field label="تاریخ شروع">
            <ShamsiDatePicker value={dateIso || todayIso()} ariaLabel="تاریخ شروع افتتاحیه"
              onChange={v => { setDateIso(v); if (canEdit && !posted) void run(() => api().setOpeningDate(v), 'تاریخ شروع ذخیره شد'); }} />
          </Field>
          {!draft?.dateIso && !posted && <span className="muted">هنوز تاریخی انتخاب نشده؛ با انتخاب روز ذخیره می‌شود.</span>}
          {posted && <span className="muted">سند افتتاحیهٔ شمارهٔ {faNum(posted.documentId)} در {toShamsi(posted.dateIso)} ثبت شده است؛ ویرایش پیش‌نویس بسته است.</span>}
        </div>
      </Card>

      <div className="row" style={{ margin: '14px 0', flexWrap: 'wrap' }}>
        {SECTIONS.map(([k, label]) => (
          <button key={k} className={`btn ${section === k ? 'primary' : 'ghost'}`} onClick={() => setSection(k)}>
            {label}{countOf(k) ? ` (${faNum(countOf(k))})` : ''}
          </button>))}
      </div>

      <Card title={SECTION_FA[section]} icon="wallet"
        action={!posted && canEdit
          ? <button className="btn primary" onClick={() => setEdit({ section })}><Icon name="plus" size={16} /> ردیف تازه</button>
          : undefined}>
        <p className="muted" style={{ marginTop: 0 }}>{SECTIONS.find(([k]) => k === section)?.[2]}</p>
        <DataTable rows={sectionLines} emptyText="در این بخش هنوز ردیفی نیست" cols={[
          { key: 'name', title: 'نام', render: l => <strong>{l.refName ?? '—'}</strong> },
          { key: 'detail', title: 'جزئیات', render: l => lineDetail(l) || '—' },
          { key: 'amount', title: section === 'stock' ? 'ارزش کل' : 'مبلغ', className: 'num-cell', sortVal: l => l.amountRials,
            render: l => <span style={l.amountRials < 0 ? { color: 'var(--danger, #c0392b)' } : undefined}>{faMoney(l.amountRials)}</span> },
          { key: 'ops', title: '', render: l => !posted && canEdit ? (
            <span className="row" style={{ gap: 4 }}>
              <button className="icon-btn" title="ویرایش ردیف" onClick={() => setEdit(l)}><Icon name="edit" size={16} /></button>
              <button className="icon-btn" title="حذف ردیف" onClick={() => setConfirmRemove(l)}><Icon name="trash" size={16} /></button>
            </span>) : null },
        ]} />
        {sectionLines.length > 0 && (
          <div className="row" style={{ marginTop: 10 }}>
            <span className="chip">جمع این بخش: <strong>{faMoney(totalOf(section))}</strong></span>
          </div>)}
      </Card>

      <Card title="پیش‌نمایش و تراز" icon="check" className="" >
        {preview ? <>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className="chip">دارایی‌ها: <strong>{faMoney(preview.totalAssets ?? 0)}</strong></span>
            <span className="chip">بدهی‌ها: <strong>{faMoney(preview.totalLiabilities ?? 0)}</strong></span>
            <span className="chip">سرمایهٔ اول دوره: <strong>{faMoney(preview.capital ?? 0)}</strong></span>
            <span className="chip">ارزش موجودی کالا: {faMoney(preview.stockValue ?? 0)}</span>
            <span className="chip">چک دریافتی: {faMoney(preview.chequesIn ?? 0)}</span>
            <span className="chip">چک پرداختی: {faMoney(preview.chequesOut ?? 0)}</span>
            {balanced
              ? <Badge kind="ok">سند تراز است ✓ بدهکار و بستانکار {faMoney(debit)}</Badge>
              : <Badge kind="return">سند تراز نیست: بدهکار {faMoney(debit)} / بستانکار {faMoney(credit)}</Badge>}
          </div>
          {asArray(preview.errors).map((e: string, i: number) => (
            <div key={'e' + i} className="alert-strip danger" role="alert" style={{ marginTop: 10 }}>
              <Icon name="alert" size={17} />{e}</div>))}
          {asArray(preview.warnings).map((w: string, i: number) => (
            <div key={'w' + i} className="alert-strip" style={{ marginTop: 10 }}>
              <Icon name="alert" size={17} />{w}</div>))}
          {asArray(preview.lines).length > 0 && (
            <div style={{ marginTop: 12 }}>
              <DataTable rows={asArray(preview.lines).map((l: any, i: number) => ({ ...l, id: i }))} cols={[
                { key: 'acc', title: 'حساب', render: l => `${l.accountCode} — ${l.accountName ?? ''}` },
                { key: 'desc', title: 'شرح', render: l => l.description ?? '—' },
                { key: 'd', title: 'بدهکار', className: 'num-cell', render: l => l.debit ? faMoney(l.debit) : '—' },
                { key: 'c', title: 'بستانکار', className: 'num-cell', render: l => l.credit ? faMoney(l.credit) : '—' },
              ]} />
            </div>)}
        </> : <p className="muted">در حال بارگذاری…</p>}

        <div className="row end" style={{ marginTop: 14, gap: 8 }}>
          {!posted && canEdit && (
            <button className="btn primary" disabled={busy || !preview?.ok || !balanced}
              title={!preview?.ok ? 'اول خطاهای پیش‌نمایش را برطرف کنید' : ''}
              onClick={() => setConfirmPost(true)}>
              ثبت نهایی افتتاحیه
            </button>)}
          {posted && canEdit && (
            <button className="btn danger" disabled={busy} onClick={() => setReverseReason('')}>
              برگشت کامل افتتاحیه
            </button>)}
        </div>
      </Card>

      {edit && <LineModal s={s} line={edit} accounts={accounts} persons={persons} busy={busy}
        onClose={() => setEdit(null)}
        onSave={(input: any) => void run(() => api().saveOpeningLine(input), edit.id ? 'ردیف ویرایش شد' : 'ردیف اضافه شد')} />}

      {confirmRemove && <Confirm
        text={`ردیف «${confirmRemove.refName ?? SECTION_FA[confirmRemove.section]}» از پیش‌نویس حذف شود؟`}
        onClose={() => setConfirmRemove(null)}
        onYes={() => void run(() => api().removeOpeningLine(confirmRemove.id), 'ردیف حذف شد')} />}

      {confirmPost && <Modal title="ثبت نهایی ماندهٔ افتتاحیه" onClose={() => setConfirmPost(false)}>
        <div className="alert-strip danger"><Icon name="alert" size={17} />
          این ثبت سند افتتاحیه، موجودی انبار و چک‌ها را با هم می‌سازد و ویرایش مستقیم ندارد.
          اصلاح بعدی فقط با «برگشت کامل» و ثبت دوباره ممکن است، آن هم فقط تا وقتی ماه قفل نشده و چک‌ها دست نخورده‌اند.
          قبل از ثبت بکاپ گرفته می‌شود.</div>
        <div className="grid" style={{ gap: 8, marginTop: 10 }}>
          <span className="chip">تاریخ شروع: <strong>{preview?.dateIso ? toShamsi(preview.dateIso) : '—'}</strong></span>
          <span className="chip">دارایی‌ها: {faMoney(preview?.totalAssets ?? 0)} — بدهی‌ها: {faMoney(preview?.totalLiabilities ?? 0)}</span>
          <span className="chip">سرمایهٔ اول دوره: <strong>{faMoney(preview?.capital ?? 0)}</strong></span>
        </div>
        <div className="row end" style={{ marginTop: 14 }}>
          <button className="btn ghost" onClick={() => setConfirmPost(false)}>انصراف</button>
          <button className="btn primary" disabled={busy}
            onClick={() => void run(() => api().postOpening(), 'ماندهٔ افتتاحیه ثبت شد')}>
            با اطمینان ثبت می‌کنم
          </button>
        </div>
      </Modal>}

      {reverseReason !== null && <Modal title="برگشت کامل افتتاحیه" onClose={() => setReverseReason(null)}>
        <div className="alert-strip danger"><Icon name="alert" size={17} />
          سند افتتاحیه و چک‌هایش برگشت می‌خورند و موجودی انبار به قبل برمی‌گردد؛ پیش‌نویس برای اصلاح و ثبت دوباره می‌ماند.
          اگر روی چک‌ها عملیاتی انجام شده باشد برگشت ممکن نیست.</div>
        <div style={{ marginTop: 10 }}>
          <Field label="دلیل برگشت (اجباری)">
            <input className="input" value={reverseReason} autoFocus placeholder="مثلاً: موجودی صندوق اشتباه وارد شده بود"
              onChange={e => setReverseReason(e.target.value)} />
          </Field>
        </div>
        <div className="row end" style={{ marginTop: 14 }}>
          <button className="btn ghost" onClick={() => setReverseReason(null)}>انصراف</button>
          <button className="btn danger" disabled={busy || !reverseReason.trim()}
            onClick={() => void run(() => api().reverseOpening(reverseReason.trim()), 'افتتاحیه برگشت خورد؛ پیش‌نویس برای اصلاح آماده است')}>
            برگشت می‌زنم
          </button>
        </div>
      </Modal>}
    </div>
  );
}

/* ---------- فرم ردیف هر بخش ---------- */
function LineModal({ s, line, accounts, persons, busy, onClose, onSave }: any) {
  const section: Section = line.section;
  const [refId, setRefId] = useState<number>(line.refId ?? 0);
  const [amount, setAmount] = useState<number>(line.amountRials ?? 0);
  const [qty, setQty] = useState<string>(line.qty != null ? String(line.qty) : '');
  const [accountCode, setAccountCode] = useState<string>(line.accountCode ?? '');
  const [tafziliId, setTafziliId] = useState<number>(line.tafziliId ?? 0);
  const [note, setNote] = useState<string>(line.note ?? '');
  const [chequeNumber, setChequeNumber] = useState<string>(line.cheque?.chequeNumber ?? '');
  const [dueDateIso, setDueDateIso] = useState<string>(line.cheque?.dueDateIso ?? todayIso());
  const [bankAccountId, setBankAccountId] = useState<number>(line.cheque?.bankAccountId ?? 0);
  const [sayadId, setSayadId] = useState<string>(line.cheque?.sayadId ?? '');

  const account = useMemo(() => accounts.find((a: any) => a.code === accountCode), [accounts, accountCode]);
  const balanceAccounts = accounts.filter((a: any) => a.level === 3 && a.active && a.statement === 'balance');
  const product = s.products.find((p: any) => p.id === refId);
  const tafziliOptions = (type: string) =>
    type === 'customer' ? s.customers : type === 'supplier' ? s.suppliers
      : type === 'bank' ? s.banks : persons;

  const refOptions: [string, any[]][] =
    section === 'money' ? ['صندوق یا بانک', s.banks]
      : section === 'customer' || section === 'cheque_in' ? ['مشتری', s.customers]
        : section === 'supplier' || section === 'cheque_out' ? ['تأمین‌کننده', s.suppliers]
          : section === 'stock' ? ['کالا', s.products] : ['', []];

  const save = () => {
    const input: any = { section, amountRials: amount, note: note.trim() || undefined };
    if (line.id) input.id = line.id;
    if (section !== 'other') input.refId = refId;
    if (section === 'stock') input.qty = Math.round(parseNum(qty));
    if (section === 'other') {
      input.accountCode = accountCode;
      if (account?.tafziliType) { input.tafziliType = account.tafziliType; input.tafziliId = tafziliId; }
    }
    if (section === 'cheque_in' || section === 'cheque_out') {
      input.cheque = { chequeNumber: chequeNumber.trim(), dueDateIso, sayadId: sayadId.trim() || undefined };
      if (section === 'cheque_out') input.cheque.bankAccountId = bankAccountId;
    }
    onSave(input);
  };

  const valid = amount !== 0
    && (section === 'other' ? !!accountCode && (!account?.tafziliType || !!tafziliId) : !!refId)
    && (section !== 'stock' || (parseNum(qty) > 0 && amount >= 0))
    && (!['cheque_in', 'cheque_out'].includes(section) || (amount > 0 && chequeNumber.trim() && dueDateIso
      && (section === 'cheque_in' || !!bankAccountId)));

  return (
    <Modal title={`${line.id ? 'ویرایش' : 'ردیف تازه'} — ${SECTION_FA[section]}`} onClose={onClose}>
      <div className="grid" style={{ gap: 10 }}>
        {section !== 'other' && (
          <Field label={refOptions[0]}>
            <select className="input" value={refId || ''} onChange={e => setRefId(+e.target.value)}>
              <option value="">انتخاب کنید…</option>
              {refOptions[1].map((o: any) => (
                <option key={o.id} value={o.id}>{o.name}{section === 'money' && o.kind === 'cash' ? ' (صندوق)' : ''}</option>))}
            </select>
          </Field>)}
        {section === 'other' && <>
          <Field label="حساب معین ترازنامه‌ای">
            <select className="input" value={accountCode} onChange={e => { setAccountCode(e.target.value); setTafziliId(0); }}>
              <option value="">انتخاب کنید…</option>
              {balanceAccounts.map((a: any) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
            </select>
          </Field>
          {account?.tafziliType && (
            <Field label={`تفصیلی (${TAFZILI_FA[account.tafziliType] ?? account.tafziliType})`}>
              <select className="input" value={tafziliId || ''} onChange={e => setTafziliId(+e.target.value)}>
                <option value="">انتخاب کنید…</option>
                {tafziliOptions(account.tafziliType).map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </Field>)}
        </>}
        {section === 'stock' && (
          <Field label={product?.unit === 'weight' ? 'وزن (گرم)' : 'تعداد'}>
            <input className="input num" inputMode="numeric" value={qty} placeholder="۰"
              onChange={e => setQty(e.target.value)} />
          </Field>)}
        {(section === 'cheque_in' || section === 'cheque_out') && <>
          <Field label="شمارهٔ چک">
            <input className="input" value={chequeNumber} onChange={e => setChequeNumber(e.target.value)} />
          </Field>
          <Field label="سررسید چک">
            <ShamsiDatePicker value={dueDateIso} onChange={setDueDateIso} ariaLabel="سررسید چک" />
          </Field>
          {section === 'cheque_out' && (
            <Field label="حساب بانکی چک">
              <select className="input" value={bankAccountId || ''} onChange={e => setBankAccountId(+e.target.value)}>
                <option value="">انتخاب کنید…</option>
                {s.banks.filter((b: any) => b.kind === 'bank').map((b: any) =>
                  <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field>)}
          <Field label="شناسهٔ صیادی (اختیاری، ۱۶ رقم)">
            <input className="input num" value={sayadId} onChange={e => setSayadId(e.target.value)} />
          </Field>
        </>}
        <Field label={section === 'stock' ? 'ارزش کل (تومان)' : 'مبلغ (تومان)'}>
          <MoneyInput value={amount} onChange={setAmount} autoFocus={section === 'money'} />
        </Field>
        <Field label="توضیح (اختیاری)">
          <input className="input" value={note} onChange={e => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="row end" style={{ marginTop: 14 }}>
        <button className="btn ghost" onClick={onClose}>انصراف</button>
        <button className="btn primary" disabled={busy || !valid} onClick={save}>ذخیرهٔ ردیف</button>
      </div>
    </Modal>
  );
}
