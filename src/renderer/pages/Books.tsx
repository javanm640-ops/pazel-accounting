import { useCallback, useEffect, useState } from 'react';
import { api, asArray, exportPdf, faMoney, faNum, type Store } from '../api';
import { Badge, Card, DataTable, Empty, Field, Icon } from '../ui';
import { ShamsiDatePicker } from '../ShamsiDatePicker';
import { toShamsi } from '../../shared/format';

/* صفحه‌های «دفاتر و صورت‌های مالی» (مرحلهٔ ۳): رابط APIهای هارک در service/books.ts.
 * همه فقط‌خواندنی و از خود دفترند؛ شمارهٔ سند به ترتیب ثبت است ولی دفاتر به ترتیب تاریخ مرتب‌اند. */

const TAFZILI_FA: Record<string, string> = { customer: 'مشتری', supplier: 'تأمین‌کننده', bank: 'بانک', person: 'شخص' };

function useLoad<T>(fn: () => Promise<T>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const reload = useCallback(() => { fn().then(d => { setData(d); setErr(''); }).catch((e: any) => setErr(e.message)); }, deps); // eslint-disable-line
  useEffect(() => { reload(); }, [reload]);
  return { data, err, reload };
}
const ErrBox = ({ err }: { err: string }) => err
  ? <div className="alert-strip noprint" role="alert"><Icon name="alert" size={17} />{err}</div> : null;
const money = (v: number) => v ? faMoney(v) : '—';
const signed = (v: number) => v === 0 ? '—' : faMoney(v) + (v > 0 ? ' بد' : ' بس');

/** خروجی اکسل از exportBookCsv و چاپ/PDF همین نما؛ دکمه‌ها در چاپ دیده نمی‌شوند. */
function BookActions({ s, kind, params, pdfTitle }: { s: Store; kind: string; params: any; pdfTitle: string }) {
  const csv = async () => {
    try {
      const out = await api().exportBookCsv(kind, params);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([out.csv], { type: 'text/csv;charset=utf-8' }));
      a.download = out.filename; a.click(); URL.revokeObjectURL(a.href);
      s.toast('فایل اکسل دانلود شد');
    } catch (e: any) { s.toast(e.message, 'err'); }
  };
  return (
    <span className="row noprint" style={{ gap: 6 }}>
      <button className="btn ghost" onClick={() => void csv()}><Icon name="download" size={15} />اکسل</button>
      <button className="btn ghost" onClick={() => window.print()}><Icon name="print" size={15} />چاپ</button>
      <button className="btn ghost" onClick={() => void exportPdf(pdfTitle).then(p => p && s.toast('PDF ذخیره شد')).catch((e: any) => s.toast(e.message, 'err'))}>
        <Icon name="print" size={15} />PDF</button>
    </span>);
}

/** بازهٔ شمسی مشترک دفاتر؛ خالی = همهٔ دوره. */
function RangeFields({ fromIso, toIso, setFromIso, setToIso }: any) {
  return (<>
    <Field label="از تاریخ"><ShamsiDatePicker value={fromIso} onChange={setFromIso} ariaLabel="از تاریخ" /></Field>
    <Field label="تا تاریخ"><ShamsiDatePicker value={toIso} onChange={setToIso} ariaLabel="تا تاریخ" /></Field>
    {(fromIso || toIso) && <button className="btn ghost" onClick={() => { setFromIso(''); setToIso(''); }}>همهٔ دوره</button>}
  </>);
}
const rangeParams = (fromIso: string, toIso: string) =>
  ({ ...(fromIso ? { fromIso } : {}), ...(toIso ? { toIso } : {}) });

