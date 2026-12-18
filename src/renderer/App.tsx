import { useCallback, useEffect, useRef, useState } from 'react';
import { api, faNum, updaterApi, type Store } from './api';
import { Icon, Modal, SearchBox } from './ui';
import { Dashboard, Reports } from './pages/Dashboard';
import { PurchasePage, ReceiptPreview, SalePage } from './pages/Sale';
import { PartiesPage, ProductsPage } from './pages/Products';
import { ChequesPage, LedgerPage, PaymentsPage, SettingsPage } from './pages/Treasury';
import { toShamsi } from '../shared/format';
import pkg from '../../package.json';
import logo from './logo.png';
import { UpdateBanner, useUpdateState } from './UpdatePanel';

type Sub = { label: string; page: string; intent?: string };
type NavItem = { key: string; num: string; label: string; icon: string; badge?: string; subs: Sub[] };
const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  { title: 'اصلی', items: [
    { key: 'dashboard', num: '01', label: 'داشبورد', icon: 'dashboard', subs: [
      { label: 'خلاصه عملکرد', page: 'dashboard' },
      { label: 'کالاهای کم‌موجودی', page: 'warehouse', intent: 'low-stock' },
    ] },
  ] },
  { title: 'عملیات فروشگاه', items: [
    { key: 'sale', num: '02', label: 'فروش و صندوق', icon: 'cart', badge: 'پرکاربرد', subs: [
      { label: 'فاکتور جدید', page: 'sale' },
      { label: 'اسناد فروش و مرجوعی', page: 'ledger' },
    ] },
    { key: 'purchase', num: '03', label: 'خرید', icon: 'buy', subs: [
      { label: 'فاکتور خرید جدید', page: 'purchase' },
      { label: 'اسناد خرید', page: 'ledger' },
    ] },
    { key: 'products', num: '04', label: 'کالاها', icon: 'box', subs: [
      { label: 'فهرست کالاها', page: 'products' },
      { label: 'کالای جدید', page: 'products', intent: 'new-product' },
    ] },
    { key: 'warehouse', num: '05', label: 'انبار', icon: 'warehouse', subs: [
      { label: 'موجودی انبار', page: 'warehouse', intent: 'all-stock' },
      { label: 'کم‌موجودی‌ها', page: 'warehouse', intent: 'low-stock' },
    ] },
    { key: 'parties', num: '06', label: 'مشتریان و تأمین‌کنندگان', icon: 'users', subs: [
      { label: 'مشتریان', page: 'parties', intent: 'customers' },
      { label: 'تأمین‌کنندگان', page: 'parties', intent: 'suppliers' },
      { label: 'مشتری جدید', page: 'parties', intent: 'new-customer' },
    ] },
  ] },
  { title: 'مالی', items: [
    { key: 'payments', num: '07', label: 'دریافت و پرداخت', icon: 'wallet', subs: [
      { label: 'دریافت‌ها', page: 'payments', intent: 'receipts' },
      { label: 'پرداخت‌ها و هزینه‌ها', page: 'payments', intent: 'payments' },
      { label: 'ثبت هزینه', page: 'payments', intent: 'expense' },
    ] },
    { key: 'cheques', num: '08', label: 'چک‌ها', icon: 'cheque', subs: [
      { label: 'همه چک‌ها', page: 'cheques', intent: 'all-cheques' },
      { label: 'در انتظار پاس شدن', page: 'cheques', intent: 'due-cheques' },
      { label: 'ثبت چک جدید', page: 'cheques', intent: 'new-cheque' },
    ] },
    { key: 'ledger', num: '09', label: 'حسابداری', icon: 'book', subs: [
      { label: 'دفتر کل و معین', page: 'ledger' },
      { label: 'تراز آزمایشی', page: 'ledger' },
      { label: 'سند برگشتی', page: 'ledger' },
    ] },
    { key: 'reports', num: '10', label: 'گزارش‌ها', icon: 'chart', subs: [
      { label: 'فروش و سود', page: 'reports' },
      { label: 'پرفروش‌ترین کالاها', page: 'reports' },
      { label: 'بدهی مشتریان و تأمین‌کنندگان', page: 'parties', intent: 'customers' },
    ] },
  ] },
  { title: 'سیستم', items: [
    { key: 'settings', num: '11', label: 'تنظیمات', icon: 'settings', subs: [
      { label: 'کاربران سیستم', page: 'settings' },
      { label: 'بررسی به‌روزرسانی', page: 'settings' },
      { label: 'امنیت و وضعیت برنامه', page: 'settings' },
    ] },
  ] },
];
const NAV = NAV_SECTIONS.flatMap(s => s.items);
const TITLES: Record<string, string> = Object.fromEntries(NAV.map(i => [i.key, i.label]));

