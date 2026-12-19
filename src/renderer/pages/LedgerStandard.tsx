import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, asArray, faMoney, faNum, todayIso, type Store } from '../api';
import { Badge, Card, Confirm, DataTable, Empty, Field, Icon, Modal, MoneyInput, SearchBox } from '../ui';
import { ShamsiDatePicker } from '../ShamsiDatePicker';
import { toShamsi } from '../../shared/format';
import { BooksPage } from './Books';
import { TreasuryTaxPage } from './TreasuryTax';
import { OpeningPage } from './Opening';
import { SchedulePage } from './Schedule';
import { IntegrityPage } from './Integrity';

/* صفحه‌های «دفتر استاندارد» (مرحلهٔ ۱): رابط کاربری APIهای هارک در service/ledger.ts.
 * مجوزها در بک‌اند اعمال می‌شوند؛ اینجا فقط دکمه‌های بدون مجوز پنهان می‌شوند. */

const NATURE_FA: Record<string, string> = { debit: 'بدهکار', credit: 'بستانکار', both: 'دوطرفه' };
const LEVEL_FA: Record<number, string> = { 1: 'گروه', 2: 'کل', 3: 'معین' };
const TAFZILI_FA: Record<string, string> = { customer: 'مشتری', supplier: 'تأمین‌کننده', bank: 'بانک', person: 'شخص' };
const ROLE_FA: Record<string, string> = {
  cash: 'صندوق', bank: 'بانک', receivable: 'دریافتنی مشتریان', inventory: 'موجودی کالا',
  gateway_receivable: 'مطالبات از درگاه', cheques_receivable: 'اسناد دریافتنی', payable: 'پرداختنی تأمین‌کنندگان',
  cheques_payable: 'اسناد پرداختنی', customer_prepayment: 'پیش‌دریافت مشتریان', vat_input: 'اعتبار مالیات خرید',
  vat_output: 'مالیات فروش پرداختنی', capital: 'سرمایه / افتتاحیه', inventory_shortage: 'کسری و ضایعات',
  inventory_adjustment: 'اصلاح موجودی', sales: 'فروش', sales_returns: 'برگشت از فروش و تخفیفات',
  shipping_income: 'درآمد کرایه حمل', cogs: 'بهای تمام‌شده', expense_other: 'هزینه‌های بدون دسته',
  gateway_fee: 'کارمزد درگاه', settlement_offset: 'تهاتر و تخفیف تسویه',
};
const STATEMENT_LINE_FA: Record<string, string> = {
  current_assets: 'دارایی‌های جاری', noncurrent_assets: 'دارایی‌های غیرجاری',
  current_liabilities: 'بدهی‌های جاری', longterm_liabilities: 'بدهی‌های بلندمدت', equity: 'حقوق صاحبان سرمایه',
  sales: 'فروش ناخالص', sales_returns: 'برگشت از فروش و تخفیفات', service_revenue: 'درآمد خدمات و حمل',
  cogs: 'بهای تمام‌شدهٔ کالای فروش‌رفته', opex: 'هزینه‌های عملیاتی', other_income: 'سایر درآمدها',
  financial: 'هزینه‌های مالی', adjustments: 'اصلاح موجودی و تهاتر',
};
const BALANCE_LINES = ['current_assets', 'noncurrent_assets', 'current_liabilities', 'longterm_liabilities', 'equity'];
const PNL_LINES = ['sales', 'sales_returns', 'service_revenue', 'cogs', 'opex', 'other_income', 'financial', 'adjustments'];
const STATUS_KIND: Record<string, string> = { draft: 'warn', posted: 'info', permanent: 'final', reversed: 'return', void: 'return' };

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
  ? <div className="alert-strip" role="alert"><Icon name="alert" size={17} />{err}</div> : null;

export function LedgerStandardPage({ s, intent }: { s: Store; intent?: { type: string; nonce: number } | null }) {
  const [tab, setTab] = useState('accounts');
  const [sub, setSub] = useState('');
  useEffect(() => {
    if (intent?.type?.startsWith('ledger:')) {
      const rest = intent.type.slice(7);
      const i = rest.indexOf(':');
      setTab(i < 0 ? rest : rest.slice(0, i));
      setSub(i < 0 ? '' : rest.slice(i + 1));
    }
  }, [intent]);
  const tabs: [string, string][] = [
    ['accounts', 'سرفصل حساب‌ها'], ['vouchers', 'سند دستی'], ['trial', 'تراز سطحی'],
    ['defaults', 'حساب‌های پیش‌فرض'], ['expenses', 'دسته‌های هزینه'], ['persons', 'اشخاص تفصیلی'],
    ['fiscal', 'سال مالی'], ['books', 'دفاتر و صورت‌های مالی'], ['treasury', 'خزانه و مالیات'], ['opening', 'ماندهٔ افتتاحیه'],
    ['schedule', 'سند دوره‌ای و دارایی ثابت'], ['integrity', 'سلامت دفاتر'],
  ];
  return (
    <div>
      <div className="row" style={{ marginBottom: 14 }}>
        {tabs.map(([k, label]) => (
          <button key={k} className={`btn ${tab === k ? 'primary' : 'ghost'}`} onClick={() => setTab(k)}>{label}</button>))}
      </div>
      {tab === 'accounts' && <AccountsTab s={s} />}
      {tab === 'vouchers' && <VouchersTab s={s} />}
      {tab === 'trial' && <TrialTab s={s} />}
      {tab === 'defaults' && <DefaultsTab s={s} />}
      {tab === 'expenses' && <ExpensesTab s={s} />}
      {tab === 'persons' && <PersonsTab s={s} />}
      {tab === 'fiscal' && <FiscalTab s={s} />}
      {tab === 'books' && <BooksPage s={s} initialTab={sub.split(':')[0] || undefined} initialLedger={sub} />}
      {tab === 'treasury' && <TreasuryTaxPage s={s} initialSub={sub} />}
      {tab === 'opening' && <OpeningPage s={s} />}
      {tab === 'schedule' && <SchedulePage s={s} initialTab={sub === 'assets' ? 'assets' : 'recurring'} />}
      {tab === 'integrity' && <IntegrityPage s={s} />}
    </div>
  );
}

