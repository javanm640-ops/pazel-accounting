import { useCallback, useEffect, useRef, useState } from 'react';
import { api, asArray, exportPdf, faMoney, faNum, updaterApi, type Store } from './api';
import { ROLE_FA } from '../shared/auth';
import { Icon, Modal, SearchBox } from './ui';
import { Dashboard } from './pages/Dashboard';
import { DashboardCards, DocConfirmModal, DocDetailModal, PurchaseInvoicesPage, SaleInvoicesPage, REPORT_GROUPS, ReportsPage } from './pages/Reports';
import { ErrorBoundary } from './ErrorBoundary';
import { ReceiptPreview, SalePage } from './pages/Sale';
import { PurchasePage } from './pages/Purchase';
import { ReturnPage } from './pages/Returns';
import { PartiesPage, ProductsPage } from './pages/Products';
import { LedgerPage, PaymentsPage } from './pages/Treasury';
import { LedgerStandardPage } from './pages/LedgerStandard';
import { AllocationCard, ChequesFullPage, RemindersCard } from './pages/Modules';
import { SiteOrdersPanel } from './pages/SiteSync';
import { SiteConnectionPage, SiteDiscountsPage, SiteReturnsPage, SiteSettlementsPage, SiteShippingPage } from './pages/SiteSection';
import { SettingsShell } from './pages/Settings';
import { toShamsi } from '../shared/format';
import { APP_VERSION, versionLabel } from './buildInfo';
import { normalizeStoreData } from '../shared/reportRows';
import logo from './logo.png';
import { UpdateBanner, useUpdateState } from './UpdatePanel';
import { NotesShortcut } from './pages/Notes';
import { CalculatorWindow } from './Calculator';
import { localIsoDate } from '../shared/jalali';
import { cleanIpcError } from '../shared/posUx';
import { fixLinkFor, type FixLink } from '../shared/fixLinks';
import { HelpPage, HelpPanel } from './Help';
import { StartPage } from './pages/Start';
import { fieldHelp, pageHelp } from '../shared/help';