export default function App() {
  const [page, setPage] = useState('dashboard');
  const [collapsed, setCollapsed] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>('dashboard');
  const [activeSub, setActiveSub] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<any>(null);
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: string }[]>([]);
  const [lastDoc, setLastDoc] = useState<any>(null);
  const [showPrint, setShowPrint] = useState(false);
  const [globalSearch, setGlobalSearch] = useState(false);
  const [intent, setIntent] = useState<{ type: string; nonce: number } | null>(null);
  const [gq, setGq] = useState('');
  const toastId = useRef(0);
  const updateState = useUpdateState();

  const toast = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    const id = ++toastId.current;
    setToasts(t => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 4200);
  }, []);

  const refresh = useCallback(async () => {
    const [products, customers, suppliers, banks, cheques, alerts, lowStock, stats, series, users, payments, journal, documents] =
      await Promise.all([
        api().listProducts(), api().listCustomers(), api().listSuppliers(), api().listBankAccounts(),
        api().listCheques(), api().chequeAlerts(7), api().lowStock(), api().dashboardStats(),
        api().salesSeries(30), api().listUsers(), api().listPayments(300), api().journalList(500), api().listDocuments(100),
      ]);
    setData({ products, customers, suppliers, banks, cheques, alerts, lowStock, stats, series, users, payments, journal, documents });
  }, []);

  useEffect(() => {
    refresh().catch((e: any) => toast(e.message, 'err')).finally(() => setLoading(false));
  }, [refresh, toast]);

  const act = useCallback(async (fn: () => Promise<any>, ok: string) => {
    try {
      const r = await fn();
      toast(ok);
      await refresh();
      return r;
    } catch (e: any) {
      toast(e.message, 'err');
      return undefined;
    }
  }, [refresh, toast]);


  const quick = useCallback((type: string) => {
    const go = (pg: string, it?: string) => { setPage(pg); if (it) setIntent({ type: it, nonce: Date.now() }); };
    switch (type) {
      case 'sale': go('sale'); break;
      case 'purchase': go('purchase'); break;
      case 'new-product': go('products', 'new-product'); break;
      case 'new-customer': go('parties', 'new-customer'); break;
      case 'receipt': go('payments', 'receipt'); break;
      case 'payment': go('payments', 'payment'); break;
      case 'cheques': go('cheques'); break;
      case 'reports': go('reports'); break;
      case 'update': {
        const up = updaterApi();
        if (up) { toast('در حال بررسی به‌روزرسانی…'); void up.check(); }
        else toast('به‌روزرسانی خودکار فقط در نسخهٔ نصبی کار می‌کند.', 'err');
        break;
      }
    }
  }, [toast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const fkeys: Record<string, string> = { F2: 'sale', F3: 'purchase', F4: 'new-product', F5: 'new-customer', F6: 'receipt', F7: 'payment', F8: 'cheques', F10: 'reports', F12: 'update' };
      if (fkeys[e.key]) { e.preventDefault(); quick(fkeys[e.key]); }
      else if (e.key === 'F9') {
        e.preventDefault();
        if (page !== 'sale') setPage('sale');
        else document.querySelector<HTMLButtonElement>('.btn.primary.big')?.click();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setGlobalSearch(true); }
      else if (e.key === 'Escape') { setGlobalSearch(false); setShowPrint(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [page, quick]);

  const store: Store | null = data ? { ...data, refresh, toast, act, go: setPage } : null;
  const notifCount = (data?.alerts?.length ?? 0) + (data?.lowStock?.length ?? 0);
  const searchResults = gq.trim() && data
    ? data.products.filter((p: any) => p.name.includes(gq.trim()) || (p.barcode ?? '').includes(gq.trim())).slice(0, 8)
    : [];

  return (
    <div className="shell">
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
        <div className="brand">
          <img src={logo} alt="لوگوی پازل سلامتی" />
          <div className="brand-text"><strong>پازل سلامتی</strong><span>حسابداری و انبارداری</span></div>
        </div>
        <nav className="side-nav" aria-label="منوی اصلی برنامه">
        {NAV_SECTIONS.map(section => (
          <div key={section.title} className="nav-section">
            <div className="nav-section-title">{section.title}</div>
            {section.items.map(item => (
              <div key={item.key} className="nav-group">
                <button className={`nav-item ${page === item.key ? 'active' : ''}`}
                  onClick={() => { setPage(item.key); setActiveSub(''); setOpenMenu(openMenu === item.key ? null : item.key); }}
                  title={`${item.num} ${item.label}`} aria-expanded={openMenu === item.key}>
                  <span className="nav-num">{item.num}</span>
                  <Icon name={item.icon} size={20} />
                  <span className="nav-label">{item.label}</span>
                  {item.badge && <span className="nav-badge">{item.badge}</span>}
                  <span className={`nav-chev ${openMenu === item.key ? 'open' : ''}`}><Icon name="chevron" size={15} /></span>
                </button>
                {!collapsed && openMenu === item.key && (
                  <div className="submenu">
                    {item.subs.map(sub => (
                      <button key={sub.label} className={`sub-item ${activeSub === item.key + ':' + sub.label ? 'active' : ''}`}
                        onClick={() => { setPage(sub.page); setActiveSub(item.key + ':' + sub.label); if (sub.intent) setIntent({ type: sub.intent, nonce: Date.now() }); }}>
                        <span className="sub-dot" />{sub.label}
                      </button>))}
                  </div>)}
              </div>))}
          </div>))}
        </nav>
        <div className="side-foot">نسخهٔ {pkg.version}<br />آفلاین‌اول — داده روی همین کامپیوتر</div>
      </aside>

      <div className="main">
        <header className="glass topbar">
          <button className="icon-btn" aria-label="جمع کردن منو" onClick={() => setCollapsed(c => !c)}><Icon name="menu" size={19} /></button>
          <h2>{TITLES[page]}</h2>
          <span className="spacer" />
          <span className="chip"><span className="dot" />حالت آفلاین — همگام‌سازی سایت هنوز فعال نیست</span>
          <span className="chip">{toShamsi(new Date().toISOString().slice(0, 10))}</span>
          <button className="icon-btn" aria-label="جست‌وجوی سراسری" onClick={() => setGlobalSearch(true)}><Icon name="search" size={18} /></button>
          <button className="icon-btn" aria-label="اعلان‌ها" onClick={() => setPage(data?.alerts?.length ? 'cheques' : 'products')}>
            <Icon name="bell" size={18} />
            {notifCount > 0 && <span className="count">{faNum(notifCount)}</span>}
          </button>
          <div className="user-chip">
            <div className="avatar">{(data?.users?.[0]?.name ?? 'ک').slice(0, 1)}</div>
            <div><div style={{ fontWeight: 700, fontSize: 13 }}>{data?.users?.[0]?.name ?? 'کاربر'}</div>
              <div className="muted">صاحب کار</div></div>
          </div>
        </header>


        <nav className="glass shortcut-strip" aria-label="میان‌برهای برنامه">
          {([
            ['sale', 'فروش جدید', 'cart', 'F2'],
            ['purchase', 'خرید جدید', 'buy', 'F3'],
            ['new-product', 'کالا جدید', 'box', 'F4'],
            ['new-customer', 'مشتری جدید', 'users', 'F5'],
            ['receipt', 'دریافت', 'cash', 'F6'],
            ['payment', 'پرداخت', 'wallet', 'F7'],
            ['cheques', 'چک‌ها', 'cheque', 'F8'],
            ['reports', 'گزارش‌ها', 'chart', 'F10'],
            ['update', 'بررسی به‌روزرسانی', 'refresh', 'F12'],
          ] as const).map(([type, label, icon, key]) => (
            <button key={type} className="shortcut-btn" onClick={() => quick(type)} title={`${label} (${key})`}>
              <Icon name={icon} size={16} />{label}<span className="kbd">{key}</span>
            </button>))}
        </nav>
        <UpdateBanner state={updateState} />
        <main className="content" key={page}>
          {loading || !store ? (
            <div className="loading"><div className="spinner" /><p>در حال بارگذاری اطلاعات فروشگاه…</p></div>
          ) : page === 'dashboard' ? <Dashboard s={store} />
            : page === 'sale' ? <SalePage s={store} onDoc={d => { setLastDoc(d); setShowPrint(true); }} />
            : page === 'purchase' ? <PurchasePage s={store} />
            : page === 'products' ? <ProductsPage s={store} intent={intent} />
            : page === 'warehouse' ? <ProductsPage s={store} warehouseOnly intent={intent} />
            : page === 'parties' ? <PartiesPage s={store} intent={intent} />
            : page === 'payments' ? <PaymentsPage s={store} intent={intent} />
            : page === 'cheques' ? <ChequesPage s={store} intent={intent} />
            : page === 'ledger' ? <LedgerPage s={store} />
            : page === 'reports' ? <Reports s={store} />
            : <SettingsPage s={store} version={pkg.version} updateState={updateState} />}
        </main>
      </div>

      {showPrint && store && (
        <Modal title="پیش‌نمایش فیش و لیبل" onClose={() => setShowPrint(false)}>
          <ReceiptPreview doc={lastDoc} products={store.products} />
          <div className="row end noprint" style={{ marginTop: 14 }}>
            <button className="btn ghost" onClick={() => setShowPrint(false)}>بستن</button>
            <button className="btn primary" onClick={() => window.print()}><Icon name="print" size={17} />چاپ پیش‌نمایش</button>
          </div>
        </Modal>)}
      {globalSearch && (
        <Modal title="جست‌وجوی سراسری کالا" onClose={() => setGlobalSearch(false)}>
          <SearchBox value={gq} onChange={setGq} placeholder="نام یا بارکد کالا…" />
          <div style={{ display: 'grid', gap: 7, marginTop: 14 }}>
            {searchResults.map((p: any) => (
              <button key={p.id} className="btn ghost" style={{ justifyContent: 'space-between' }}
                onClick={() => { setGlobalSearch(false); setPage('products'); }}>
                <span>{p.name}</span><span className="muted">{p.barcode ?? ''}</span></button>))}
            {gq.trim() && !searchResults.length && <p className="muted" style={{ textAlign: 'center' }}>کالایی پیدا نشد.</p>}
          </div>
        </Modal>)}
      <div className="toasts">
        {toasts.map(t => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <Icon name={t.kind === 'ok' ? 'check' : 'alert'} size={18} />{t.msg}
          </div>))}
      </div>
    </div>
  );
}