export function BooksPage({ s, initialTab, initialLedger }: { s: Store; initialTab?: string; initialLedger?: string }) {
  const [tab, setTab] = useState(initialTab || 'journal');
  useEffect(() => { if (initialTab) setTab(initialTab); }, [initialTab]);
  const tabs: [string, string][] = [
    ['journal', 'دفتر روزنامه'], ['legal', 'روزنامهٔ قانونی'], ['ledger', 'دفتر حساب و تفصیلی'],
    ['trial6', 'تراز شش‌ستونی'], ['income', 'صورت سود و زیان'], ['balance', 'ترازنامه'],
    ['recon', 'تطبیق سود و مالیات'],
  ];
  return (
    <div>
      <div className="row noprint" style={{ marginBottom: 14, flexWrap: 'wrap' }}>
        {tabs.map(([k, label]) => (
          <button key={k} className={`btn ${tab === k ? 'primary' : 'ghost'}`} onClick={() => setTab(k)}>{label}</button>))}
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        شمارهٔ سند حسابداری به ترتیب ثبت داده می‌شود؛ سندی که با تاریخ عقب‌تر زده شود شمارهٔ بعدی را می‌گیرد،
        ولی دفاتر به ترتیب تاریخ مرتب‌اند. برای همین در دفتر، شماره‌ها ممکن است پشت سر هم نباشند.
      </p>
      {tab === 'journal' && <JournalTab s={s} />}
      {tab === 'legal' && <LegalTab s={s} />}
      {tab === 'ledger' && <LedgerTab s={s} initial={initialLedger} />}
      {tab === 'trial6' && <Trial6Tab s={s} />}
      {tab === 'income' && <IncomeTab s={s} />}
      {tab === 'balance' && <BalanceTab s={s} />}
      {tab === 'recon' && <ReconTab s={s} />}
    </div>
  );
}

/* ---------- دفتر روزنامهٔ سندبه‌سند ---------- */
function JournalTab({ s }: { s: Store }) {
  const [fromIso, setFromIso] = useState(''); const [toIso, setToIso] = useState('');
  const [offset, setOffset] = useState(0);
  const params = { ...rangeParams(fromIso, toIso), limit: 200, offset };
  const { data, err } = useLoad<any>(() => api().journalBook(params), [fromIso, toIso, offset]);
  const entries = asArray(data?.entries);
  const rows = entries.flatMap((e: any) => asArray(e.lines).map((l: any, i: number) => ({
    id: `${e.entryId}-${i}`, first: i === 0, entry: e, line: l,
  })));
  return (
    <Card title="دفتر روزنامه" icon="book"
      action={<BookActions s={s} kind="journal" params={rangeParams(fromIso, toIso)} pdfTitle="pazel-journal" />}>
      <ErrBox err={err} />
      <div className="row noprint" style={{ marginBottom: 12 }}>
        <RangeFields fromIso={fromIso} toIso={toIso} setFromIso={(v: string) => { setFromIso(v); setOffset(0); }}
          setToIso={(v: string) => { setToIso(v); setOffset(0); }} />
        <span className="chip">{faNum(data?.totalEntries ?? 0)} سند</span>
        <span className="chip">جمع بدهکار: {faMoney(data?.totalDebit ?? 0)}</span>
        <span className="chip">جمع بستانکار: {faMoney(data?.totalCredit ?? 0)}</span>
      </div>
      <DataTable rows={rows} emptyText="در این بازه سندی در دفتر نیست" cols={[
        { key: 'num', title: 'شماره سند', render: r => r.first ? (r.entry.number ? faNum(r.entry.number) : '—') : '' },
        { key: 'date', title: 'تاریخ', render: r => r.first ? toShamsi(r.entry.dateIso) : '' },
        { key: 'desc', title: 'شرح سند', render: r => r.first ? (r.entry.description || '—') : '' },
        { key: 'acc', title: 'حساب', render: r => `${r.line.accountCode} — ${r.line.accountName ?? ''}` },
        { key: 'taf', title: 'تفصیلی', render: r => r.line.tafziliName
          ? `${TAFZILI_FA[r.line.tafziliType] ?? ''}: ${r.line.tafziliName}` : '—' },
        { key: 'ldesc', title: 'شرح ردیف', render: r => r.line.description || '—' },
        { key: 'd', title: 'بدهکار', className: 'num-cell', render: r => money(r.line.debit) },
        { key: 'c', title: 'بستانکار', className: 'num-cell', render: r => money(r.line.credit) },
      ]} />
      {(data?.totalEntries ?? 0) > 200 && <div className="row noprint" style={{ marginTop: 12 }}>
        <button className="btn ghost" disabled={offset === 0} onClick={() => setOffset(o => Math.max(0, o - 200))}>۲۰۰ سند قبلی</button>
        <span className="muted">سند {faNum(offset + 1)} تا {faNum(offset + entries.length)} از {faNum(data.totalEntries)}</span>
        <button className="btn ghost" disabled={offset + entries.length >= data.totalEntries}
          onClick={() => setOffset(o => o + 200)}>۲۰۰ سند بعدی</button>
      </div>}
    </Card>
  );
}