/* ---------- سرفصل حساب‌ها: درخت گروه ← کل ← معین ---------- */
function AccountsTab({ s }: { s: Store }) {
  const can = usePerms(s);
  const { data, err, reload } = useLoad<any[]>(() => api().listAccounts(true));
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<any>(null);      // حساب در حال ویرایش
  const [parent, setParent] = useState<any>(null);  // والد حساب تازه
  const [confirmDelete, setConfirmDelete] = useState<any>(null);
  const accounts = asArray(data);
  const byParent = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const a of accounts) { const k = a.parentCode ?? ''; m.set(k, [...(m.get(k) ?? []), a]); }
    return m;
  }, [accounts]);
  const match = (a: any) => !q.trim() || a.name.includes(q.trim()) || a.code.includes(q.trim());
  const visible = (a: any): boolean => match(a) || (byParent.get(a.code) ?? []).some(visible);

  const row = (a: any, depth: number): React.ReactNode => {
    if (!visible(a)) return null;
    return (
      <div key={a.code}>
        <div className="row" style={{
          alignItems: 'center', padding: '7px 10px', marginInlineStart: depth * 26,
          borderBottom: '1px solid rgba(8,127,101,.12)', opacity: a.active ? 1 : .5,
          fontWeight: a.level === 1 ? 800 : a.level === 2 ? 700 : 400,
        }}>
          <span className="chip" dir="ltr">{a.code}</span>
          <span style={{ flex: 1 }}>{a.name}
            {a.tafziliType && <span className="muted"> — تفصیلی: {TAFZILI_FA[a.tafziliType]}</span>}
            {a.level === 3 && a.statementLine && <span className="muted"> — خط صورت: {STATEMENT_LINE_FA[a.statementLine] ?? a.statementLine}</span>}
            {!a.active && <span className="muted"> (غیرفعال)</span>}
          </span>
          <Badge kind={a.level === 3 ? 'info' : ''}>{LEVEL_FA[a.level]}</Badge>
          <span className="muted">{NATURE_FA[a.nature]}</span>
          {can('accounting', 'edit') && a.level < 3 &&
            <button className="icon-btn" title={`حساب تازه زیر «${a.name}»`} onClick={() => setParent(a)}><Icon name="plus" size={16} /></button>}
          {can('accounting', 'edit') &&
            <button className="icon-btn" title="ویرایش حساب" onClick={() => setEdit(a)}><Icon name="edit" size={16} /></button>}
          {can('accounting', 'edit') && !a.isSystem && !a.hasPostings && a.childCount === 0 &&
            <button className="icon-btn" title="حذف حساب" onClick={() => setConfirmDelete(a)}><Icon name="trash" size={16} /></button>}
        </div>
        {(byParent.get(a.code) ?? []).map((c: any) => row(c, depth + 1))}
      </div>
    );
  };
  return (
    <Card title="سرفصل حساب‌ها" icon="book">
      <ErrBox err={err} />
      <div className="row" style={{ marginBottom: 12 }}>
        <SearchBox value={q} onChange={setQ} placeholder="جست‌وجوی نام یا کد حساب…" />
        <span className="muted">سند فقط به حساب معین زده می‌شود؛ با «+» زیر هر گروه یا کل، حساب تازه بسازید.</span>
      </div>
      {accounts.length ? (byParent.get('') ?? []).map((a: any) => row(a, 0)) : <Empty text="حسابی بارگذاری نشد" />}
      {parent && <AccountForm s={s} parent={parent} onClose={() => setParent(null)} onDone={() => { setParent(null); reload(); }} />}
      {edit && <AccountForm s={s} account={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />}
      {confirmDelete && <Confirm text={`حساب «${confirmDelete.code} — ${confirmDelete.name}» حذف شود؟`}
        onClose={() => setConfirmDelete(null)}
        onYes={() => void s.act(() => api().deleteAccount(confirmDelete.code), 'حساب حذف شد').then(reload)} />}
    </Card>
  );
}

