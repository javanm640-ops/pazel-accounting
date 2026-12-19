import { useCallback, useEffect, useState } from 'react';
import { api, asArray, exportPdf, faMoney, faNum, todayIso, type Store } from '../api';
import { Badge, Card, Confirm, DataTable, Empty, Field, Icon, Modal, MoneyInput } from '../ui';
import { ShamsiDatePicker } from '../ShamsiDatePicker';
import { toShamsi } from '../../shared/format';
import { jalaliParts } from '../../shared/jalali';

/* صفحه‌های «خزانه و مالیات» (مرحلهٔ ۴): رابط APIهای هارک در service/treasury.ts.
 * مجوزها در بک‌اند اعمال می‌شوند؛ اینجا فقط دکمه‌های بدون مجوز پنهان می‌شوند.
 * تسویه و پرداخت مالیات و ثبت از صورت‌حساب سند می‌سازند و برگشتشان فقط با سند برگشتی است؛ قبلشان هشدار می‌آید. */

function usePerms(s: Store) {
  const perms: string[] = s.auth?.permissions ?? [];
  return (m: string, a: string) => !s.currentUser || perms.includes(`${m}.${a}`);
}
function useLoad<T>(fn: () => Promise<T>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const reload = useCallback(() => { fn().then(d => { setData(d); setErr(''); }).catch((e: any) => setErr(e.message)); }, deps); // eslint-disable-line
  useEffect(() => { reload(); }, [reload]);
  return { data, err, reload };
}
const ErrBox = ({ err }: { err: string }) => err
  ? <div className="alert-strip noprint" role="alert"><Icon name="alert" size={17} />{err}</div> : null;
const signed = (v: number) => v === 0 ? '—' : faMoney(v);

export function TreasuryTaxPage({ s, initialSub }: { s: Store; initialSub?: string }) {
  const [tab, setTab] = useState(initialSub?.startsWith('recon') ? 'recon' : 'vat');
  useEffect(() => { if (initialSub) setTab(initialSub.startsWith('recon') ? 'recon' : 'vat'); }, [initialSub]);
  const tabs: [string, string][] = [
    ['vat', 'مالیات بر ارزش افزوده'], ['transfer', 'انتقال وجه'],
    ['recon', 'مغایرت‌گیری بانکی'], ['cashflow', 'صورت جریان وجوه نقد'],
  ];
  return (
    <div>
      <div className="row noprint" style={{ marginBottom: 14, flexWrap: 'wrap' }}>
        {tabs.map(([k, label]) => (
          <button key={k} className={`btn ${tab === k ? 'primary' : 'ghost'}`} onClick={() => setTab(k)}>{label}</button>))}
      </div>
      {tab === 'vat' && <VatTab s={s} initialJy={Number((initialSub ?? '').split(':')[1]) || undefined} />}
      {tab === 'transfer' && <TransferTab s={s} />}
      {tab === 'recon' && <ReconTab s={s} initialBankId={Number((initialSub ?? '').split(':')[1]) || 0} />}
      {tab === 'cashflow' && <CashFlowTab s={s} />}
    </div>
  );
}

function BankSelect({ s, value, onChange, label = 'حساب بانک یا صندوق', bankOnly = false }: any) {
  const banks = s.banks.filter((b: any) => !bankOnly || b.kind === 'bank');
  return (
    <div style={{ minWidth: 220 }}><Field label={label}>
      <select className="input" value={value || ''} onChange={e => onChange(+e.target.value)}>
        <option value="">انتخاب کنید…</option>
        {banks.map((b: any) => <option key={b.id} value={b.id}>{b.name}{b.kind === 'cash' ? ' (صندوق)' : ''}</option>)}
      </select></Field></div>);
}

