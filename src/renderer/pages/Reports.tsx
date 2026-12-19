import { useEffect, useMemo, useState } from 'react';
import { asArray, chequeReportRows, normalizeDashboardCards, normalizeReportData } from '../../shared/reportRows';
import { api, downloadCsv, exportPdf, faMoney, faNum, rialsToToman, todayIso, DOC_FA, METHOD_FA, type Store } from '../api';
import { Badge, Card, DataTable, Empty, Field, Icon, Modal, SearchBox } from '../ui';
import { formatQty, toShamsi } from '../../shared/format';

import { faToEn, parseShamsi, rangeOf, type RangeKey } from '../../shared/jalali';
const RANGE_FA: [RangeKey, string][] = [
  ['today', 'امروز'], ['week', 'این هفته'], ['month', 'این ماه'],
  ['lastMonth', 'ماه قبل'], ['fiscal', 'سال مالی'], ['all', 'همه'],
];

export interface DateRange { key: RangeKey; from: string; to: string; }
export function DateFilter({ value, onChange }: { value: DateRange; onChange: (r: DateRange) => void }) {
  const [fromText, setFromText] = useState('');
  const [toText, setToText] = useState('');
  useEffect(() => {
    setFromText(value.from === '0000-01-01' ? '' : faToEn(toShamsi(value.from)));
    setToText(value.to === '9999-12-31' ? '' : faToEn(toShamsi(value.to)));
  }, [value.from, value.to]);
  const applyCustom = (f: string, t: string) => {
    const from = f ? parseShamsi(f) : '0000-01-01';
    const to = t ? parseShamsi(t) : '9999-12-31';
    if (from && to) onChange({ key: 'custom', from, to });
  };
  return (
    <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
      <div className="tabs">
        {RANGE_FA.map(([k, l]) => <button key={k} className={value.key === k ? 'active' : ''}
          onClick={() => onChange({ key: k, ...rangeOf(k) })}>{l}</button>)}
      </div>
      <Field label="از تاریخ (شمسی)"><input className="input num" style={{ maxWidth: 130 }} value={fromText}
        placeholder="۱۴۰۵/۰۱/۰۱" onChange={e => { setFromText(e.target.value); applyCustom(e.target.value, toText); }} /></Field>
      <Field label="تا تاریخ (شمسی)"><input className="input num" style={{ maxWidth: 130 }} value={toText}
        placeholder="۱۴۰۵/۱۲/۲۹" onChange={e => { setToText(e.target.value); applyCustom(fromText, e.target.value); }} /></Field>
      <span className="chip">{value.from === '0000-01-01' ? 'از ابتدا' : toShamsi(value.from)} تا {value.to === '9999-12-31' ? 'امروز' : toShamsi(value.to)}</span>
    </div>
  );
}

/* ---------- مشاهده سند و کارت تأیید بعد از ثبت ---------- */
const PAY_STATUS_FA: Record<string, string> = { settled: 'تسویه‌شده', partial: 'تسویه جزئی', unsettled: 'تسویه‌نشده' };
const DOC_STATUS_FA: Record<string, string> = { draft: 'پیش‌نویس', posted: 'نهایی', reversed: 'ابطال‌شده', void: 'ابطال‌شده' };
export const payBadge = (st: string | null, overdue?: boolean) =>
  overdue ? <Badge kind="bad">معوق</Badge>
    : st === 'settled' ? <Badge kind="ok">تسویه‌شده</Badge>
    : st === 'partial' ? <Badge kind="warn">تسویه جزئی</Badge>
    : st ? <Badge kind="warn">تسویه‌نشده</Badge> : <span className="muted">—</span>;

/** عملیات واضح سند: پیش‌نویس حذف می‌شود؛ سند نهایی حذف نمی‌شود و فقط با سند برگشتی ابطال می‌شود. */
export function DocActions({ s, doc, onChanged }: { s: Store; doc: any; onChanged?: () => void }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!doc) return null;
  if (doc.status === 'draft') return <>
    <button className="btn ghost danger" onClick={e => { e.stopPropagation(); setConfirmDelete(true); }}>
      <Icon name="trash" size={15} />حذف پیش‌نویس</button>
    {confirmDelete && <Modal title="حذف پیش‌نویس" onClose={() => setConfirmDelete(false)}>
      <p className="confirm-text">این پیش‌نویس هنوز نهایی نشده و هیچ اثری روی موجودی و حساب نداشته است؛ حذفش قطعی است و برنمی‌گردد. حذف شود؟</p>
      <div className="row end"><button className="btn ghost" onClick={() => setConfirmDelete(false)}>انصراف</button>
        <button className="btn danger" onClick={() => { setConfirmDelete(false);
          void s.act(async () => { await api().deleteDraft(doc.id); onChanged?.(); }, 'پیش‌نویس حذف شد'); }}>حذف پیش‌نویس</button></div>
    </Modal>}
  </>;
  if (doc.status === 'posted') return <>
    <button className="btn ghost danger" onClick={e => { e.stopPropagation(); setVoidOpen(true); }}>
      <Icon name="x" size={15} />ابطال سند</button>
    {voidOpen && <Modal title={`ابطال ${DOC_FA[doc.doc_type] ?? 'سند'} شماره ${faNum(doc.doc_number)}`} onClose={() => setVoidOpen(false)}>
      <p className="confirm-text">سند نهایی <strong>حذف نمی‌شود</strong>. با ابطال، یک سند برگشتی ثبت می‌شود و اثر موجودی و حساب این سند دقیقاً برعکس می‌شود؛
        خود سند با وضعیت «ابطال‌شده» و علت و تاریخ و نام کاربر در سیستم می‌ماند و در گزارش اسناد ابطال‌شده دیده می‌شود. این کار برگشت‌پذیر نیست.</p>
      <Field label="علت ابطال (الزامی)"><input className="input" autoFocus value={reason} onChange={e => setReason(e.target.value)}
        placeholder="مثلاً: اشتباه در مقدار یا قیمت ثبت شده بود" /></Field>
      <div className="row end" style={{ marginTop: 12 }}><button className="btn ghost" onClick={() => setVoidOpen(false)}>انصراف</button>
        <button className="btn danger" disabled={!reason.trim()} onClick={() => { setVoidOpen(false);
          void s.act(async () => { await api().reverseDocument(doc.id, reason.trim()); onChanged?.(); }, 'سند ابطال شد و سند برگشتی ثبت شد'); }}>ابطال سند</button></div>
    </Modal>}
  </>;
  return <span className="muted" style={{ fontSize: 12 }}>
    <Badge kind="bad">ابطال‌شده</Badge>
    {doc.void_reason && <div>علت: {doc.void_reason}</div>}
    {doc.voided_at && <div>تاریخ ابطال: {toShamsi(String(doc.voided_at).slice(0, 10))}</div>}
    {doc.voided_by_name && <div>توسط: {doc.voided_by_name}</div>}
  </span>;
}
export const DOC_HELP = 'اصل حسابداری: پیش‌نویس را می‌شود حذف کرد، ولی سند نهایی هرگز حذف نمی‌شود؛ اشتباه سند نهایی فقط با دکمهٔ «ابطال سند» اصلاح می‌شود تا اثر موجودی و حساب برعکس شود و ردپای آن بماند.';