function AccountForm({ s, parent, account, onClose, onDone }: any) {
  const [name, setName] = useState(account?.name ?? '');
  const [code, setCode] = useState('');
  const [nature, setNature] = useState(account?.nature ?? parent?.nature ?? 'debit');
  const [tafziliType, setTafziliType] = useState(account?.tafziliType ?? '');
  const [active, setActive] = useState(account?.active ?? true);
  const [statementLine, setStatementLine] = useState(account?.statementLine ?? '');
  const level = account ? account.level : parent.level + 1;
  useEffect(() => { if (parent) api().nextAccountCode(parent.code).then(setCode).catch(() => {}); }, [parent]);
  const save = async () => {
    const r = account
      ? await s.act(() => api().updateAccount(account.code, { name, nature, active, ...(level === 3 ? { tafziliType: tafziliType || null } : {}), ...(statementLine ? { statementLine } : {}) }), 'حساب ذخیره شد')
      : await s.act(() => api().createAccount({ parentCode: parent.code, name, code: code || undefined, nature, tafziliType: level === 3 ? (tafziliType || null) : null }), 'حساب ساخته شد');
    if (r !== undefined) onDone();
  };
  return (
    <Modal title={account ? `ویرایش حساب ${account.code}` : `حساب ${LEVEL_FA[level]} تازه زیر «${parent.name}»`} onClose={onClose}>
      <div className="grid" style={{ gap: 12 }}>
        <Field label="نام حساب *"><input className="input" autoFocus value={name} onChange={e => setName(e.target.value)} /></Field>
        {!account && <Field label="کد حساب"><input className="input num" dir="ltr" value={code} onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))} /></Field>}
        <Field label="ماهیت">
          <select className="input" value={nature} onChange={e => setNature(e.target.value)}>
            {Object.entries(NATURE_FA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></Field>
        {level === 3 && <Field label="تفصیلی">
          <select className="input" value={tafziliType} onChange={e => setTafziliType(e.target.value)}
            disabled={!!account?.hasPostings} title={account?.hasPostings ? 'تفصیلی حسابی که گردش دارد عوض نمی‌شود' : ''}>
            <option value="">بدون تفصیلی</option>
            {Object.entries(TAFZILI_FA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></Field>}
        {account && <Field label={`خط صورت مالی (${account.statement === 'pnl' ? 'سود و زیان' : 'ترازنامه'})`}>
          <select className="input" value={statementLine} onChange={e => setStatementLine(e.target.value)}>
            {(account.statement === 'pnl' ? PNL_LINES : BALANCE_LINES).map(k =>
              <option key={k} value={k}>{STATEMENT_LINE_FA[k]}</option>)}
          </select></Field>}
        {account && <label className="row" style={{ alignItems: 'center' }}>
          <input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> حساب فعال است</label>}
        <div className="row end">
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn primary" disabled={!name.trim()} onClick={() => void save()}>ذخیره</button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------- حساب‌های پیش‌فرض ---------- */
function DefaultsTab({ s }: { s: Store }) {
  const can = usePerms(s);
  const { data, err, reload } = useLoad<any[]>(() => api().getAccountDefaults());
  const { data: accData } = useLoad<any[]>(() => api().listAccounts(false));
  const moein = asArray(accData).filter((a: any) => a.level === 3);
  const change = async (role: string, code: string) => {
    const r = await s.act(() => api().setAccountDefault(role, code), 'حساب پیش‌فرض عوض شد؛ فقط روی سندهای آینده اثر دارد');
    if (r !== undefined) reload();
  };
  return (
    <Card title="حساب‌های پیش‌فرض" icon="settings">
      <ErrBox err={err} />
      <p className="muted" style={{ marginTop: 0 }}>هر عملیات خودکار (فروش، خرید، هزینه و…) به کدام حساب برود. حساب‌های کنترلی قفل‌اند و عوض نمی‌شوند.</p>
      <DataTable rows={asArray(data).map((d: any) => ({ ...d, id: d.role }))} emptyText="حساب پیش‌فرضی نیست" cols={[
        { key: 'role', title: 'عملیات', render: d => ROLE_FA[d.role] ?? d.role },
        { key: 'acc', title: 'حساب', render: d => d.locked || !can('settings', 'edit')
          ? <span>{d.accountCode} — {d.accountName} {d.locked && <Badge kind="warn">قفل</Badge>}</span>
          : <select className="input" value={d.accountCode} onChange={e => void change(d.role, e.target.value)}>
              {moein.map((a: any) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
            </select> },
      ]} />
    </Card>
  );
}

/* ---------- دسته‌های هزینه ---------- */
function ExpensesTab({ s }: { s: Store }) {
  const can = usePerms(s);
  const { data, err, reload } = useLoad<any[]>(() => api().listExpenseCategories(true));
  const { data: accData } = useLoad<any[]>(() => api().listAccounts(false));
  const expenseAccounts = asArray(accData).filter((a: any) => a.level === 3 && a.statement === 'pnl');
  const [edit, setEdit] = useState<any>(null);
  const [name, setName] = useState(''); const [accountCode, setAccountCode] = useState(''); const [active, setActive] = useState(true);
  const open = (c: any) => { setEdit(c ?? {}); setName(c?.name ?? ''); setAccountCode(c?.accountCode ?? expenseAccounts[0]?.code ?? ''); setActive(c?.active ?? true); };
  const save = async () => {
    const r = edit?.id
      ? await s.act(() => api().updateExpenseCategory(edit.id, { name, accountCode, active }), 'دستهٔ هزینه ذخیره شد')
      : await s.act(() => api().createExpenseCategory({ name, accountCode }), 'دستهٔ هزینه ساخته شد');
    if (r !== undefined) { setEdit(null); reload(); }
  };
  return (
    <Card title="دسته‌های هزینه" icon="tag" action={can('accounting', 'edit') &&
      <button className="btn primary" onClick={() => open(null)}><Icon name="plus" size={16} />دستهٔ تازه</button>}>
      <ErrBox err={err} />
      <DataTable rows={asArray(data)} emptyText="دستهٔ هزینه‌ای نیست" cols={[
        { key: 'name', title: 'دسته', render: c => <span style={{ opacity: c.active ? 1 : .5 }}>{c.name}{!c.active && ' (غیرفعال)'}</span> },
        { key: 'acc', title: 'حساب هزینه', render: c => `${c.accountCode} — ${c.accountName}` },
        { key: 'ops', title: '', render: c => can('accounting', 'edit') &&
          <button className="icon-btn" title="ویرایش" onClick={() => open(c)}><Icon name="edit" size={16} /></button> },
      ]} />
      {edit && <Modal title={edit.id ? 'ویرایش دستهٔ هزینه' : 'دستهٔ هزینهٔ تازه'} onClose={() => setEdit(null)}>
        <div className="grid" style={{ gap: 12 }}>
          <Field label="نام دسته *"><input className="input" autoFocus value={name} onChange={e => setName(e.target.value)} /></Field>
          <Field label="حساب هزینه">
            <select className="input" value={accountCode} onChange={e => setAccountCode(e.target.value)}>
              {expenseAccounts.map((a: any) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
            </select></Field>
          {edit.id && <label className="row" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> دسته فعال است</label>}
          <div className="row end"><button className="btn ghost" onClick={() => setEdit(null)}>انصراف</button>
            <button className="btn primary" disabled={!name.trim() || !accountCode} onClick={() => void save()}>ذخیره</button></div>
        </div>
      </Modal>}
    </Card>
  );
}

/* ---------- اشخاص تفصیلی ---------- */
function PersonsTab({ s }: { s: Store }) {
  const can = usePerms(s);
  const { data, err, reload } = useLoad<any[]>(() => api().listTafziliPersons(true));
  const [edit, setEdit] = useState<any>(null);
  const [f, setF] = useState<any>({});
  const open = (p: any) => { setEdit(p ?? {}); setF({ name: p?.name ?? '', kind: p?.kind ?? 'other', phone: p?.phone ?? '', nationalId: p?.national_id ?? '', active: p ? !!p.active : true }); };
  const save = async () => {
    const input = { name: f.name, kind: f.kind, phone: f.phone || undefined, nationalId: f.nationalId || undefined, active: f.active };
    const r = edit?.id
      ? await s.act(() => api().updateTafziliPerson(edit.id, input), 'شخص ذخیره شد')
      : await s.act(() => api().createTafziliPerson(input), 'شخص ساخته شد');
    if (r !== undefined) { setEdit(null); reload(); }
  };
  const KIND_FA: Record<string, string> = { employee: 'کارمند', owner: 'صاحب سهم', other: 'سایر' };
  return (
    <Card title="اشخاص تفصیلی" icon="users" action={can('accounting', 'edit') &&
      <button className="btn primary" onClick={() => open(null)}><Icon name="plus" size={16} />شخص تازه</button>}>
      <ErrBox err={err} />
      <p className="muted" style={{ marginTop: 0 }}>برای سندهایی مثل حقوق، وام و برداشت صاحبان؛ مشتری و تأمین‌کننده و بانک تفصیلی خودشان را دارند.</p>
      <DataTable rows={asArray(data)} emptyText="شخصی ثبت نشده است" cols={[
        { key: 'name', title: 'نام', render: p => <span style={{ opacity: p.active ? 1 : .5 }}>{p.name}{!p.active && ' (غیرفعال)'}</span> },
        { key: 'kind', title: 'نوع', render: p => KIND_FA[p.kind] ?? p.kind },
        { key: 'phone', title: 'تلفن', render: p => p.phone ?? '—' },
        { key: 'ops', title: '', render: p => can('accounting', 'edit') &&
          <button className="icon-btn" title="ویرایش" onClick={() => open(p)}><Icon name="edit" size={16} /></button> },
      ]} />
      {edit && <Modal title={edit.id ? 'ویرایش شخص' : 'شخص تازه'} onClose={() => setEdit(null)}>
        <div className="grid" style={{ gap: 12 }}>
          <Field label="نام *"><input className="input" autoFocus value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="نوع"><select className="input" value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>
            {Object.entries(KIND_FA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="تلفن"><input className="input num" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="کد ملی"><input className="input num" value={f.nationalId} onChange={e => setF({ ...f, nationalId: e.target.value })} /></Field>
          {edit.id && <label className="row" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={f.active} onChange={e => setF({ ...f, active: e.target.checked })} /> فعال است</label>}
          <div className="row end"><button className="btn ghost" onClick={() => setEdit(null)}>انصراف</button>
            <button className="btn primary" disabled={!f.name?.trim()} onClick={() => void save()}>ذخیره</button></div>
        </div>
      </Modal>}
    </Card>
  );
}

/* ---------- سند دستی ---------- */
interface VLine { accountCode: string; tafziliType: string | null; tafziliId: number | null; description: string; debitRials: number; creditRials: number; }
const emptyLine = (): VLine => ({ accountCode: '', tafziliType: null, tafziliId: null, description: '', debitRials: 0, creditRials: 0 });

function VouchersTab({ s }: { s: Store }) {
  const can = usePerms(s);
  const [status, setStatus] = useState('');
  const { data, err, reload } = useLoad<any[]>(() => api().listVouchers(status ? { status } : {}), [status]);
  const [form, setForm] = useState<any>(null);   // {id?} سند در حال ساخت/ویرایش یادداشت
  const [detail, setDetail] = useState<any>(null);
  const [confirm, setConfirm] = useState<any>(null); // {kind, voucher}
  const actReload = async (fn: () => Promise<any>, ok: string) => { const r = await s.act(fn, ok); if (r !== undefined) { reload(); void s.refresh(); } return r; };
  return (
    <Card title="اسناد حسابداری دستی" icon="book" action={can('journal_docs', 'create') &&
      <button className="btn primary" onClick={() => setForm({})}><Icon name="plus" size={16} />سند تازه</button>}>
      <ErrBox err={err} />
      <div className="row" style={{ marginBottom: 12 }}>
        {[['', 'همه'], ['draft', 'یادداشت'], ['posted', 'موقت'], ['permanent', 'دائم'], ['reversed', 'برگشت‌خورده']].map(([k, label]) => (
          <button key={k} className={`btn ${status === k ? 'primary' : 'ghost'}`} onClick={() => setStatus(k)}>{label}</button>))}
      </div>
      <DataTable rows={asArray(data)} emptyText="سند دستی ثبت نشده است" cols={[
        { key: 'num', title: 'شماره سند', render: v => faNum(v.number) },
        { key: 'entry', title: 'شماره سند حسابداری', render: v => v.entryNumber ? faNum(v.entryNumber) : '—' },
        { key: 'date', title: 'تاریخ', render: v => toShamsi(v.dateIso) },
        { key: 'desc', title: 'شرح', render: v => v.description || '—' },
        { key: 'total', title: 'مبلغ', className: 'num-cell', render: v => faMoney(v.totalRials) },
        { key: 'status', title: 'وضعیت', render: v => <Badge kind={STATUS_KIND[v.status]}>{v.statusFa}</Badge> },
        { key: 'ops', title: '', render: v => (
          <span className="row" style={{ gap: 4 }}>
            <button className="icon-btn" title="جزئیات سند" onClick={async () => { try { setDetail(await api().getVoucher(v.id)); } catch (e: any) { s.toast(e.message, 'err'); } }}>
              <Icon name="eye" size={16} /></button>
            {v.status === 'draft' && can('journal_docs', 'edit') &&
              <button className="icon-btn" title="ویرایش یادداشت" onClick={async () => { try { setForm(await api().getVoucher(v.id)); } catch (e: any) { s.toast(e.message, 'err'); } }}>
                <Icon name="edit" size={16} /></button>}
            {v.status === 'draft' && can('journal_docs', 'finalize') &&
              <button className="btn ghost" title="ثبت در دفتر (موقت)" onClick={() => setConfirm({ kind: 'post', voucher: v })}>موقت کن</button>}
            {v.status === 'draft' && can('journal_docs', 'delete_draft') &&
              <button className="icon-btn" title="حذف یادداشت" onClick={() => setConfirm({ kind: 'delete', voucher: v })}><Icon name="trash" size={16} /></button>}
            {v.status === 'posted' && v.docType === 'voucher' && can('journal_docs', 'reverse') &&
              <button className="btn ghost" title="اصلاح فقط با سند برگشتی" onClick={() => setConfirm({ kind: 'reverse', voucher: v })}>برگشت</button>}
            {v.status === 'posted' && can('journal_docs', 'approve') &&
              <button className="btn ghost" title="دائم کردن سند" onClick={() => setConfirm({ kind: 'permanent', voucher: v })}>دائم کن</button>}
          </span>) },
      ]} />
      {form && <VoucherForm s={s} voucher={form.id ? form : null} onClose={() => setForm(null)}
        onDone={() => { setForm(null); reload(); void s.refresh(); }} />}
      {detail && <Modal wide title={`سند شماره ${faNum(detail.number)} — ${detail.statusFa}`} onClose={() => setDetail(null)}>
        <div className="row" style={{ marginBottom: 12 }}>
          <span className="chip">تاریخ: {toShamsi(detail.dateIso)}</span>
          <span className="chip">شرح: {detail.description || '—'}</span>
          <span className="chip">مبلغ کل: {faMoney(detail.totalRials)}</span>
          <span className="chip">شماره سند حسابداری: {detail.entryNumber ? faNum(detail.entryNumber) : '—'}</span>
        </div>
        <DataTable rows={asArray(detail.lines).map((l: any, i: number) => ({ ...l, id: i }))} cols={[
          { key: 'acc', title: 'حساب', render: l => `${l.accountCode} — ${l.accountName ?? ''}` },
          { key: 'taf', title: 'تفصیلی', render: l => l.tafziliType ? TAFZILI_FA[l.tafziliType] : '—' },
          { key: 'desc', title: 'شرح ردیف', render: l => l.description || '—' },
          { key: 'd', title: 'بدهکار', className: 'num-cell', render: l => l.debitRials ? faMoney(l.debitRials) : '—' },
          { key: 'c', title: 'بستانکار', className: 'num-cell', render: l => l.creditRials ? faMoney(l.creditRials) : '—' },
        ]} />
      </Modal>}
      {confirm && <Confirm
        text={confirm.kind === 'permanent'
          ? `⚠️ سند شماره ${faNum(confirm.voucher.number)} دائم شود؟ بعد از دائم شدن هیچ ویرایش و برگشتی ندارد و اصلاحش فقط با سند دستی تازه ممکن است.`
          : confirm.kind === 'post' ? `سند یادداشت شماره ${faNum(confirm.voucher.number)} موقت و در دفتر ثبت شود؟ بعد از آن ویرایش نمی‌شود و اصلاح فقط با سند برگشتی است.`
          : confirm.kind === 'reverse' ? `برای سند موقت شماره ${faNum(confirm.voucher.number)} سند برگشتی ثبت شود؟`
          : `سند یادداشت شماره ${faNum(confirm.voucher.number)} حذف شود؟`}
        onClose={() => setConfirm(null)}
        onYes={() => void actReload(
          () => confirm.kind === 'permanent' ? api().makeVoucherPermanent(confirm.voucher.id)
            : confirm.kind === 'post' ? api().postVoucher(confirm.voucher.id)
            : confirm.kind === 'reverse' ? api().reverseVoucher(confirm.voucher.id, 'برگشت از صفحهٔ سند دستی')
            : api().deleteVoucherDraft(confirm.voucher.id),
          confirm.kind === 'permanent' ? 'سند دائم شد' : confirm.kind === 'post' ? 'سند موقت و در دفتر ثبت شد'
            : confirm.kind === 'reverse' ? 'سند برگشتی ثبت شد' : 'یادداشت حذف شد')} />}
    </Card>
  );
}

function VoucherForm({ s, voucher, onClose, onDone }: any) {
  const { data: accData } = useLoad<any[]>(() => api().listAccounts(false));
  const { data: personData } = useLoad<any[]>(() => api().listTafziliPersons(false).catch(() => []));
  const moein = asArray(accData).filter((a: any) => a.level === 3);
  const [dateIso, setDateIso] = useState(voucher?.dateIso ?? todayIso());
  const [description, setDescription] = useState(voucher?.description ?? '');
  const [lines, setLines] = useState<VLine[]>(voucher?.lines?.length
    ? voucher.lines.map((l: any) => ({ accountCode: l.accountCode, tafziliType: l.tafziliType ?? null, tafziliId: l.tafziliId ?? null, description: l.description ?? '', debitRials: l.debitRials ?? 0, creditRials: l.creditRials ?? 0 }))
    : [emptyLine(), emptyLine()]);
  const tafziliOptions = (type: string | null) => type === 'customer' ? s.customers : type === 'supplier' ? s.suppliers
    : type === 'bank' ? s.banks : type === 'person' ? asArray(personData) : [];
  const setLine = (i: number, patch: Partial<VLine>) => setLines(ls => ls.map((l, j) => j === i ? { ...l, ...patch } : l));
  const pickAccount = (i: number, code: string) => {
    const a = moein.find((x: any) => x.code === code);
    setLine(i, { accountCode: code, tafziliType: a?.tafziliType ?? null, tafziliId: null });
  };
  const totalD = lines.reduce((t, l) => t + (l.debitRials || 0), 0);
  const totalC = lines.reduce((t, l) => t + (l.creditRials || 0), 0);
  const balanced = totalD > 0 && totalD === totalC;
  const payload = () => ({ dateIso, description, lines: lines.filter(l => l.accountCode).map(l => ({ ...l, description: l.description || null })) });
  const saveDraft = async () => {
    const r = voucher
      ? await s.act(() => api().updateVoucherDraft(voucher.id, payload()), 'یادداشت ذخیره شد')
      : await s.act(() => api().createVoucherDraft(payload()), 'سند یادداشت ساخته شد');
    if (r !== undefined) onDone();
  };
  const postDirect = async () => {
    const r = voucher
      ? await s.act(async () => { await api().updateVoucherDraft(voucher.id, payload()); return api().postVoucher(voucher.id); }, 'سند موقت و در دفتر ثبت شد')
      : await s.act(() => api().postVoucherDirect(payload()), 'سند موقت و در دفتر ثبت شد');
    if (r !== undefined) onDone();
  };
  return (
    <Modal wide title={voucher ? `ویرایش سند یادداشت شماره ${faNum(voucher.number)}` : 'سند دستی تازه'} onClose={onClose}>
      <div className="grid" style={{ gap: 12 }}>
        <div className="row">
          <Field label="تاریخ"><ShamsiDatePicker value={dateIso} onChange={setDateIso} ariaLabel="تاریخ سند" /></Field>
          <div style={{ flex: 1 }}><Field label="شرح سند *">
            <input className="input" autoFocus value={description} placeholder="مثلاً پرداخت اجارهٔ آذر"
              onChange={e => setDescription(e.target.value)} /></Field></div>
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
          <span className="spacer" style={{ flex: 1 }} />
          <span className={balanced ? 'badge ok' : 'badge warn'}>
            جمع بدهکار {faMoney(totalD)} — جمع بستانکار {faMoney(totalC)}{balanced ? ' — تراز است ✓' : ` — اختلاف ${faMoney(Math.abs(totalD - totalC))}`}
          </span>
        </div>
        <div className="row end">
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn ghost" disabled={!description.trim()} onClick={() => void saveDraft()}>ذخیره به‌صورت یادداشت</button>
          <button className="btn primary" disabled={!description.trim() || !balanced} title={balanced ? '' : 'سند باید تراز باشد'}
            onClick={() => void postDirect()}>ثبت موقت در دفتر</button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------- جدول تراز (مشترک تراز سطحی و تراز سال مالی) ---------- */
function TrialTable({ rows, totals }: { rows: any[]; totals: any }) {
  return (<>
    <DataTable rows={rows.map((r: any) => ({ ...r, id: r.code }))} emptyText="در این دوره گردشی نیست" cols={[
      { key: 'code', title: 'کد', render: r => r.code },
      { key: 'name', title: 'حساب', render: r => r.name },
      { key: 'd', title: 'گردش بدهکار', className: 'num-cell', render: r => r.debit ? faMoney(r.debit) : '—' },
      { key: 'c', title: 'گردش بستانکار', className: 'num-cell', render: r => r.credit ? faMoney(r.credit) : '—' },
      { key: 'bd', title: 'مانده بدهکار', className: 'num-cell', render: r => r.balanceDebit ? <strong>{faMoney(r.balanceDebit)}</strong> : '—' },
      { key: 'bc', title: 'مانده بستانکار', className: 'num-cell', render: r => r.balanceCredit ? <strong>{faMoney(r.balanceCredit)}</strong> : '—' },
    ]} />
    {rows.length > 0 && <div className="row" style={{ marginTop: 12 }}>
      <span className="chip">جمع گردش بدهکار: {faMoney(totals.debit ?? 0)}</span>
      <span className="chip">جمع گردش بستانکار: {faMoney(totals.credit ?? 0)}</span>
      <span className={`badge ${totals.balanceDebit === totals.balanceCredit ? 'ok' : 'bad'}`}>
        مانده‌ها {totals.balanceDebit === totals.balanceCredit ? 'تراز است ✓' : 'تراز نیست!'}</span>
    </div>}
  </>);
}

/* ---------- تراز سطحی ---------- */
function TrialTab({ s }: { s: Store }) {
  const [level, setLevel] = useState(3);
  const [fromIso, setFromIso] = useState('');
  const [toIso, setToIso] = useState('');
  const [includeZero, setIncludeZero] = useState(false);
  const { data, err } = useLoad<any>(() => api().trialBalanceByLevel(level, fromIso || '0000-01-01', toIso || '9999-12-31', includeZero),
    [level, fromIso, toIso, includeZero]);
  const rows = asArray(data?.rows); const totals = data?.totals ?? {};
  return (
    <Card title="تراز آزمایشی سطحی" icon="chart">
      <ErrBox err={err} />
      <div className="row" style={{ marginBottom: 12 }}>
        {[[1, 'گروه'], [2, 'کل'], [3, 'معین']].map(([k, label]) => (
          <button key={k} className={`btn ${level === k ? 'primary' : 'ghost'}`} onClick={() => setLevel(k as number)}>سطح {label}</button>))}
        <Field label="از تاریخ"><ShamsiDatePicker value={fromIso} onChange={setFromIso} ariaLabel="از تاریخ" /></Field>
        <Field label="تا تاریخ"><ShamsiDatePicker value={toIso} onChange={setToIso} ariaLabel="تا تاریخ" /></Field>
        {(fromIso || toIso) && <button className="btn ghost" onClick={() => { setFromIso(''); setToIso(''); }}>همهٔ دوره</button>}
        <label className="row" style={{ alignItems: 'center' }}>
          <input type="checkbox" checked={includeZero} onChange={e => setIncludeZero(e.target.checked)} /> حساب‌های بدون گردش هم بیایند</label>
      </div>
      <TrialTable rows={rows} totals={totals} />
    </Card>
  );
}

/* ---------- سال مالی: قفل ماه، بستن سال، تراز سالانه (مرحلهٔ ۲) ---------- */
const faDigits = (v: string) => v.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[^0-9]/g, '');

function FiscalTab({ s }: { s: Store }) {
  const can = usePerms(s);
  const canLock = can('sensitive', 'lock_period');
  const canClose = can('sensitive', 'close_fiscal_year');
  const { data, err, reload } = useLoad<any[]>(() => api().listFiscalYears());
  const years = asArray(data);
  const [yearId, setYearId] = useState<number | null>(null);
  const [nonce, setNonce] = useState(0);
  const [level, setLevel] = useState(3);
  const [includeClosing, setIncludeClosing] = useState(false);
  const [lockTarget, setLockTarget] = useState<any>(null);
  const [unlockTarget, setUnlockTarget] = useState<any>(null);
  const [unlockReason, setUnlockReason] = useState('');
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeTyped, setCloseTyped] = useState('');
  const [openNextConfirm, setOpenNextConfirm] = useState(false);
  const [closeResult, setCloseResult] = useState<any>(null);

  useEffect(() => {
    if (yearId === null && years.length) {
      const open = years.filter((y: any) => y.status === 'open');
      setYearId((open[open.length - 1] ?? years[years.length - 1]).id);
    }
  }, [years, yearId]);
  const year = years.find((y: any) => y.id === yearId) ?? null;

  const { data: check, err: checkErr } = useLoad<any>(
    () => yearId ? api().fiscalCloseCheck(yearId) : Promise.resolve(null), [yearId, nonce]);
  const { data: trial, err: trialErr } = useLoad<any>(
    () => yearId ? api().trialBalanceForYear(yearId, level, includeClosing) : Promise.resolve(null),
    [yearId, level, includeClosing, nonce]);

  // ماه‌ها به ترتیب قفل می‌شوند و فقط آخرین ماه قفل‌شده باز می‌شود (قاعدهٔ بک‌اند)
  const allPeriods = years.flatMap((y: any) => asArray(y.periods).map((p: any) => ({ ...p, yearId: y.id, yearStatus: y.status })));
  const firstOpen = allPeriods.find((p: any) => p.status === 'open');
  const locked = allPeriods.filter((p: any) => p.status === 'locked');
  const lastLocked = locked[locked.length - 1];

  const refresh = () => { reload(); setNonce(n => n + 1); void s.refresh(); };
  const doLock = async () => {
    const r = await s.act(() => api().lockPeriod(lockTarget.yearId, lockTarget.month),
      `ماه ${lockTarget.name} قفل شد و سندهای دستی موقتش دائم شدند`);
    if (r !== undefined) refresh();
  };
  const doUnlock = async () => {
    const r = await s.act(() => api().unlockPeriod(unlockTarget.yearId, unlockTarget.month, unlockReason.trim()),
      `ماه ${unlockTarget.name} باز شد`);
    if (r !== undefined) { setUnlockTarget(null); setUnlockReason(''); refresh(); }
  };
  const doClose = async () => {
    const r = await s.act(() => api().closeFiscalYear(year.id), `سال مالی ${year.title} بسته شد و سال بعد باز شد`);
    if (r !== undefined) { setCloseOpen(false); setCloseTyped(''); setCloseResult(r); refresh(); }
  };
  const doOpenNext = async () => {
    const r = await s.act(() => api().openNextFiscalYear(), 'سال مالی بعد باز شد');
    if (r !== undefined) refresh();
  };

  if (!years.length) return <Card title="سال مالی" icon="calendar"><ErrBox err={err} /><Empty text="سال مالی بارگذاری نشد" /></Card>;
  return (
    <div className="grid" style={{ gap: 14 }}>
      <Card title="سال‌های مالی" icon="calendar" action={canClose &&
        <button className="btn ghost" onClick={() => setOpenNextConfirm(true)}>باز کردن سال بعد</button>}>
        <ErrBox err={err} />
        <div className="row" style={{ marginBottom: 10 }}>
          {years.map((y: any) => (
            <button key={y.id} className={`btn ${y.id === yearId ? 'primary' : 'ghost'}`} onClick={() => setYearId(y.id)}>
              سال {y.title} <Badge kind={y.status === 'closed' ? 'final' : 'ok'}>{y.statusFa}</Badge>
            </button>))}
        </div>
        {year && <p className="muted" style={{ margin: 0 }}>
          {toShamsi(year.startIso)} تا {toShamsi(year.endIso)} — شمارهٔ سند حسابداری هر سال از ۱ شروع می‌شود و در فهرست سند دستی دیده می‌شود.
          {year.status === 'closed' && ' این سال بسته است و دیگر باز نمی‌شود؛ اصلاح با سند تعدیلات سنواتی در سال جاری انجام می‌شود.'}
        </p>}
        {closeResult && <div className="alert-strip" role="status" style={{ marginTop: 12 }}>
          <Icon name="check" size={17} />
          سال {closeResult.title} بسته شد؛ نتیجهٔ سال: {closeResult.netResultRials >= 0 ? 'سود' : 'زیان'} {faMoney(Math.abs(closeResult.netResultRials))}.
          سندهای اختتامیه و افتتاحیهٔ سال بعد به‌صورت دائم ثبت شدند.
        </div>}
      </Card>

      {year && <Card title={`ماه‌های سال ${year.title}`} icon="shield">
        <p className="muted" style={{ marginTop: 0 }}>
          ماه‌ها به ترتیب قفل می‌شوند؛ با قفل ماه، سندهای دستی موقت آن ماه دائم می‌شوند و دیگر هیچ سندی در آن ماه ثبت نمی‌شود.
          فقط آخرین ماه قفل‌شده و با دلیل باز می‌شود.
        </p>
        <DataTable rows={asArray(year.periods).map((p: any) => ({ ...p, id: p.month }))} emptyText="دوره‌ای نیست" cols={[
          { key: 'name', title: 'ماه', render: p => p.name },
          { key: 'range', title: 'بازه', render: p => `${toShamsi(p.startIso)} تا ${toShamsi(p.endIso)}` },
          { key: 'status', title: 'وضعیت', render: p => <Badge kind={p.status === 'locked' ? 'final' : 'ok'}>{p.statusFa}</Badge> },
          { key: 'drafts', title: 'پیش‌نویس باز', render: p => p.draftCount
            ? <Badge kind="warn">{faNum(p.draftCount)} پیش‌نویس</Badge> : '—' },
          { key: 'ops', title: '', render: p => {
            const isFirstOpen = firstOpen && firstOpen.yearId === year.id && firstOpen.month === p.month;
            const isLastLocked = lastLocked && lastLocked.yearId === year.id && lastLocked.month === p.month;
            if (!canLock || year.status !== 'open') return null;
            if (p.status === 'open') return (
              <button className="btn ghost" disabled={!isFirstOpen || p.draftCount > 0}
                title={p.draftCount > 0 ? 'اول تکلیف پیش‌نویس‌های باز این ماه را روشن کنید'
                  : !isFirstOpen ? 'ماه‌ها به ترتیب قفل می‌شوند' : `قفل کردن ${p.name}`}
                onClick={() => setLockTarget({ ...p, yearId: year.id })}>قفل کن</button>);
            return (
              <button className="btn ghost" disabled={!isLastLocked}
                title={isLastLocked ? `باز کردن ${p.name} با دلیل` : 'فقط آخرین ماه قفل‌شده باز می‌شود'}
                onClick={() => setUnlockTarget({ ...p, yearId: year.id })}>باز کن</button>);
          } },
        ]} />
      </Card>}

      {year && year.status === 'open' && <Card title={`بستن سال مالی ${year.title}`} icon="alert">
        <ErrBox err={checkErr} />
        {check?.ok
          ? <p style={{ marginTop: 0 }}><span className="badge ok">شرط‌های بستن سال کامل است ✓</span></p>
          : <ul style={{ marginTop: 0, paddingInlineStart: 20 }}>
              {asArray(check?.problems).map((p: string, i: number) => <li key={i}>{p}</li>)}
            </ul>}
        <p className="muted">
          با بستن سال، سود و زیان به سود انباشته منتقل و سند اختتامیه و افتتاحیهٔ سال بعد به‌صورت دائم ثبت می‌شود.
          قبلش پشتیبان خودکار گرفته می‌شود.
        </p>
        {canClose
          ? <button className="btn primary" disabled={!check?.ok}
              title={check?.ok ? '' : 'اول شرط‌های بالا کامل شود'}
              onClick={() => setCloseOpen(true)}>بستن سال {year.title}…</button>
          : <span className="muted">مجوز حساس «بستن سال مالی» را ندارید.</span>}
      </Card>}

      {year && <Card title={`تراز سال مالی ${year.title}`} icon="chart">
        <ErrBox err={trialErr} />
        <div className="row" style={{ marginBottom: 12 }}>
          {[[1, 'گروه'], [2, 'کل'], [3, 'معین']].map(([k, label]) => (
            <button key={k} className={`btn ${level === k ? 'primary' : 'ghost'}`} onClick={() => setLevel(k as number)}>سطح {label}</button>))}
          <label className="row" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={includeClosing} onChange={e => setIncludeClosing(e.target.checked)} />
            سندهای بستن سال هم بیایند</label>
          {!includeClosing && <span className="muted">بدون سندهای بستن، گردش واقعی سال دیده می‌شود.</span>}
        </div>
        <TrialTable rows={asArray(trial?.rows)} totals={trial?.totals ?? {}} />
      </Card>}

      {lockTarget && <Confirm
        text={`⚠️ ماه ${lockTarget.name} قفل شود؟ سندهای دستی موقت این ماه دائم می‌شوند و دیگر هیچ سندی با تاریخ این ماه ثبت نمی‌شود. باز کردنش فقط اگر آخرین ماه قفل‌شده باشد و با دلیل ممکن است.`}
        onClose={() => setLockTarget(null)} onYes={() => void doLock()} />}
      {unlockTarget && <Modal title={`باز کردن ماه ${unlockTarget.name}`} onClose={() => setUnlockTarget(null)}>
        <div className="grid" style={{ gap: 12 }}>
          <p style={{ margin: 0 }}>دلیل باز کردن ماه در لاگ تغییرات ثبت می‌شود. سندهایی که با قفل ماه دائم شده‌اند دائم می‌مانند.</p>
          <Field label="دلیل باز کردن *">
            <input className="input" autoFocus value={unlockReason} placeholder="مثلاً اصلاح سند اجاره"
              onChange={e => setUnlockReason(e.target.value)} /></Field>
          <div className="row end">
            <button className="btn ghost" onClick={() => setUnlockTarget(null)}>انصراف</button>
            <button className="btn primary" disabled={!unlockReason.trim()} onClick={() => void doUnlock()}>ماه را باز کن</button>
          </div>
        </div>
      </Modal>}
      {openNextConfirm && <Confirm
        text="سال مالی بعد از همین حالا باز شود؟ معمولاً با اولین سند سال بعد خودش ساخته می‌شود؛ باز کردن زودهنگام فقط برای ثبت سند افتتاحیه یا برنامه‌ریزی لازم است."
        onClose={() => setOpenNextConfirm(false)} onYes={() => void doOpenNext()} />}
      {closeOpen && year && <Modal title={`⚠️ بستن سال مالی ${year.title}`} onClose={() => setCloseOpen(false)}>
        <div className="grid" style={{ gap: 12 }}>
          <p style={{ margin: 0 }}>
            این کار <strong>برگشت ندارد</strong>: سال {year.title} بسته می‌شود و دیگر هیچ سندی در آن ثبت یا اصلاح نمی‌شود.
            سود و زیان سال به سود انباشته منتقل، سند اختتامیه و افتتاحیهٔ سال بعد دائم ثبت و قبل از شروع پشتیبان خودکار گرفته می‌شود.
            اگر بعداً اشتباهی در این سال پیدا شد، اصلاحش فقط با سند تعدیلات سنواتی در سال جاری است.
          </p>
          <Field label={`برای تأیید، عدد سال را بنویسید: ${faNum(year.jy)}`}>
            <input className="input num" autoFocus value={closeTyped} inputMode="numeric"
              onChange={e => setCloseTyped(e.target.value)} /></Field>
          <div className="row end">
            <button className="btn ghost" onClick={() => setCloseOpen(false)}>انصراف</button>
            <button className="btn primary" disabled={faDigits(closeTyped) !== String(year.jy)}
              onClick={() => void doClose()}>سال {year.title} را ببند</button>
          </div>
        </div>
      </Modal>}
    </div>
  );
}