/* ---------- مالیات بر ارزش افزودهٔ فصلی ---------- */
function VatTab({ s, initialJy }: { s: Store; initialJy?: number }) {
  const can = usePerms(s);
  const [jy, setJy] = useState(() => initialJy || jalaliParts(todayIso()).jy);
  const { data, err, reload } = useLoad<any[]>(() => api().vatQuarters(jy), [jy]);
  const rows = asArray(data).map((q: any) => ({ ...q, id: q.quarter }));
  const [settle, setSettle] = useState<any>(null);
  const [pay, setPay] = useState<any>(null);
  const [dateIso, setDateIso] = useState(todayIso());
  const [bankId, setBankId] = useState(0);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    try { await fn(); s.toast(ok); setSettle(null); setPay(null); reload(); await s.refresh(); }
    catch (e: any) { s.toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const statusBadge = (q: any) => q.status === 'paid' ? <Badge kind="ok">پرداخت‌شده ✓</Badge>
    : q.status === 'settled' ? <Badge kind="info">تسویه‌شده</Badge> : <Badge kind="warn">باز</Badge>;
  return (
    <Card title="مالیات بر ارزش افزودهٔ فصلی" icon="percent">
      <ErrBox err={err} />
      <div className="row noprint" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <Field label="سال شمسی">
          <span className="row" style={{ gap: 6 }}>
            <button className="btn ghost" onClick={() => setJy(y => y - 1)}>سال قبل</button>
            <strong style={{ alignSelf: 'center' }}>{faNum(jy)}</strong>
            <button className="btn ghost" onClick={() => setJy(y => y + 1)}>سال بعد</button>
          </span></Field>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        تسویه فقط وقتی ممکن است که هر سه ماه فصل قفل شده باشد و فصل‌ها به ترتیب تسویه می‌شوند.
        خالص مثبت یعنی بدهکار به سازمان امور مالیاتی؛ خالص منفی اعتبار است و به فصل بعد می‌رود.
      </p>
      <DataTable rows={rows} emptyText="فصلی نیست" cols={[
        { key: 'q', title: 'فصل', render: q => `فصل ${faNum(q.quarter)}` },
        { key: 'range', title: 'بازه', render: q => `${toShamsi(q.startIso)} تا ${toShamsi(q.endIso)}` },
        { key: 'locked', title: 'ماه قفل‌شده', render: q => `${faNum(q.lockedMonths)} از ۳` },
        { key: 'in', title: 'اعتبار مالیات خرید', className: 'num-cell', render: q => signed(q.inputRials) },
        { key: 'out', title: 'مالیات فروش', className: 'num-cell', render: q => signed(q.outputRials) },
        { key: 'net', title: 'خالص', className: 'num-cell', render: q => <strong>{signed(q.netRials)}</strong> },
        { key: 'st', title: 'وضعیت', render: q => statusBadge(q) },
        { key: 'ops', title: '', render: q => (
          <span className="row" style={{ gap: 6 }}>
            {q.status === 'open' && can('accounting', 'approve') &&
              <button className="btn ghost" disabled={q.lockedMonths < 3}
                title={q.lockedMonths < 3 ? 'اول هر سه ماه فصل را قفل کنید' : ''}
                onClick={() => { setDateIso(todayIso()); setSettle(q); }}>تسویهٔ فصل</button>}
            {q.status === 'settled' && q.netRials > 0 && can('payments', 'create') &&
              <button className="btn primary" onClick={() => { setDateIso(todayIso()); setBankId(0); setPay(q); }}>پرداخت مالیات</button>}
            {q.status === 'settled' && q.netRials <= 0 && <span className="muted">اعتبار به فصل بعد می‌رود</span>}
          </span>) },
      ]} />
      {settle && <Modal title={`تسویهٔ مالیات فصل ${faNum(settle.quarter)} سال ${faNum(settle.jy)}`} onClose={() => setSettle(null)}>
        <div className="alert-strip danger"><Icon name="alert" size={17} />
          تسویه سند حسابداری می‌سازد و برگشتش فقط با سند برگشتی ممکن است؛ عددهای فصل بعد از تسویه عوض نمی‌شوند.</div>
        <div className="grid" style={{ gap: 10 }}>
          <span className="chip">اعتبار خرید: {faMoney(settle.inputRials)}</span>
          <span className="chip">مالیات فروش: {faMoney(settle.outputRials)}</span>
          <span className="chip"><strong>خالص: {faMoney(settle.netRials)}</strong></span>
          <Field label="تاریخ سند تسویه (بعد از پایان فصل)">
            <ShamsiDatePicker value={dateIso} onChange={setDateIso} ariaLabel="تاریخ سند تسویه" /></Field>
        </div>
        <div className="row end" style={{ marginTop: 14 }}>
          <button className="btn ghost" onClick={() => setSettle(null)}>انصراف</button>
          <button className="btn primary" disabled={busy}
            onClick={() => void run(() => api().settleVatQuarter(settle.jy, settle.quarter, dateIso), 'فصل تسویه شد')}>
            تسویه می‌کنم</button>
        </div>
      </Modal>}
      {pay && <Modal title={`پرداخت مالیات فصل ${faNum(pay.quarter)} سال ${faNum(pay.jy)}`} onClose={() => setPay(null)}>
        <div className="alert-strip danger"><Icon name="alert" size={17} />
          پرداخت سند می‌سازد و از حساب انتخابی کم می‌شود؛ برگشتش فقط با سند برگشتی ممکن است.</div>
        <div className="grid" style={{ gap: 10 }}>
          <span className="chip"><strong>مبلغ پرداخت: {faMoney(pay.netRials)}</strong></span>
          <BankSelect s={s} value={bankId} onChange={setBankId} label="پرداخت از" />
          <Field label="تاریخ پرداخت"><ShamsiDatePicker value={dateIso} onChange={setDateIso} ariaLabel="تاریخ پرداخت مالیات" /></Field>
        </div>
        <div className="row end" style={{ marginTop: 14 }}>
          <button className="btn ghost" onClick={() => setPay(null)}>انصراف</button>
          <button className="btn primary" disabled={busy || !bankId}
            onClick={() => void run(() => api().payVat(pay.jy, pay.quarter, { bankAccountId: bankId, dateIso }), 'مالیات پرداخت شد')}>
            پرداخت می‌کنم</button>
        </div>
      </Modal>}
    </Card>
  );
}

/* ---------- انتقال وجه بین صندوق و بانک ---------- */
function TransferTab({ s }: { s: Store }) {
  const can = usePerms(s);
  const [fromId, setFromId] = useState(0); const [toId, setToId] = useState(0);
  const [amount, setAmount] = useState(0); const [fee, setFee] = useState(0);
  const [dateIso, setDateIso] = useState(todayIso()); const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false); const [busy, setBusy] = useState(false);
  const name = (id: number) => s.banks.find((b: any) => b.id === id)?.name ?? '';
  const valid = fromId > 0 && toId > 0 && fromId !== toId && amount > 0;
  const submit = async () => {
    setBusy(true);
    try {
      await api().transferFunds({ fromBankAccountId: fromId, toBankAccountId: toId, amountRials: amount,
        feeRials: fee || undefined, dateIso, note: note.trim() || undefined });
      s.toast('انتقال وجه ثبت شد');
      setAmount(0); setFee(0); setNote(''); await s.refresh();
    } catch (e: any) { s.toast(e.message, 'err'); } finally { setBusy(false); }
  };
  if (!can('bank', 'create')) return <Card title="انتقال وجه" icon="swap"><Empty text="مجوز انتقال وجه را ندارید" /></Card>;
  return (
    <Card title="انتقال وجه بین صندوق و بانک" icon="swap">
      <div className="row" style={{ flexWrap: 'wrap', gap: 12 }}>
        <BankSelect s={s} value={fromId} onChange={setFromId} label="از حساب" />
        <BankSelect s={s} value={toId} onChange={setToId} label="به حساب" />
        <Field label="مبلغ (تومان)"><MoneyInput value={amount} onChange={setAmount} /></Field>
        <Field label="کارمزد (تومان، اختیاری)"><MoneyInput value={fee} onChange={setFee} /></Field>
        <Field label="تاریخ"><ShamsiDatePicker value={dateIso} onChange={setDateIso} ariaLabel="تاریخ انتقال" /></Field>
        <div style={{ minWidth: 220 }}><Field label="توضیح (اختیاری)">
          <input className="input" value={note} onChange={e => setNote(e.target.value)} placeholder="مثلاً واریز فروش روزانه" />
        </Field></div>
      </div>
      {fromId > 0 && fromId === toId && <p className="muted">مبدأ و مقصد یکی است؛ حساب دیگری انتخاب کنید.</p>}
      <div className="row end" style={{ marginTop: 14 }}>
        <button className="btn primary" disabled={!valid || busy} onClick={() => setConfirm(true)}>ثبت انتقال</button>
      </div>
      {confirm && <Confirm
        text={`${faMoney(amount)} از «${name(fromId)}» به «${name(toId)}» منتقل شود${fee ? ` و ${faMoney(fee)} کارمزد از مبدأ کم شود` : ''}؟ سند ساخته می‌شود و برگشتش فقط با سند برگشتی است.`}
        onClose={() => setConfirm(false)} onYes={() => void submit()} />}
    </Card>
  );
}