type Sub = { label: string; page: string; intent?: string; tone?: 'return' | 'warn' | 'info' };
type NavItem = { key: string; label: string; icon: string; badge?: string; subs: Sub[] };
const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  { title: 'اصلی', items: [
    { key: 'dashboard', label: 'داشبورد', icon: 'dashboard', subs: [] },
  ] },
  { title: 'عملیات فروشگاه', items: [
    { key: 'sale', label: 'فروش و صندوق', icon: 'cart', badge: 'پرکاربرد', subs: [
      { label: 'فاکتور فروش جدید', page: 'sale' },
      { label: 'لیست فاکتورهای فروش', page: 'sale-invoices' },
      { label: 'برگشت از فروش', page: 'sales-return', tone: 'return' },
      { label: 'مشتریان', page: 'parties', intent: 'customers' },
      { label: 'دریافت‌ها', page: 'payments', intent: 'receipts', tone: 'info' },
    ] },
    { key: 'purchase', label: 'خرید', icon: 'buy', subs: [
      { label: 'فاکتور خرید جدید', page: 'purchase' },
      { label: 'لیست فاکتورهای خرید', page: 'purchase-invoices' },
      { label: 'برگشت از خرید', page: 'purchase-return', tone: 'return' },
      { label: 'تأمین‌کنندگان', page: 'parties', intent: 'suppliers' },
      { label: 'پرداخت‌ها', page: 'payments', intent: 'payments' },
      { label: 'چک‌ها', page: 'cheques', intent: 'all-cheques' },
    ] },
    { key: 'products', label: 'کالاها', icon: 'box', subs: [
      { label: 'فهرست کالاها', page: 'products' },
      { label: 'دسته‌بندی‌ها', page: 'products', intent: 'categories' },
      { label: 'کالای جدید', page: 'products', intent: 'new-product' },
      { label: 'کم‌موجودی‌ها', page: 'warehouse', intent: 'low-stock', tone: 'warn' },
      { label: 'ارزش موجودی', page: 'reports', intent: 'report:inventory-value', tone: 'info' },
    ] },
    { key: 'warehouse', label: 'انبار', icon: 'warehouse', subs: [
      { label: 'موجودی انبار', page: 'warehouse', intent: 'all-stock' },
      { label: 'کم‌موجودی‌ها', page: 'warehouse', intent: 'low-stock', tone: 'warn' },
      { label: 'کارتکس کالا', page: 'reports', intent: 'report:kardex' },
      { label: 'ضایعات و انبارگردانی', page: 'reports', intent: 'report:waste', tone: 'return' },
      { label: 'کالاهای راکد', page: 'reports', intent: 'report:stale', tone: 'warn' },
    ] },
    { key: 'parties', label: 'مشتریان و تأمین‌کنندگان', icon: 'users', subs: [
      { label: 'مشتریان', page: 'parties', intent: 'customers' },
      { label: 'تأمین‌کنندگان', page: 'parties', intent: 'suppliers' },
      { label: 'مشتری جدید', page: 'parties', intent: 'new-customer' },
      { label: 'تأمین‌کننده جدید', page: 'parties', intent: 'new-supplier' },
      { label: 'مانده تأمین‌کنندگان', page: 'reports', intent: 'report:supplier-balances', tone: 'info' },
    ] },
  ] },
  { title: 'سایت', items: [
    { key: 'site-orders', label: 'سفارش‌های سایت', icon: 'cart', subs: [] },
    { key: 'site-shipping', label: 'ارسال و کد رهگیری', icon: 'truck', subs: [] },
    { key: 'site-returns', label: 'مرجوعی‌های سایت', icon: 'undo', subs: [] },
    { key: 'site-discounts', label: 'تخفیف‌های سایت', icon: 'tag', subs: [] },
    { key: 'site-settlements', label: 'تسویهٔ زرین‌پال', icon: 'wallet', subs: [] },
    { key: 'site-connection', label: 'وضعیت اتصال سایت', icon: 'globe', subs: [] },
  ] },
  { title: 'مالی', items: [
    { key: 'payments', label: 'دریافت و پرداخت', icon: 'wallet', subs: [
      { label: 'دریافت‌ها', page: 'payments', intent: 'receipts', tone: 'info' },
      { label: 'پرداخت‌ها و هزینه‌ها', page: 'payments', intent: 'payments' },
      { label: 'ثبت دریافت', page: 'payments', intent: 'receipt', tone: 'info' },
      { label: 'ثبت پرداخت', page: 'payments', intent: 'payment' },
      { label: 'ثبت هزینه', page: 'payments', intent: 'expense' },
    ] },
    { key: 'cheques', label: 'چک‌ها', icon: 'cheque', subs: [
      { label: 'همه چک‌ها', page: 'cheques', intent: 'all-cheques' },
      { label: 'تقویم سررسید چک', page: 'cheques', intent: 'calendar', tone: 'info' },
      { label: 'در انتظار پاس شدن', page: 'cheques', intent: 'due-cheques', tone: 'warn' },
      { label: 'ثبت چک جدید', page: 'cheques', intent: 'new-cheque' },
      { label: 'دسته‌چک‌ها', page: 'cheques', intent: 'books' },
      { label: 'بانک‌ها و حساب‌ها', page: 'cheques', intent: 'banks' },
    ] },
    { key: 'ledger', label: 'حسابداری', icon: 'book', subs: [
      { label: 'دفتر کل و معین', page: 'ledger' },
      { label: 'سرفصل حساب‌ها', page: 'ledger-std', intent: 'ledger:accounts' },
      { label: 'سند دستی', page: 'ledger-std', intent: 'ledger:vouchers' },
      { label: 'تراز سطحی', page: 'ledger-std', intent: 'ledger:trial', tone: 'info' },
      { label: 'حساب‌های پیش‌فرض', page: 'ledger-std', intent: 'ledger:defaults' },
      { label: 'دسته‌های هزینه', page: 'ledger-std', intent: 'ledger:expenses' },
      { label: 'اشخاص تفصیلی', page: 'ledger-std', intent: 'ledger:persons' },
      { label: 'سال مالی', page: 'ledger-std', intent: 'ledger:fiscal', tone: 'warn' },
      { label: 'دفاتر و صورت‌های مالی', page: 'ledger-std', intent: 'ledger:books', tone: 'info' },
      { label: 'خزانه و مالیات', page: 'ledger-std', intent: 'ledger:treasury', tone: 'info' },
      { label: 'ماندهٔ افتتاحیه', page: 'ledger-std', intent: 'ledger:opening', tone: 'warn' },
      { label: 'سند دوره‌ای و دارایی ثابت', page: 'ledger-std', intent: 'ledger:schedule', tone: 'info' },
      { label: 'سلامت دفاتر', page: 'ledger-std', intent: 'ledger:integrity', tone: 'info' },
      { label: 'اسناد ابطال‌شده', page: 'reports', intent: 'report:voided', tone: 'return' },
      { label: 'لاگ تغییرات', page: 'reports', intent: 'report:audit', tone: 'info' },
    ] },
  ] },
  { title: 'گزارشات', items: REPORT_GROUPS.map(g => ({
    key: 'report-group:' + g.title, label: g.title, icon: g.icon,
    subs: g.items.map(([k, l]) => ({ label: l, page: 'reports', intent: 'report:' + k,
      tone: (['purchase-returns', 'cheque-bounced', 'voided'].includes(k) ? 'return'
        : ['unsettled', 'cheque-due', 'reorder', 'discrepancies'].includes(k) ? 'warn'
        : ['cheques-all', 'sales-period'].includes(k) ? 'info' : undefined) as Sub['tone'] })),
  })) },
  { title: 'سیستم', items: [
    { key: 'settings', label: 'تنظیمات', icon: 'settings', subs: [
      { label: 'کاربران و دسترسی', page: 'settings', intent: 'users' },
      { label: 'همگام‌سازی سایت', page: 'settings', intent: 'site-sync', tone: 'info' },
      { label: 'پشتیبان رمزشده', page: 'settings', intent: 'backup' },
      { label: 'یادآوری سررسید چک', page: 'settings', intent: 'reminder', tone: 'warn' },
      { label: 'مالیات و تنظیمات مالی', page: 'settings', intent: 'finance' },
      { label: 'ظاهر و صدا', page: 'settings', intent: 'appearance' },
      { label: 'بررسی به‌روزرسانی', page: 'settings', intent: 'update' },
      { label: 'امنیت و وضعیت برنامه', page: 'settings', intent: 'security' },
    ] },
    { key: 'start', label: 'شروع کار', icon: 'check', subs: [] },
    { key: 'help', label: 'آموزش', icon: 'book', subs: [] },
  ] },
];
const NAV = NAV_SECTIONS.flatMap(s => s.items);
const TITLES: Record<string, string> = {
  ...Object.fromEntries(NAV.map(i => [i.key, i.label])),
  'reports': 'گزارشات', 'site-orders': 'سفارش‌های سایت', 'site-shipping': 'ارسال و کد رهگیری', 'site-returns': 'مرجوعی‌های سایت', 'site-discounts': 'تخفیف‌های سایت', 'site-settlements': 'تسویهٔ زرین‌پال', 'site-connection': 'وضعیت اتصال سایت', 'sales-return': 'برگشت از فروش', 'purchase-return': 'برگشت از خرید', 'purchase-invoices': 'لیست فاکتورهای خرید', 'sale-invoices': 'لیست فاکتورهای فروش', 'ledger-std': 'دفتر استاندارد',
};