export function DocDetailModal({ s, docId, onClose }: { s: Store; docId: number; onClose: () => void }) {
  const [doc, setDoc] = useState<any>(null);
  const load = () => api().documentDetail(docId).then(setDoc).catch((e: any) => s.toast(e.message, 'err'));
  useEffect(() => { void load(); }, [docId]);
  if (!doc) return <Modal title="سند" onClose={onClose}><p className="muted">در حال بارگذاری…</p></Modal>;
  return (
    <Modal wide title={`${DOC_FA[doc.doc_type] ?? doc.doc_type} شماره ${faNum(doc.doc_number)}`} onClose={onClose}>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <span className="chip">تاریخ: {toShamsi(doc.date_iso)}</span>
        {doc.party_name && <span className="chip">{doc.party_type === 'supplier' ? 'تأمین‌کننده' : 'مشتری'}: {doc.party_name}</span>}
        {doc.supplier_invoice_no && <span className="chip">شماره فاکتور تأمین‌کننده: {doc.supplier_invoice_no}</span>}
        <Badge kind={doc.status === 'posted' ? 'final' : doc.status === 'draft' ? 'warn' : 'bad'}>{DOC_STATUS_FA[doc.status] ?? doc.status}</Badge>
        {payBadge(doc.paymentStatus)}
      </div>
      {doc.status !== 'posted' && doc.status !== 'draft' && <p className="muted" style={{ marginTop: 10 }}>
        این سند ابطال شده است{doc.void_reason ? ` — علت: ${doc.void_reason}` : ''}
        {doc.voided_at ? ` — تاریخ ابطال: ${toShamsi(String(doc.voided_at).slice(0, 10))}` : ''}
        {doc.voided_by_name ? ` — توسط: ${doc.voided_by_name}` : ''}</p>}
      {(doc.lines ?? []).length > 0 && <div style={{ marginTop: 12 }}>
        <DataTable rows={doc.lines} emptyText="" cols={[
          { key: 'name', title: 'کالا', render: (l: any) => l.product_name },
          { key: 'qty', title: 'مقدار', render: (l: any) => formatQty(l.received_qty ?? l.qty, l.unit) },
          { key: 'price', title: 'قیمت واحد', className: 'num-cell', render: (l: any) => faMoney(l.unit_price_rials) },
          { key: 'disc', title: 'تخفیف', className: 'num-cell', render: (l: any) => l.discount_rials ? faMoney(l.discount_rials) : '—' },
          { key: 'vat', title: 'مالیات', className: 'num-cell', render: (l: any) => l.vat_rials ? faMoney(l.vat_rials) : '—' },
          { key: 'net', title: 'مبلغ ردیف', className: 'num-cell', render: (l: any) => faMoney(l.net_rials + (l.vat_rials ?? 0)) },
        ]} /></div>}
      <div style={{ marginTop: 12 }}>
        {doc.gross_rials > 0 && <div className="summary-line"><span>جمع اقلام</span><strong>{faMoney(doc.gross_rials)}</strong></div>}
        {doc.discount_amount_rials > 0 && <div className="summary-line"><span>تخفیف</span><strong>{faMoney(doc.discount_amount_rials)}</strong></div>}
        {doc.freight_rials > 0 && <div className="summary-line"><span>کرایه حمل</span><strong>{faMoney(doc.freight_rials)}</strong></div>}
        {doc.shipping_rials > 0 && <div className="summary-line"><span>کرایه ارسال</span><strong>{faMoney(doc.shipping_rials)}</strong></div>}
        {doc.vat_rials > 0 && <div className="summary-line"><span>مالیات بر ارزش افزوده</span><strong>{faMoney(doc.vat_rials)}</strong></div>}
        <div className="summary-line"><span>جمع کل</span><strong>{faMoney(doc.total_rials)}</strong></div>
        {['purchase', 'sale'].includes(doc.doc_type) && <>
          <div className="summary-line"><span>پرداخت‌شده</span><strong>{faMoney(doc.paidRials)}</strong></div>
          <div className="summary-line"><span>مانده</span><strong>{faMoney(Math.max(0, doc.balanceRials))}</strong></div>
        </>}
        {doc.due_date_iso && <div className="summary-line"><span>سررسید</span><strong>{toShamsi(doc.due_date_iso)}</strong></div>}
        {doc.note && <div className="summary-line"><span>توضیحات</span><strong>{doc.note}</strong></div>}
      </div>
      {(doc.payments ?? []).length > 0 && <>
        <h4 style={{ margin: '14px 0 8px' }}>پرداخت‌های این سند</h4>
        <DataTable rows={doc.payments} emptyText="" cols={[
          { key: 'date', title: 'تاریخ', render: (p: any) => toShamsi(p.date_iso) },
          { key: 'method', title: 'روش', render: (p: any) => METHOD_FA[p.method] ?? p.method },
          { key: 'bank', title: 'حساب', render: (p: any) => p.bank_name ?? '—' },
          { key: 'amount', title: 'مبلغ', className: 'num-cell', render: (p: any) => faMoney(p.amount_rials) },
        ]} /></>}
      <div className="row end noprint" style={{ marginTop: 14 }}>
        <DocActions s={s} doc={doc} onChanged={() => { if (doc.status === 'draft') onClose(); else void load(); }} />
        <button className="btn ghost" onClick={onClose}>بستن</button>
        <button className="btn primary" onClick={() => void exportPdf(`pazel-invoice-${doc.doc_number}`).then(p => p && s.toast('PDF سند ذخیره شد')).catch((e: any) => s.toast(e.message, 'err'))}><Icon name="print" size={16} />خروجی PDF سند</button>
      </div>
    </Modal>
  );
}

/** کارت تأیید بعد از ثبت هر سند؛ کاربر بعد از ثبت سردرگم نمی‌ماند. */
export function DocConfirmModal({ s, docId, onClose }: { s: Store; docId: number; onClose: () => void }) {
  const [doc, setDoc] = useState<any>(null);
  const [view, setView] = useState(false);
  useEffect(() => { api().documentDetail(docId).then(setDoc).catch(() => setDoc(null)); }, [docId]);
  if (view) return <DocDetailModal s={s} docId={docId} onClose={onClose} />;
  if (!doc) return null;
  const isPurchase = doc.doc_type === 'purchase';
  const title = isPurchase
    ? `فاکتور خرید شماره ${faNum(doc.doc_number)} از تأمین‌کننده ${doc.party_name ?? ''} ثبت شد`
    : doc.doc_type === 'sale'
      ? `فاکتور فروش شماره ${faNum(doc.doc_number)}${doc.party_name ? ' برای ' + doc.party_name : ''} ثبت شد`
      : `${DOC_FA[doc.doc_type] ?? 'سند'} شماره ${faNum(doc.doc_number)}${doc.party_name ? ' — ' + doc.party_name : ''} ثبت شد`;
  const go = (page: string, intent?: string) => { onClose(); s.goIntent ? s.goIntent(page, intent) : s.go(page); };
  return (
    <Modal title="ثبت موفق سند" onClose={onClose}>
      <div style={{ textAlign: 'center', marginBottom: 12 }}>
        <Badge kind="ok"><Icon name="check" size={15} /> ثبت شد</Badge>
        <h3 style={{ margin: '10px 0 4px' }}>{title}</h3>
        <p className="muted">مبلغ: <strong>{faMoney(doc.total_rials)}</strong>
          {['purchase', 'sale'].includes(doc.doc_type) && <> — وضعیت پرداخت: {PAY_STATUS_FA[doc.paymentStatus] ?? '—'}
            {doc.balanceRials > 0 && <> — مانده: {faMoney(doc.balanceRials)}</>}</>}</p>
      </div>
      <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
        <button className="btn" onClick={() => setView(true)}><Icon name="eye" size={16} />مشاهده</button>
        <button className="btn" onClick={() => { setView(true); setTimeout(() => void exportPdf(`pazel-invoice-${doc.doc_number}`).then(p => p && s.toast('PDF فاکتور ذخیره شد')).catch((e: any) => s.toast(e.message, 'err')), 350); }}>
          <Icon name="print" size={16} />خروجی PDF</button>
        {isPurchase && doc.balanceRials > 0 &&
          <button className="btn" onClick={() => go('payments')}><Icon name="wallet" size={16} />ثبت پرداخت</button>}
        {isPurchase && <button className="btn primary" onClick={() => go('purchase')}><Icon name="plus" size={16} />فاکتور جدید</button>}
        {doc.doc_type === 'sale' && <button className="btn primary" onClick={() => go('sale')}><Icon name="plus" size={16} />فاکتور جدید</button>}
        {isPurchase && <button className="btn" onClick={() => go('purchase-invoices')}>لیست فاکتورهای خرید</button>}
        <button className="btn ghost" onClick={onClose}>بستن</button>
      </div>
    </Modal>
  );
}

