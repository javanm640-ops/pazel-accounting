import { useEffect, useState } from 'react';
import { api, asArray, downloadCsv, faMoney, faNum, rialsToToman, todayIso, type Store } from '../api';
import { Badge, Card, Confirm, DataTable, Empty, Field, Icon, Modal, MoneyInput, SearchBox } from '../ui';
import { ShamsiDatePicker } from '../ShamsiDatePicker';
import { formatQty, toShamsi } from '../../shared/format';
import { normalizeChequeDashboard } from '../../shared/reportRows';

const STATUS_FA: Record<string, string> = {
  issued: 'صادرشده / در انتظار', paid: 'پاس‌شده', bounced: 'برگشتی', cancelled: 'باطل‌شده', lost: 'مفقود',
  received: 'در جریان', deposited: 'خوابانده‌شده به بانک', collected: 'وصول‌شده', endorsed: 'خرج‌شده',
};
const partyName = (s: Store, c: any) =>
  c.payee_type === 'customer' ? s.customers.find(x => x.id === c.payee_id)?.name
    : s.suppliers.find(x => x.id === c.payee_id)?.name;

/** یادآوری‌های شروع برنامه + پیشنهاد قیمت در داشبورد */
export function RemindersCard({ s }: { s: Store }) {
  const [rem, setRem] = useState<any>(null);
  useEffect(() => { api().startupReminders().then((d: any) => setRem(d ? { invoices: asArray(d.invoices), overdueInvoices: asArray(d.overdueInvoices), cheques: asArray(d.cheques), overdueCheques: asArray(d.overdueCheques), priceSuggestions: asArray(d.priceSuggestions), reminderDays: d.reminderDays ?? 3 } : null)).catch(() => setRem(null)); }, [s.documents, s.cheques]);
  if (!rem) return null;
  const has = rem.invoices.length || rem.cheques.length || rem.priceSuggestions.length;
  if (!has) return null;
  return (
    <Card title="یادآوری‌ها" icon="alert">
      {rem.overdueInvoices.length > 0 && <p><Badge kind="bad">{faNum(rem.overdueInvoices.length)} فاکتور خرید معوق</Badge>{' '}
        {rem.overdueInvoices.slice(0, 3).map((i: any) => `${i.party_name ?? ''} ${faMoney(i.balanceRials)}`).join('، ')}</p>}
      {rem.invoices.length > rem.overdueInvoices.length &&
        <p><Badge kind="warn">{faNum(rem.invoices.length - rem.overdueInvoices.length)} فاکتور نزدیک سررسید</Badge></p>}
      {rem.cheques.length > 0 && <p><Badge kind={rem.overdueCheques.length ? 'bad' : 'warn'}>
        {faNum(rem.cheques.length)} چک تا {faNum(rem.reminderDays)} روز آینده / معوق</Badge>{' '}
        <button className="btn ghost" onClick={() => s.go('cheques')}>مشاهده چک‌ها</button></p>}
      {rem.priceSuggestions.map((p: any) => (
        <div key={p.id} className="summary-line">
          <span>پیشنهاد قیمت {p.product_name}: فروشگاه {faMoney(p.old_store_price_rials)} ← {faMoney(p.new_store_price_rials)} ({p.reason})</span>
          <span className="row">
            <button className="btn ghost" onClick={() => void s.act(() => api().decidePriceSuggestion(p.id, true), 'قیمت جدید اعمال شد')}>تأیید</button>
            <button className="btn ghost danger" onClick={() => void s.act(() => api().decidePriceSuggestion(p.id, false), 'پیشنهاد رد شد')}>رد</button>
          </span>
        </div>))}
    </Card>
  );
}