export default function App() {
  const [page, setPage] = useState('dashboard');
  const [collapsed, setCollapsed] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>('dashboard');
  const [activeSub, setActiveSub] = useState<string>('');
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<any>(null);
  const goIntentRef = useRef<(pg: string, intent?: string) => void>(() => {});
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: string; fix?: FixLink | null }[]>([]);
  const [lastDoc, setLastDoc] = useState<any>(null);
  const [showPrint, setShowPrint] = useState(false);
  const [globalSearch, setGlobalSearch] = useState(false);
  const [intent, setIntent] = useState<{ type: string; nonce: number } | null>(null);
  const [gq, setGq] = useState('');
  const [confirmDocId, setConfirmDocId] = useState(0);
  const [detailDocId, setDetailDocId] = useState(0);
  const [searchData, setSearchData] = useState<any>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [helpPanel, setHelpPanel] = useState(false);
  const [fieldHelpInfo, setFieldHelpInfo] = useState<{ label: string; text: string } | null>(null);
  const [helpSeenTick, setHelpSeenTick] = useState(0);
  const [calcOpen, setCalcOpen] = useState(false);
  const [auth, setAuth] = useState<any>(null);
  const [theme, setTheme] = useState(() => localStorage.getItem('pazel.theme') ?? 'light');
  const [scanSound, setScanSound] = useState(() => localStorage.getItem('pazel.purchaseSound') !== 'off');
  const [syncStatus, setSyncStatus] = useState<any>(null);
  useEffect(() => {
    const load = () => api().getSyncStatus().then(setSyncStatus).catch(() => {});
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [data]);
  const toastId = useRef(0);
  const updateState = useUpdateState();

  const toast = useCallback((raw: string, kind: 'ok' | 'err' = 'ok') => {
    // پیشوند فنی Electron («Error invoking remote method …: Error:») به کاربر نشان داده نمی‌شود.
    const msg = cleanIpcError(raw);
    const id = ++toastId.current;
    // خطایی که یعنی «اول فلان را بسازید/تنظیم کنید» دکمهٔ رفتن به همان صفحه را دارد و بیشتر می‌ماند.
    const fix = kind === 'err' ? fixLinkFor(msg) : null;
    setToasts(t => [...t, { id, msg, kind, fix }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), fix ? 9000 : 4200);
  }, []);

  const refresh = useCallback(async () => {
    // نبود مجوز مشاهدهٔ یک بخش نباید کل برنامه را بیندازد؛ آن بخش خالی می‌ماند.
    const safe = (p: Promise<any>, fallback: any) => p.catch(() => fallback);
    const [products, categories, customers, suppliers, banks, cheques, alerts, lowStock, stats, series, users, payments, journal, documents] =
      await Promise.all([
        safe(api().listProducts(), []), safe(api().listCategories(), []), safe(api().listCustomers(), []), safe(api().listSuppliers(), []),
        safe(api().listBankAccounts(), []), safe(api().listCheques(), []), safe(api().chequeAlerts(7), []),
        safe(api().lowStock(), []), safe(api().dashboardStats(), {}), safe(api().salesSeries(30), []),
        safe(api().listUsers(), []), safe(api().listPayments(300), []), safe(api().journalList(500), []),
        safe(api().listDocuments(100), []),
      ]);
    setData(normalizeStoreData({ products, categories, customers, suppliers, banks, cheques, alerts, lowStock, stats, series, users, payments, journal, documents }));
  }, []);

  useEffect(() => {
    api().authStatus().then(setAuth).catch(() => setAuth({ setupRequired: false, authEnabled: false, loginRequired: false, users: [], currentUser: null }));
    refresh().catch((e: any) => toast(e.message, 'err')).finally(() => setLoading(false));
  }, [refresh, toast]);
  const doLogout = useCallback(async () => {
    try { setAuth(await api().logout()); toast('قفل شد؛ برای ادامه وارد شوید'); } catch (e: any) { toast(e.message, 'err'); }
  }, [toast]);
  useEffect(() => { // قفل خودکار بعد از بی‌فعالیتی
    const mins = Number(auth?.autoLockMinutes ?? 0);
    if (!mins || !auth?.loginRequired || !auth?.currentUser) return;
    let timer: any;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => void doLogout(), mins * 60000); };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    events.forEach(e => window.addEventListener(e, arm, { passive: true }));
    arm();
    return () => { clearTimeout(timer); events.forEach(e => window.removeEventListener(e, arm)); };
  }, [auth?.autoLockMinutes, auth?.loginRequired, auth?.currentUser, doLogout]);
  useEffect(() => { // تم تیره/روشن ذخیره‌شده
    document.documentElement.dataset.theme = localStorage.getItem('pazel.theme') ?? 'light';
    api().getSetting('ui_theme', '').then((v: string) => {
      if (v === 'dark' || v === 'light') {
        document.documentElement.dataset.theme = v;
        localStorage.setItem('pazel.theme', v);
        setTheme(v);
      }
    }).catch(() => {});
    api().getSetting('purchase_sound', '').then((v: string) => {
      if (v) { setScanSound(v !== 'off'); localStorage.setItem('pazel.purchaseSound', v); }
    }).catch(() => {});
  }, []);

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


  const toggleTheme = useCallback(() => {
    setTheme(prev => {
      const next = prev === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      localStorage.setItem('pazel.theme', next);
      void api().setSetting('ui_theme', next).catch(() => {});
      return next;
    });
  }, []);
  const toggleScanSound = useCallback(() => {
    setScanSound(prev => {
      const next = !prev;
      localStorage.setItem('pazel.purchaseSound', next ? 'on' : 'off');
      void api().setSetting('purchase_sound', next ? 'on' : 'off').catch(() => {});
      return next;
    });
  }, []);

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
      if (e.key === 'F2' && (page === 'purchase' || page === 'sale')) { /* خرید: فوکوس جستجو؛ فروش: ثبت و چاپ (خود صفحه) */ }
      else if (fkeys[e.key]) { e.preventDefault(); quick(fkeys[e.key]); }
      else if (e.key === 'F9') {
        // از v0.43.12 ثبت و چاپ فروش با F2 است؛ F9 فقط به صفحهٔ فروش می‌برد.
        e.preventDefault();
        if (page !== 'sale') setPage('sale');
      } else if (e.key === 'F1') {
        e.preventDefault();
        if (helpPanel) { setHelpPanel(false); setFieldHelpInfo(null); }
        else {
          const el = document.activeElement as HTMLElement | null;
          const label = el?.closest?.('.field')?.getAttribute('data-field-label');
          const text = label ? fieldHelp(label) : null;
          setFieldHelpInfo(label && text ? { label, text } : null);
          setHelpPanel(true);
        }
      }
      else if (e.key === 'F11') { e.preventDefault(); setCalcOpen(o => !o); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setGlobalSearch(true); }
      else if (e.key === 'Escape') { setGlobalSearch(false); setShowPrint(false); setHelpPanel(false); setFieldHelpInfo(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [page, quick, helpPanel]);

  const goIntent = useCallback((pg: string, intentType?: string) => {
    setPage(pg);
    if (intentType) setIntent({ type: intentType, nonce: Date.now() });
  }, []);
  goIntentRef.current = goIntent;
  const store: Store | null = data ? { ...data, currentUser: auth?.currentUser ?? null, auth, refreshAuth: async () => setAuth(await api().authStatus()), logout: doLogout, refresh, toast, act, go: setPage, goIntent,
    showConfirm: (docId: number) => setConfirmDocId(docId) } : null;
  const notifCount = (data?.alerts?.length ?? 0) + (data?.lowStock?.length ?? 0);
  const pendingSiteOrders = Number(syncStatus?.pendingOrdersCount ?? 0);
  useEffect(() => {
    if (!globalSearch || !gq.trim()) { setSearchData(null); return; }
    const timer = setTimeout(() => {
      api().globalSearch(gq.trim()).then((d: any) => setSearchData(d ? { documents: asArray(d.documents), products: asArray(d.products), parties: asArray(d.parties), cheques: asArray(d.cheques) } : null)).catch(() => setSearchData(null));
    }, 180);
    return () => clearTimeout(timer);
  }, [gq, globalSearch]);

  if (auth?.bootstrapRequired) return (
    <FirstRunSetup stage={auth.bootstrapStage}
      onStage={(st: any) => setAuth(st)}
      onDone={async (st: any) => { setAuth(st); await refresh().catch(() => {}); }} />);
  if (auth && auth.loginRequired && !auth.currentUser) return (
    <AuthLogin onDone={async (st: any) => { setAuth(st); await refresh().catch(() => {}); }} toast={toast} />);

  return (
    <div className="shell">
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
        <div className="brand">
          <img src={logo} alt="لوگوی پازل سلامتی" />
          <div className="brand-text"><strong>پازل سلامتی</strong><span>حسابداری و انبارداری</span></div>
        </div>
        <nav className="side-nav" aria-label="منوی اصلی برنامه">
        {NAV_SECTIONS.map(section => section.title === 'اصلی' ? (
          <div key={section.title} className="nav-group">
            {section.items.map(item => (
              <button key={item.key} className={`nav-item ${page === item.key ? 'active' : ''}`}
                onClick={() => { setPage(item.key); setActiveSub(''); setOpenMenu(null); }} title={item.label}>
                <Icon name={item.icon} size={20} /><span className="nav-label">{item.label}</span>
              </button>))}
          </div>
        ) : (
          <div key={section.title} className="nav-group">
            <button className={`nav-item ${section.items.some(i => i.key === page || i.subs.some(x => x.page === page)) ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === section.title ? null : section.title)}
              title={section.title} aria-expanded={openMenu === section.title}>
              <Icon name={section.title === 'عملیات فروشگاه' ? 'cart' : section.title === 'سایت' ? 'globe' : section.title === 'مالی' ? 'wallet' : section.title === 'گزارشات' ? 'chart' : 'settings'} size={20} />
              <span className="nav-label">{section.title}</span>
              {section.title === 'سایت' && pendingSiteOrders > 0 &&
                <span className="nav-count-badge" title={`${faNum(pendingSiteOrders)} سفارش سایت در انتظار تأیید`}>{faNum(pendingSiteOrders)}</span>}
              <span className={`nav-chev ${openMenu === section.title ? 'open' : ''}`}><Icon name="chevron" size={15} /></span>
            </button>
            {!collapsed && openMenu === section.title && (
              <div className="submenu">
                {section.items.map(item => (
                  <div key={item.key}>
                    <button className={`sub-item ${page === item.key || item.subs.some(x => x.page === page && activeSub === x.page + (x.intent ?? '')) ? 'active' : ''}`}
                      onClick={() => {
                        setOpenGroup(openGroup === item.key ? null : item.key);
                        if (section.title !== 'گزارشات') { setPage(item.key); setActiveSub(''); }
                      }} aria-expanded={openGroup === item.key}>
                      {item.subs.length === 0 ? <Icon name={item.icon} size={15} /> : <span className="sub-dot" />}{item.label}
                      {item.badge && <span className="nav-badge">{item.badge}</span>}
                      {item.key === 'site-orders' && pendingSiteOrders > 0 &&
                        <span className="nav-count-badge" title={`${faNum(pendingSiteOrders)} سفارش تازهٔ سایت`}>{faNum(pendingSiteOrders)}</span>}
                      {item.subs.length > 0 && <span className={`nav-chev ${openGroup === item.key ? 'open' : ''}`}><Icon name="chevron" size={13} /></span>}
                    </button>
                    {openGroup === item.key && item.subs.map(sub => (
                      <button key={sub.page + (sub.intent ?? '')} className={`sub-item nested ${sub.tone ? 'tone-' + sub.tone : ''} ${activeSub === sub.page + (sub.intent ?? '') ? 'active' : ''}`}
                        onClick={() => { goIntent(sub.page, sub.intent); setActiveSub(sub.page + (sub.intent ?? '')); }}>
                        <Icon name="swap" size={13} />{sub.label}
                      </button>))}
                  </div>))}
              </div>)}
          </div>
        ))}
        </nav>
        <div className="side-foot">{versionLabel()}<br />آفلاین‌اول — داده روی همین کامپیوتر</div>
      </aside>

      <div className="main">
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
          ] as const).map(([type, label, icon, key]) => (
            <button key={type} className="shortcut-btn" onClick={() => quick(type)} title={`${label} (${key})`}>
              <Icon name={icon} size={16} />{label}<span className="kbd">{key}</span>
            </button>))}
          <button className="shortcut-btn" onClick={() => { setPage('site-orders'); setOpenMenu('سایت'); setActiveSub(''); }}
            title={pendingSiteOrders > 0 ? `${faNum(pendingSiteOrders)} سفارش سایت در انتظار تأیید` : 'سفارش‌های سایت'}>
            <Icon name="globe" size={16} />سفارش‌های سایت
            {pendingSiteOrders > 0 && <span className="count-badge">{faNum(pendingSiteOrders)}</span>}
          </button>
          <button className={`shortcut-btn ${calcOpen ? 'active' : ''}`} onClick={() => setCalcOpen(o => !o)} title="ماشین‌حساب (F11)">
            <Icon name="calc" size={16} />ماشین‌حساب<span className="kbd">F11</span>
          </button>
          <NotesShortcut toast={toast} />
        </nav>
        <header className="glass topbar">
          <button className="icon-btn" aria-label="جمع کردن منو" onClick={() => setCollapsed(c => !c)}><Icon name="menu" size={19} /></button>
          <h2 className={page === 'sales-return' || page === 'purchase-return' ? 'title-return' : ''}>{TITLES[page]}</h2>
          <button type="button" className="btn ghost help-title-btn" title="راهنمای همین صفحه (F1)"
            onClick={() => setHelpPanel(o => !o)}>؟ راهنما</button>
          <span className="spacer" />
          <button type="button" className={`offline-dot sync-dot sync-${syncStatus?.state ?? 'disabled'}`}
            title={`همگام‌سازی سایت: ${syncStatus?.stateFa ?? 'نامشخص'}${syncStatus?.pendingCount ? ` — ${faNum(syncStatus.pendingCount)} رویداد در صف` : ''}${syncStatus?.lastSyncAt ? ` — آخرین: ${toShamsi(String(syncStatus.lastSyncAt).slice(0, 10))}` : ''}${syncStatus?.lastError ? ` — ${syncStatus.lastError}` : ''}`}
            aria-label={`همگام‌سازی سایت: ${syncStatus?.stateFa ?? 'نامشخص'}`}
            onClick={() => { setPage('site-connection'); setOpenMenu('سایت'); setActiveSub(''); }} />
          <span className="chip">{toShamsi(localIsoDate())}</span>
          <button className="icon-btn" aria-label="تم تیره/روشن" title={theme === 'dark' ? 'تم روشن' : 'تم تیره'} onClick={toggleTheme}>
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} /></button>
          <button className="icon-btn" aria-label="صدای اسکن" title={scanSound ? 'صدای اسکن: روشن' : 'صدای اسکن: خاموش'} onClick={toggleScanSound}>
            <Icon name={scanSound ? 'volume' : 'volumeOff'} size={18} /></button>
          <button className="icon-btn help-btn" aria-label="راهنمای میان‌برها" title="راهنمای میان‌برها" onClick={() => setShowHelp(true)}>؟</button>
          <button className="icon-btn" aria-label="جست‌وجوی سراسری" onClick={() => setGlobalSearch(true)}><Icon name="search" size={18} /></button>
          <button className="icon-btn" aria-label="اعلان‌ها" onClick={() => setPage(data?.alerts?.length ? 'cheques' : 'products')}>
            <Icon name="bell" size={18} />
            {notifCount > 0 && <span className="count">{faNum(notifCount)}</span>}
          </button>
          <div className="user-chip">
            <div className="avatar">{(auth?.currentUser?.name ?? data?.users?.[0]?.name ?? 'ک').slice(0, 1)}</div>
            <div><div style={{ fontWeight: 700, fontSize: 13 }}>{auth?.currentUser?.name ?? data?.users?.[0]?.name ?? 'کاربر'}</div>
              <div className="muted">{auth?.currentUser ? (auth.currentUser.role_name ?? ROLE_FA[auth.currentUser.role] ?? 'صاحب کار') : 'کاربر پیش‌فرض'}</div></div>
            {(() => {
              // تعویض کاربر فقط وقتی واقعاً دست‌کم دو کاربر بدون رمز هست و کاربر جاری جزوشان است؛
              // وگرنه کادر خالی بی‌مصرف کنار نام دیده می‌شود.
              const switchable = ((auth?.users ?? []) as any[]).filter((u: any) => u.active && !u.has_password);
              const currentId = auth?.currentUser?.id ?? 1;
              if (auth?.loginRequired || switchable.length < 2 || !switchable.some((u: any) => u.id === currentId)) return null;
              return <select className="input user-switch" aria-label="تعویض کاربر" title="تعویض کاربر" value={currentId}
                onChange={async e => { try { setAuth(await api().selectUser(+e.target.value)); await refresh(); } catch (err: any) { toast(err.message, 'err'); } }}>
                {switchable.map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>;
            })()}
            {auth?.loginRequired && auth?.currentUser &&
              <button className="btn ghost" title="قفل و خروج" onClick={() => void doLogout()}>قفل / خروج</button>}
          </div>
        </header>


        <UpdateBanner state={updateState} currentVersion={APP_VERSION} />
        {auth?.defaultsNotice && (
          <div className="alert-strip defaults-notice">
            <span>کاربران پیش‌فرض فعال‌اند: «کاربر ۱» و «کاربر ۲» هر دو مدیر کامل و بدون رمز.
              هر وقت خواستید از <button type="button" className="link-btn" onClick={() => goIntent('settings', 'users')}>تنظیمات ← کاربران و دسترسی</button> نام، نقش و رمز را عوض کنید.</span>
            <button className="btn ghost" onClick={async () => setAuth(await api().dismissDefaultUsersNotice())}>متوجه شدم</button>
          </div>)}
        {(() => {
          const seenKey = 'pazel.helpSeen.' + page + (intent?.type ? ':' + intent.type : '');
          let seen = true;
          try { seen = localStorage.getItem(seenKey) === '1'; } catch { /* حافظه در دسترس نیست */ }
          if (seen || !pageHelp(page, intent?.type)) return null;
          return (
            <div className="alert-strip help-first-strip" key={seenKey + helpSeenTick}>
              <span>اولین بار اینجایید؟ راهنما را ببینید (F1)</span>
              <span className="row" style={{ gap: 6 }}>
                <button type="button" className="btn ghost" onClick={() => setHelpPanel(true)}>راهنما را ببینید</button>
                <button type="button" className="btn ghost" onClick={() => {
                  try { localStorage.setItem(seenKey, '1'); } catch { /* حافظه در دسترس نیست */ }
                  setHelpSeenTick(t => t + 1);
                }}>متوجه شدم</button>
              </span>
            </div>);
        })()}
        <div className="content-wrap">
        <main className="content" key={page}>
          <ErrorBoundary key={page + (intent?.type ?? '')}>
          {loading || !store ? (
            <div className="loading"><div className="spinner" /><p>در حال بارگذاری اطلاعات فروشگاه…</p></div>
          ) : page === 'dashboard' ? <><RemindersCard s={store} /><SiteOrdersPanel s={store} compact /><Dashboard s={store} /><DashboardCards s={store} /></>
            : page === 'site-orders' ? <SiteOrdersPanel s={store} />
            : page === 'site-shipping' ? <SiteShippingPage s={store} />
            : page === 'site-returns' ? <SiteReturnsPage s={store} />
            : page === 'site-discounts' ? <SiteDiscountsPage s={store} />
            : page === 'site-settlements' ? <SiteSettlementsPage s={store} />
            : page === 'site-connection' ? <SiteConnectionPage s={store} />
            : page === 'sale' ? <SalePage s={store} onDoc={d => setConfirmDocId(d.id)} />
            : page === 'purchase' ? <PurchasePage s={store} />
            : page === 'purchase-invoices' ? <PurchaseInvoicesPage s={store} />
            : page === 'sale-invoices' ? <SaleInvoicesPage s={store} />
            : page === 'sales-return' ? <ReturnPage s={store} kind="sale" />
            : page === 'purchase-return' ? <ReturnPage s={store} kind="purchase" />
            : page === 'products' ? <ProductsPage s={store} intent={intent} />
            : page === 'warehouse' ? <ProductsPage s={store} warehouseOnly intent={intent} />
            : page === 'parties' ? <PartiesPage s={store} intent={intent} />
            : page === 'payments' ? <><PaymentsPage s={store} intent={intent} /><AllocationCard s={store} /></>
            : page === 'cheques' ? <ChequesFullPage s={store} intent={intent} />
            : page === 'ledger' ? <LedgerPage s={store} />
            : page === 'ledger-std' ? <LedgerStandardPage s={store} intent={intent} />
            : page === 'reports' ? <ReportsPage s={store} intent={intent} />
            : page === 'start' ? <StartPage s={store} />
            : page === 'help' ? <HelpPage goIntent={goIntent} />
            : <SettingsShell s={store} version={APP_VERSION} updateState={updateState} intent={intent} theme={theme} scanSound={scanSound} onToggleTheme={toggleTheme} onToggleScanSound={toggleScanSound} />}
          </ErrorBoundary>
        </main>
        {helpPanel && <HelpPanel page={page} intent={intent?.type} fieldHelpInfo={fieldHelpInfo} goIntent={goIntent} onClose={() => { setHelpPanel(false); setFieldHelpInfo(null); }} />}
        </div>
      </div>

      {showPrint && store && (
        <Modal title="پیش‌نمایش فیش و لیبل" onClose={() => setShowPrint(false)}>
          <ReceiptPreview doc={lastDoc} products={store.products} />
          <div className="row end noprint" style={{ marginTop: 14 }}>
            <button className="btn ghost" onClick={() => setShowPrint(false)}>بستن</button>
            <button className="btn primary" onClick={() => void exportPdf('pazel-receipt').then(p => p && toast('PDF ذخیره شد')).catch((e: any) => toast(e.message, 'err'))}><Icon name="print" size={17} />خروجی PDF</button>
          </div>
        </Modal>)}
      {globalSearch && store && (
        <Modal wide title="جست‌وجوی سراسری" onClose={() => setGlobalSearch(false)}>
          <SearchBox value={gq} onChange={setGq} placeholder="شماره فاکتور، نام تأمین‌کننده یا مشتری، نام کالا، شماره چک یا صیادی…" />
          <div style={{ display: 'grid', gap: 7, marginTop: 14, maxHeight: '55vh', overflowY: 'auto' }}>
            {(searchData?.documents ?? []).map((d: any) => (
              <button key={'d' + d.id} className="btn ghost" style={{ justifyContent: 'space-between' }}
                onClick={() => { setGlobalSearch(false); setDetailDocId(d.id); }}>
                <span>{d.doc_type === 'purchase' ? 'فاکتور خرید' : d.doc_type === 'sale' ? 'فاکتور فروش' : d.doc_type} شماره {faNum(d.doc_number)}
                  {d.supplier_invoice_no ? ` — شماره تأمین‌کننده ${d.supplier_invoice_no}` : ''}
                  {d.party_name ? ` — ${d.party_name}` : ''}</span>
                <span className="muted">{faMoney(d.total_rials)}</span></button>))}
            {(searchData?.products ?? []).map((p: any) => (
              <button key={'p' + p.id} className="btn ghost" style={{ justifyContent: 'space-between' }}
                onClick={() => { setGlobalSearch(false); goIntent('reports', 'report:kardex:' + p.id); }}>
                <span>کالا: {p.name}</span><span className="muted">{p.barcode ?? ''} — کارتکس</span></button>))}
            {(searchData?.parties ?? []).map((x: any) => (
              <button key={x.partyType + x.id} className="btn ghost" style={{ justifyContent: 'space-between' }}
                onClick={() => { setGlobalSearch(false);
                  if (x.partyType === 'supplier') goIntent('reports', 'report:supplier-statement:' + x.id);
                  else goIntent('parties', 'customers'); }}>
                <span>{x.partyType === 'supplier' ? 'تأمین‌کننده' : 'مشتری'}: {x.name}</span>
                <span className="muted">{x.partyType === 'supplier' ? 'کارنامه حساب' : ''}</span></button>))}
            {(searchData?.cheques ?? []).map((c: any) => (
              <button key={'c' + c.id} className="btn ghost" style={{ justifyContent: 'space-between' }}
                onClick={() => { setGlobalSearch(false); goIntent('reports', 'report:cheque-history:' + c.id); }}>
                <span>چک {c.direction === 'receivable' ? 'دریافتی' : 'پرداختی'} {c.cheque_number}
                  {c.party_name ? ` — ${c.party_name}` : ''}</span>
                <span className="muted">{faMoney(c.amount_rials)} — گردش چک</span></button>))}
            {gq.trim() && searchData && !searchData.documents.length && !searchData.products.length
              && !searchData.parties.length && !searchData.cheques.length &&
              <p className="muted" style={{ textAlign: 'center' }}>چیزی با این جست‌وجو پیدا نشد.</p>}
            {!gq.trim() && <p className="muted" style={{ textAlign: 'center' }}>
              با شماره فاکتور، نام تأمین‌کننده یا کالا هر سندی را پیدا کنید.</p>}
          </div>
        </Modal>)}
      {confirmDocId > 0 && store && (
        <DocConfirmModal s={store} docId={confirmDocId} onClose={() => setConfirmDocId(0)} />)}
      {detailDocId > 0 && store && (
        <DocDetailModal s={store} docId={detailDocId} onClose={() => setDetailDocId(0)} />)}
      {showHelp && (
        <Modal wide title="راهنمای میان‌برهای صفحه‌کلید" onClose={() => setShowHelp(false)}>
          <div className="help-grid">
            <div>
              <h4>سراسری برنامه</h4>
              <ul className="help-list">
                <li><span className="kbd">F2</span> فروش جدید (در فاکتور خرید: جستجوی کالا)</li>
                <li><span className="kbd">F3</span> خرید جدید</li>
                <li><span className="kbd">F4</span> کالای جدید</li>
                <li><span className="kbd">F5</span> مشتری جدید</li>
                <li><span className="kbd">F6</span> دریافت</li>
                <li><span className="kbd">F7</span> پرداخت</li>
                <li><span className="kbd">F8</span> چک‌ها</li>
                <li><span className="kbd">F2</span> فروش؛ در صفحهٔ فروش: ثبت و چاپ (دو بار F2)</li>
                <li><span className="kbd">F10</span> گزارش‌ها</li>
                <li><span className="kbd">F11</span> ماشین‌حساب</li>
                <li><span className="kbd">Ctrl+K</span> جست‌وجوی سراسری</li>
                <li><span className="kbd">Esc</span> بستن پنجره</li>
              </ul>
              <p className="muted">بررسی به‌روزرسانی در منوی «سیستم ← تنظیمات» است.</p>
              <button type="button" className="btn primary" onClick={() => { setShowHelp(false); setPage('help'); setActiveSub(''); }}>آموزش کامل</button>
            </div>
            <div>
              <h4>فاکتور خرید</h4>
              <ul className="help-list">
                <li><span className="kbd">Enter</span> انتخاب کالا ← مقدار ← قیمت ← ردیف بعد</li>
                <li><span className="kbd">Shift+Enter</span> ساخت کالای جدید همان‌جا</li>
                <li><span className="kbd">↑</span><span className="kbd">↓</span> انتخاب از فهرست پیشنهادها</li>
                <li><span className="kbd">Tab</span> فیلدهای فرعی</li>
                <li><span className="kbd">Ctrl+Del</span> حذف ردیف</li>
                <li><span className="kbd">Ctrl+Z</span> بازگشت، <span className="kbd">Ctrl+Y</span> جلو</li>
                <li><span className="kbd">Ctrl+Enter</span> ثبت نهایی خرید</li>
                <li>میان‌بر «مقدار*قیمت» در فیلد مقدار یا قیمت؛ مثل ۱۰*۲۵۰۰۰۰</li>
                <li>ردیف‌ها از اکسل با چسباندن (Ctrl+V) اضافه می‌شوند و تصویر فاکتور را می‌شود روی صفحه کشید و رها کرد.</li>
                <li>در تاریخ شمسی: <span className="kbd">↑</span><span className="kbd">↓</span> یک روز، با Shift یک هفته، <span className="kbd">Alt+↓</span> تقویم.</li>
              </ul>
              <p className="muted">پیش‌نویس خرید خودکار ذخیره می‌شود و بعد از بسته شدن ناگهانی برمی‌گردد.</p>
            </div>
          </div>
        </Modal>)}
      {calcOpen && <CalculatorWindow onClose={() => setCalcOpen(false)} />}
      <div className="toasts">
        {toasts.map(t => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <Icon name={t.kind === 'ok' ? 'check' : 'alert'} size={18} />{t.msg}
            {t.fix && <button className="toast-fix" onClick={() => {
              const f = t.fix as FixLink; setToasts(x => x.filter(y => y.id !== t.id)); goIntentRef.current(f.page, f.intent);
            }}>برو درستش کن: {t.fix.label}</button>}
          </div>))}
      </div>
    </div>
  );
}

/** راه‌اندازی اول نصب تازه: ورود موقت، بعد ساخت اجباری مدیر اصلی. */
function FirstRunSetup({ stage, onStage, onDone }: any) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const doLogin = async () => {
    setBusy(true); setError('');
    try { onStage(await api().bootstrapLogin(username.trim(), password)); setUsername(''); setPassword(''); }
    catch (e: any) { setError(clean(e)); setPassword(''); }
    finally { setBusy(false); }
  };
  const doCreate = async () => {
    if (password !== confirm) { setError('رمز و تکرارش یکی نیست'); return; }
    setBusy(true); setError('');
    try { onDone(await api().createMainAdmin({ username: username.trim(), name: name.trim(), password })); }
    catch (e: any) { setError(clean(e)); }
    finally { setBusy(false); }
  };
  const creating = stage === 'create_admin';
  return (
    <div className="auth-wrap">
      <div className="glass auth-card auth-card-simple">
        <img src={logo} alt="لوگوی پازل سلامتی" className="auth-logo" />
        <strong style={{ fontSize: 17 }}>{creating ? 'ساخت مدیر اصلی' : 'ورود'}</strong>
        {creating
          ? <span className="muted" style={{ fontSize: 13 }}>نام کاربری و رمز خودتان را بسازید؛ از این به بعد با همین وارد می‌شوید.</span>
          : null}
        {creating && (
          <input className="input" placeholder="نام و نام خانوادگی" value={name} autoFocus
            onChange={e => { setName(e.target.value); setError(''); }} />)}
        <input className={`input ${error ? 'input-error' : ''}`} dir="ltr" placeholder="نام کاربری" value={username}
          autoFocus={!creating} autoComplete="username"
          onChange={e => { setUsername(e.target.value); setError(''); }}
          onKeyDown={e => { if (e.key === 'Enter' && !creating && username.trim() && password) void doLogin(); }} />
        <input className={`input ${error ? 'input-error' : ''}`} type="password"
          placeholder={creating ? 'رمز تازه' : 'کلمه عبور'} value={password}
          autoComplete={creating ? 'new-password' : 'current-password'}
          onChange={e => { setPassword(e.target.value); setError(''); }}
          onKeyDown={e => { if (e.key === 'Enter' && !creating && username.trim() && password) void doLogin(); }} />
        {creating && (
          <input className={`input ${error ? 'input-error' : ''}`} type="password" placeholder="تکرار رمز تازه" value={confirm}
            autoComplete="new-password"
            onChange={e => { setConfirm(e.target.value); setError(''); }}
            onKeyDown={e => { if (e.key === 'Enter' && username.trim() && name.trim() && password && confirm) void doCreate(); }} />)}
        {error && <div className="auth-error" role="alert"><Icon name="alert" size={17} />{error}</div>}
        <button className="btn primary big" disabled={busy || !username.trim() || !password || (creating && (!name.trim() || !confirm))}
          onClick={() => void (creating ? doCreate() : doLogin())}>
          {creating ? 'ساخت مدیر اصلی و ورود' : 'ورود'}</button>
        {!creating && (
          <span className="muted" style={{ fontSize: 13, lineHeight: 1.9 }}>
            راه‌اندازی اول برنامه است؛ با نام کاربری <b dir="ltr">admin</b> و کلمهٔ عبور <b dir="ltr">123654</b> وارد شوید.
            بعد از ورود، نام کاربری و رمز خودتان را می‌سازید.
          </span>)}
      </div>
    </div>);
}

function AuthLogin({ onDone }: any) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shake, setShake] = useState(0);
  const pwRef = useRef<HTMLInputElement>(null);
  const submit = async () => {
    setBusy(true); setError('');
    try { onDone(await api().login(username.trim(), password)); }
    catch (e: any) {
      // خطا همین‌جا داخل کارت ورود دیده می‌شود (توست بیرون این صفحه رندر نمی‌شد).
      setError('نام کاربری یا کلمه عبور اشتباه است');
      setPassword(''); setShake(n => n + 1);
      requestAnimationFrame(() => pwRef.current?.focus());
    } finally { setBusy(false); }
  };
  return (
    <div className="auth-wrap">
      <div key={shake} className={`glass auth-card auth-card-simple ${error ? 'shake' : ''}`}>
        <img src={logo} alt="لوگوی پازل سلامتی" className="auth-logo" />
        <input className={`input ${error ? 'input-error' : ''}`} dir="ltr" placeholder="نام کاربری" value={username} autoFocus
          autoComplete="username" onChange={e => { setUsername(e.target.value); setError(''); }}
          onKeyDown={e => { if (e.key === 'Enter' && username.trim() && password) void submit(); }} />
        <input ref={pwRef} className={`input ${error ? 'input-error' : ''}`} type="password" placeholder="کلمه عبور" value={password}
          autoComplete="current-password" onChange={e => { setPassword(e.target.value); setError(''); }}
          onKeyDown={e => { if (e.key === 'Enter' && username.trim() && password) void submit(); }} />
        {error && <div className="auth-error" role="alert"><Icon name="alert" size={17} />{error}</div>}
        <button className="btn primary big" disabled={!username.trim() || !password || busy}
          onClick={() => void submit()}>ورود</button>
      </div>
    </div>);
}