/* ---------- لیست فاکتورهای خرید ---------- */
export function PurchaseInvoicesPage({ s }: { s: Store }) { return <InvoicesPage s={s} docType="purchase" />; }
export function SaleInvoicesPage({ s }: { s: Store }) { return <InvoicesPage s={s} docType="sale" />; }
function InvoicesPage({ s, docType }: { s: Store; docType: 'purchase' | 'sale' }) {
  const isPurchase = docType === 'purchase';
  const partyLabel = isPurchase ? 'تأمین‌کننده' : 'مشتری';
  const [range, setRange] = useState<DateRange>({ key: 'all', ...rangeOf('all') });
  const [partyId, setPartyId] = useState(0);
  const [status, setStatus] = useState('all');
  const [payStatus, setPayStatus] = useState('all');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  const [detailId, setDetailId] = useState(0);
  useEffect(() => {
    api().documentsList({ docType, fromIso: range.from, toIso: range.to,
      partyId: partyId || undefined, status, paymentStatus: payStatus, query: q || undefined })
      .then((d: any) => setRows(asArray(d))).catch(() => setRows([]));
  }, [range, partyId, status, payStatus, q, s.documents, docType]);
  const totals = useMemo(() => ({
    total: rows.reduce((a, r) => a + r.total_rials, 0),
    paid: rows.reduce((a, r) => a + r.paidRials, 0),
    balance: rows.reduce((a, r) => a + Math.max(0, r.balanceRials), 0),
  }), [rows]);
  const exportCsv = () => downloadCsv(isPurchase ? 'purchase-invoices.csv' : 'sale-invoices.csv', [
    ['شماره داخلی', 'شماره فاکتور تأمین‌کننده', 'تاریخ', partyLabel, 'مبلغ کل (تومان)', 'پرداخت‌شده (تومان)', 'مانده (تومان)', 'وضعیت سند', 'وضعیت تسویه', 'علت ابطال'],
    ...rows.map(r => [r.doc_number, r.supplier_invoice_no ?? '', toShamsi(r.date_iso), r.party_name ?? '',
      rialsToToman(r.total_rials), rialsToToman(r.paidRials), rialsToToman(Math.max(0, r.balanceRials)),
      DOC_STATUS_FA[r.status] ?? r.status, PAY_STATUS_FA[r.paymentStatus] ?? '', r.void_reason ?? '']),
  ]);
  return (
    <div>
      <Card title={isPurchase ? 'لیست فاکتورهای خرید' : 'لیست فاکتورهای فروش'} icon={isPurchase ? 'buy' : 'cart'} action={<div className="row">
        <button className="btn ghost" onClick={exportCsv}><Icon name="download" size={16} />خروجی Excel</button>
        <button className="btn ghost" onClick={() => void exportPdf('pazel-invoices').then(p => p && s.toast('PDF ذخیره شد')).catch((e: any) => s.toast(e.message, 'err'))}><Icon name="print" size={16} />خروجی PDF</button>
        <button className="btn primary" onClick={() => s.go(isPurchase ? 'purchase' : 'sale')}><Icon name="plus" size={16} />{isPurchase ? 'فاکتور خرید جدید' : 'فاکتور فروش جدید'}</button>
      </div>}>
        <p className="muted" style={{ marginBottom: 10 }}>{DOC_HELP}</p>
        <DateFilter value={range} onChange={setRange} />
        <div className="row" style={{ margin: '12px 0', flexWrap: 'wrap' }}>
          <SearchBox value={q} onChange={setQ} placeholder={`جست‌وجوی شماره فاکتور یا کالا یا ${partyLabel}…`} />
          <select className="input" style={{ maxWidth: 220 }} value={partyId} onChange={e => setPartyId(+e.target.value)}>
            <option value={0}>{isPurchase ? 'همه تأمین‌کنندگان' : 'همه مشتریان'}</option>
            {asArray(isPurchase ? s?.suppliers : s?.customers).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <select className="input" style={{ maxWidth: 180 }} value={status} onChange={e => setStatus(e.target.value)}>
            <option value="all">همه وضعیت‌های سند</option>
            <option value="draft">پیش‌نویس</option><option value="posted">نهایی</option>
            <option value="reversed">ابطال‌شده</option><option value="void">ابطال‌شده (پیش‌نویس)</option>
          </select>
          <select className="input" style={{ maxWidth: 180 }} value={payStatus} onChange={e => setPayStatus(e.target.value)}>
            <option value="all">همه وضعیت‌های تسویه</option>
            <option value="settled">تسویه‌شده</option><option value="partial">تسویه جزئی</option>
            <option value="unsettled">تسویه‌نشده</option><option value="overdue">معوق</option>
          </select>
        </div>
        <p className="muted">برای باز کردن فاکتور روی ردیفش دوبار کلیک کنید؛ مرتب‌سازی با کلیک روی عنوان ستون‌هاست.</p>
        <div>
          <DataTable rows={rows} emptyText={isPurchase ? 'فاکتور خریدی با این فیلترها نیست' : 'فاکتور فروشی با این فیلترها نیست'} onRowDoubleClick={r => setDetailId(r.id)}
            rowClass={r => r.status === 'draft' ? 'row-draft' : r.status !== 'posted' ? 'row-void' : r.overdue ? 'row-overdue' : r.paymentStatus === 'partial' || r.paymentStatus === 'unsettled' ? 'row-partial' : 'row-final'} cols={[
            { key: 'num', title: 'شماره داخلی', sortVal: r => r.doc_number,
              render: r => <button className="btn ghost" data-doc-id={r.id} onClick={() => setDetailId(r.id)}>{faNum(r.doc_number)}</button> },
            { key: 'supNo', title: 'شماره فاکتور تأمین‌کننده', render: r => r.supplier_invoice_no ?? '—' },
            { key: 'date', title: 'تاریخ', sortVal: r => r.date_iso, render: r => toShamsi(r.date_iso) },
            { key: 'party', title: partyLabel, sortVal: r => r.party_name ?? '', render: r => r.party_name ?? '—' },
            { key: 'total', title: 'مبلغ کل', className: 'num-cell', sortVal: r => r.total_rials, render: r => faMoney(r.total_rials) },
            { key: 'paid', title: 'پرداخت‌شده', className: 'num-cell', sortVal: r => r.paidRials, render: r => faMoney(r.paidRials) },
            { key: 'bal', title: 'مانده', className: 'num-cell', sortVal: r => r.balanceRials,
              render: r => <strong>{faMoney(Math.max(0, r.balanceRials))}</strong> },
            { key: 'status', title: 'وضعیت', render: r => <span className="row" style={{ flexWrap: 'wrap' }}>
              <Badge kind={r.status === 'posted' ? 'final' : r.status === 'draft' ? 'warn' : 'bad'}>{DOC_STATUS_FA[r.status] ?? r.status}</Badge>
              {payBadge(r.paymentStatus, r.overdue)}</span> },
            { key: 'actions', title: 'عملیات', render: r => <DocActions s={s} doc={r} /> },
          ]} />
        </div>
        <div className="total-bar" style={{ marginTop: 14 }}>
          <span>{faNum(rows.length)} فاکتور — جمع کل {faMoney(totals.total)}</span>
          <span>پرداخت‌شده {faMoney(totals.paid)} — مانده {faMoney(totals.balance)}</span>
        </div>
      </Card>
      {detailId > 0 && <DocDetailModal s={s} docId={detailId} onClose={() => setDetailId(0)} />}
    </div>
  );
}

/* ---------- کارت‌های داشبورد ---------- */
export function DashboardCards({ s }: { s: Store }) {
  const [cards, setCards] = useState<any>(null);
  const [detailId, setDetailId] = useState(0);
  useEffect(() => { api().dashboardCards().then((d: any) => setCards(normalizeDashboardCards(d))).catch(() => setCards(null)); }, [s.documents, s.cheques]);
  if (!cards) return null;
  const goReport = (key: string) => s.goIntent ? s.goIntent('reports', 'report:' + key) : s.go('reports');
  return (
    <div>
      <div className="grid two">
        <Card title="چک‌های سررسید نزدیک" icon="cheque"
          action={<button className="btn ghost" onClick={() => goReport('cheque-due')}>همه سررسیدها</button>}>
          {asArray(cards?.nearCheques).length ? <DataTable rows={asArray(cards?.nearCheques).slice(0, 6)} emptyText="" cols={[
            { key: 'num', title: 'شماره چک', render: (c: any) => c.cheque_number },
            { key: 'dir', title: 'نوع', render: (c: any) => <Badge kind={c.direction === 'receivable' ? 'receivable' : 'payable'}>{c.direction === 'receivable' ? 'دریافتی' : 'پرداختی'}</Badge> },
            { key: 'due', title: 'سررسید', render: (c: any) => c.due_date_iso < todayIso()
              ? <Badge kind="bad">{toShamsi(c.due_date_iso)} معوق</Badge> : toShamsi(c.due_date_iso) },
            { key: 'amount', title: 'مبلغ', className: 'num-cell', render: (c: any) => faMoney(c.amount_rials) },
          ]} /> : <Empty text="چک نزدیک سررسیدی نیست" />}
        </Card>
        <Card title="بدهی به تأمین‌کنندگان" icon="wallet"
          action={<button className="btn ghost" onClick={() => goReport('supplier-balances')}>مانده همه</button>}>
          <div className="summary-line"><span>بدهی کل به تأمین‌کنندگان</span>
            <strong><button className="btn ghost" onClick={() => goReport('supplier-balances')}>{faMoney(cards.supplierDebtRials)}</button></strong></div>
          {asArray(cards?.supplierDebtors).length ? asArray(cards?.supplierDebtors).map((d: any) => (
            <div key={d.id} className="summary-line"><span>{d.name}</span>
              <button className="btn ghost" onClick={() => s.goIntent?.('reports', 'report:supplier-statement:' + d.id)}>{faMoney(d.balanceRials)}</button></div>
          )) : <Empty text="بدهی به تأمین‌کننده‌ای نیست" />}
        </Card>
      </div>
      <div className="grid two">
        <Card title="کالاهای کمبود" icon="alert"
          action={<button className="btn ghost" onClick={() => goReport('reorder')}>پیشنهاد سفارش</button>}>
          {asArray(cards?.lowStock).length ? <DataTable rows={asArray(cards?.lowStock).slice(0, 6)} emptyText="" cols={[
            { key: 'name', title: 'کالا', render: (p: any) => p.name },
            { key: 'stock', title: 'موجودی', render: (p: any) => <Badge kind={p.stockQty <= 0 ? 'bad' : 'warn'}>{formatQty(p.stockQty, p.unit)}{p.stockQty <= 0 ? ' — بحرانی' : ''}</Badge> },
            { key: 'min', title: 'حداقل', render: (p: any) => faNum(p.minStock) },
          ]} /> : <Empty text="کالای کمبودی نیست" />}
        </Card>
        <Card title="آخرین اسناد ثبت‌شده" icon="book">
          {asArray(cards?.lastDocuments).length ? <DataTable rows={asArray(cards?.lastDocuments)} emptyText="" cols={[
            { key: 'doc', title: 'سند', render: (d: any) => <button className="btn ghost" onClick={() => setDetailId(d.id)}>
              {DOC_FA[d.doc_type] ?? d.doc_type} {faNum(d.doc_number)}</button> },
            { key: 'date', title: 'تاریخ', render: (d: any) => toShamsi(d.date_iso) },
            { key: 'party', title: 'طرف حساب', render: (d: any) => d.party_name ?? '—' },
            { key: 'total', title: 'مبلغ', className: 'num-cell', render: (d: any) => faMoney(d.total_rials) },
          ]} /> : <Empty text="هنوز سندی ثبت نشده است" />}
        </Card>
      </div>
      {detailId > 0 && <DocDetailModal s={s} docId={detailId} onClose={() => setDetailId(0)} />}
    </div>
  );
}

/* ---------- منوی گزارشات گروه‌بندی‌شده ---------- */
export const REPORT_GROUPS: { title: string; icon: string; items: [string, string][] }[] = [
  { title: 'خرید', icon: 'buy', items: [
    ['purchase-invoices', 'فاکتورهای خرید'],
    ['purchase-by-supplier', 'خرید به تفکیک تأمین‌کننده'],
    ['purchase-by-product', 'خرید به تفکیک کالا و دسته‌بندی'],
    ['price-compare', 'مقایسه و روند قیمت خرید'],
    ['purchase-returns', 'برگشت از خرید'],
  ] },
  { title: 'تأمین‌کنندگان و حساب‌ها', icon: 'users', items: [
    ['supplier-balances', 'مانده حساب تأمین‌کنندگان'],
    ['supplier-statement', 'کارنامه / صورت‌حساب تأمین‌کننده'],
    ['unsettled', 'فاکتورهای تسویه‌نشده و معوق'],
    ['payments', 'گزارش پرداخت‌ها'],
  ] },
  { title: 'چک', icon: 'cheque', items: [
    ['cheques-all', 'چک‌های پرداختنی و دریافتی'],
    ['cheque-due', 'سررسید امروز / ۷ روز / ۳۰ روز'],
    ['cheque-bounced', 'چک‌های برگشتی و معوق'],
    ['cheque-monthly', 'تعهدات چکی آینده ماهانه'],
    ['cheque-history', 'گردش هر چک'],
  ] },
  { title: 'انبار و موجودی', icon: 'warehouse', items: [
    ['stock', 'موجودی فعلی کالاها'],
    ['kardex', 'کارتکس کالا'],
    ['inventory-value', 'ارزش موجودی'],
    ['reorder', 'زیر حداقل موجودی / پیشنهاد سفارش'],
    ['waste', 'ضایعات و تعدیل‌ها / انبارگردانی'],
    ['stale', 'کالاهای راکد'],
  ] },
  { title: 'فروش و سود', icon: 'chart', items: [
    ['sales-period', 'فروش روزانه / ماهانه'],
    ['profit', 'سود ناخالص کالا و دسته'],
    ['categories', 'گزارش دسته‌بندی‌ها'],
    ['best-low-margin', 'کم‌حاشیه‌ترین و پرفروش‌ترین'],
  ] },
  { title: 'مالی', icon: 'wallet', items: [
    ['total-debt', 'بدهی کل به تأمین‌کنندگان'],
    ['cashflow', 'جریان نقدی ماهانه'],
    ['vat', 'مالیات بر ارزش افزوده خرید و فروش'],
  ] },
  { title: 'سیستمی', icon: 'settings', items: [
    ['audit', 'لاگ تغییرات'],
    ['voided', 'اسناد ابطال‌شده'],
  ] },
];
const AUDIT_ACTION_FA: Record<string, string> = {
  create: 'ایجاد', update: 'ویرایش', delete: 'حذف پیش‌نویس', void: 'ابطال', reverse: 'سند برگشتی',
  finalize: 'نهایی‌سازی', allocate: 'تخصیص پرداخت', login: 'ورود', logout: 'خروج/قفل',
  setup_password: 'تنظیم رمز اول', change_password: 'تغییر رمز',
  backup_export: 'ساخت پشتیبان', backup_restore_staged: 'آماده‌سازی بازیابی پشتیبان',
  issued: 'صدور چک', received: 'دریافت چک', paid: 'پاس چک', bounced: 'برگشت چک', cancelled: 'ابطال چک',
  lost: 'مفقودی چک', deposited: 'خواباندن چک', collected: 'وصول چک', endorsed: 'خرج چک',
};
const AUDIT_ENTITY_FA: Record<string, string> = {
  supplier: 'تأمین‌کننده', customer: 'مشتری', product: 'کالا', cheque: 'چک', document: 'سند',
  settings: 'تنظیمات', bank: 'بانک مرجع', bank_account: 'حساب بانکی', user: 'کاربر',
  cheque_book: 'دسته‌چک', cheque_leaf: 'برگ چک', payment: 'پرداخت', unit: 'واحد',
  product_barcode: 'بارکد کالا', supplier_product: 'کد کالای تأمین‌کننده',
};
const AUDIT_FIELD_FA: Record<string, string> = {
  name: 'نام', phone: 'تلفن', mobile: 'موبایل', email: 'ایمیل', address: 'نشانی', city: 'شهر',
  postal_code: 'کد پستی', national_id: 'کد/شناسه ملی', economic_code: 'کد اقتصادی', iban: 'شبا',
  account_number: 'شماره حساب', payment_terms: 'شرایط پرداخت', payment_term_days: 'مهلت پرداخت (روز)',
  credit_limit_rials: 'سقف اعتبار (ریال)', notes: 'توضیحات', active: 'فعال/غیرفعال', party_type: 'نوع طرف',
  contact_name: 'نام رابط', registration_number: 'شماره ثبت',
  barcode: 'بارکد', unit: 'واحد', store_price_rials: 'قیمت فروشگاه (ریال)', site_price_rials: 'قیمت سایت (ریال)',
  purchase_price_rials: 'قیمت خرید (ریال)', min_stock: 'حداقل موجودی', category: 'دسته‌بندی',
  tax_id: 'شناسه مالیاتی', vat_rate_bp: 'نرخ مالیات', safety_stock: 'موجودی اطمینان',
  preferred_supplier_id: 'تأمین‌کننده ترجیحی', price_alert_threshold_bp: 'آستانه هشدار قیمت',
  status: 'وضعیت', due_date_iso: 'سررسید', purpose: 'بابت', beneficiary_name: 'ذی‌نفع',
  sayad_id: 'شناسه صیادی', series: 'سری چک', kind: 'نوع', role: 'سطح دسترسی', password: 'رمز',
  doc_type: 'نوع سند', void_reason: 'علت ابطال', cheque_reminder_days: 'روزهای یادآوری چک',
  branch_name: 'شعبه', branch_code: 'کد شعبه', account_holder: 'صاحب حساب', bank_id: 'بانک',
  leaf_count: 'تعداد برگ', supplier_code: 'کد تأمین‌کننده', qty_delta: 'تغییر مقدار انبار',
  payload_json: 'محتوای پیش‌نویس', document_id: 'سند تخصیص', backup: 'پشتیبان',
};
const REPORT_TITLES: Record<string, string> = Object.fromEntries(
  REPORT_GROUPS.flatMap(g => g.items.map(([k, l]) => [k, l])));
const CHEQUE_STATUS_FA: Record<string, string> = {
  issued: 'صادرشده / در انتظار', paid: 'پاس‌شده', bounced: 'برگشتی', cancelled: 'باطل‌شده', lost: 'مفقود',
  received: 'در جریان', deposited: 'خوابانده‌شده', collected: 'وصول‌شده', endorsed: 'خرج‌شده',
};

interface SavedReport { name: string; reportKey: string; rangeKey: RangeKey; from: string; to: string; param?: number; }

export function ReportsPage({ s, intent }: { s: Store; intent?: { type: string; nonce: number } | null }) {
  const [key, setKey] = useState('purchase-invoices');
  const [param, setParam] = useState(0); // تأمین‌کننده / کالا / چک بسته به گزارش
  const [range, setRange] = useState<DateRange>({ key: 'month', ...rangeOf('month') });
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [detailId, setDetailId] = useState(0);
  const [saved, setSaved] = useState<SavedReport[]>([]);
  const [extra, setExtra] = useState<any>({ granularity: 'day', groupBy: 'product', staleDays: 60, chequeDir: 'all' });

  useEffect(() => {
    if (intent?.type.startsWith('report:')) {
      const [, k, p] = intent.type.split(':');
      if (k) setKey(k);
      setParam(p ? Number(p) : 0);
    }
  }, [intent]);
  useEffect(() => {
    api().getSetting('saved_reports', '[]').then((v: string) => {
      try { setSaved(asArray(JSON.parse(v))); } catch { setSaved([]); }
    }).catch(() => {});
  }, []);

  const openReport = (k: string, p = 0) => { setKey(k); setParam(p); };
  const docBtn = (d: any, label?: string) => (
    <button className="btn ghost" onClick={() => setDetailId(d.id ?? d.document_id)}>
      {label ?? `${DOC_FA[d.doc_type] ?? ''} ${faNum(d.doc_number ?? '')}`}</button>);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setData(null); // دادهٔ گزارش قبلی نباید با کلید تازه رندر شود (علت صفحهٔ سفید گزارش چک)
    const { from, to } = range;
    const load = async (): Promise<any> => {
      switch (key) {
        case 'purchase-by-supplier': return api().purchaseReport(from, to, 'supplier');
        case 'purchase-by-product': return api().purchaseReport(from, to, 'product');
        case 'price-compare': return api().priceHistory(param || undefined);
        case 'purchase-returns': return api().documentsList({ docType: 'purchase_return', fromIso: from, toIso: to });
        case 'supplier-balances': case 'total-debt': return api().supplierBalances();
        case 'supplier-statement': return param ? api().supplierHistory(param) : null;
        case 'unsettled': return api().unsettledInvoices('supplier');
        case 'payments': return api().paymentsReport(from, to);
        case 'cheques-all': return api().listCheques(extra.chequeDir === 'all' ? {} : { direction: extra.chequeDir });
        case 'cheque-due': return { dash: await api().chequeDashboard(), rows: await api().chequeAlerts(30) };
        case 'cheque-bounced': return { bounced: await api().listCheques({ status: 'bounced' }),
          overdue: asArray(await api().chequeAlerts(0)).filter((c: any) => c?.due_date_iso < todayIso()) };
        case 'cheque-monthly': return api().chequeMonthlyCommitments();
        case 'cheque-history': return param ? { cheque: asArray(s?.cheques).find((c: any) => c.id === param), rows: await api().chequeEvents(param) } : null;
        case 'stock': case 'inventory-value': return api().inventoryValueReport();
        case 'kardex': return param ? api().productKardex(param, from, to) : null;
        case 'reorder': return api().reorderSuggestions();
        case 'waste': return { waste: await api().returnsWasteReport(from, to),
          discrepancies: await api().discrepancyReport(),
          adjustments: await api().documentsList({ docType: 'stock_adjustment', fromIso: from, toIso: to }),
          wasteDocs: await api().documentsList({ docType: 'stock_waste', fromIso: from, toIso: to }) };
        case 'stale': return api().staleProducts(extra.staleDays);
        case 'sales-period': return api().salesPeriodReport(from, to, extra.granularity);
        case 'profit': return api().profitReport(from, to, extra.groupBy);
        case 'categories': return api().categoryReport();
        case 'best-low-margin': return api().profitReport(from, to, 'product');
        case 'cashflow': return api().cashflowMonthly(from, to);
        case 'vat': return api().vatReport(from, to);
        case 'audit': return api().listAuditLog(500);
        case 'voided': return api().voidedDocuments();
        default: return null;
      }
    };
    load().then(d => { if (alive) setData(normalizeReportData(key, d)); }).catch(() => { if (alive) setData(null); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [key, range, param, extra, s.documents, s.cheques]);

  const saveCurrent = async () => {
    const name = prompt('نام این گزارش ذخیره‌شده؟', REPORT_TITLES[key] ?? key);
    if (!name) return;
    const next = [...asArray(saved).filter(x => x.name !== name),
      { name, reportKey: key, rangeKey: range.key, from: range.from, to: range.to, param }];
    setSaved(next);
    await s.act(() => api().setSetting('saved_reports', JSON.stringify(next)), 'گزارش در «گزارش‌های من» ذخیره شد');
  };
  const removeSaved = async (name: string) => {
    const next = asArray(saved).filter(x => x.name !== name);
    setSaved(next);
    await api().setSetting('saved_reports', JSON.stringify(next)).catch(() => {});
  };

  const money = (v: number) => faMoney(v);
  const pct = (bp: number) => `${(bp / 100).toLocaleString('fa-IR', { maximumFractionDigits: 1 })}٪`;

  /** تعریف ستون‌ها و ردیف‌های گزارش جاری برای جدول و خروجی اکسل. */
  const view = (): { cols: any[]; rows: any[]; empty: string; summary?: string } | null => {
    if (data === null || data === undefined) return null;
    const arr = asArray(data);
    switch (key) {
      case 'categories': return { rows: arr, empty: 'دسته‌بندی‌ای نیست', cols: [
        { key: 'name', title: 'دسته‌بندی', sortVal: (r: any) => r.name, render: (r: any) => r.name, csv: (r: any) => r.name },
        { key: 'count', title: 'تعداد کالا', sortVal: (r: any) => r.productCount, render: (r: any) => faNum(r.productCount ?? 0), csv: (r: any) => r.productCount ?? 0 },
        { key: 'low', title: 'کم‌موجودی', sortVal: (r: any) => r.lowStockCount, render: (r: any) => faNum(r.lowStockCount ?? 0), csv: (r: any) => r.lowStockCount ?? 0 },
        { key: 'value', title: 'ارزش موجودی', className: 'num-cell', sortVal: (r: any) => r.stockValueRials, render: (r: any) => money(r.stockValueRials ?? 0), csv: (r: any) => rialsToToman(r.stockValueRials ?? 0) },
        { key: 'sales', title: 'فروش', className: 'num-cell', sortVal: (r: any) => r.salesRials, render: (r: any) => money(r.salesRials ?? 0), csv: (r: any) => rialsToToman(r.salesRials ?? 0) },
        { key: 'profit', title: 'سود ناخالص', className: 'num-cell', sortVal: (r: any) => r.profitRials, render: (r: any) => money(r.profitRials ?? 0), csv: (r: any) => rialsToToman(r.profitRials ?? 0) },
      ] };
      case 'purchase-by-supplier': return { rows: arr, empty: 'خریدی در این بازه نیست', cols: [
        { key: 'name', title: 'تأمین‌کننده', sortVal: (r: any) => r.name,
          render: (r: any) => <button className="btn ghost" onClick={() => openReport('supplier-statement', r.id)}>{r.name}</button>,
          csv: (r: any) => r.name },
        { key: 'docs', title: 'تعداد فاکتور', sortVal: (r: any) => r.docs, render: (r: any) => faNum(r.docs), csv: (r: any) => r.docs },
        { key: 'total', title: 'جمع خرید', className: 'num-cell', sortVal: (r: any) => r.total,
          render: (r: any) => <button className="btn ghost" onClick={() => openReport('purchase-invoices')}>{money(r.total)}</button>,
          csv: (r: any) => rialsToToman(r.total) },
      ] };
      case 'purchase-by-product': return { rows: arr, empty: 'خریدی در این بازه نیست', cols: [
        { key: 'name', title: 'کالا', sortVal: (r: any) => r.name,
          render: (r: any) => <button className="btn ghost" onClick={() => openReport('kardex', r.id)}>{r.name}</button>, csv: (r: any) => r.name },
        { key: 'qty', title: 'مقدار خرید', sortVal: (r: any) => r.qty, render: (r: any) => faNum(r.qty), csv: (r: any) => r.qty },
        { key: 'net', title: 'بهای تمام‌شده', className: 'num-cell', sortVal: (r: any) => r.net, render: (r: any) => money(r.net), csv: (r: any) => rialsToToman(r.net) },
        { key: 'vat', title: 'مالیات', className: 'num-cell', render: (r: any) => r.vat ? money(r.vat) : '—', csv: (r: any) => rialsToToman(r.vat ?? 0) },
      ] };
      case 'price-compare': return { rows: [...arr].reverse().map((r: any, i: number) => ({ ...r, id: i })),
        empty: 'سابقه خریدی نیست', cols: [
        { key: 'date', title: 'تاریخ', sortVal: (r: any) => r.date_iso, render: (r: any) => toShamsi(r.date_iso), csv: (r: any) => toShamsi(r.date_iso) },
        { key: 'product', title: 'کالا', render: (r: any) => <button className="btn ghost" onClick={() => openReport('kardex', r.product_id)}>{r.product_name}</button>, csv: (r: any) => r.product_name },
        { key: 'supplier', title: 'تأمین‌کننده', render: (r: any) => r.supplier_name ?? '—', csv: (r: any) => r.supplier_name ?? '' },
        { key: 'price', title: 'قیمت واحد خرید', className: 'num-cell', sortVal: (r: any) => r.unit_price_rials,
          render: (r: any) => money(r.unit_price_rials), csv: (r: any) => rialsToToman(r.unit_price_rials) },
        { key: 'doc', title: 'فاکتور', render: (r: any) => faNum(r.doc_number), csv: (r: any) => r.doc_number },
      ] };
      case 'purchase-returns': return { rows: arr, empty: 'برگشت از خریدی در این بازه نیست', cols: [
        { key: 'doc', title: 'سند', render: (r: any) => docBtn(r), csv: (r: any) => r.doc_number },
        { key: 'date', title: 'تاریخ', sortVal: (r: any) => r.date_iso, render: (r: any) => toShamsi(r.date_iso), csv: (r: any) => toShamsi(r.date_iso) },
        { key: 'party', title: 'تأمین‌کننده', render: (r: any) => r.party_name ?? '—', csv: (r: any) => r.party_name ?? '' },
        { key: 'total', title: 'مبلغ برگشت', className: 'num-cell', sortVal: (r: any) => r.total_rials, render: (r: any) => money(r.total_rials), csv: (r: any) => rialsToToman(r.total_rials) },
      ] };
      case 'supplier-balances': case 'total-debt': return { rows: arr, empty: 'تأمین‌کننده‌ای ثبت نشده است',
        summary: `بدهی کل به تأمین‌کنندگان: ${money(arr.reduce((a: number, r: any) => a + Math.max(0, r.balanceRials), 0))}`,
        cols: [
        { key: 'name', title: 'تأمین‌کننده', sortVal: (r: any) => r.name,
          render: (r: any) => <button className="btn ghost" onClick={() => openReport('supplier-statement', r.id)}>{r.name}</button>, csv: (r: any) => r.name },
        { key: 'bal', title: 'مانده حساب (بدهی ما)', className: 'num-cell', sortVal: (r: any) => r.balanceRials,
          render: (r: any) => <strong>{money(r.balanceRials)}</strong>, csv: (r: any) => rialsToToman(r.balanceRials) },
        { key: 'unsettled', title: 'فاکتور تسویه‌نشده', render: (r: any) => r.unsettledCount
          ? <button className="btn ghost" onClick={() => openReport('unsettled')}>{faNum(r.unsettledCount)} فاکتور — {money(r.unsettledRials)}</button> : '—',
          csv: (r: any) => r.unsettledCount },
        { key: 'overdue', title: 'معوق', render: (r: any) => r.overdueCount
          ? <Badge kind="bad">{faNum(r.overdueCount)} فاکتور — {money(r.overdueRials)}</Badge> : '—', csv: (r: any) => r.overdueCount },
      ] };
      case 'unsettled': return { rows: arr, empty: 'فاکتور تسویه‌نشده‌ای نیست', cols: [
        { key: 'doc', title: 'فاکتور خرید', render: (r: any) => docBtn(r, faNum(r.doc_number)), csv: (r: any) => r.doc_number },
        { key: 'party', title: 'تأمین‌کننده', render: (r: any) => <button className="btn ghost" onClick={() => openReport('supplier-statement', r.party_id)}>{r.party_name ?? '—'}</button>, csv: (r: any) => r.party_name ?? '' },
        { key: 'date', title: 'تاریخ', render: (r: any) => toShamsi(r.date_iso), csv: (r: any) => toShamsi(r.date_iso) },
        { key: 'due', title: 'سررسید', sortVal: (r: any) => r.due_date_iso ?? '', render: (r: any) => r.due_date_iso ? toShamsi(r.due_date_iso) : '—', csv: (r: any) => r.due_date_iso ? toShamsi(r.due_date_iso) : '' },
        { key: 'total', title: 'مبلغ کل', className: 'num-cell', render: (r: any) => money(r.totalRials ?? r.total_rials), csv: (r: any) => rialsToToman(r.total_rials) },
        { key: 'bal', title: 'مانده', className: 'num-cell', sortVal: (r: any) => r.balanceRials, render: (r: any) => <strong>{money(r.balanceRials)}</strong>, csv: (r: any) => rialsToToman(r.balanceRials) },
        { key: 'st', title: 'وضعیت', render: (r: any) => payBadge(r.status, r.overdue), csv: (r: any) => r.overdue ? 'معوق' : PAY_STATUS_FA[r.status] ?? '' },
      ] };
      case 'payments': return { rows: data.rows, empty: 'پرداختی در این بازه نیست',
        summary: `دریافتی از مشتری: ${money(data.totalInRials)} — پرداختی به تأمین‌کننده: ${money(data.totalOutRials)}`,
        cols: [
        { key: 'date', title: 'تاریخ', sortVal: (r: any) => r.date_iso, render: (r: any) => toShamsi(r.date_iso), csv: (r: any) => toShamsi(r.date_iso) },
        { key: 'party', title: 'طرف حساب', render: (r: any) => r.party_name ?? 'هزینه', csv: (r: any) => r.party_name ?? 'هزینه' },
        { key: 'type', title: 'نوع', render: (r: any) => r.party_type === 'customer' ? 'دریافت' : 'پرداخت', csv: (r: any) => r.party_type === 'customer' ? 'دریافت' : 'پرداخت' },
        { key: 'method', title: 'روش', render: (r: any) => METHOD_FA[r.method] ?? r.method, csv: (r: any) => METHOD_FA[r.method] ?? r.method },
        { key: 'doc', title: 'سند', render: (r: any) => r.document_id ? docBtn({ id: r.document_id }, faNum(r.doc_number ?? '')) : '—', csv: (r: any) => r.doc_number ?? '' },
        { key: 'amount', title: 'مبلغ', className: 'num-cell', sortVal: (r: any) => r.amount_rials, render: (r: any) => money(r.amount_rials), csv: (r: any) => rialsToToman(r.amount_rials) },
      ] };
      case 'cheques-all': case 'cheque-due': case 'cheque-bounced': {
        const rows = chequeReportRows(key, data);
        return { rows, empty: 'چکی نیست',
          summary: key === 'cheque-due' && data.dash
            ? `امروز ${faNum(data.dash.today.count)} چک ${money(data.dash.today.totalRials)} — ۷ روز آینده ${faNum(data.dash.next7.count)} چک ${money(data.dash.next7.totalRials)} — ۳۰ روز آینده ${faNum(data.dash.next30.count)} چک ${money(data.dash.next30.totalRials)} — معوق ${faNum(data.dash.overdue.count)} چک ${money(data.dash.overdue.totalRials)}` : undefined,
          cols: [
          { key: 'num', title: 'شماره چک', render: (c: any) => <button className="btn ghost" onClick={() => openReport('cheque-history', c.id)}>{c.cheque_number}</button>, csv: (c: any) => c.cheque_number },
          { key: 'dir', title: 'نوع', render: (c: any) => c.direction === 'receivable' ? 'دریافتی' : 'پرداختی', csv: (c: any) => c.direction === 'receivable' ? 'دریافتی' : 'پرداختی' },
          { key: 'sayad', title: 'صیادی', render: (c: any) => c.sayad_id ?? '—', csv: (c: any) => c.sayad_id ?? '' },
          { key: 'due', title: 'سررسید', sortVal: (c: any) => c.due_date_iso, render: (c: any) => toShamsi(c.due_date_iso), csv: (c: any) => toShamsi(c.due_date_iso) },
          { key: 'amount', title: 'مبلغ', className: 'num-cell', sortVal: (c: any) => c.amount_rials, render: (c: any) => money(c.amount_rials), csv: (c: any) => rialsToToman(c.amount_rials) },
          { key: 'status', title: 'وضعیت', render: (c: any) => <Badge kind={c.status === 'bounced' ? 'bad' : ['paid', 'collected'].includes(c.status) ? 'ok' : 'warn'}>
            {CHEQUE_STATUS_FA[c.status] ?? c.status}{c.bounce_reason ? `: ${c.bounce_reason}` : ''}</Badge>, csv: (c: any) => CHEQUE_STATUS_FA[c.status] ?? c.status },
        ] };
      }
      case 'cheque-monthly': return { rows: arr.map((r: any, i: number) => ({ ...r, id: i })), empty: 'تعهد چکی آینده‌ای نیست', cols: [
        { key: 'month', title: 'ماه سررسید', render: (r: any) => toShamsi(r.month + '-01').slice(0, 7), csv: (r: any) => toShamsi(r.month + '-01').slice(0, 7) },
        { key: 'dir', title: 'نوع', render: (r: any) => r.direction === 'payable' ? 'پرداختی' : 'دریافتی', csv: (r: any) => r.direction === 'payable' ? 'پرداختی' : 'دریافتی' },
        { key: 'n', title: 'تعداد', render: (r: any) => faNum(r.count), csv: (r: any) => r.count },
        { key: 'total', title: 'جمع تعهد', className: 'num-cell', render: (r: any) => money(r.totalRials), csv: (r: any) => rialsToToman(r.totalRials) },
      ] };
      case 'cheque-history': return { rows: data.rows, empty: 'رویدادی برای این چک ثبت نشده است', cols: [
        { key: 'date', title: 'تاریخ', render: (e: any) => toShamsi(e.date_iso), csv: (e: any) => toShamsi(e.date_iso) },
        { key: 'event', title: 'رویداد', render: (e: any) => CHEQUE_STATUS_FA[e.to_status] ?? e.event_type, csv: (e: any) => CHEQUE_STATUS_FA[e.to_status] ?? e.event_type },
        { key: 'from', title: 'از وضعیت', render: (e: any) => e.from_status ? CHEQUE_STATUS_FA[e.from_status] ?? e.from_status : '—', csv: (e: any) => e.from_status ?? '' },
        { key: 'reason', title: 'علت / توضیح', render: (e: any) => e.reason ?? e.note ?? '—', csv: (e: any) => e.reason ?? e.note ?? '' },
        { key: 'doc', title: 'سند', render: (e: any) => e.document_id ? docBtn({ id: e.document_id }, 'مشاهده سند') : '—', csv: (e: any) => e.document_id ?? '' },
      ] };
      case 'stock': case 'inventory-value': return { rows: data.rows, empty: 'کالایی ثبت نشده است',
        summary: `ارزش کل موجودی (میانگین موزون): ${money(data.totalRials)}`, cols: [
        { key: 'name', title: 'کالا', sortVal: (r: any) => r.name,
          render: (r: any) => <button className="btn ghost" onClick={() => openReport('kardex', r.id)}>{r.name}</button>, csv: (r: any) => r.name },
        { key: 'stock', title: 'موجودی فعلی', sortVal: (r: any) => r.stockQty, render: (r: any) => formatQty(r.stockQty, r.unit), csv: (r: any) => r.stockQty },
        { key: 'min', title: 'حداقل موجودی', render: (r: any) => faNum(r.minStock), csv: (r: any) => r.minStock },
        { key: 'value', title: 'ارزش موجودی', className: 'num-cell', sortVal: (r: any) => r.valueRials, render: (r: any) => money(r.valueRials), csv: (r: any) => rialsToToman(r.valueRials) },
      ] };
      case 'kardex': return { rows: data.rows, empty: 'حرکتی برای این کالا در این بازه نیست',
        summary: `${data.product.name} — موجودی فعلی ${formatQty(data.closingQty, data.product.unit)} — ارزش ${money(data.valueRials)}`,
        cols: [
        { key: 'date', title: 'تاریخ', sortVal: (r: any) => r.date_iso, render: (r: any) => toShamsi(r.date_iso), csv: (r: any) => toShamsi(r.date_iso) },
        { key: 'doc', title: 'سند', render: (r: any) => docBtn({ id: r.document_id }, `${DOC_FA[r.doc_type] ?? r.doc_type} ${faNum(r.doc_number)}`), csv: (r: any) => `${r.doc_type} ${r.doc_number}` },
        { key: 'party', title: 'طرف حساب', render: (r: any) => r.party_name ?? '—', csv: (r: any) => r.party_name ?? '' },
        { key: 'in', title: 'ورود', render: (r: any) => r.qty > 0 ? formatQty(r.qty, data.product.unit) : '—', csv: (r: any) => r.qty > 0 ? r.qty : 0 },
        { key: 'out', title: 'خروج', render: (r: any) => r.qty < 0 ? formatQty(-r.qty, data.product.unit) : '—', csv: (r: any) => r.qty < 0 ? -r.qty : 0 },
        { key: 'running', title: 'موجودی بعد از حرکت', render: (r: any) => formatQty(r.runningQty, data.product.unit), csv: (r: any) => r.runningQty },
        { key: 'amount', title: 'مبلغ حرکت', className: 'num-cell', render: (r: any) => money(Math.abs(r.amount_rials)), csv: (r: any) => rialsToToman(Math.abs(r.amount_rials)) },
      ] };
      case 'reorder': return { rows: arr.map((r: any) => ({ ...r, id: r.productId })), empty: 'کالای زیر حداقل موجودی نیست', cols: [
        { key: 'name', title: 'کالا', render: (r: any) => <button className="btn ghost" onClick={() => openReport('kardex', r.productId)}>{r.name}</button>, csv: (r: any) => r.name },
        { key: 'stock', title: 'موجودی', render: (r: any) => <Badge kind="warn">{formatQty(r.stockQty, r.unit)}</Badge>, csv: (r: any) => r.stockQty },
        { key: 'sug', title: 'پیشنهاد سفارش', render: (r: any) => formatQty(r.suggestedQty, r.unit), csv: (r: any) => r.suggestedQty },
        { key: 'sup', title: 'تأمین‌کننده ترجیحی', render: (r: any) => r.preferredSupplierName ?? '—', csv: (r: any) => r.preferredSupplierName ?? '' },
        { key: 'price', title: 'آخرین قیمت خرید', className: 'num-cell', render: (r: any) => r.lastPurchasePriceRials ? money(r.lastPurchasePriceRials) : '—', csv: (r: any) => rialsToToman(r.lastPurchasePriceRials ?? 0) },
      ] };
      case 'waste': {
        const rows = [...data.adjustments, ...data.wasteDocs];
        return { rows, empty: 'ضایعات یا تعدیلی در این بازه ثبت نشده است',
          summary: `ضایعات و کسری انبار: ${money(data.waste.wasteRials)} — مغایرت‌های دریافتی: ${faNum(asArray(data?.discrepancies).length)} مورد`,
          cols: [
          { key: 'doc', title: 'سند', render: (r: any) => docBtn(r), csv: (r: any) => r.doc_number },
          { key: 'date', title: 'تاریخ', render: (r: any) => toShamsi(r.date_iso), csv: (r: any) => toShamsi(r.date_iso) },
          { key: 'type', title: 'نوع', render: (r: any) => DOC_FA[r.doc_type] ?? r.doc_type, csv: (r: any) => DOC_FA[r.doc_type] ?? r.doc_type },
          { key: 'note', title: 'علت', render: (r: any) => r.note ?? '—', csv: (r: any) => r.note ?? '' },
          { key: 'total', title: 'مبلغ', className: 'num-cell', render: (r: any) => money(r.total_rials), csv: (r: any) => rialsToToman(r.total_rials) },
        ] };
      }
      case 'stale': return { rows: arr, empty: `کالای راکدی با این معیار نیست`, cols: [
        { key: 'name', title: 'کالا', render: (r: any) => <button className="btn ghost" onClick={() => openReport('kardex', r.id)}>{r.name}</button>, csv: (r: any) => r.name },
        { key: 'stock', title: 'موجودی', render: (r: any) => formatQty(r.stockQty, r.unit), csv: (r: any) => r.stockQty },
        { key: 'value', title: 'ارزش خوابیده', className: 'num-cell', sortVal: (r: any) => r.valueRials, render: (r: any) => money(r.valueRials), csv: (r: any) => rialsToToman(r.valueRials) },
        { key: 'last', title: 'آخرین فروش', render: (r: any) => r.lastSaleIso ? `${toShamsi(r.lastSaleIso)} (${faNum(r.daysSinceSale)} روز پیش)` : 'هرگز فروخته نشده', csv: (r: any) => r.lastSaleIso ?? '' },
      ] };
      case 'sales-period': return { rows: arr.map((r: any, i: number) => ({ ...r, id: i })), empty: 'فروشی در این بازه نیست',
        summary: 'فروش اینترنتی پس از فعال شدن همگام‌سازی سایت در ستون سایت می‌آید؛ فعلاً همه فروش حضوری است.',
        cols: [
        { key: 'period', title: extra.granularity === 'month' ? 'ماه' : 'روز', sortVal: (r: any) => r.period,
          render: (r: any) => extra.granularity === 'month' ? toShamsi(r.period + '-01').slice(0, 7) : toShamsi(r.period),
          csv: (r: any) => r.period },
        { key: 'docs', title: 'تعداد فاکتور', render: (r: any) => faNum(r.docs), csv: (r: any) => r.docs },
        { key: 'store', title: 'فروش فروشگاه', className: 'num-cell', sortVal: (r: any) => r.storeRials, render: (r: any) => money(r.storeRials), csv: (r: any) => rialsToToman(r.storeRials) },
        { key: 'site', title: 'فروش سایت', className: 'num-cell', render: (r: any) => money(r.siteRials), csv: (r: any) => rialsToToman(r.siteRials) },
        { key: 'profit', title: 'سود ناخالص', className: 'num-cell', sortVal: (r: any) => r.profitRials, render: (r: any) => money(r.profitRials), csv: (r: any) => rialsToToman(r.profitRials) },
      ] };
      case 'profit': case 'best-low-margin': {
        const rows = key === 'best-low-margin'
          ? [...arr].sort((a: any, b: any) => a.marginBp - b.marginBp) : arr;
        return { rows: rows.map((r: any, i: number) => ({ ...r, id: r.id ?? i })), empty: 'فروشی در این بازه نیست', cols: [
          { key: 'name', title: extra.groupBy === 'category' && key === 'profit' ? 'دسته‌بندی' : 'کالا', sortVal: (r: any) => r.name,
            render: (r: any) => r.id && key !== 'profit' || r.id ? <button className="btn ghost" onClick={() => r.id && openReport('kardex', r.id)}>{r.name}</button> : r.name,
            csv: (r: any) => r.name },
          { key: 'qty', title: 'مقدار فروش', sortVal: (r: any) => r.qty, render: (r: any) => r.unit ? formatQty(r.qty, r.unit) : faNum(r.qty), csv: (r: any) => r.qty },
          { key: 'net', title: 'فروش خالص', className: 'num-cell', sortVal: (r: any) => r.netRials, render: (r: any) => money(r.netRials), csv: (r: any) => rialsToToman(r.netRials) },
          { key: 'cost', title: 'بهای تمام‌شده', className: 'num-cell', render: (r: any) => money(r.costRials), csv: (r: any) => rialsToToman(r.costRials) },
          { key: 'profit', title: 'سود ناخالص', className: 'num-cell', sortVal: (r: any) => r.profitRials, render: (r: any) => money(r.profitRials), csv: (r: any) => rialsToToman(r.profitRials) },
          { key: 'margin', title: 'حاشیه سود', sortVal: (r: any) => r.marginBp,
            render: (r: any) => <Badge kind={r.marginBp < 1500 ? 'bad' : r.marginBp < 3000 ? 'warn' : 'ok'}>{pct(r.marginBp)}</Badge>,
            csv: (r: any) => r.marginBp / 100 },
        ] };
      }
      case 'cashflow': return { rows: arr.map((r: any, i: number) => ({ ...r, id: i })), empty: 'جریان نقدی در این بازه نیست', cols: [
        { key: 'month', title: 'ماه', sortVal: (r: any) => r.month, render: (r: any) => toShamsi(r.month + '-01').slice(0, 7), csv: (r: any) => r.month },
        { key: 'in', title: 'ورودی', className: 'num-cell', render: (r: any) => money(r.inflowRials), csv: (r: any) => rialsToToman(r.inflowRials) },
        { key: 'out', title: 'خروجی', className: 'num-cell', render: (r: any) => money(r.outflowRials), csv: (r: any) => rialsToToman(r.outflowRials) },
        { key: 'net', title: 'خالص', className: 'num-cell', sortVal: (r: any) => r.netRials,
          render: (r: any) => <strong>{money(r.netRials)}</strong>, csv: (r: any) => rialsToToman(r.netRials) },
      ] };
      case 'vat': return { rows: [
          { id: 1, title: 'مالیات خرید (اعتبار)', docs: data.purchaseDocs, vat: data.purchaseVatRials },
          { id: 2, title: 'مالیات فروش', docs: data.saleDocs, vat: data.saleVatRials },
          { id: 3, title: 'مالیات خالص قابل پرداخت', docs: null, vat: data.netVatRials },
        ], empty: '', cols: [
        { key: 'title', title: 'شرح', render: (r: any) => r.title, csv: (r: any) => r.title },
        { key: 'docs', title: 'تعداد سند', render: (r: any) => r.docs === null ? '—' : faNum(r.docs), csv: (r: any) => r.docs ?? '' },
        { key: 'vat', title: 'مبلغ مالیات', className: 'num-cell', render: (r: any) => <strong>{money(r.vat)}</strong>, csv: (r: any) => rialsToToman(r.vat) },
      ] };
      case 'audit': return { rows: arr, empty: 'لاگی ثبت نشده است', cols: [
        { key: 'at', title: 'چه زمانی', sortVal: (r: any) => r.created_at,
          render: (r: any) => `${toShamsi(String(r.created_at).slice(0, 10))} ${String(r.created_at).slice(11, 16)}`, csv: (r: any) => r.created_at },
        { key: 'user', title: 'چه کسی', render: (r: any) => r.user_name ?? (r.user_id ? faNum(r.user_id) : '—'), csv: (r: any) => r.user_name ?? r.user_id ?? '' },
        { key: 'action', title: 'عملیات', render: (r: any) => AUDIT_ACTION_FA[r.action] ?? r.action, csv: (r: any) => AUDIT_ACTION_FA[r.action] ?? r.action },
        { key: 'entity', title: 'چه چیزی', render: (r: any) => `${AUDIT_ENTITY_FA[r.entity_type] ?? r.entity_type}${r.entity_id ? ' شماره ' + faNum(r.entity_id) : ''}`,
          csv: (r: any) => `${AUDIT_ENTITY_FA[r.entity_type] ?? r.entity_type} ${r.entity_id ?? ''}` },
        { key: 'field', title: 'فیلد', render: (r: any) => AUDIT_FIELD_FA[r.field] ?? r.field ?? '—', csv: (r: any) => AUDIT_FIELD_FA[r.field] ?? r.field ?? '' },
        { key: 'vals', title: 'مقدار قبلی ← بعدی', render: (r: any) => `${r.old_value ?? '—'} ← ${r.new_value ?? '—'}`, csv: (r: any) => `${r.old_value ?? ''} -> ${r.new_value ?? ''}` },
      ] };
      case 'voided': return { rows: arr, empty: 'سند ابطال‌شده‌ای نیست', cols: [
        { key: 'doc', title: 'سند', render: (r: any) => docBtn(r), csv: (r: any) => r.doc_number },
        { key: 'date', title: 'تاریخ', render: (r: any) => toShamsi(r.date_iso), csv: (r: any) => toShamsi(r.date_iso) },
        { key: 'party', title: 'طرف حساب', render: (r: any) => r.party_name ?? '—', csv: (r: any) => r.party_name ?? '' },
        { key: 'status', title: 'وضعیت', render: (r: any) => <Badge kind="bad">{DOC_STATUS_FA[r.status] ?? r.status}</Badge>, csv: (r: any) => DOC_STATUS_FA[r.status] ?? r.status },
        { key: 'reason', title: 'علت ابطال', render: (r: any) => r.void_reason ?? '—', csv: (r: any) => r.void_reason ?? '' },
        { key: 'total', title: 'مبلغ', className: 'num-cell', render: (r: any) => money(r.total_rials), csv: (r: any) => rialsToToman(r.total_rials) },
      ] };
      default: return null;
    }
  };

  const v = key === 'purchase-invoices' || key === 'supplier-statement' ? null : view();
  const exportCsv = () => {
    if (!v) return;
    downloadCsv(`pazel-report-${key}.csv`, [
      asArray(v?.cols).map((c: any) => c.title + (c.className === 'num-cell' ? ' (تومان)' : '')),
      ...asArray(v?.rows).map((r: any) => asArray(v?.cols).map((c: any) => c.csv ? c.csv(r) : '')),
    ]);
  };

  return (
    <div className="grid" style={{ gridTemplateColumns: '260px 1fr', alignItems: 'start', gap: 14 }}>
      <Card title="گزارشات" icon="chart">
        {asArray(saved).length > 0 && <div style={{ marginBottom: 12 }}>
          <h4 style={{ margin: '4px 0 8px' }}>گزارش‌های من</h4>
          {asArray(saved).map(x => <div key={x.name} className="row" style={{ justifyContent: 'space-between' }}>
            <button className="btn ghost" onClick={() => {
              setKey(x.reportKey); setParam(x.param ?? 0);
              setRange({ key: x.rangeKey, from: x.from, to: x.to });
            }}>{x.name}</button>
            <button className="icon-btn" title="حذف گزارش ذخیره‌شده" onClick={() => void removeSaved(x.name)}>
              <Icon name="trash" size={15} /></button>
          </div>)}
        </div>}
        {REPORT_GROUPS.map(g => (
          <div key={g.title} style={{ marginBottom: 10 }}>
            <h4 style={{ margin: '8px 0 6px' }}><Icon name={g.icon} size={16} /> {g.title}</h4>
            <div style={{ display: 'grid', gap: 3 }}>
              {g.items.map(([k, l]) => (
                <button key={k} className={`sub-item ${key === k ? 'active' : ''}`}
                  onClick={() => openReport(k)}><span className="sub-dot" />{l}</button>))}
            </div>
          </div>))}
      </Card>
      <div style={{ display: 'grid', gap: 14, minWidth: 0 }}>
        {key === 'purchase-invoices' ? <PurchaseInvoicesPage s={s} /> : (
          <Card title={REPORT_TITLES[key] ?? 'گزارش'} icon="chart" action={<div className="row">
            <button className="btn ghost" onClick={() => void saveCurrent()}>ذخیره در گزارش‌های من</button>
            <button className="btn ghost" disabled={!v} onClick={exportCsv}><Icon name="download" size={16} />خروجی Excel</button>
            <button className="btn ghost" onClick={() => void exportPdf(`pazel-report-${key}`).then(p => p && s.toast('PDF گزارش ذخیره شد')).catch((e: any) => s.toast(e.message, 'err'))}><Icon name="print" size={16} />خروجی PDF</button>
          </div>}>
            <p className="muted" style={{ marginBottom: 10 }}>{DOC_HELP}</p>
        <DateFilter value={range} onChange={setRange} />
            <div className="row" style={{ margin: '12px 0', flexWrap: 'wrap' }}>
              {(key === 'supplier-statement' || key === 'price-compare') && (
                <Field label={key === 'supplier-statement' ? 'تأمین‌کننده' : 'کالا (اختیاری)'}>
                  <select className="input" style={{ minWidth: 220 }} value={param} onChange={e => setParam(+e.target.value)}>
                    <option value={0}>{key === 'supplier-statement' ? 'انتخاب تأمین‌کننده…' : 'همه کالاها'}</option>
                    {asArray(key === 'supplier-statement' ? s?.suppliers : s?.products).map((x: any) =>
                      <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select></Field>)}
              {(key === 'kardex') && (
                <Field label="کالا"><select className="input" style={{ minWidth: 220 }} value={param}
                  onChange={e => setParam(+e.target.value)}>
                  <option value={0}>انتخاب کالا…</option>
                  {asArray(s?.products).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select></Field>)}
              {key === 'cheque-history' && (
                <Field label="چک"><select className="input" style={{ minWidth: 260 }} value={param}
                  onChange={e => setParam(+e.target.value)}>
                  <option value={0}>انتخاب چک…</option>
                  {asArray(s?.cheques).map((c: any) => <option key={c.id} value={c.id}>
                    {c.direction === 'receivable' ? 'دریافتی' : 'پرداختی'} {c.cheque_number} — {faMoney(c.amount_rials)} — {toShamsi(c.due_date_iso)}</option>)}
                </select></Field>)}
              {key === 'cheques-all' && (
                <div className="tabs">
                  {([['all', 'همه'], ['payable', 'پرداختنی'], ['receivable', 'دریافتی']] as const).map(([k, l]) =>
                    <button key={k} className={extra.chequeDir === k ? 'active' : ''}
                      onClick={() => setExtra({ ...extra, chequeDir: k })}>{l}</button>)}
                </div>)}
              {key === 'sales-period' && (
                <div className="tabs">
                  {([['day', 'روزانه'], ['month', 'ماهانه']] as const).map(([k, l]) =>
                    <button key={k} className={extra.granularity === k ? 'active' : ''}
                      onClick={() => setExtra({ ...extra, granularity: k })}>{l}</button>)}
                </div>)}
              {key === 'profit' && (
                <div className="tabs">
                  {([['product', 'به تفکیک کالا'], ['category', 'به تفکیک دسته']] as const).map(([k, l]) =>
                    <button key={k} className={extra.groupBy === k ? 'active' : ''}
                      onClick={() => setExtra({ ...extra, groupBy: k })}>{l}</button>)}
                </div>)}
              {key === 'stale' && (
                <Field label="بدون فروش در چند روز؟"><input className="input num" type="number" style={{ maxWidth: 120 }}
                  value={extra.staleDays} onChange={e => setExtra({ ...extra, staleDays: Math.max(1, +e.target.value || 60) })} /></Field>)}
            </div>
            {loading ? <p className="muted">در حال بارگذاری گزارش…</p>
              : key === 'supplier-statement' ? (data ? (
                <div>
                  <div className="summary-line"><span>تأمین‌کننده</span><strong>{data.supplier?.name}</strong></div>
                  <div className="summary-line"><span>مانده حساب (بدهی ما)</span><strong>{money(data.balanceRials)}</strong></div>
                  <h4 style={{ margin: '14px 0 8px' }}>کارنامه حساب</h4>
                  <DataTable rows={asArray(data?.statement).map((r: any, i: number) => ({ ...r, id: i }))} emptyText="گردشی ثبت نشده است" cols={[
                    { key: 'date', title: 'تاریخ', render: (r: any) => toShamsi(r.date_iso) },
                    { key: 'desc', title: 'شرح', render: (r: any) => r.description },
                    { key: 'doc', title: 'سند', render: (r: any) => r.document_id ? docBtn({ id: r.document_id }, faNum(r.doc_number ?? '')) : '—' },
                    { key: 'debit', title: 'بدهکار', className: 'num-cell', render: (r: any) => r.debit_rials ? money(r.debit_rials) : '—' },
                    { key: 'credit', title: 'بستانکار', className: 'num-cell', render: (r: any) => r.credit_rials ? money(r.credit_rials) : '—' },
                    { key: 'bal', title: 'مانده', className: 'num-cell', render: (r: any) => money(r.balance) },
                  ]} />
                  <h4 style={{ margin: '14px 0 8px' }}>خریدها</h4>
                  <DataTable rows={asArray(data?.purchases)} emptyText="خریدی از این تأمین‌کننده نیست" cols={[
                    { key: 'doc', title: 'فاکتور خرید', render: (r: any) => docBtn(r, faNum(r.doc_number)) },
                    { key: 'date', title: 'تاریخ', render: (r: any) => toShamsi(r.date_iso) },
                    { key: 'total', title: 'مبلغ کل', className: 'num-cell', render: (r: any) => money(r.total_rials) },
                    { key: 'bal', title: 'مانده', className: 'num-cell', render: (r: any) => money(Math.max(0, r.balance.balanceRials)) },
                    { key: 'st', title: 'تسویه', render: (r: any) => payBadge(r.balance.status) },
                  ]} />
                  <h4 style={{ margin: '14px 0 8px' }}>پرداخت‌ها و چک‌ها</h4>
                  <p className="muted">پرداخت‌ها: {asArray(data?.payments).length ? asArray(data?.payments).map((p: any) =>
                    `${toShamsi(p.date_iso)} ${METHOD_FA[p.method] ?? p.method} ${money(p.amount_rials)}`).join(' — ') : '—'}</p>
                  <p className="muted">چک‌ها: {asArray(data?.cheques).length ? asArray(data?.cheques).map((c: any) =>
                    `${c.cheque_number} ${money(c.amount_rials)} سررسید ${toShamsi(c.due_date_iso)} (${CHEQUE_STATUS_FA[c.status] ?? c.status})`).join(' — ') : '—'}</p>
                </div>) : <Empty text="تأمین‌کننده را انتخاب کنید تا کارنامه‌اش بیاید" />)
              : v ? <>
                  {v.summary && <p className="chip" style={{ marginBottom: 10 }}>{v.summary}</p>}
                  <DataTable rows={asArray(v?.rows)} emptyText={v.empty} cols={asArray(v?.cols)}
                    onRowDoubleClick={(r: any) => { if (r.document_id || r.doc_type) setDetailId(r.id ?? r.document_id); }} />
                </>
              : <Empty text={key === 'kardex' ? 'کالا را انتخاب کنید تا کارتکسش بیاید'
                  : key === 'cheque-history' ? 'چک را انتخاب کنید تا گردشش بیاید' : 'داده‌ای برای این گزارش نیست'} />}
          </Card>)}
      </div>
      {detailId > 0 && <DocDetailModal s={s} docId={detailId} onClose={() => setDetailId(0)} />}
    </div>
  );
}