/** مدیریت کامل چک: پرداختی و دریافتی، دسته‌چک، بانک‌ها، داشبورد و تقویم سررسید */
export function ChequesFullPage({ s, intent }: { s: Store; intent?: { type: string; nonce: number } | null }) {
  const [tab, setTab] = useState<'payable' | 'receivable' | 'books' | 'banks'>('payable');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('all');
  const [dash, setDash] = useState<any>(null);
  const [monthly, setMonthly] = useState<any[]>([]);
  const [books, setBooks] = useState<any[]>([]);
  const [leaves, setLeaves] = useState<any[]>([]);
  const [banks, setBanks] = useState<any[]>([]);
  const [form, setForm] = useState<null | 'payable' | 'receivable' | 'book' | 'bank' | 'account'>(null);
  const [events, setEvents] = useState<{ cheque: any; rows: any[] } | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; fn: () => Promise<any>; ok: string } | null>(null);
  const [f, setF] = useState<any>({ bankId: 1, number: '', amount: 0, due: '', partyId: 0, sayad: '', purpose: '', beneficiary: '', attachment: '', leafId: 0, series: '', first: '', last: '', name: '', branch: '', accountNumber: '', iban: '', holder: '', reason: '' });
  const reload = () => {
    api().chequeDashboard().then((d: any) => setDash(normalizeChequeDashboard(d))).catch(() => {});
    api().chequeMonthlyCommitments().then(setMonthly).catch(() => {});
    api().listChequeBooks().then(setBooks).catch(() => {});
    api().listChequeLeaves().then(setLeaves).catch(() => {});
    api().listBanks(true).then(setBanks).catch(() => {});
  };
  useEffect(reload, [s.cheques]);
  useEffect(() => { if (intent?.type === 'new-cheque') setForm('payable'); }, [intent]);
  const rows = s.cheques.filter((c: any) => (c.direction ?? 'payable') === tab
    && (status === 'all' || c.status === status)
    && (!q.trim() || c.cheque_number.includes(q.trim()) || (c.sayad_id ?? '').includes(q.trim()) || (partyName(s, c) ?? '').includes(q.trim())));
  const badge = (c: any) => {
    if (['paid', 'collected'].includes(c.status)) return <Badge kind="ok">{STATUS_FA[c.status]}</Badge>;
    if (c.status === 'bounced') return <Badge kind="bad">برگشتی{c.bounce_reason ? `: ${c.bounce_reason}` : ''}</Badge>;
    if (['cancelled', 'lost'].includes(c.status)) return <Badge kind="bad">{STATUS_FA[c.status]}</Badge>;
    if (c.due_date_iso < todayIso()) return <Badge kind="bad">سررسید گذشته</Badge>;
    const soon = c.due_date_iso <= new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    return <Badge kind={soon ? 'warn' : c.direction === 'receivable' ? 'receivable' : 'final'}>{STATUS_FA[c.status] ?? c.status}</Badge>;
  };
  const ask = (text: string, fn: () => Promise<any>, ok: string) => setConfirm({ text, fn, ok });
  const ops = (c: any) => {
    const btns: any[] = [];
    if (c.direction !== 'receivable' && c.status === 'issued') {
      btns.push(<button key="pay" className="btn ghost" onClick={() => ask(`چک ${c.cheque_number} پاس‌شده ثبت شود؟`, () => api().payCheque(c.id), 'چک پاس شد')}>پاس شد</button>);
      btns.push(<button key="b" className="btn ghost danger" onClick={() => { const r = prompt('علت برگشت چک؟') ?? ''; ask('چک برگشتی ثبت شود؟ بدهی به تأمین‌کننده برمی‌گردد.', () => api().bounceCheque(c.id, undefined, r), 'چک برگشتی ثبت شد'); }}>برگشت</button>);
      btns.push(<button key="c" className="btn ghost" onClick={() => ask('چک باطل شود؟ بدهی به تأمین‌کننده برمی‌گردد.', () => api().cancelCheque(c.id), 'چک باطل شد')}>ابطال</button>);
      btns.push(<button key="l" className="btn ghost" onClick={() => ask('چک مفقود ثبت شود؟', () => api().markChequeLost(c.id), 'مفقودی ثبت شد')}>مفقود</button>);
    }
    if (c.direction === 'receivable' && ['received', 'deposited'].includes(c.status)) {
      if (c.status === 'received') btns.push(<button key="d" className="btn ghost" onClick={() => void s.act(() => api().depositCheque(c.id, 1), 'به بانک خوابانده شد')}>خواباندن</button>);
      btns.push(<button key="col" className="btn ghost" onClick={() => ask('چک وصول‌شده ثبت شود؟', () => api().collectCheque(c.id), 'چک وصول شد')}>وصول</button>);
      btns.push(<button key="b" className="btn ghost danger" onClick={() => { const r = prompt('علت برگشت چک؟') ?? ''; ask('چک برگشتی ثبت شود؟ طلب از مشتری برمی‌گردد.', () => api().bounceCheque(c.id, undefined, r), 'چک برگشتی ثبت شد'); }}>برگشت</button>);
      if (c.status === 'received') btns.push(<button key="e" className="btn ghost" onClick={() => {
        const name = prompt('نام تأمین‌کننده برای خرج کردن چک؟\n' + s.suppliers.map(x => `${x.id}: ${x.name}`).join('\n'));
        const sup = s.suppliers.find(x => x.id === Number(name));
        if (sup) ask(`چک به ${sup.name} خرج شود؟`, () => api().endorseCheque(c.id, sup.id), 'چک خرج شد');
      }}>خرج کردن</button>);
    }
    btns.push(<button key="ev" className="btn ghost" onClick={async () => setEvents({ cheque: c, rows: await api().chequeEvents(c.id) })}>گردش</button>);
    return <div className="row" style={{ flexWrap: 'wrap' }}>{btns}</div>;
  };
  return (
    <div>
      {dash && <div className="grid kpi">
        {[['سررسید امروز', dash.today, '#d9a420'], ['۷ روز آینده', dash.next7, '#e8a13a'], ['۳۰ روز آینده', dash.next30, '#2563eb'], ['معوق', dash.overdue, '#c0271b']].map(([label, b, color]: any) => (
          <div key={label} className="glass kpi-card"><div className="kpi-icon" style={{ background: `linear-gradient(135deg,${color},${color}cc)` }}>
            <Icon name="cheque" size={25} /></div>
            <div><div className="label">{label}</div><div className="value">{faMoney(b.totalRials)}</div>
              <div className="sub">{faNum(b.count)} چک</div></div></div>))}
      </div>}
      <Card title="مدیریت چک" icon="cheque" action={<div className="row">
        <button className="btn ghost" onClick={() => window.print()}><Icon name="print" size={16} />چاپ لیست</button>
        <button className="btn" onClick={() => setForm('receivable')}><Icon name="plus" size={16} />چک دریافتی</button>
        <button className="btn primary" onClick={() => setForm('payable')}><Icon name="plus" size={16} />چک پرداختی</button>
      </div>}>
        <div className="row" style={{ marginBottom: 14 }}>
          <div className="tabs">
            {([['payable', 'پرداختی (صادره)'], ['receivable', 'دریافتی (مشتری)'], ['books', 'دسته‌چک‌ها'], ['banks', 'بانک‌ها و حساب‌ها']] as const)
              .map(([k, l]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}
          </div>
          {(tab === 'payable' || tab === 'receivable') && <>
            <SearchBox value={q} onChange={setQ} placeholder="شماره چک، صیادی یا نام طرف…" />
            <select className="input" style={{ maxWidth: 200 }} value={status} onChange={e => setStatus(e.target.value)}>
              <option value="all">همه وضعیت‌ها</option>
              {Object.entries(STATUS_FA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></>}
        </div>
        {(tab === 'payable' || tab === 'receivable') && <DataTable rows={rows} emptyText="چکی در این وضعیت نیست"
          rowClass={(c: any) => c.status === 'bounced' || ['cancelled', 'lost'].includes(c.status) || (c.due_date_iso < todayIso() && !['paid', 'collected'].includes(c.status)) ? 'row-overdue'
            : c.due_date_iso <= new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10) && !['paid', 'collected'].includes(c.status) ? 'row-due-soon'
            : c.direction === 'receivable' ? 'row-info' : ''} cols={[
          { key: 'num', title: 'شماره چک', render: (c: any) => <div>{c.cheque_number}{c.series ? <div className="muted">سری {c.series}</div> : null}</div> },
          { key: 'sayad', title: 'شناسه صیادی', render: (c: any) => c.sayad_id ?? '—' },
          { key: 'bank', title: 'بانک / حساب', render: (c: any) => c.bank_name ?? s.banks.find(b => b.id === c.bank_account_id)?.name ?? '—' },
          { key: 'party', title: tab === 'payable' ? 'در وجه' : 'از مشتری', render: (c: any) => c.beneficiary_name && tab === 'payable' ? c.beneficiary_name : partyName(s, c) ?? '—' },
          { key: 'purpose', title: 'بابت', render: (c: any) => c.purpose ?? '—' },
          { key: 'amount', title: 'مبلغ', className: 'num-cell', sortVal: (c: any) => c.amount_rials, render: (c: any) => faMoney(c.amount_rials) },
          { key: 'due', title: 'سررسید', sortVal: (c: any) => c.due_date_iso, render: (c: any) => toShamsi(c.due_date_iso) },
          { key: 'status', title: 'وضعیت', render: badge },
          { key: 'ops', title: 'عملیات', render: ops },
        ]} />}
        {tab === 'books' && <>
          <div className="row" style={{ marginBottom: 12 }}>
            <button className="btn primary" onClick={() => setForm('book')}><Icon name="plus" size={16} />دسته‌چک جدید</button>
            <span className="muted">صدور چک فقط از برگ سفید همین دسته‌ها ممکن است.</span>
          </div>
          <DataTable rows={books} emptyText="دسته‌چکی ثبت نشده است" cols={[
            { key: 'bank', title: 'حساب بانکی', render: (b: any) => b.bank_account_name },
            { key: 'series', title: 'سری', render: (b: any) => b.series ?? '—' },
            { key: 'range', title: 'از شماره تا شماره', render: (b: any) => `${b.first_number} تا ${b.last_number}` },
            { key: 'count', title: 'تعداد برگ', render: (b: any) => faNum(b.leaf_count) },
            { key: 'blank', title: 'برگ سفید مانده', render: (b: any) => <Badge kind={b.blank_count ? 'ok' : 'bad'}>{faNum(b.blank_count)}</Badge> },
          ]} />
          <h4 style={{ margin: '16px 0 8px' }}>برگ‌های سفید</h4>
          <DataTable rows={leaves.slice(0, 50)} emptyText="برگ سفیدی نیست" cols={[
            { key: 'num', title: 'شماره برگ', render: (l: any) => l.cheque_number },
            { key: 'series', title: 'سری', render: (l: any) => l.series ?? '—' },
            { key: 'ops', title: 'عملیات', render: (l: any) => <div className="row">
              <button className="btn ghost" onClick={() => void s.act(() => api().setLeafStatus(l.id, 'cancelled'), 'برگ باطل شد')}>ابطال برگ</button>
              <button className="btn ghost danger" onClick={() => void s.act(() => api().setLeafStatus(l.id, 'lost'), 'برگ مفقود ثبت شد')}>مفقود</button>
            </div> },
          ]} />
        </>}
        {tab === 'banks' && <>
          <div className="row" style={{ marginBottom: 12 }}>
            <button className="btn" onClick={() => setForm('account')}><Icon name="plus" size={16} />حساب بانکی ما</button>
            <button className="btn" onClick={() => setForm('bank')}><Icon name="plus" size={16} />بانک جدید</button>
          </div>
          <DataTable rows={s.banks} emptyText="حسابی نیست" cols={[
            { key: 'name', title: 'حساب ما', render: (b: any) => b.name },
            { key: 'branch', title: 'شعبه', render: (b: any) => b.branch_name ?? '—' },
            { key: 'acc', title: 'شماره حساب', render: (b: any) => b.account_number ?? '—' },
            { key: 'iban', title: 'شبا', render: (b: any) => b.iban ?? '—' },
            { key: 'holder', title: 'صاحب حساب', render: (b: any) => b.account_holder ?? '—' },
          ]} />
          <h4 style={{ margin: '16px 0 8px' }}>بانک‌های مرجع (ادغام‌شده‌ها غیرفعال‌اند)</h4>
          <DataTable rows={banks} emptyText="بانکی نیست" cols={[
            { key: 'name', title: 'بانک', render: (b: any) => b.name },
            { key: 'kind', title: 'نوع', render: (b: any) => ({ state: 'دولتی', private: 'خصوصی', qard: 'قرض‌الحسنه', credit: 'مؤسسه اعتباری' } as any)[b.kind] ?? b.kind },
            { key: 'merged', title: 'ادغام‌شده در', render: (b: any) => b.merged_into_name ?? '—' },
            { key: 'active', title: 'وضعیت', render: (b: any) => b.active ? <Badge kind="ok">فعال</Badge> : <Badge>غیرفعال</Badge> },
            { key: 'ops', title: '', render: (b: any) => <button className="btn ghost"
              onClick={() => void s.act(() => api().setBankActive(b.id, !b.active), 'وضعیت بانک تغییر کرد')}>{b.active ? 'غیرفعال کن' : 'فعال کن'}</button> },
          ]} />
        </>}
        {monthly.length > 0 && <>
          <h4 style={{ margin: '16px 0 8px' }}>تعهدات چکی آینده به تفکیک ماه</h4>
          <DataTable rows={monthly.map((m, i) => ({ ...m, id: i }))} emptyText="" cols={[
            { key: 'month', title: 'ماه سررسید', render: (m: any) => toShamsi(m.month + '-01').slice(0, 7) },
            { key: 'dir', title: 'نوع', render: (m: any) => m.direction === 'payable' ? 'پرداختی' : 'دریافتی' },
            { key: 'n', title: 'تعداد', render: (m: any) => faNum(m.count) },
            { key: 'total', title: 'جمع مبلغ', className: 'num-cell', render: (m: any) => faMoney(m.totalRials) },
          ]} /></>}
      </Card>
      {(form === 'payable' || form === 'receivable') && <Modal wide title={form === 'payable' ? 'صدور چک پرداختی' : 'ثبت چک دریافتی از مشتری'} onClose={() => setForm(null)}>
        <div style={{ display: 'grid', gap: 12 }}>
          <Field label={form === 'payable' ? 'تأمین‌کننده (گیرنده)' : 'مشتری'}>
            <select className="input" value={f.partyId} onChange={e => setF({ ...f, partyId: +e.target.value })}>
              <option value={0}>انتخاب کنید</option>
              {(form === 'payable' ? s.suppliers : s.customers).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select></Field>
          {form === 'payable' ? <>
            <Field label="حساب بانکی ما"><select className="input" value={f.bankId} onChange={e => setF({ ...f, bankId: +e.target.value })}>
              {s.banks.filter(b => b.kind === 'bank').map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
            <Field label="برگ سفید دسته‌چک (اختیاری)"><select className="input" value={f.leafId}
              onChange={e => { const leaf = leaves.find(l => l.id === +e.target.value); setF({ ...f, leafId: +e.target.value, number: leaf?.cheque_number ?? f.number, bankId: leaf?.bank_account_id ?? f.bankId }); }}>
              <option value={0}>بدون دسته‌چک — شماره دستی</option>
              {leaves.map(l => <option key={l.id} value={l.id}>برگ {l.cheque_number}{l.series ? ` سری ${l.series}` : ''}</option>)}
            </select></Field>
          </> : <Field label="بانک چک مشتری"><select className="input" value={f.bankId} onChange={e => setF({ ...f, bankId: +e.target.value })}>
            {banks.filter(b => b.active).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>}
          <div className="row">
            <Field label="شماره چک"><input className="input num" value={f.number} onChange={e => setF({ ...f, number: e.target.value })} /></Field>
            <Field label="سری"><input className="input" value={f.series} onChange={e => setF({ ...f, series: e.target.value })} /></Field>
            <Field label="شناسه صیادی (۱۶ رقم)"><input className="input num" value={f.sayad} onChange={e => setF({ ...f, sayad: e.target.value })} /></Field>
          </div>
          <div className="row">
            <Field label="مبلغ (تومان)"><MoneyInput value={f.amount} onChange={v => setF({ ...f, amount: v })} /></Field>
            <Field label="سررسید"><ShamsiDatePicker value={f.due} onChange={due => setF({ ...f, due })} ariaLabel="سررسید چک" /></Field>
            <Field label="بابت"><input className="input" value={f.purpose} onChange={e => setF({ ...f, purpose: e.target.value })} placeholder="مثل بابت فاکتور خرید" /></Field>
          </div>
          <div className="row">
            <Field label="در وجه"><input className="input" value={f.beneficiary} onChange={e => setF({ ...f, beneficiary: e.target.value })} placeholder="نام ذی‌نفع" /></Field>
            <Field label="تصویر چک (پیوست)"><input className="input" type="file" accept="image/*,.pdf"
              onChange={e => setF({ ...f, attachment: (e.target.files?.[0] as any)?.path ?? e.target.files?.[0]?.name ?? '' })} /></Field>
          </div>
          <div className="row end"><button className="btn ghost" onClick={() => setForm(null)}>انصراف</button>
            <button className="btn primary" disabled={!f.partyId || !f.number || !f.amount || !f.due}
              onClick={async () => {
                const chequeId = await s.act(() => form === 'payable'
                  ? api().issueCheque({ bankAccountId: f.bankId, chequeNumber: f.number, leafId: f.leafId || undefined, amountRials: f.amount, dueDateIso: f.due, supplierId: f.partyId, sayadId: f.sayad || undefined, series: f.series || undefined, purpose: f.purpose || undefined, beneficiaryName: f.beneficiary || undefined, attachmentPath: f.attachment || undefined })
                  : api().receiveCheque({ customerId: f.partyId, bankId: f.bankId, chequeNumber: f.number, amountRials: f.amount, dueDateIso: f.due, sayadId: f.sayad || undefined, series: f.series || undefined, purpose: f.purpose || undefined, beneficiaryName: f.beneficiary || undefined, attachmentPath: f.attachment || undefined }),
                  'چک ثبت شد');
                setForm(null); reload();
                if (chequeId) {
                  const all = await api().listCheques().catch(() => []);
                  const ch = all.find((c: any) => c.id === chequeId);
                  if (ch?.document_id) s.showConfirm?.(ch.document_id);
                }
              }}>ثبت چک</button></div>
        </div>
      </Modal>}
      {form === 'book' && <Modal title="دسته‌چک جدید" onClose={() => setForm(null)}>
        <div style={{ display: 'grid', gap: 12 }}>
          <Field label="حساب بانکی"><select className="input" value={f.bankId} onChange={e => setF({ ...f, bankId: +e.target.value })}>
            {s.banks.filter(b => b.kind === 'bank').map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
          <div className="row">
            <Field label="سری"><input className="input" value={f.series} onChange={e => setF({ ...f, series: e.target.value })} /></Field>
            <Field label="شماره شروع"><input className="input num" value={f.first} onChange={e => setF({ ...f, first: e.target.value })} /></Field>
            <Field label="شماره پایان"><input className="input num" value={f.last} onChange={e => setF({ ...f, last: e.target.value })} /></Field>
          </div>
          <div className="row end"><button className="btn ghost" onClick={() => setForm(null)}>انصراف</button>
            <button className="btn primary" disabled={!f.first || !f.last} onClick={async () => {
              await s.act(() => api().createChequeBook({ bankAccountId: f.bankId, series: f.series || undefined, firstNumber: f.first, lastNumber: f.last }), 'دسته‌چک ثبت شد');
              setForm(null); reload();
            }}>ثبت دسته‌چک</button></div>
        </div>
      </Modal>}
      {(form === 'bank' || form === 'account') && <Modal title={form === 'bank' ? 'بانک جدید' : 'حساب بانکی ما'} onClose={() => setForm(null)}>
        <div style={{ display: 'grid', gap: 12 }}>
          <Field label="نام"><input className="input" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
          {form === 'account' && <>
            <Field label="بانک"><select className="input" value={f.bankId} onChange={e => setF({ ...f, bankId: +e.target.value })}>
              {banks.filter(b => b.active).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
            <div className="row">
              <Field label="شعبه"><input className="input" value={f.branch} onChange={e => setF({ ...f, branch: e.target.value })} /></Field>
              <Field label="شماره حساب"><input className="input num" value={f.accountNumber} onChange={e => setF({ ...f, accountNumber: e.target.value })} /></Field>
            </div>
            <div className="row">
              <Field label="شبا"><input className="input num" value={f.iban} onChange={e => setF({ ...f, iban: e.target.value })} /></Field>
              <Field label="صاحب حساب"><input className="input" value={f.holder} onChange={e => setF({ ...f, holder: e.target.value })} /></Field>
            </div></>}
          <div className="row end"><button className="btn ghost" onClick={() => setForm(null)}>انصراف</button>
            <button className="btn primary" disabled={!f.name.trim()} onClick={async () => {
              await s.act(() => form === 'bank' ? api().createBank({ name: f.name })
                : api().createBankAccount({ name: f.name, bankId: f.bankId, branchName: f.branch || undefined, accountNumber: f.accountNumber || undefined, iban: f.iban || undefined, accountHolder: f.holder || undefined }), 'ثبت شد');
              setForm(null); reload();
            }}>ثبت</button></div>
        </div>
      </Modal>}
      {events && <Modal wide title={`گردش چک ${events.cheque.cheque_number}`} onClose={() => setEvents(null)}>
        <DataTable rows={asArray(events.rows)} emptyText="رویدادی ثبت نشده است" cols={[
          { key: 'date', title: 'تاریخ', render: (e: any) => toShamsi(e.date_iso) },
          { key: 'type', title: 'رویداد', render: (e: any) => STATUS_FA[e.to_status] ?? e.event_type },
          { key: 'from', title: 'از وضعیت', render: (e: any) => e.from_status ? STATUS_FA[e.from_status] ?? e.from_status : '—' },
          { key: 'reason', title: 'علت / توضیح', render: (e: any) => e.reason ?? e.note ?? '—' },
        ]} />
        <div className="row end" style={{ marginTop: 12 }}>
          <button className="btn" onClick={() => window.print()}><Icon name="print" size={16} />چاپ گردش چک</button>
        </div>
      </Modal>}
      {confirm && <Confirm text={confirm.text} onClose={() => setConfirm(null)} onYes={() => void s.act(confirm.fn, confirm.ok)} />}
    </div>
  );
}

/** گزارش‌های خرید، قیمت، موجودی، مغایرت و چک */
export function ReportsExtra({ s }: { s: Store }) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    Promise.all([
      api().purchaseReport('0000-01-01', '9999-12-31', 'supplier'),
      api().purchaseReport('0000-01-01', '9999-12-31', 'product'),
      api().priceHistory(), api().inventoryValueReport(), api().reorderSuggestions(),
      api().discrepancyReport(), api().returnsWasteReport(), api().unsettledInvoices('supplier'),
      api().agingReport('supplier'), api().chequeReport(),
    ]).then(([bySupplier, byProduct, prices, inv, reorder, discrepancies, waste, unsettled, aging, cheques]) =>
      setData({ bySupplier: asArray(bySupplier), byProduct: asArray(byProduct), prices: asArray(prices), inv: { totalRials: inv?.totalRials ?? 0, rows: asArray(inv?.rows) }, reorder: asArray(reorder), discrepancies: asArray(discrepancies), waste: { wasteRials: waste?.wasteRials ?? 0, returns: asArray(waste?.returns) }, unsettled: asArray(unsettled), aging: aging ?? {}, cheques: { bounced: asArray(cheques?.bounced), dashboard: normalizeChequeDashboard(cheques?.dashboard) } }))
      .catch(() => setData(null));
  }, [s.documents, s.cheques]);
  if (!data) return null;
  return (
    <div>
      <div className="grid two">
        <Card title="خرید به تفکیک تأمین‌کننده" icon="buy" action={<button className="btn ghost" onClick={() => downloadCsv('purchases-supplier.csv', [
          ['تأمین‌کننده', 'تعداد فاکتور', 'جمع خرید (تومان)'],
          ...data.bySupplier.map((r: any) => [r.name, r.docs, rialsToToman(r.total)])])}><Icon name="download" size={16} />اکسل</button>}>
          <DataTable rows={data.bySupplier} emptyText="خریدی ثبت نشده است" cols={[
            { key: 'name', title: 'تأمین‌کننده', render: (r: any) => r.name },
            { key: 'docs', title: 'فاکتور', render: (r: any) => faNum(r.docs) },
            { key: 'total', title: 'جمع خرید', className: 'num-cell', render: (r: any) => faMoney(r.total) },
          ]} />
        </Card>
        <Card title="فاکتورهای خرید تسویه‌نشده و سررسید" icon="alert">
          <DataTable rows={data.unsettled} emptyText="فاکتور تسویه‌نشده‌ای نیست" cols={[
            { key: 'party', title: 'تأمین‌کننده', render: (r: any) => r.party_name ?? '—' },
            { key: 'doc', title: 'سند', render: (r: any) => faNum(r.doc_number) },
            { key: 'due', title: 'سررسید', render: (r: any) => r.due_date_iso ? toShamsi(r.due_date_iso) : '—' },
            { key: 'bal', title: 'مانده', className: 'num-cell', render: (r: any) => <strong>{faMoney(r.balanceRials)}</strong> },
            { key: 'st', title: 'وضعیت', render: (r: any) => r.overdue ? <Badge kind="bad">معوق</Badge> : r.status === 'partial' ? <Badge kind="warn">جزئی</Badge> : <Badge kind="warn">تسویه‌نشده</Badge> },
          ]} />
          <p className="muted" style={{ marginTop: 10 }}>
            سن بدهی: جاری {faMoney(data.aging.current)} — ۱ تا ۳۰ روز {faMoney(data.aging.d1_30)} —
            ۳۱ تا ۶۰ روز {faMoney(data.aging.d31_60)} — ۶۱ تا ۹۰ روز {faMoney(data.aging.d61_90)} — بالای ۹۰ روز {faMoney(data.aging.over90)}
          </p>
        </Card>
      </div>
      <div className="grid two">
        <Card title="خرید به تفکیک کالا و تاریخچه قیمت" icon="box">
          <DataTable rows={data.byProduct.slice(0, 20)} emptyText="خریدی ثبت نشده است" cols={[
            { key: 'name', title: 'کالا', render: (r: any) => r.name },
            { key: 'qty', title: 'مقدار خرید', render: (r: any) => faNum(r.qty) },
            { key: 'net', title: 'بهای تمام‌شده', className: 'num-cell', render: (r: any) => faMoney(r.net) },
          ]} />
          <h4 style={{ margin: '14px 0 8px' }}>آخرین قیمت‌های خرید</h4>
          <DataTable rows={data.prices.slice(-15).reverse().map((r: any, i: number) => ({ ...r, id: i }))} emptyText="سابقه قیمتی نیست" cols={[
            { key: 'date', title: 'تاریخ', render: (r: any) => toShamsi(r.date_iso) },
            { key: 'product', title: 'کالا', render: (r: any) => r.product_name },
            { key: 'supplier', title: 'تأمین‌کننده', render: (r: any) => r.supplier_name ?? '—' },
            { key: 'price', title: 'قیمت واحد', className: 'num-cell', render: (r: any) => faMoney(r.unit_price_rials) },
          ]} />
        </Card>
        <Card title="ارزش موجودی و پیشنهاد سفارش" icon="warehouse">
          <div className="summary-line"><span>ارزش موجودی (میانگین موزون)</span><strong>{faMoney(data.inv.totalRials)}</strong></div>
          <DataTable rows={data.reorder} emptyText="کالای زیر حداقل موجودی نیست" cols={[
            { key: 'name', title: 'کالا', render: (r: any) => r.name },
            { key: 'stock', title: 'موجودی', render: (r: any) => formatQty(r.stockQty, r.unit) },
            { key: 'sug', title: 'پیشنهاد سفارش', render: (r: any) => formatQty(r.suggestedQty, r.unit) },
            { key: 'sup', title: 'تأمین‌کننده ترجیحی', render: (r: any) => r.preferredSupplierName ?? '—' },
          ]} />
        </Card>
      </div>
      <div className="grid two">
        <Card title="مغایرت دریافتی، مرجوعی و ضایعات" icon="swap">
          <DataTable rows={data.discrepancies.map((r: any, i: number) => ({ ...r, id: i }))} emptyText="مغایرتی ثبت نشده است" cols={[
            { key: 'date', title: 'تاریخ', render: (r: any) => toShamsi(r.date_iso) },
            { key: 'product', title: 'کالا', render: (r: any) => r.product_name },
            { key: 'inv', title: 'مقدار فاکتور', render: (r: any) => faNum(r.invoiced_qty) },
            { key: 'rec', title: 'دریافتی', render: (r: any) => faNum(r.received_qty) },
            { key: 'diff', title: 'مغایرت', render: (r: any) => <Badge kind="bad">{faNum(r.diff_qty)}</Badge> },
          ]} />
          <p className="muted" style={{ marginTop: 10 }}>
            مرجوعی‌ها: {data.waste.returns.map((r: any) => `${r.doc_type === 'sales_return' ? 'برگشت از فروش' : 'برگشت خرید'} ${faNum(r.docs)} سند ${faMoney(r.total)}`).join(' — ') || '—'}
            {' '}| ضایعات و کسری انبار: {faMoney(data.waste.wasteRials)}
          </p>
        </Card>
        <Card title="چک‌های برگشتی و تعهدات" icon="cheque">
          <DataTable rows={data.cheques.bounced} emptyText="چک برگشتی نیست" cols={[
            { key: 'num', title: 'شماره چک', render: (c: any) => c.cheque_number },
            { key: 'dir', title: 'نوع', render: (c: any) => c.direction === 'receivable' ? 'دریافتی' : 'پرداختی' },
            { key: 'amount', title: 'مبلغ', className: 'num-cell', render: (c: any) => faMoney(c.amount_rials) },
            { key: 'reason', title: 'علت برگشت', render: (c: any) => c.bounce_reason ?? '—' },
          ]} />
          <p className="muted" style={{ marginTop: 10 }}>
            تعهدات باز پرداختی: {faMoney(data.cheques.dashboard.payableOpen.totalRials)} —
            دریافتی در جریان: {faMoney(data.cheques.dashboard.receivableOpen.totalRials)}
          </p>
        </Card>
      </div>
    </div>
  );
}

/** تنظیمات ماژول: آستانه هشدار قیمت، یادآوری چک، موجودی اطمینان، صف همگام‌سازی و لاگ */
export function SettingsExtra({ s }: { s: Store }) {
  const [settings, setSettings] = useState<any[]>([]);
  const [sync, setSync] = useState<any[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [unitForm, setUnitForm] = useState({ name: '', kind: 'pack', baseFactor: 1 });
  const reload = () => {
    api().listSettings().then(setSettings).catch(() => {});
    api().listSyncEvents(undefined, 50).then(setSync).catch(() => {});
    api().listAuditLog(50).then(setAudit).catch(() => {});
    api().listUnits().then(setUnits).catch(() => {});
  };
  useEffect(reload, [s.documents]);
  const get = (k: string) => settings.find(x => x.key === k)?.value ?? '';
  const set = async (k: string, v: string) => { await s.act(() => api().setSetting(k, v), 'تنظیم ذخیره شد'); reload(); };
  return (
    <div className="grid two">
      <Card title="تنظیمات خرید و چک و سایت" icon="settings">
        <Field label="آستانه هشدار افزایش قیمت خرید (درصد)">
          <input className="input num" type="number" defaultValue={Number(get('price_alert_threshold_bp') || 500) / 100}
            onBlur={e => void set('price_alert_threshold_bp', String(Math.round(Number(e.target.value) * 100)))} /></Field>
        <Field label="یادآوری چک و فاکتور (روز قبل از سررسید)">
          <input className="input num" type="number" defaultValue={get('cheque_reminder_days') || '3'}
            onBlur={e => void set('cheque_reminder_days', e.target.value)} /></Field>
        <Field label="موجودی اطمینان پیش‌فرض سایت (عدد؛ وزنی کیلو)">
          <input className="input num" type="number" defaultValue={get('safety_stock_default') || '2'}
            onBlur={e => void set('safety_stock_default', e.target.value)} /></Field>
        <p className="muted">وقتی موجودی کالا به موجودی اطمینان برسد، در خروجی سایت ناموجود می‌شود. قیمت سایت فقط با تأیید شما عوض می‌شود.</p>
        <h4 style={{ margin: '14px 0 8px' }}>واحدهای خرید/فروش</h4>
        <DataTable rows={units} emptyText="واحدی نیست" cols={[
          { key: 'name', title: 'واحد', render: (u: any) => u.name },
          { key: 'kind', title: 'نوع', render: (u: any) => ({ count: 'عددی', weight: 'وزنی', pack: 'بسته/کارتن' } as any)[u.kind] },
          { key: 'factor', title: 'ضریب به واحد پایه', render: (u: any) => faNum(u.base_factor) },
        ]} />
        <div className="row" style={{ marginTop: 10 }}>
          <Field label="واحد تازه (مثل کارتن ۱۰ کیلویی)"><input className="input" value={unitForm.name}
            onChange={e => setUnitForm({ ...unitForm, name: e.target.value })} /></Field>
          <Field label="ضریب (گرم/عدد)"><input className="input num" type="number" value={unitForm.baseFactor}
            onChange={e => setUnitForm({ ...unitForm, baseFactor: +e.target.value })} /></Field>
          <div className="field" style={{ flex: '0 0 auto' }}><span>&nbsp;</span>
            <button className="btn" disabled={!unitForm.name.trim() || unitForm.baseFactor <= 0}
              onClick={async () => { await s.act(() => api().createUnit(unitForm), 'واحد ثبت شد'); setUnitForm({ name: '', kind: 'pack', baseFactor: 1 }); reload(); }}>ثبت واحد</button></div>
        </div>
      </Card>
      <Card title="صف همگام‌سازی سایت و لاگ تغییرات" icon="swap">
        <p className="muted">رویدادها اینجا صف می‌شوند و با قطع اینترنت گم نمی‌شوند؛ ارسال دوباره اثر دوم ندارد. اتصال واقعی به API سایت فاز جداست.</p>
        <DataTable rows={sync.slice(0, 15)} emptyText="رویدادی در صف نیست" cols={[
          { key: 'type', title: 'رویداد', render: (e: any) => e.event_type },
          { key: 'entity', title: 'موجودیت', render: (e: any) => `${e.entity_type} ${e.entity_id ?? ''}` },
          { key: 'status', title: 'وضعیت', render: (e: any) => <Badge kind={e.status === 'acked' ? 'ok' : e.status === 'failed' ? 'bad' : 'warn'}>{e.status}</Badge> },
          { key: 'att', title: 'تلاش', render: (e: any) => faNum(e.attempts) },
        ]} />
        <h4 style={{ margin: '14px 0 8px' }}>آخرین تغییرات (چه کسی، چه زمانی، چه چیزی)</h4>
        <DataTable rows={audit.slice(0, 15)} emptyText="لاگی ثبت نشده است" cols={[
          { key: 'at', title: 'زمان', render: (a: any) => toShamsi(String(a.created_at).slice(0, 10)) },
          { key: 'action', title: 'عملیات', render: (a: any) => a.action },
          { key: 'entity', title: 'موجودیت', render: (a: any) => `${a.entity_type} ${a.entity_id ?? ''}` },
          { key: 'field', title: 'فیلد', render: (a: any) => a.field ?? '—' },
          { key: 'vals', title: 'قبلی ← بعدی', render: (a: any) => `${a.old_value ?? '—'} ← ${a.new_value ?? '—'}` },
        ]} />
      </Card>
    </div>
  );
}
export { Empty };

/** تخصیص پرداخت به فاکتورهای خرید و پرداخت علی‌الحساب */
export function AllocationCard({ s }: { s: Store }) {
  const [supplierId, setSupplierId] = useState(0);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [amounts, setAmounts] = useState<Record<number, number>>({});
  const [payAmount, setPayAmount] = useState(0);
  const [method, setMethod] = useState('card_to_card');
  useEffect(() => {
    if (!supplierId) { setInvoices([]); return; }
    api().unsettledInvoices('supplier').then((rows: any[]) =>
      setInvoices(rows.filter(r => r.party_id === supplierId))).catch(() => setInvoices([]));
  }, [supplierId, s.documents, s.payments]);
  const allocTotal = Object.values(amounts).reduce((a, b) => a + b, 0);
  return (
    <Card title="پرداخت به تأمین‌کننده با تخصیص به فاکتور" icon="wallet">
      <div className="row">
        <Field label="تأمین‌کننده"><select className="input" value={supplierId} onChange={e => setSupplierId(+e.target.value)}>
          <option value={0}>انتخاب تأمین‌کننده</option>
          {s.suppliers.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label="مبلغ پرداخت (تومان)"><MoneyInput value={payAmount} onChange={setPayAmount} /></Field>
        <Field label="روش"><select className="input" value={method} onChange={e => setMethod(e.target.value)}>
          <option value="cash">نقدی</option><option value="card_to_card">کارت‌به‌کارت</option>
          <option value="offset">تهاتر / تخفیف تسویه</option></select></Field>
      </div>
      {supplierId > 0 && (invoices.length
        ? <DataTable rows={invoices} emptyText="" cols={[
          { key: 'doc', title: 'فاکتور خرید', render: (r: any) => `سند ${faNum(r.doc_number)}${r.supplier_invoice_no ? ` — شماره تأمین‌کننده ${r.supplier_invoice_no}` : ''}` },
          { key: 'due', title: 'سررسید', render: (r: any) => r.due_date_iso ? toShamsi(r.due_date_iso) : '—' },
          { key: 'bal', title: 'مانده', className: 'num-cell', render: (r: any) => faMoney(r.balanceRials) },
          { key: 'alloc', title: 'مبلغ تخصیص (تومان)', render: (r: any) => <MoneyInput value={amounts[r.id] ?? 0}
            onChange={v => setAmounts({ ...amounts, [r.id]: v })} /> },
        ]} />
        : <Empty text="فاکتور تسویه‌نشده‌ای برای این تأمین‌کننده نیست؛ پرداخت به‌صورت علی‌الحساب ثبت می‌شود" />)}
      <div className="row" style={{ marginTop: 12 }}>
        <span className="chip">جمع تخصیص: {faMoney(allocTotal)}</span>
        {payAmount > allocTotal && <span className="chip">علی‌الحساب: {faMoney(payAmount - allocTotal)}</span>}
        <span style={{ flex: 1 }} />
        <button className="btn primary" disabled={!supplierId || !payAmount || allocTotal > payAmount}
          onClick={async () => {
            const payDocId = await s.act(() => api().recordPartyPayment({
              partyType: 'supplier', partyId: supplierId,
              payment: { method, amountRials: payAmount },
              allocations: Object.entries(amounts).filter(([, v]) => v > 0)
                .map(([documentId, amountRials]) => ({ documentId: Number(documentId), amountRials })),
            }), 'پرداخت و تخصیص ثبت شد');
            setAmounts({}); setPayAmount(0);
            if (payDocId) s.showConfirm?.(payDocId);
          }}>ثبت پرداخت</button>
      </div>
    </Card>
  );
}