/* ---------- روزنامهٔ قانونی روزانه به تفکیک کل ---------- */
function LegalTab({ s }: { s: Store }) {
  const [fromIso, setFromIso] = useState(''); const [toIso, setToIso] = useState('');
  const params = rangeParams(fromIso, toIso);
  const { data, err } = useLoad<any>(() => api().legalJournal(params), [fromIso, toIso]);
  const rows = asArray(data?.days).flatMap((d: any) => [
    ...asArray(d.debitRows).map((x: any, i: number) => ({ id: `${d.dateIso}-d-${i}`, dateIso: d.dateIso, ...x, debit: x.amount, credit: 0 })),
    ...asArray(d.creditRows).map((x: any, i: number) => ({ id: `${d.dateIso}-c-${i}`, dateIso: d.dateIso, ...x, debit: 0, credit: x.amount })),
  ]);
  return (
    <Card title="روزنامهٔ قانونی (جمع روزانه به تفکیک حساب کل)" icon="book"
      action={<BookActions s={s} kind="legalJournal" params={params} pdfTitle="pazel-legal-journal" />}>
      <ErrBox err={err} />
      <div className="row noprint" style={{ marginBottom: 12 }}>
        <RangeFields fromIso={fromIso} toIso={toIso} setFromIso={setFromIso} setToIso={setToIso} />
        <span className="chip">جمع بدهکار: {faMoney(data?.totalDebit ?? 0)}</span>
        <span className="chip">جمع بستانکار: {faMoney(data?.totalCredit ?? 0)}</span>
        <span className={`badge ${data && data.totalDebit === data.totalCredit ? 'ok' : 'bad'}`}>
          {data && data.totalDebit === data.totalCredit ? 'تراز است ✓' : 'تراز نیست!'}</span>
      </div>
      <DataTable rows={rows} emptyText="در این بازه گردشی نیست" cols={[
        { key: 'date', title: 'تاریخ', render: r => toShamsi(r.dateIso) },
        { key: 'kol', title: 'حساب کل', render: r => `${r.kolCode} — ${r.kolName ?? ''}` },
        { key: 'd', title: 'بدهکار', className: 'num-cell', render: r => money(r.debit) },
        { key: 'c', title: 'بستانکار', className: 'num-cell', render: r => money(r.credit) },
      ]} />
    </Card>
  );
}

