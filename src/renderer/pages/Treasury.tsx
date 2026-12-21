import { useEffect, useMemo, useState } from 'react';
import { api, asArray, DOC_FA, downloadCsv, exportPdf, faMoney, faNum, fileApi, METHOD_FA, rialsToToman, todayIso, type Store } from '../api';
import { ROLE_FA } from '../../shared/auth';
import { versionLabel } from '../buildInfo';
import { Badge, Card, Confirm, DataTable, Empty, EmptyState, Field, Icon, Modal, MoneyInput, SearchBox } from '../ui';
import { EMPTY_STATES } from '../../shared/help';
import { ShamsiDatePicker } from '../ShamsiDatePicker';
import { toShamsi } from '../../shared/format';
import { UpdateCard } from '../UpdatePanel';
import { RestoreIntegritySummary } from './Integrity';
import type { UpdateState } from '../api';
import { localIsoDate } from '../../shared/jalali';

const partyName = (s: Store, type: string | null, id: number | null) =>
  type === 'customer' ? s.customers.find(c => c.id === id)?.name
    : type === 'supplier' ? s.suppliers.find(x => x.id === id)?.name : undefined;

export function ChequesPage({ s, intent }: { s: Store; intent?: { type: string; nonce: number } | null }) {
  const [tab, setTab] = useState<'all' | 'issued' | 'paid' | 'bounced'>('all');
  const [form, setForm] = useState(false);
  const [confirm, setConfirm] = useState<{ text: string; fn: () => Promise<any>; ok: string } | null>(null);
  const [f, setF] = useState({ bankId: 1, number: '', amount: 0, due: '', supplierId: 0 });
  useEffect(() => { if (intent?.type === 'new-cheque') setForm(true); else if (intent?.type === 'due-cheques') setTab('issued'); else if (intent?.type === 'all-cheques') setTab('all'); }, [intent]);
  const rows = s.cheques.filter(c => tab === 'all' || c.status === tab);
  const statusBadge = (c: any) => {
    if (c.status === 'paid') return <Badge kind="ok">پاس‌شده</Badge>;
    if (c.status === 'bounced') return <Badge kind="bad">برگشتی</Badge>;
    if (c.status === 'cancelled') return <Badge kind="bad">باطل‌شده</Badge>;
    if (c.due_date_iso < todayIso()) return <Badge kind="bad">سررسید گذشته</Badge>;
    return c.due_date_iso <= localIsoDate(new Date(Date.now() + 7 * 86400000))
      ? <Badge kind="warn">سررسید نزدیک</Badge> : <Badge kind="final">در انتظار پاس شدن</Badge>;
  };
  return (
    <div>
      <div className="alert-strip"><Icon name="alert" size={18} />
        <span>چک‌های این بخش «پرداختی» هستند. چک دریافتی در برنامهٔ فعلی ثبت نمی‌شود و پس از تصمیم مدیر اضافه خواهد شد.</span></div>
      <Card title="مدیریت چک‌های پرداختی" icon="cheque"
        action={<button className="btn primary" onClick={() => setForm(true)}><Icon name="plus" size={17} />ثبت چک جدید</button>}>
        <div className="tabs" style={{ marginBottom: 14 }}>
          {([['all', 'همه چک‌ها'], ['issued', 'در انتظار'], ['paid', 'پاس‌شده'], ['bounced', 'برگشتی']] as const).map(([k, l]) =>
            <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}
        </div>
        <DataTable rows={rows} emptyText="چکی در این وضعیت نیست"
          rowClass={c => c.status === 'bounced' || c.status === 'cancelled' || (c.status === 'issued' && c.due_date_iso < todayIso()) ? 'row-overdue'
            : c.status === 'issued' && c.due_date_iso <= localIsoDate(new Date(Date.now() + 7 * 86400000)) ? 'row-due-soon' : ''}
          cols={[
            { key: 'num', title: 'شماره چک', render: c => c.cheque_number, sortVal: c => c.cheque_number },
            { key: 'bank', title: 'بانک', render: c => s.banks.find(b => b.id === c.bank_account_id)?.name ?? '—' },
            { key: 'payee', title: 'گیرنده', render: c => partyName(s, c.payee_type, c.payee_id) ?? '—' },
            { key: 'amount', title: 'مبلغ', className: 'num-cell', sortVal: c => c.amount_rials, render: c => faMoney(c.amount_rials) },
            { key: 'due', title: 'سررسید', sortVal: c => c.due_date_iso, render: c => toShamsi(c.due_date_iso) },
            { key: 'status', title: 'وضعیت', render: statusBadge },
            { key: 'ops', title: 'عملیات', render: c => c.status === 'issued' ? <div className="row" style={{ flexWrap: 'nowrap' }}>
              <button className="btn ghost" onClick={() => setConfirm({
                text: `چک ${c.cheque_number} به مبلغ ${faMoney(c.amount_rials)} پاس‌شده ثبت شود؟`,
                fn: () => api().payCheque(c.id), ok: 'چک پاس شد' })}>پاس شد</button>
              <button className="btn ghost danger" onClick={() => setConfirm({
                text: `چک ${c.cheque_number} برگشتی ثبت شود؟ بدهی به تأمین‌کننده برمی‌گردد.`,
                fn: () => api().bounceCheque(c.id), ok: 'چک برگشتی ثبت شد' })}>برگشت</button>
            </div> : '—' },
          ]} />
      </Card>
      {form && <Modal title="ثبت چک پرداختی جدید" onClose={() => setForm(false)}>
        <div style={{ display: 'grid', gap: 12 }}>
          <Field label="تأمین‌کننده (گیرنده)"><select className="input" value={f.supplierId} onChange={e => setF({ ...f, supplierId: +e.target.value })}>
            <option value={0}>انتخاب تأمین‌کننده</option>{s.suppliers.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          <Field label="بانک"><select className="input" value={f.bankId} onChange={e => setF({ ...f, bankId: +e.target.value })}>
            {s.banks.filter(b => b.kind === 'bank').map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
          <div className="row">
            <Field label="شماره چک"><input className="input num" value={f.number} onChange={e => setF({ ...f, number: e.target.value })} /></Field>
            <Field label="مبلغ (تومان)"><MoneyInput value={f.amount} onChange={v => setF({ ...f, amount: v })} /></Field>
            <Field label="سررسید"><ShamsiDatePicker value={f.due} onChange={due => setF({ ...f, due })} ariaLabel="سررسید چک" /></Field>
          </div>
          <div className="row end"><button className="btn ghost" onClick={() => setForm(false)}>انصراف</button>
            <button className="btn primary" disabled={!f.supplierId || !f.number || !f.amount || !f.due}
              onClick={async () => {
                await s.act(() => api().issueCheque({ bankAccountId: f.bankId, chequeNumber: f.number, amountRials: f.amount, dueDateIso: f.due, supplierId: f.supplierId }), 'چک ثبت شد');
                setForm(false);
              }}>ثبت چک</button></div>
        </div>
      </Modal>}
      {confirm && <Confirm text={confirm.text} onClose={() => setConfirm(null)}
        onYes={() => void s.act(confirm.fn, confirm.ok)} />}
    </div>
  );
}

export function PaymentsPage({ s, intent }: { s: Store; intent?: { type: string; nonce: number } | null }) {
  const [tab, setTab] = useState<'in' | 'out'>('in');
  const [form, setForm] = useState<null | 'receipt' | 'payment' | 'expense'>(null);
  const [f, setF] = useState({ partyId: 0, amount: 0, method: 'cash', category: '' });
  useEffect(() => {
    if (intent?.type === 'receipt') { setTab('in'); setForm('receipt'); }
    else if (intent?.type === 'payment') { setTab('out'); setForm('payment'); }
    else if (intent?.type === 'receipts') setTab('in');
    else if (intent?.type === 'payments') setTab('out');
    else if (intent?.type === 'expense') { setTab('out'); setForm('expense'); }
  }, [intent]);
  const rows = s.payments.filter(p => tab === 'in'
    ? p.party_type === 'customer'
    : p.party_type === 'supplier' || !p.party_type);
  const sum = rows.reduce((a, p) => a + p.amount_rials, 0);
  return (
    <div>
      <div className="grid kpi">
        {s.banks.map(b => {
          const inn = s.payments.filter(p => p.bank_account_id === b.id && p.party_type === 'customer').reduce((a, p) => a + p.amount_rials, 0);
          const out = s.payments.filter(p => p.bank_account_id === b.id && p.party_type !== 'customer').reduce((a, p) => a + p.amount_rials, 0);
          return <div key={b.id} className="glass kpi-card">
            <div className="kpi-icon" style={{ background: 'linear-gradient(135deg,#064E45,#10A982)' }}>
              <Icon name={b.kind === 'cash' ? 'cash' : 'wallet'} size={25} /></div>
            <div><div className="label">{b.name}</div><div className="value">{faMoney(inn - out)}</div>
              <div className="sub">گردش ثبت‌شده در برنامه</div></div></div>;
        })}
      </div>
      <Card title="دریافت و پرداخت و خزانه‌داری" icon="wallet" action={<div className="row">
        <button className="btn" onClick={() => setForm('receipt')}><Icon name="plus" size={16} />دریافت از مشتری</button>
        <button className="btn" onClick={() => setForm('payment')}><Icon name="plus" size={16} />پرداخت به تأمین‌کننده</button>
        <button className="btn primary" onClick={() => setForm('expense')}><Icon name="plus" size={16} />ثبت هزینه</button>
      </div>}>
        <div className="tabs" style={{ marginBottom: 14 }}>
          <button className={tab === 'in' ? 'active' : ''} onClick={() => setTab('in')}>دریافت‌ها</button>
          <button className={tab === 'out' ? 'active' : ''} onClick={() => setTab('out')}>پرداخت‌ها و هزینه‌ها</button>
        </div>
        <DataTable rows={rows} empty={tab === 'in'
            ? <EmptyState icon="cash" text={EMPTY_STATES.receipts.text} button={EMPTY_STATES.receipts.button}
                onAction={() => setForm('receipt')} />
            : <EmptyState icon="wallet" text={EMPTY_STATES.expenses.text} button={EMPTY_STATES.expenses.button}
                onAction={() => setForm('expense')} />} cols={[
          { key: 'date', title: 'تاریخ', sortVal: p => p.date_iso, render: p => toShamsi(p.date_iso) },
          { key: 'desc', title: 'شرح', render: p => `${DOC_FA[p.doc_type] ?? 'تراکنش'}${partyName(s, p.party_type, p.party_id) ? ' — ' + partyName(s, p.party_type, p.party_id) : ''}` },
          { key: 'method', title: 'نوع', render: p => <Badge kind={p.method === 'cash' ? 'ok' : p.method === 'cheque' ? 'warn' : 'info'}>{METHOD_FA[p.method] ?? p.method}</Badge> },
          { key: 'bank', title: 'حساب', render: p => p.bank_name ?? '—' },
          { key: 'amount', title: 'مبلغ', className: 'num-cell', sortVal: p => p.amount_rials, render: p => faMoney(p.amount_rials) },
        ]} />
        <div className="total-bar" style={{ marginTop: 14 }}>
          <span>{tab === 'in' ? 'جمع دریافتی' : 'جمع پرداختی'}</span><span>{faMoney(sum)}</span></div>
        <p className="muted" style={{ marginTop: 12 }}>تسویهٔ درگاه اینترنتی پس از اتصال همگام‌سازی سایت در این بخش نمایش داده می‌شود.</p>
      </Card>
      {form && <Modal title={form === 'receipt' ? 'دریافت از مشتری' : form === 'payment' ? 'پرداخت به تأمین‌کننده' : 'ثبت هزینه'}
        onClose={() => setForm(null)}>
        <div style={{ display: 'grid', gap: 12 }}>
          {form === 'expense'
            ? <Field label="دسته هزینه"><input className="input" autoFocus placeholder="مثل اجاره مغازه" value={f.category}
              onChange={e => setF({ ...f, category: e.target.value })} /></Field>
            : <Field label={form === 'receipt' ? 'مشتری' : 'تأمین‌کننده'}>
              <select className="input" value={f.partyId} onChange={e => setF({ ...f, partyId: +e.target.value })}>
                <option value={0}>انتخاب کنید</option>
                {(form === 'receipt' ? s.customers : s.suppliers).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></Field>}
          <div className="row">
            <Field label="مبلغ (تومان)"><MoneyInput value={f.amount} onChange={v => setF({ ...f, amount: v })} /></Field>
            <Field label="روش"><select className="input" value={f.method} onChange={e => setF({ ...f, method: e.target.value })}>
              <option value="cash">نقدی</option><option value="card_reader">کارتخوان</option><option value="card_to_card">کارت‌به‌کارت</option><option value="offset">تهاتر / تخفیف تسویه</option>
            </select></Field>
          </div>
          <div className="row end"><button className="btn ghost" onClick={() => setForm(null)}>انصراف</button>
            <button className="btn primary" disabled={!f.amount || (form === 'expense' ? !f.category.trim() : !f.partyId)}
              onClick={async () => {
                const payment = { method: f.method, amountRials: f.amount };
                const newDocId = await s.act(() => form === 'expense'
                  ? api().recordExpense({ category: f.category, amountRials: f.amount, payment })
                  : api().recordPartyPayment({ partyType: form === 'receipt' ? 'customer' : 'supplier', partyId: f.partyId, payment }),
                  'ثبت شد');
                setF({ partyId: 0, amount: 0, method: 'cash', category: '' }); setForm(null);
                if (newDocId) s.showConfirm?.(newDocId);
              }}>ثبت</button></div>
        </div>
      </Modal>}
    </div>
  );
}

export function LedgerPage({ s }: { s: Store }) {
  const [q, setQ] = useState('');
  const [account, setAccount] = useState('all');
  const [detail, setDetail] = useState<any>(null);
  const [confirmReverse, setConfirmReverse] = useState<any>(null);
  const accounts = useMemo(() => [...new Map(s.journal.map(j => [j.account_code, j.account_name])).entries()], [s.journal]);
  const rows = s.journal.filter(j =>
    (account === 'all' || j.account_code === account) &&
    (!q.trim() || j.description.includes(q.trim()) || j.account_name.includes(q.trim())));
  let bal = 0;
  const withBal = [...rows].reverse().map(j => { bal += j.debit_rials - j.credit_rials; return { ...j, balance: bal }; }).reverse();
  const trial = (s.stats?.trial ?? []).filter((t: any) => t.debit || t.credit);
  return (
    <div>
      <Card title="دفتر کل و معین" icon="book" action={<div className="row">
        <button className="btn ghost" onClick={() => downloadCsv('pazel-ledger.csv', [
          ['تاریخ', 'شماره سند', 'شرح', 'حساب', 'بدهکار (تومان)', 'بستانکار (تومان)'],
          ...rows.map(j => [toShamsi(j.date_iso), j.doc_number ?? '', j.description, j.account_name, rialsToToman(j.debit_rials), rialsToToman(j.credit_rials)])])}>
          <Icon name="download" size={16} />خروجی اکسل</button>
        <button className="btn ghost" onClick={() => void exportPdf('pazel-ledger').then(p => p && s.toast('PDF دفتر کل ذخیره شد')).catch((e: any) => s.toast(e.message, 'err'))}><Icon name="print" size={16} />خروجی PDF</button>
      </div>}>
        <div className="row" style={{ marginBottom: 14 }}>
          <SearchBox value={q} onChange={setQ} placeholder="جست‌وجو در شرح سند یا حساب…" />
          <select className="input" style={{ maxWidth: 260 }} value={account} onChange={e => setAccount(e.target.value)}>
            <option value="all">همه حساب‌ها</option>
            {accounts.map(([code, name]) => <option key={code} value={code}>{code} — {name}</option>)}
          </select>
        </div>
        <DataTable rows={withBal.map((j, i) => ({ ...j, id: i }))} emptyText="سند حسابداری ثبت نشده است" cols={[
          { key: 'date', title: 'تاریخ', render: j => toShamsi(j.date_iso) },
          { key: 'doc', title: 'سند', render: j => j.doc_number ? `${DOC_FA[j.doc_type] ?? ''} ${faNum(j.doc_number)}` : '—' },
          { key: 'desc', title: 'شرح', render: j => j.description },
          { key: 'acc', title: 'حساب', render: j => `${j.account_code} ${j.account_name}` },
          { key: 'debit', title: 'بدهکار', className: 'num-cell', render: j => j.debit_rials ? faMoney(j.debit_rials) : '—' },
          { key: 'credit', title: 'بستانکار', className: 'num-cell', render: j => j.credit_rials ? faMoney(j.credit_rials) : '—' },
          { key: 'bal', title: 'مانده', className: 'num-cell', render: j => faMoney(j.balance) },
          { key: 'ops', title: '', render: j => j.document_id ? <button className="icon-btn" title="جزئیات سند"
            onClick={async () => setDetail(await api().getDocument(j.document_id))}><Icon name="eye" size={16} /></button> : '—' },
        ]} />
      </Card>
      <Card title="تراز آزمایشی" icon="chart">
        <DataTable rows={asArray(trial).map((t: any) => ({ ...t, id: t.code })) as any[]} emptyText="هنوز سندی ثبت نشده است" cols={[
          { key: 'code', title: 'کد', render: t => t.code },
          { key: 'name', title: 'حساب', render: t => t.name },
          { key: 'debit', title: 'بدهکار', className: 'num-cell', render: t => faMoney(t.debit) },
          { key: 'credit', title: 'بستانکار', className: 'num-cell', render: t => faMoney(t.credit) },
          { key: 'bal', title: 'مانده', className: 'num-cell', render: t => <strong>{faMoney(t.balance)}</strong> },
        ]} />
      </Card>
      {detail && <Modal wide title={`سند ${DOC_FA[detail.doc_type] ?? detail.doc_type} شماره ${faNum(detail.doc_number)}`}
        onClose={() => setDetail(null)}>
        <div className="row" style={{ marginBottom: 12 }}>
          <span className="chip">تاریخ: {toShamsi(detail.date_iso)}</span>
          <span className="chip">مبلغ کل: {faMoney(detail.total_rials)}</span>
          <Badge kind={detail.status === 'posted' ? 'final' : 'return'}>{detail.status === 'posted' ? 'ثبت‌شده' : 'برگشت‌خورده'}</Badge>
          <span style={{ flex: 1 }} />
          {detail.status === 'posted' && !String(detail.doc_type).endsWith('_reversal') &&
            <button className="btn danger" onClick={() => setConfirmReverse(detail)}>ثبت سند برگشتی</button>}
        </div>
        {(detail.lines ?? []).length
          ? <DataTable rows={asArray(detail.lines)} cols={[
            { key: 'name', title: 'کالا', render: l => l.product_name },
            { key: 'qty', title: 'مقدار', render: l => faNum(l.qty) },
            { key: 'net', title: 'مبلغ خالص', className: 'num-cell', render: l => faMoney(l.net_rials) },
            { key: 'cost', title: 'بهای تمام‌شده', className: 'num-cell', render: l => faMoney(l.cost_rials) },
          ]} />
          : <Empty text="این سند ردیف کالایی ندارد" />}
        <p className="muted" style={{ marginTop: 12 }}>سند ثبت‌شده ویرایش یا حذف نمی‌شود؛ اصلاح فقط با سند برگشتی است.</p>
      </Modal>}
      {confirmReverse && <Confirm
        text={`برای سند شماره ${faNum(confirmReverse.doc_number)} سند برگشتی ثبت شود؟ اثر موجودی و حسابداری آن برعکس می‌شود.`}
        onClose={() => setConfirmReverse(null)}
        onYes={() => void s.act(async () => { await api().reverseDocument(confirmReverse.id); setDetail(null); }, 'سند برگشتی ثبت شد')} />}
    </div>
  );
}

export function SettingsPage({ s, version, updateState, section }: { s: Store; version: string; updateState: UpdateState | null; section?: 'users' | 'backup' | 'security' | 'update' }) {
  const show = (k: string) => !section || section === k;
  const [users, setUsers] = useState<any[]>(s.users);
  const [userPw, setUserPw] = useState<Record<number, { next: string; confirm: string }>>({});
  const [backupPw, setBackupPw] = useState('');
  const [autoBackup, setAutoBackup] = useState<any>(null);
  useEffect(() => { void api().backupStatus?.().then(setAutoBackup).catch(() => {}); }, []);
  const [restorePw, setRestorePw] = useState('');
  const [restoreFile, setRestoreFile] = useState<{ path: string; data: string } | null>(null);
  const [staged, setStaged] = useState(false);
  const isManager = !s.currentUser || (s.auth?.permissions ?? []).includes('backup.approve');
  const reloadUsers = () => api().listUsers().then(setUsers).catch(() => {});
  useEffect(() => { reloadUsers(); }, [s.users]);
  return (
    <div className="settings-section">
      {show('users') && <Card title="کاربران و دسترسی" icon="users">
        <p className="muted" style={{ marginTop: 0 }}>
          پیش‌فرض برنامه: «کاربر ۱» و «کاربر ۲» هر دو <strong>مدیر کامل</strong> و بدون رمزند و ورود اجباری نیست.
          نام، نقش و رمز هر کاربر را همین‌جا عوض کنید؛ تغییرها فقط با مدیر کامل ممکن است.
        </p>
        <div className="perm-box">
          <strong>مدیر کامل:</strong> همهٔ کارها، از جمله ابطال سند، تغییر تنظیمات، مدیریت کاربران و بازیابی پشتیبان.<br />
          <strong>کاربر محدود:</strong> کار روزانه (فروش، خرید، دریافت، پرداخت، چک و گزارش) آزاد است؛
          ابطال و برگشت سند، تغییر تنظیمات، مدیریت کاربران و بازیابی پشتیبان ممنوع است.
        </div>
        {users.map((u: any) => (
          <div key={u.id} className="user-admin">
            <div className="row" style={{ alignItems: 'end' }}>
              <Field label={`نام کاربر ${faNum(u.id)}${s.currentUser?.id === u.id ? ' (کاربر جاری)' : ''}`}>
                <input className="input" defaultValue={u.name} aria-label="نام کاربر" disabled={!isManager}
                  onBlur={e => { if (e.target.value.trim() && e.target.value !== u.name)
                    void s.act(() => api().updateUser(u.id, { name: e.target.value.trim() }), 'نام کاربر ذخیره شد')
                      .then(async () => { reloadUsers(); await s.refreshAuth?.(); }); }} />
              </Field>
              <Field label="نقش و دسترسی">
                <select className="input" value={u.role} aria-label="سطح دسترسی" disabled={!isManager}
                  onChange={e => void s.act(() => api().updateUser(u.id, { role: e.target.value }), 'نقش کاربر ذخیره شد')
                    .then(async () => { reloadUsers(); await s.refreshAuth?.(); })}>
                  <option value="manager">مدیر کامل</option><option value="limited">کاربر محدود</option>
                </select>
              </Field>
              <div className="field" style={{ flex: '0 0 auto' }}><span>وضعیت</span>
                <button className="btn ghost" disabled={!isManager || s.currentUser?.id === u.id}
                  title={s.currentUser?.id === u.id ? 'کاربر جاری را نمی‌شود غیرفعال کرد' : ''}
                  onClick={() => void s.act(() => api().updateUser(u.id, { active: !u.active }),
                    u.active ? 'کاربر غیرفعال شد' : 'کاربر فعال شد').then(reloadUsers)}>
                  {u.active ? 'فعال — غیرفعال کن' : 'غیرفعال — فعال کن'}
                </button></div>
              <div className="field" style={{ flex: '0 0 auto' }}><span>رمز</span>
                {u.has_password ? <Badge kind="ok">رمز دارد</Badge> : <Badge kind="warn">بدون رمز</Badge>}
              </div>
            </div>
            {isManager && (
              <div className="row" style={{ marginTop: 8 }}>
                <Field label={u.has_password ? 'رمز یا پین تازه (دست‌کم ۴ نویسه)' : 'گذاشتن رمز یا پین (دست‌کم ۴ نویسه)'}>
                  <input className="input" type="password" autoComplete="new-password"
                    value={userPw[u.id]?.next ?? ''}
                    onChange={e => setUserPw({ ...userPw, [u.id]: { next: e.target.value, confirm: userPw[u.id]?.confirm ?? '' } })} />
                </Field>
                <Field label="تکرار رمز">
                  <input className="input" type="password" autoComplete="new-password"
                    value={userPw[u.id]?.confirm ?? ''}
                    onChange={e => setUserPw({ ...userPw, [u.id]: { next: userPw[u.id]?.next ?? '', confirm: e.target.value } })} />
                </Field>
                <div className="field" style={{ flex: '0 0 auto' }}><span>&nbsp;</span>
                  <button className="btn primary"
                    disabled={(userPw[u.id]?.next ?? '').length < 4 || userPw[u.id]?.next !== userPw[u.id]?.confirm}
                    onClick={async () => {
                      await s.act(() => api().changePassword(u.id, '', userPw[u.id].next), `رمز ${u.name} ذخیره شد`);
                      setUserPw({ ...userPw, [u.id]: { next: '', confirm: '' } });
                      reloadUsers(); await s.refreshAuth?.();
                    }}>ذخیرهٔ رمز</button></div>
                {u.has_password && <div className="field" style={{ flex: '0 0 auto' }}><span>&nbsp;</span>
                  <button className="btn danger" onClick={async () => {
                    await s.act(() => api().removePassword(u.id, ''), `رمز ${u.name} حذف شد`);
                    reloadUsers(); await s.refreshAuth?.();
                  }}>حذف رمز</button></div>}
              </div>)}
          </div>))}
        <div className="login-toggle">
          <label>
            <input type="checkbox" checked={!!s.auth?.loginRequiredSetting} disabled={!isManager}
              onChange={async e => {
                await s.act(() => api().setLoginRequired(e.target.checked),
                  e.target.checked ? 'الزام ورود با رمز روشن شد' : 'الزام ورود با رمز خاموش شد');
                await s.refreshAuth?.();
              }} />
            <strong>الزام ورود با رمز</strong>
          </label>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            خاموش (پیش‌فرض): برنامه بدون رمز باز می‌شود و کاربر جاری از نوار بالا انتخاب می‌شود.
            روشن: صفحهٔ ورود فقط وقتی می‌آید که دست‌کم یک کاربر رمز داشته باشد.
            {!users.some((u: any) => u.has_password) && ' برای روشن کردنش اول برای یک کاربر رمز بگذارید.'}
          </p>
          {s.auth?.loginRequired && s.currentUser &&
            <button className="btn ghost" style={{ marginTop: 8 }} onClick={() => void s.logout?.()}>قفل و خروج</button>}
        </div>
        <p className="muted" style={{ marginTop: 12 }}>
          کاربر جاری: <strong>{s.currentUser?.name ?? 'کاربر ۱'}</strong>
          {s.currentUser ? ` — ${ROLE_FA[s.currentUser.role as 'manager' | 'limited']}` : ''}.
          هر سند و تغییر با نام همین کاربر در لاگ تغییرات ثبت می‌شود. رمز فقط هش‌شده ذخیره می‌شود و خوانا نیست.
        </p>
        <p className="muted" style={{ marginTop: 8 }}>
          بازیابی رمز فراموش‌شده: مدیر کامل دیگر از همین صفحه برای کاربر رمز تازه می‌گذارد یا رمزش را حذف می‌کند؛
          اگر رمز هر دو مدیر فراموش شد، از پشتیبان رمزشده یا پشتیبانی فنی کمک بگیرید.
        </p>
      </Card>}
      {show('backup') && <Card title="پشتیبان رمزشده" icon="shield">
        <p className="muted">پشتیبان خودکار روزانه روی همین کامپیوتر گرفته می‌شود (۱۴ روز آخر) و قبل از هر به‌روزرسانی و دریافت از سایت هم یک نسخهٔ کامل نگه داشته می‌شود.
          {autoBackup ? ` الان ${autoBackup.count} نسخهٔ پشتیبان خودکار هست${autoBackup.lastAt ? `؛ آخرینش ${new Date(autoBackup.lastAt).toLocaleString('fa-IR')}` : ''}.` : ''}
          {' '}برای اطمینان بیشتر، ماهی یک بار پشتیبان رمزشده بسازید و روی فلش یا جای دیگر نگه دارید.</p>
        <p className="muted">فایل پشتیبان رمزشده با رمز شما رمزنگاری می‌شود (AES-256). رمز را جدا نگه دارید؛ بدون رمز، فایل باز نمی‌شود.</p>
        <div className="row">
          <Field label="رمز پشتیبان"><input className="input" type="password" value={backupPw} autoComplete="new-password"
            onChange={e => setBackupPw(e.target.value)} placeholder="دست‌کم ۴ نویسه" /></Field>
          <div className="field" style={{ flex: '0 0 auto' }}><span>&nbsp;</span>
            <button className="btn primary" disabled={backupPw.length < 4} onClick={async () => {
              try {
                const out = await api().exportEncryptedBackup(backupPw);
                const saved = await fileApi()?.saveBackup(out.data);
                if (saved) s.toast('پشتیبان رمزشده ذخیره شد');
              } catch (e: any) { s.toast(e.message, 'err'); }
            }}>ساخت پشتیبان رمزشده</button></div>
        </div>
        <h4 style={{ margin: '16px 0 8px' }}>بازیابی از پشتیبان</h4>
        <div className="row">
          <button className="btn" disabled={!isManager} onClick={async () => {
            const f = await fileApi()?.openBackup().catch(() => null);
            if (f) { setRestoreFile(f); setStaged(false); }
          }}>انتخاب فایل پشتیبان</button>
          <span className="muted">{restoreFile ? restoreFile.path : 'فایلی انتخاب نشده است'}</span>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <Field label="رمز همان پشتیبان"><input className="input" type="password" value={restorePw} autoComplete="current-password"
            onChange={e => setRestorePw(e.target.value)} /></Field>
          <div className="field" style={{ flex: '0 0 auto' }}><span>&nbsp;</span>
            <button className="btn danger" disabled={!restoreFile || !restorePw || !isManager} onClick={async () => {
              const ok = await s.act(() => api().restoreEncryptedBackup(restoreFile!.data, restorePw),
                'پشتیبان آمادهٔ بازیابی شد؛ برنامه را دوباره باز کنید');
              if (ok) setStaged(true);
            }}>بازیابی پشتیبان</button></div>
        </div>
        {staged && <div className="alert-strip" style={{ marginTop: 12 }}>
          <span>بازیابی در شروع بعدی برنامه انجام می‌شود و نسخهٔ فعلی داده‌ها هم نگه داشته می‌شود.</span>
          <button className="btn primary" onClick={() => void fileApi()?.relaunch()}>بستن و باز کردن دوبارهٔ برنامه</button>
        </div>}
        {!isManager && <p className="muted">بازیابی پشتیبان نیازمند مجوز «تأیید» در پشتیبان‌گیری است.</p>}
        <RestoreIntegritySummary s={s} />
      </Card>}
      {show('security') && <Card title="امنیت و وضعیت برنامه" icon="shield">
        <div className="summary-line"><span>نسخهٔ برنامه</span><strong>{versionLabel()}</strong></div>
        <div className="summary-line"><span>حالت کار</span><strong>آفلاین‌اول روی همین کامپیوتر</strong></div>
        <div className="summary-line"><span>همگام‌سازی سایت</span><strong>از صفحهٔ «همگام‌سازی سایت» در تنظیمات</strong></div>
        <div className="summary-line"><span>چاپ فیش و لیبل</span><strong>پیش‌نمایش؛ قالب نهایی بعد از مشخص شدن چاپگر</strong></div>
        <div className="summary-line"><span>بکاپ رمزشده</span><strong>فعال — از صفحهٔ «پشتیبان رمزشده»</strong></div>
        <p className="muted" style={{ marginTop: 12 }}>
          میان‌برها: <span className="kbd">F2</span> فروش و در صفحهٔ فروش ثبت و چاپ،
          {' '}<span className="kbd">Ctrl+K</span> جست‌وجوی سراسری، <span className="kbd">Esc</span> بستن پنجره‌ها.</p>
      </Card>}
      {show('update') && <Card title="بررسی به‌روزرسانی" icon="refresh">
        <p className="muted" style={{ marginTop: 0 }}>نسخهٔ فعلی برنامه: <strong>{versionLabel()}</strong>. به‌روزرسانی خودکار فقط در نسخهٔ نصبی کار می‌کند و داده‌های شما دست نمی‌خورد.</p>
        <UpdateCard state={updateState} currentVersion={version} />
      </Card>}
    </div>
  );
}