/* ---------- مغایرت‌گیری بانکی ---------- */
function ReconTab({ s, initialBankId }: { s: Store; initialBankId?: number }) {
  const can = usePerms(s);
  const bankAccounts = s.banks.filter((b: any) => b.kind === 'bank');
  const [bankId, setBankId] = useState(initialBankId || 0);
  const [asOfIso, setAsOfIso] = useState(todayIso());
  const [nonce, setNonce] = useState(0);
  const refresh = () => setNonce(n => n + 1);
  const { data: recon, err } = useLoad<any>(
    () => bankId ? api().bankReconciliation(bankId, asOfIso) : Promise.resolve(null), [bankId, asOfIso, nonce]);
  const { data: matched } = useLoad<any[]>(
    () => bankId ? api().matchedBankLines(bankId, asOfIso) : Promise.resolve([]), [bankId, asOfIso, nonce]);
  const matchedRows = asArray(matched);
  const [opening, setOpening] = useState(0);
  useEffect(() => { if (recon) setOpening(recon.statementOpening ?? 0); }, [recon?.bankAccountId]); // eslint-disable-line
  const [tolerance, setTolerance] = useState(3);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    try { const r = await fn(); s.toast(typeof ok === 'function' ? (ok as any)(r) : ok); refresh(); await s.refresh(); return r; }
    catch (e: any) { s.toast(e.message, 'err'); } finally { setBusy(false); }
  };
  // ورود CSV صورت‌حساب
  const [csvText, setCsvText] = useState(''); const [csvName, setCsvName] = useState('');
  const previewRows = csvText ? csvText.split(/\r?\n/).filter(l => l.trim()).slice(0, 6)
    .map(l => l.split(/[,;\t]/).map(c => c.trim())) : [];
  const colCount = Math.max(0, ...previewRows.map(r => r.length));
  const [mapDate, setMapDate] = useState(0); const [mapDesc, setMapDesc] = useState(-1);
  const [mapMode, setMapMode] = useState<'amount' | 'depwd'>('depwd');
  const [mapAmount, setMapAmount] = useState(1); const [mapDep, setMapDep] = useState(2);
  const [mapWd, setMapWd] = useState(3); const [mapRef, setMapRef] = useState(-1);
  const [importResult, setImportResult] = useState<any>(null);
  const colSelect = (value: number, onChange: (n: number) => void, optional = false) => (
    <select className="input" value={value} onChange={e => onChange(+e.target.value)}>
      {optional && <option value={-1}>ندارد</option>}
      {Array.from({ length: colCount }, (_, i) => (
        <option key={i} value={i}>ستون {faNum(i + 1)}{previewRows[0]?.[i] ? ` — ${previewRows[0][i].slice(0, 24)}` : ''}</option>))}
    </select>);
  const doImport = () => act(async () => {
    const map: any = { date: mapDate, skipHeader: true,
      ...(mapDesc >= 0 ? { description: mapDesc } : {}), ...(mapRef >= 0 ? { ref: mapRef } : {}),
      ...(mapMode === 'amount' ? { amount: mapAmount } : { deposit: mapDep, withdrawal: mapWd }) };
    const r = await api().importBankStatement(bankId, csvText, map);
    setImportResult(r); return r;
  }, 'صورت‌حساب وارد شد');
  const [matchSel, setMatchSel] = useState<Record<number, number>>({});
  const [recordLine, setRecordLine] = useState<any>(null);
  const ledgerRows = asArray(recon?.outstandingLedger);
  const stmtRows = asArray(recon?.unrecordedStatement);
  return (
    <div className="grid" style={{ gap: 14 }}>
      <Card title="مغایرت‌گیری بانکی" icon="bank">
        <ErrBox err={err} />
        <div className="row noprint" style={{ flexWrap: 'wrap', gap: 12 }}>
          <BankSelect s={s} value={bankId} onChange={(v: number) => { setBankId(v); setImportResult(null); }}
            label="حساب بانکی" bankOnly />
          <Field label="در تاریخ"><ShamsiDatePicker value={asOfIso} onChange={setAsOfIso} ariaLabel="تاریخ مغایرت‌گیری" /></Field>
          {bankId > 0 && can('bank', 'edit') && <>
            <Field label="ماندهٔ اول دورهٔ صورت‌حساب (تومان)"><MoneyInput value={opening} onChange={setOpening} /></Field>
            <button className="btn ghost" disabled={busy}
              onClick={() => void act(() => api().setBankStatementOpening(bankId, opening), 'ماندهٔ اول دوره ذخیره شد')}>
              ذخیرهٔ ماندهٔ اول دوره</button>
          </>}
        </div>
        {!bankAccounts.length && <Empty text="حساب بانکی تعریف نشده است؛ اول در چک‌ها ← بانک‌ها و حساب‌ها بسازید" />}
        {bankId > 0 && recon && <>
          <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
            <span className="chip">ماندهٔ دفتر: {faMoney(recon.ledgerBalance)}</span>
            <span className="chip">ماندهٔ صورت‌حساب بانک: {faMoney(recon.statementBalance)}</span>
            <span className="chip">در دفتر هست، در بانک نیست: {faMoney(recon.outstandingLedgerTotal)}</span>
            <span className="chip">در بانک هست، در دفتر نیست: {faMoney(recon.unrecordedStatementTotal)}</span>
            <span className="chip"><strong>ماندهٔ تعدیل‌شدهٔ دفتر: {faMoney(recon.adjustedLedger)}</strong></span>
            <span className="chip">تطبیق‌شده: {faNum(recon.matchedCount)} ردیف</span>
            {recon.reconciled ? <Badge kind="ok">مغایرت ندارد ✓</Badge>
              : <Badge kind="warn">اختلاف: {faMoney(recon.difference)}</Badge>}
          </div>
          {can('bank', 'edit') && <div className="row noprint" style={{ marginTop: 12, flexWrap: 'wrap' }}>
            <Field label="فاصلهٔ مجاز تاریخ در تطبیق خودکار (روز)">
              <input className="input num" inputMode="numeric" style={{ width: 90 }} value={faNum(tolerance)}
                onChange={e => setTolerance(Math.max(0, +e.target.value.replace(/[^0-9]/g, '') || 0))} /></Field>
            <button className="btn primary" disabled={busy}
              onClick={() => void act(async () => {
                const r = await api().autoMatchBank(bankId, tolerance);
                s.toast(r.matched ? `${faNum(r.matched)} ردیف خودکار تطبیق شد` : 'جفت یکتایی برای تطبیق خودکار پیدا نشد');
                return r;
              }, '')}>تطبیق خودکار</button>
            <span className="muted">فقط جفت‌هایی تطبیق می‌شوند که مبلغشان برابر و از هر دو طرف یکتا باشند.</span>
          </div>}
        </>}
      </Card>

      {bankId > 0 && can('bank', 'create') && <Card title="ورود صورت‌حساب بانک (فایل CSV)" icon="download">
        <div className="row noprint" style={{ flexWrap: 'wrap', gap: 12 }}>
          <Field label="فایل CSV بانک">
            <input className="input" type="file" accept=".csv,.txt" onChange={e => {
              const f = e.target.files?.[0]; if (!f) return;
              setCsvName(f.name); setImportResult(null);
              void f.text().then(setCsvText);
            }} /></Field>
          {csvName && <span className="chip">{csvName}</span>}
        </div>
        {previewRows.length > 0 && <>
          <p className="muted">پیش‌نمایش چند ردیف اول؛ ستون‌ها را مشخص کنید. تاریخ شمسی یا میلادی و رقم فارسی پذیرفته می‌شود و ردیف تکراری دوباره وارد نمی‌شود.</p>
          <div className="table-wrap" style={{ marginBottom: 12 }}><table className="table">
            <tbody>{previewRows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
          </table></div>
          <div className="row noprint" style={{ flexWrap: 'wrap', gap: 12 }}>
            <Field label="ستون تاریخ">{colSelect(mapDate, setMapDate)}</Field>
            <Field label="ستون شرح">{colSelect(mapDesc, setMapDesc, true)}</Field>
            <Field label="ستون شمارهٔ پیگیری">{colSelect(mapRef, setMapRef, true)}</Field>
            <Field label="مبلغ‌ها چطورند؟">
              <select className="input" value={mapMode} onChange={e => setMapMode(e.target.value as any)}>
                <option value="depwd">دو ستون واریز و برداشت</option>
                <option value="amount">یک ستون مبلغ علامت‌دار</option>
              </select></Field>
            {mapMode === 'amount'
              ? <Field label="ستون مبلغ">{colSelect(mapAmount, setMapAmount)}</Field>
              : <><Field label="ستون واریز">{colSelect(mapDep, setMapDep)}</Field>
                  <Field label="ستون برداشت">{colSelect(mapWd, setMapWd)}</Field></>}
            <button className="btn primary" disabled={busy} onClick={() => void doImport()}>وارد کردن صورت‌حساب</button>
          </div>
        </>}
        {importResult && <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
          <span className="chip">وارد شد: {faNum(importResult.imported)} ردیف</span>
          <span className="chip">تکراری و رد شد: {faNum(importResult.duplicates)} ردیف</span>
          <span className="chip">خطا: {faNum(asArray(importResult.errors).length)} ردیف</span>
          {asArray(importResult.errors).slice(0, 5).map((e: any, i: number) => (
            <Badge key={i} kind="warn">ردیف {faNum(e.row)}: {e.reason}</Badge>))}
        </div>}
      </Card>}

      {bankId > 0 && recon && <>
        <Card title="در بانک هست، در دفتر نیست" icon="bank">
          <DataTable rows={stmtRows.map((r: any) => ({ ...r, id: r.statementLineId }))}
            emptyText="همهٔ ردیف‌های بانک در دفتر هست" cols={[
            { key: 'date', title: 'تاریخ بانک', render: r => toShamsi(r.dateIso) },
            { key: 'desc', title: 'شرح بانک', render: r => r.description || '—' },
            { key: 'ref', title: 'پیگیری', render: r => r.ref || '—' },
            { key: 'amt', title: 'مبلغ', className: 'num-cell', render: r => <strong>{faMoney(r.amountRials)}</strong> },
            { key: 'ops', title: '', render: r => can('bank', 'edit') && (
              <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <select className="input" style={{ maxWidth: 280 }} value={matchSel[r.statementLineId] || ''}
                  onChange={e => setMatchSel(m => ({ ...m, [r.statementLineId]: +e.target.value }))}>
                  <option value="">ردیف دفتر با همین مبلغ…</option>
                  {ledgerRows.filter((l: any) => l.amountRials === r.amountRials).map((l: any) => (
                    <option key={l.journalLineId} value={l.journalLineId}>
                      {toShamsi(l.dateIso)} — {l.description || 'بدون شرح'}{l.entryNumber ? ` (سند ${faNum(l.entryNumber)})` : ''}</option>))}
                </select>
                <button className="btn ghost" disabled={busy || !matchSel[r.statementLineId]}
                  onClick={() => void act(() => api().matchBankLine(r.statementLineId, matchSel[r.statementLineId]), 'تطبیق شد')}>
                  تطبیق دستی</button>
                {can('bank', 'create') && <button className="btn ghost" disabled={busy}
                  onClick={() => setRecordLine(r)}>
                  ثبت {r.amountRials < 0 ? 'کارمزد' : 'سود'} در دفتر</button>}
              </span>) },
          ]} />
        </Card>
        <Card title="در دفتر هست، در بانک نیست" icon="book">
          <DataTable rows={ledgerRows.map((r: any) => ({ ...r, id: r.journalLineId }))}
            emptyText="همهٔ ردیف‌های دفتر در بانک دیده شده‌اند" cols={[
            { key: 'num', title: 'شماره سند', render: r => r.entryNumber ? faNum(r.entryNumber) : '—' },
            { key: 'date', title: 'تاریخ دفتر', render: r => toShamsi(r.dateIso) },
            { key: 'desc', title: 'شرح', render: r => r.description || '—' },
            { key: 'amt', title: 'مبلغ', className: 'num-cell', render: r => <strong>{faMoney(r.amountRials)}</strong> },
          ]} />
          <p className="muted">این‌ها معمولاً چک یا واریزی‌اند که هنوز در بانک ننشسته‌اند؛ با رسیدن صورت‌حساب بعدی تطبیق می‌شوند.</p>
        </Card>
        <Card title="ردیف‌های تطبیق‌شده" icon="check">
          <DataTable rows={matchedRows.map((r: any) => ({ ...r, id: r.statementLineId }))}
            emptyText="هنوز ردیفی تطبیق نشده است" cols={[
            { key: 'date', title: 'تاریخ بانک', render: r => toShamsi(r.statementDateIso) },
            { key: 'desc', title: 'شرح بانک', render: r => r.statementDescription || '—' },
            { key: 'ldate', title: 'تاریخ دفتر', render: r => toShamsi(r.ledgerDateIso) },
            { key: 'ldesc', title: 'شرح دفتر', render: r => r.ledgerDescription || '—' },
            { key: 'amt', title: 'مبلغ', className: 'num-cell', render: r => faMoney(r.amountRials) },
            { key: 'auto', title: 'نوع', render: r => r.auto ? <Badge kind="info">خودکار</Badge> : <Badge>دستی</Badge> },
            { key: 'ops', title: '', render: r => can('bank', 'edit') &&
              <button className="btn ghost" disabled={busy}
                onClick={() => void act(() => api().unmatchBankLine(r.statementLineId), 'تطبیق برداشته شد')}>
                برداشتن تطبیق</button> },
          ]} />
        </Card>
      </>}
      {recordLine && <Confirm
        text={`${faMoney(Math.abs(recordLine.amountRials))} به‌عنوان ${recordLine.amountRials < 0 ? 'کارمزد بانکی' : 'سود بانکی'} در تاریخ ${toShamsi(recordLine.dateIso)} در دفتر ثبت شود و با همین ردیف بانک تطبیق شود؟ سند ساخته می‌شود و برگشتش فقط با سند برگشتی است.`}
        onClose={() => setRecordLine(null)}
        onYes={() => { const r = recordLine; setRecordLine(null);
          void act(() => api().recordFromStatement(r.statementLineId, {}), 'در دفتر ثبت و تطبیق شد'); }} />}
    </div>
  );
}