/* ---------- دفتر حساب (گروه/کل/معین) و دفتر تفصیلی ---------- */
function LedgerTab({ s, initial }: { s: Store; initial?: string }) {
  // از چکاپ سلامت: ledger:<code>[:<tafziliType>:<tafziliId>] حساب/تفصیلی را از قبل انتخاب می‌کند.
  const initParts = (initial ?? '').split(':');
  const [mode, setMode] = useState<'account' | 'tafzili'>(initParts[2] && initParts[3] ? 'tafzili' : 'account');
  const [fromIso, setFromIso] = useState(''); const [toIso, setToIso] = useState('');
  const { data: accData } = useLoad<any[]>(() => api().listAccounts(false));
  const { data: personData } = useLoad<any[]>(() => api().listTafziliPersons(false).catch(() => []));
  const accounts = asArray(accData);
  const [code, setCode] = useState(initParts[1] ?? '');
  const [tafType, setTafType] = useState(initParts[2] || 'customer');
  const [tafId, setTafId] = useState(Number(initParts[3]) || 0);
  const tafOptions = tafType === 'customer' ? s.customers : tafType === 'supplier' ? s.suppliers
    : tafType === 'bank' ? s.banks : asArray(personData);
  const params = mode === 'account'
    ? { code, ...rangeParams(fromIso, toIso) }
    : { tafziliType: tafType, tafziliId: tafId, ...rangeParams(fromIso, toIso) };
  const ready = mode === 'account' ? !!code : tafId > 0;
  const { data, err } = useLoad<any>(
    () => !ready ? Promise.resolve(null)
      : mode === 'account' ? api().accountLedger(params) : api().tafziliLedger(params),
    [mode, code, tafType, tafId, fromIso, toIso]);
  const rows = asArray(data?.rows).map((r: any, i: number) => ({ ...r, id: `${r.entryId}-${i}` }));
  return (
    <Card title="دفتر حساب و تفصیلی" icon="book"
      action={ready && data ? <BookActions s={s} kind={mode === 'account' ? 'ledger' : 'tafzili'}
        params={params} pdfTitle="pazel-ledger" /> : undefined}>
      <ErrBox err={err} />
      <div className="row noprint" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <button className={`btn ${mode === 'account' ? 'primary' : 'ghost'}`} onClick={() => setMode('account')}>دفتر حساب</button>
        <button className={`btn ${mode === 'tafzili' ? 'primary' : 'ghost'}`} onClick={() => setMode('tafzili')}>دفتر تفصیلی</button>
        {mode === 'account'
          ? <div style={{ minWidth: 260 }}><Field label="حساب (گروه، کل یا معین)">
              <select className="input" value={code} onChange={e => setCode(e.target.value)}>
                <option value="">حساب را انتخاب کنید…</option>
                {accounts.map((a: any) => <option key={a.code} value={a.code}>
                  {a.code} — {a.name} ({['', 'گروه', 'کل', 'معین'][a.level]})</option>)}
              </select></Field></div>
          : <>
              <Field label="نوع تفصیلی"><select className="input" value={tafType}
                onChange={e => { setTafType(e.target.value); setTafId(0); }}>
                {Object.entries(TAFZILI_FA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></Field>
              <div style={{ minWidth: 220 }}><Field label={TAFZILI_FA[tafType]}>
                <select className="input" value={tafId || ''} onChange={e => setTafId(+e.target.value)}>
                  <option value="">انتخاب کنید…</option>
                  {tafOptions.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select></Field></div>
            </>}
        <RangeFields fromIso={fromIso} toIso={toIso} setFromIso={setFromIso} setToIso={setToIso} />
      </div>
      {!ready ? <Empty text={mode === 'account' ? 'یک حساب انتخاب کنید تا دفترش بیاید' : 'یک تفصیلی انتخاب کنید تا دفترش بیاید'} />
        : data && <>
          <div className="row" style={{ marginBottom: 12 }}>
            <span className="chip">{mode === 'account' ? `${data.code} — ${data.name}` : `${TAFZILI_FA[data.tafziliType]}: ${data.tafziliName ?? ''}`}</span>
            <span className="chip">ماندهٔ اول دوره: {signed(data.opening)}</span>
            <span className="chip">گردش بدهکار: {faMoney(data.turnoverDebit)}</span>
            <span className="chip">گردش بستانکار: {faMoney(data.turnoverCredit)}</span>
            <span className="chip"><strong>ماندهٔ پایان: {signed(data.closing)}</strong></span>
          </div>
          <DataTable rows={rows} emptyText="در این بازه گردشی نیست" cols={[
            { key: 'num', title: 'شماره سند', render: r => r.number ? faNum(r.number) : '—' },
            { key: 'date', title: 'تاریخ', render: r => toShamsi(r.dateIso) },
            { key: 'desc', title: 'شرح', render: r => r.description || '—' },
            ...(mode === 'tafzili' ? [{ key: 'acc', title: 'حساب', render: (r: any) => `${r.accountCode} — ${r.accountName ?? ''}` }] : []),
            { key: 'd', title: 'بدهکار', className: 'num-cell', render: r => money(r.debit) },
            { key: 'c', title: 'بستانکار', className: 'num-cell', render: r => money(r.credit) },
            { key: 'bal', title: 'مانده', className: 'num-cell', render: r => <strong>{signed(r.balance)}</strong> },
          ]} />
        </>}
    </Card>
  );
}

/* ---------- تراز شش‌ستونی (اول دوره + گردش + پایان) ---------- */
function Trial6Tab({ s }: { s: Store }) {
  const [level, setLevel] = useState(3);
  const [fromIso, setFromIso] = useState(''); const [toIso, setToIso] = useState('');
  const [includeZero, setIncludeZero] = useState(false);
  const [includeClosing, setIncludeClosing] = useState(false);
  const params = { level, includeZero, includeClosing, ...rangeParams(fromIso, toIso) };
  const { data, err } = useLoad<any>(() => api().trialBalance6(params), [level, fromIso, toIso, includeZero, includeClosing]);
  const rows = asArray(data?.rows).map((r: any) => ({
    ...r, id: `${r.code}|${r.tafziliType ?? ''}|${r.tafziliId ?? ''}`,
  }));
  const t = data?.totals ?? {};
  return (
    <Card title="تراز آزمایشی شش‌ستونی" icon="chart"
      action={<BookActions s={s} kind="trial" params={params} pdfTitle="pazel-trial-balance" />}>
      <ErrBox err={err} />
      <div className="row noprint" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        {[[1, 'گروه'], [2, 'کل'], [3, 'معین'], [4, 'تفصیلی']].map(([k, label]) => (
          <button key={k} className={`btn ${level === k ? 'primary' : 'ghost'}`} onClick={() => setLevel(k as number)}>سطح {label}</button>))}
        <RangeFields fromIso={fromIso} toIso={toIso} setFromIso={setFromIso} setToIso={setToIso} />
        <label className="row" style={{ alignItems: 'center' }}>
          <input type="checkbox" checked={includeClosing} onChange={e => setIncludeClosing(e.target.checked)} />
          سندهای بستن سال هم بیایند</label>
        <label className="row" style={{ alignItems: 'center' }}>
          <input type="checkbox" checked={includeZero} onChange={e => setIncludeZero(e.target.checked)} />
          حساب‌های بدون گردش هم بیایند</label>
      </div>
      <DataTable rows={rows} emptyText="در این دوره گردشی نیست" cols={[
        { key: 'code', title: 'کد', render: r => r.code },
        { key: 'name', title: 'حساب', render: r => r.tafziliName ? `${r.name} — ${TAFZILI_FA[r.tafziliType] ?? ''}: ${r.tafziliName}` : r.name },
        { key: 'od', title: 'اول دوره بدهکار', className: 'num-cell', render: r => money(r.openingDebit) },
        { key: 'oc', title: 'اول دوره بستانکار', className: 'num-cell', render: r => money(r.openingCredit) },
        { key: 'td', title: 'گردش بدهکار', className: 'num-cell', render: r => money(r.turnoverDebit) },
        { key: 'tc', title: 'گردش بستانکار', className: 'num-cell', render: r => money(r.turnoverCredit) },
        { key: 'cd', title: 'مانده بدهکار', className: 'num-cell', render: r => r.closingDebit ? <strong>{faMoney(r.closingDebit)}</strong> : '—' },
        { key: 'cc', title: 'مانده بستانکار', className: 'num-cell', render: r => r.closingCredit ? <strong>{faMoney(r.closingCredit)}</strong> : '—' },
      ]} />
      {rows.length > 0 && <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
        <span className="chip">جمع اول دوره: {faMoney(t.openingDebit ?? 0)} / {faMoney(t.openingCredit ?? 0)}</span>
        <span className="chip">جمع گردش: {faMoney(t.turnoverDebit ?? 0)} / {faMoney(t.turnoverCredit ?? 0)}</span>
        <span className="chip">جمع مانده: {faMoney(t.closingDebit ?? 0)} / {faMoney(t.closingCredit ?? 0)}</span>
        <span className={`badge ${t.balanced ? 'ok' : 'bad'}`}>{t.balanced ? 'تراز است ✓' : 'تراز نیست!'}</span>
      </div>}
    </Card>
  );
}

/* ---------- صورت سود و زیان از دفتر ---------- */
function IncomeTab({ s }: { s: Store }) {
  const [fromIso, setFromIso] = useState(''); const [toIso, setToIso] = useState('');
  const [compare, setCompare] = useState(false);
  const [cFrom, setCFrom] = useState(''); const [cTo, setCTo] = useState('');
  const params = { ...rangeParams(fromIso, toIso),
    ...(compare && cFrom && cTo ? { compareFromIso: cFrom, compareToIso: cTo } : {}) };
  const { data, err } = useLoad<any>(() => api().incomeStatement(params), [fromIso, toIso, compare, cFrom, cTo]);
  const cmp = data?.compare;
  const line = (label: string, v: number, cv?: number, strong = false, pct?: number) => ({
    id: label, label, v, cv, strong, pct,
  });
  const rows = data ? [
    line('فروش ناخالص', data.sales, cmp?.sales),
    line('برگشت از فروش و تخفیفات', -data.salesReturns, cmp ? -cmp.salesReturns : undefined),
    line('درآمد خدمات و حمل', data.serviceRevenue, cmp?.serviceRevenue),
    line('فروش خالص', data.netRevenue, cmp?.netRevenue, true),
    line('بهای تمام‌شدهٔ کالای فروش‌رفته', -data.cogs, cmp ? -cmp.cogs : undefined, false, data.percentOfNetRevenue?.cogs),
    line('سود ناخالص', data.grossProfit, cmp?.grossProfit, true, data.percentOfNetRevenue?.grossProfit),
    ...asArray(data.opex).map((x: any) => line(`${x.code} — ${x.name}`, -x.amount)),
    line('جمع هزینه‌های عملیاتی', -data.opexTotal, cmp ? -cmp.opexTotal : undefined, false, data.percentOfNetRevenue?.opex),
    line('سود عملیاتی', data.operatingProfit, cmp?.operatingProfit, true, data.percentOfNetRevenue?.operatingProfit),
    line('سایر درآمدها', data.otherIncome, cmp?.otherIncome),
    line('هزینه‌های مالی', -data.financial, cmp ? -cmp.financial : undefined),
    line('اصلاح موجودی و تهاتر', data.adjustments, cmp?.adjustments),
    ...asArray(data.unmapped).map((x: any) => line(`بدون خط صورت: ${x.code} — ${x.name}`, x.amount)),
    line('سود خالص', data.netProfit, cmp?.netProfit, true, data.percentOfNetRevenue?.netProfit),
  ] : [];
  return (
    <Card title="صورت سود و زیان (از دفتر)" icon="chart"
      action={<BookActions s={s} kind="income" params={rangeParams(fromIso, toIso)} pdfTitle="pazel-income" />}>
      <ErrBox err={err} />
      <div className="row noprint" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <RangeFields fromIso={fromIso} toIso={toIso} setFromIso={setFromIso} setToIso={setToIso} />
        <label className="row" style={{ alignItems: 'center' }}>
          <input type="checkbox" checked={compare} onChange={e => setCompare(e.target.checked)} /> دورهٔ مقایسه‌ای</label>
        {compare && <>
          <Field label="مقایسه از"><ShamsiDatePicker value={cFrom} onChange={setCFrom} ariaLabel="مقایسه از تاریخ" /></Field>
          <Field label="مقایسه تا"><ShamsiDatePicker value={cTo} onChange={setCTo} ariaLabel="مقایسه تا تاریخ" /></Field>
        </>}
      </div>
      <DataTable rows={rows} emptyText="در این دوره سودی و زیانی در دفتر نیست" cols={[
        { key: 'label', title: 'شرح', render: r => r.strong ? <strong>{r.label}</strong> : r.label },
        { key: 'v', title: 'مبلغ (تومان)', className: 'num-cell',
          render: r => r.strong ? <strong>{faMoney(r.v)}</strong> : faMoney(r.v) },
        ...(cmp ? [{ key: 'cv', title: 'دورهٔ مقایسه‌ای', className: 'num-cell',
          render: (r: any) => r.cv === undefined ? '—' : faMoney(r.cv) }] : []),
        { key: 'pct', title: 'درصد از فروش خالص', className: 'num-cell',
          render: r => r.pct === undefined ? '—' : `${faNum(r.pct)}٪` },
      ]} />
      <p className="muted">عدد رسمی از دفتر است؛ گزارش سود فاکتوری «عملیاتی» است و اختلافشان در تب «تطبیق سود و مالیات» دیده می‌شود.</p>
    </Card>
  );
}

/* ---------- ترازنامه در یک تاریخ ---------- */
function BalanceTab({ s }: { s: Store }) {
  const [asOfIso, setAsOfIso] = useState('');
  const params = asOfIso ? { asOfIso } : {};
  const { data, err } = useLoad<any>(() => api().balanceSheet(params), [asOfIso]);
  const section = (sec: any) => sec ? [
    { id: sec.title, label: sec.title, v: null as number | null, strong: true },
    ...asArray(sec.rows).map((r: any) => ({ id: `${sec.title}-${r.code}-${r.name}`,
      label: r.code ? `${r.code} — ${r.name}` : r.name, v: r.amount, strong: false })),
    { id: sec.title + '-total', label: `جمع ${sec.title}`, v: sec.total, strong: true },
  ] : [];
  const rows = data ? [
    ...section(data.currentAssets), ...section(data.nonCurrentAssets),
    { id: 'ta', label: 'جمع دارایی‌ها', v: data.totalAssets, strong: true },
    ...section(data.currentLiabilities), ...section(data.longTermLiabilities),
    { id: 'tl', label: 'جمع بدهی‌ها', v: data.totalLiabilities, strong: true },
    ...section(data.equity),
    { id: 'tle', label: 'جمع بدهی و حقوق صاحبان سرمایه', v: data.totalLiabilitiesAndEquity, strong: true },
    ...asArray(data.unmapped).map((r: any) => ({ id: 'u' + r.code, label: `بدون خط صورت: ${r.code} — ${r.name}`, v: r.amount, strong: false })),
  ] : [];
  return (
    <Card title="ترازنامه (از دفتر)" icon="chart"
      action={<BookActions s={s} kind="balance" params={params} pdfTitle="pazel-balance-sheet" />}>
      <ErrBox err={err} />
      <div className="row noprint" style={{ marginBottom: 12 }}>
        <Field label="در تاریخ"><ShamsiDatePicker value={asOfIso} onChange={setAsOfIso} ariaLabel="تاریخ ترازنامه" /></Field>
        {asOfIso && <button className="btn ghost" onClick={() => setAsOfIso('')}>امروز</button>}
        {data && <span className={`badge ${data.balanced ? 'ok' : 'bad'}`}>
          {data.balanced ? 'ترازنامه تراز است ✓' : `اختلاف: ${faMoney(data.difference)}`}</span>}
        {data && <span className="chip">سود سال جاری: {faMoney(data.currentYearProfit)}</span>}
      </div>
      <DataTable rows={rows} emptyText="ترازنامه‌ای نیست" cols={[
        { key: 'label', title: 'شرح', render: r => r.strong ? <strong>{r.label}</strong> : r.label },
        { key: 'v', title: 'مبلغ (تومان)', className: 'num-cell',
          render: r => r.v === null ? '' : r.strong ? <strong>{faMoney(r.v)}</strong> : faMoney(r.v) },
      ]} />
    </Card>
  );
}

/* ---------- تطبیق سود دفتر با گزارش فاکتوری و مالیات ---------- */
function ReconTab({ s }: { s: Store }) {
  const [fromIso, setFromIso] = useState(''); const [toIso, setToIso] = useState('');
  const params = rangeParams(fromIso, toIso);
  const { data: profit, err: pErr } = useLoad<any>(() => api().profitReconciliation(params), [fromIso, toIso]);
  const { data: vat, err: vErr } = useLoad<any>(() => api().vatReconciliation(params), [fromIso, toIso]);
  const diffBadge = (v: number) => v === 0
    ? <Badge kind="ok">بدون اختلاف ✓</Badge> : <Badge kind="warn">اختلاف: {faMoney(v)}</Badge>;
  const profitRows = profit ? [
    { id: 'net', label: 'فروش خالص', ledger: profit.ledger.netSales, invoice: profit.invoice.netSales, diff: profit.difference.netSales },
    { id: 'cogs', label: 'بهای تمام‌شده', ledger: profit.ledger.cogs, invoice: profit.invoice.cost, diff: profit.difference.cogs },
    { id: 'gross', label: 'سود ناخالص', ledger: profit.ledger.grossProfit, invoice: profit.invoice.grossProfit, diff: profit.difference.grossProfit },
  ] : [];
  const vatRows = vat ? [
    { id: 'in', label: 'مالیات خرید (اعتبار)', ledger: vat.ledger.inputVat, report: vat.report.purchaseVat, diff: vat.difference.purchaseVat },
    { id: 'out', label: 'مالیات فروش', ledger: vat.ledger.outputVat, report: vat.report.saleVat, diff: vat.difference.saleVat },
  ] : [];
  return (
    <div className="grid" style={{ gap: 14 }}>
      <Card title="تطبیق سود: دفتر در برابر گزارش فاکتوری" icon="swap">
        <ErrBox err={pErr} />
        <div className="row noprint" style={{ marginBottom: 12 }}>
          <RangeFields fromIso={fromIso} toIso={toIso} setFromIso={setFromIso} setToIso={setToIso} />
        </div>
        <DataTable rows={profitRows} emptyText="داده‌ای نیست" cols={[
          { key: 'label', title: 'شرح', render: r => r.label },
          { key: 'ledger', title: 'دفتر (رسمی)', className: 'num-cell', render: r => <strong>{faMoney(r.ledger)}</strong> },
          { key: 'invoice', title: 'گزارش فاکتوری (عملیاتی)', className: 'num-cell', render: r => faMoney(r.invoice) },
          { key: 'diff', title: 'اختلاف', render: r => diffBadge(r.diff) },
        ]} />
        {profit && <p className="muted">
          اجزایی که گزارش فاکتوری نمی‌بیند و دلیل معمول اختلاف‌اند: برگشت از فروش {faMoney(profit.components.salesReturnsRials)}،
          برگشت سند فروش {faMoney(profit.components.saleReversalsRials)}،
          تخفیف سطح سند {faMoney(profit.components.docLevelDiscountsRials)}.
          درآمد حمل در دفتر {faMoney(profit.ledger.shippingIncome)} جدا آمده است.
        </p>}
      </Card>
      <Card title="تطبیق مالیات بر ارزش افزوده" icon="percent">
        <ErrBox err={vErr} />
        <DataTable rows={vatRows} emptyText="داده‌ای نیست" cols={[
          { key: 'label', title: 'شرح', render: r => r.label },
          { key: 'ledger', title: 'دفتر', className: 'num-cell', render: r => <strong>{faMoney(r.ledger)}</strong> },
          { key: 'report', title: 'گزارش مالیات', className: 'num-cell', render: r => faMoney(r.report) },
          { key: 'diff', title: 'اختلاف', render: r => diffBadge(r.diff) },
        ]} />
      </Card>
    </div>
  );
}