/* ---------- صورت جریان وجوه نقد (روش مستقیم) ---------- */
function CashFlowTab({ s }: { s: Store }) {
  const [fromIso, setFromIso] = useState(''); const [toIso, setToIso] = useState('');
  const params = { ...(fromIso ? { fromIso } : {}), ...(toIso ? { toIso } : {}) };
  const { data, err } = useLoad<any>(() => api().cashFlowStatement(params), [fromIso, toIso]);
  const sectionRows = (sec: any) => sec ? [
    { id: sec.title, label: sec.title, v: null as number | null, strong: true },
    ...asArray(sec.rows).map((r: any) => ({ id: sec.title + r.key, label: r.label, v: r.amount, strong: false })),
    { id: sec.title + '-total', label: `خالص ${sec.title}`, v: sec.total, strong: true },
  ] : [];
  const rows = data ? [
    { id: 'open', label: 'موجودی نقد اول دوره (صندوق و بانک)', v: data.openingCash, strong: true },
    ...sectionRows(data.operating), ...sectionRows(data.investing), ...sectionRows(data.financing),
    { id: 'net', label: 'افزایش (کاهش) خالص موجودی نقد', v: data.netChange, strong: true },
    { id: 'close', label: 'موجودی نقد پایان دوره', v: data.closingCash, strong: true },
  ] : [];
  return (
    <Card title="صورت جریان وجوه نقد (از دفتر)" icon="chart"
      action={<span className="row noprint" style={{ gap: 6 }}>
        <button className="btn ghost" onClick={() => window.print()}><Icon name="print" size={15} />چاپ</button>
        <button className="btn ghost" onClick={() => void exportPdf('pazel-cash-flow')
          .then(p => p && s.toast('PDF ذخیره شد')).catch((e: any) => s.toast(e.message, 'err'))}>
          <Icon name="print" size={15} />PDF</button>
      </span>}>
      <ErrBox err={err} />
      <div className="row noprint" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <Field label="از تاریخ"><ShamsiDatePicker value={fromIso} onChange={setFromIso} ariaLabel="از تاریخ جریان وجوه" /></Field>
        <Field label="تا تاریخ"><ShamsiDatePicker value={toIso} onChange={setToIso} ariaLabel="تا تاریخ جریان وجوه" /></Field>
        {(fromIso || toIso) && <button className="btn ghost" onClick={() => { setFromIso(''); setToIso(''); }}>همهٔ دوره</button>}
        {data && (data.balanced ? <Badge kind="ok">با ماندهٔ صندوق و بانک می‌خواند ✓</Badge>
          : <Badge kind="bad">با ماندهٔ صندوق و بانک نمی‌خواند!</Badge>)}
      </div>
      <DataTable rows={rows} emptyText="در این دوره جریان نقدی نیست" cols={[
        { key: 'label', title: 'شرح', render: r => r.strong ? <strong>{r.label}</strong> : r.label },
        { key: 'v', title: 'مبلغ (تومان)', className: 'num-cell',
          render: r => r.v === null ? '' : r.strong ? <strong>{faMoney(r.v)}</strong> : faMoney(r.v) },
      ]} />
    </Card>
  );
}
