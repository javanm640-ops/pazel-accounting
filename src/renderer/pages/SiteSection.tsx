import { useCallback, useEffect, useState } from 'react';
import { api, asArray, faMoney, faNum, parseNum, type Store } from '../api';
import { Badge, Card, DataTable, Empty, EmptyState, Field, Icon, SearchBox } from '../ui';
import { EMPTY_STATES } from '../../shared/help';
import { toShamsi } from '../../shared/format';
import {
  PUZZLE_TIME_MODES, shippingMethodFa, siteOrderStatusFa,
  type SiteCoupon, type SiteDiscounts,
} from '../../shared/siteSection';
import { SiteSyncQueueCard, SiteSyncSettings } from './SiteSync';
import { ShamsiDatePicker } from '../ShamsiDatePicker';

const fmtDate = (iso?: string | null) => {
  if (!iso) return '—';
  const d = String(iso).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? toShamsi(d) : String(iso);
};
const moneyOrDash = (rials: number | null | undefined) =>
  rials === null || rials === undefined ? '—' : faMoney(rials);

/** بارگذاری زنده از سایت با وضعیت خطای صادقانه و دکمهٔ تلاش دوباره؛ دادهٔ ساختگی نیست. */
function useSiteData<T>(loader: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await loader()); setError(''); }
    catch (e: any) { setError(e?.message ?? 'دریافت از سایت ناموفق بود'); }
    finally { setLoading(false); }
    // loader در هر رندر تازه است؛ بارگذاری فقط با reload دستی/اولین بار انجام می‌شود.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload };
}

function SiteDataState({ loading, error, reload, loadingText }: {
  loading: boolean; error: string; reload: () => Promise<void>; loadingText: string;
}) {
  if (loading) return <p className="muted">{loadingText}</p>;
  if (error) return (
    <div>
      <p className="muted" style={{ color: 'var(--danger, #c0392b)' }}>{error}</p>
      <button className="btn" style={{ marginTop: 8 }} onClick={() => void reload()}>
        <Icon name="refresh" size={16} />تلاش دوباره</button>
    </div>);
  return null;
}

const RefreshBtn = ({ busy, onClick, label = 'دریافت دوباره از سایت' }: any) => (
  <button className="btn" disabled={busy} onClick={onClick}>
    <Icon name="refresh" size={16} />{busy ? 'در حال دریافت…' : label}</button>
);

// ---------- ارسال و کد رهگیری ----------
export function SiteShippingPage({ s }: { s: Store }) {
  const [orders, setOrders] = useState<any[]>([]);
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<'all' | 'no-code' | 'has-code'>('all');
  const [busy, setBusy] = useState('');
  const reload = useCallback(() => {
    void api().listSiteOrders().then((d: any) => {
      const rows = asArray(d).filter((o: any) => !['cancelled', 'dismissed'].includes(o.effectiveStatus));
      setOrders(rows);
      setCodes(Object.fromEntries(rows.map((o: any) => [o.site_order_id, o.trackingCode ?? ''])));
    }).catch(() => setOrders([]));
  }, []);
  useEffect(reload, [reload, s.documents]);
  const pull = async () => {
    setBusy('pull');
    try {
      const r = await api().pullSiteOrdersNow();
      s.toast(Number(r?.created ?? 0) > 0
        ? `${faNum(r.created)} سفارش تازه از سایت دریافت شد`
        : 'سفارش‌ها از سایت دریافت شد؛ سفارش تازه‌ای نبود');
      reload(); await s.refresh();
    } catch (e: any) { s.toast(e.message, 'err'); }
    finally { setBusy(''); }
  };
  const register = async (o: any) => {
    const code = String(codes[o.site_order_id] ?? '').trim();
    if (!code) { s.toast('کد رهگیری را وارد کنید', 'err'); return; }
    setBusy(o.site_order_id);
    try {
      await api().registerSiteTrackingCode(o.site_order_id, code);
      s.toast(`کد رهگیری سفارش ${o.site_order_id} روی سایت ثبت شد`);
      reload(); await s.refresh();
    } catch (e: any) { s.toast(e.message, 'err'); }
    finally { setBusy(''); }
  };
  const visible = orders.filter(o =>
    filter === 'all' ? true : filter === 'has-code' ? !!o.trackingCode : !o.trackingCode);
  return (
    <Card title="ارسال و کد رهگیری" icon="truck"
      action={<button className="btn primary" disabled={busy === 'pull'} onClick={() => void pull()}>
        <Icon name="download" size={16} />{busy === 'pull' ? 'در حال دریافت…' : 'دریافت سفارش‌های سایت'}</button>}>
      <div className="row" style={{ marginBottom: 12 }}>
        {([['all', 'همه سفارش‌ها'], ['no-code', 'بدون کد رهگیری'], ['has-code', 'دارای کد رهگیری']] as const)
          .map(([k, label]) => (
            <button key={k} className={`btn ${filter === k ? 'primary' : 'ghost'}`}
              onClick={() => setFilter(k)}>{label}</button>))}
        <span className="chip">{faNum(visible.length)} سفارش</span>
      </div>
      {!orders.length
        ? <EmptyState icon="truck" text={EMPTY_STATES.siteOrders.text} button={EMPTY_STATES.siteOrders.button}
            onAction={() => void pull()} />
        : !visible.length
          ? <EmptyState icon="search" text={EMPTY_STATES.filtered.text} button={EMPTY_STATES.filtered.button}
              onAction={() => setFilter('all')} />
          : <DataTable rows={visible} emptyText="" cols={[
            { key: 'order', title: 'سفارش سایت', render: (o: any) => (
              <div><strong>{o.site_order_id}</strong>
                <div className="muted">{fmtDate(o.site_created_at)}</div></div>) },
            { key: 'customer', title: 'مشتری', render: (o: any) => (
              <div>{o.customer_name ?? 'مشتری سایت'}
                {o.customer_phone && <div className="muted" dir="ltr" style={{ textAlign: 'right' }}>{o.customer_phone}</div>}
                {o.customer_address && <div className="muted">{o.customer_address}</div>}</div>) },
            { key: 'method', title: 'روش ارسال', render: (o: any) => shippingMethodFa(o.shippingMethod) },
            { key: 'status', title: 'وضعیت', render: (o: any) => (
              <Badge kind={o.trackingCode ? 'ok' : o.paid ? 'warn' : ''}>
                {o.trackingCode ? 'ارسال‌شده' : siteOrderStatusFa(o.order_status)}</Badge>) },
            { key: 'total', title: 'مبلغ سفارش', className: 'num-cell', render: (o: any) => faMoney(o.total_rials) },
            { key: 'code', title: 'کد رهگیری', render: (o: any) => (
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <input className="input" dir="ltr" placeholder="کد رهگیری پست/پیک"
                  aria-label={`کد رهگیری سفارش ${o.site_order_id}`}
                  value={codes[o.site_order_id] ?? ''}
                  onChange={e => setCodes({ ...codes, [o.site_order_id]: e.target.value })}
                  onKeyDown={e => { if (e.key === 'Enter') void register(o); }} />
                <button className="btn primary" disabled={busy === o.site_order_id}
                  onClick={() => void register(o)}>
                  {busy === o.site_order_id ? 'در حال ثبت…' : o.trackingCode ? 'به‌روزرسانی' : 'ثبت کد'}</button>
              </div>) },
          ]} />}
      <p className="muted" style={{ marginTop: 10 }}>
        کد رهگیری اول روی سایت ثبت می‌شود و بعد در برنامه می‌نشیند؛ اگر سایت خطا بدهد،
        چیزی در برنامه عوض نمی‌شود. چاپ برچسب ارسال هنوز در برنامه نیست.</p>
    </Card>
  );
}

// ---------- مرجوعی‌های سایت ----------
export function SiteReturnsPage({ s }: { s: Store }) {
  const { data, error, loading, reload } = useSiteData(() => api().listSiteReturns());
  const rows = asArray(data?.returns);
  return (
    <Card title="مرجوعی‌های سایت" icon="undo"
      action={<RefreshBtn busy={loading} onClick={() => void reload()} />}>
      <SiteDataState loading={loading} error={error} reload={reload}
        loadingText="در حال دریافت مرجوعی‌ها از سایت…" />
      {!loading && !error && (!rows.length
        ? <Empty text="مرجوعی‌ای از سایت دریافت نشد" />
        : <DataTable rows={rows} emptyText="" cols={[
          { key: 'id', title: 'مرجوعی', render: (r: any) => r.id },
          { key: 'order', title: 'سفارش سایت', render: (r: any) => r.siteOrderId ?? '—' },
          { key: 'customer', title: 'مشتری', render: (r: any) => (
            <div>{r.customerName ?? '—'}
              {r.customerPhone && <div className="muted" dir="ltr" style={{ textAlign: 'right' }}>{r.customerPhone}</div>}</div>) },
          { key: 'date', title: 'تاریخ', render: (r: any) => fmtDate(r.createdAt) },
          { key: 'status', title: 'وضعیت', render: (r: any) =>
            <Badge kind={r.status === 'approved' || r.status === 'refunded' ? 'ok' : r.status === 'rejected' ? 'bad' : 'warn'}>
              {siteOrderStatusFa(r.status)}</Badge> },
          { key: 'reason', title: 'علت', render: (r: any) => r.reason ?? '—' },
          { key: 'items', title: 'اقلام', render: (r: any) => r.itemsCount === null ? '—' : faNum(r.itemsCount) },
          { key: 'amount', title: 'مبلغ', className: 'num-cell', render: (r: any) => moneyOrDash(r.amountRials) },
        ]} />)}
      <p className="muted" style={{ marginTop: 10 }}>
        این فهرست زنده از سایت خوانده می‌شود. برگشت پول و کالا در حسابداری با سند
        «برگشت از فروش» و تصمیم مدیر ثبت می‌شود، نه خودکار.</p>
    </Card>
  );
}

// ---------- تسویهٔ زرین‌پال ----------
export function SiteSettlementsPage({ s }: { s: Store }) {
  const { data, error, loading, reload } = useSiteData(() => api().listSiteSettlements());
  const rows = asArray(data?.settlements);
  const totals = data?.totals;
  return (
    <Card title="تسویهٔ زرین‌پال" icon="wallet"
      action={<RefreshBtn busy={loading} onClick={() => void reload()} />}>
      <SiteDataState loading={loading} error={error} reload={reload}
        loadingText="در حال دریافت تسویه‌ها از سایت…" />
      {!loading && !error && <>
        <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
          <span className="chip">تعداد تسویه: {faNum(totals?.count ?? rows.length)}</span>
          <span className="chip">جمع مبلغ: {faMoney(totals?.amountRials ?? 0)}</span>
          <span className="chip">جمع کارمزد: {faMoney(totals?.feeRials ?? 0)}</span>
          <span className="chip">جمع خالص واریزی: {faMoney(totals?.netRials ?? 0)}</span>
        </div>
        {!rows.length
          ? <Empty text="تسویه‌ای از سایت دریافت نشد" />
          : <DataTable rows={rows} emptyText="" cols={[
            { key: 'date', title: 'تاریخ تسویه', render: (r: any) => fmtDate(r.date) },
            { key: 'ref', title: 'مرجع/شناسه', render: (r: any) => r.reference ?? r.id },
            { key: 'orders', title: 'سفارش‌ها', render: (r: any) => r.orderCount === null ? '—' : faNum(r.orderCount) },
            { key: 'amount', title: 'مبلغ', className: 'num-cell', render: (r: any) => moneyOrDash(r.amountRials) },
            { key: 'fee', title: 'کارمزد', className: 'num-cell', render: (r: any) => moneyOrDash(r.feeRials) },
            { key: 'net', title: 'خالص واریزی', className: 'num-cell', render: (r: any) => moneyOrDash(r.netRials) },
            { key: 'status', title: 'وضعیت', render: (r: any) =>
              <Badge kind={r.status === 'settled' || r.status === 'completed' ? 'ok' : 'warn'}>
                {siteOrderStatusFa(r.status)}</Badge> },
          ]} />}
      </>}
      <p className="muted" style={{ marginTop: 10 }}>
        این صفحه برای دیدن و تطبیق تسویه‌های زرین‌پال با بانک است؛ ثبت دفتر حسابداری
        از اینجا انجام نمی‌شود.</p>
    </Card>
  );
}

// ---------- تخفیف‌های سایت ----------
interface ProductEdit { compareAt: string; puzzle: boolean; dirty: boolean; }
const emptyCouponForm = {
  id: null as string | null, code: '', type: 'percent', value: '',
  minOrderAmount: '', maxDiscount: '', usageLimit: '', expiresAt: '', isActive: true,
};

export function SiteDiscountsPage({ s }: { s: Store }) {
  const { data, error, loading, reload } = useSiteData<SiteDiscounts & { ok: boolean }>(
    () => api().getSiteDiscounts());
  const [query, setQuery] = useState('');
  const [edits, setEdits] = useState<Record<string, ProductEdit>>({});
  const [busy, setBusy] = useState('');
  const [couponForm, setCouponForm] = useState({ ...emptyCouponForm });
  const [puzzleMode, setPuzzleMode] = useState('');
  const [puzzleCats, setPuzzleCats] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!data) return;
    setEdits(Object.fromEntries(asArray(data.products).map((p: any) => [p.siteProductId, {
      compareAt: p.compareAtPriceToman ? String(p.compareAtPriceToman) : '',
      puzzle: !!p.isPuzzleTime, dirty: false,
    }])));
    setPuzzleMode(data.puzzleTime?.mode ?? 'selected-categories');
    setPuzzleCats(Object.fromEntries(asArray(data.puzzleTime?.categories)
      .map((c: any) => [c.id, !!c.selected])));
  }, [data]);

  const products = asArray(data?.products).filter((p: any) =>
    !query.trim() || p.name.includes(query.trim())
    || String(p.categoryName ?? '').includes(query.trim()));
  const coupons: SiteCoupon[] = asArray(data?.coupons);
  const categories = asArray(data?.puzzleTime?.categories);

  const saveProduct = async (p: any) => {
    const edit = edits[p.siteProductId];
    if (!edit) return;
    const compareAt = edit.compareAt.trim() === '' ? null : Math.round(parseNum(edit.compareAt));
    if (compareAt !== null && compareAt <= 0) {
      s.toast('قیمت خط‌خورده باید مثبت باشد یا خالی بماند تا تخفیف حذف شود', 'err'); return;
    }
    if (compareAt !== null && p.priceToman && compareAt <= p.priceToman) {
      s.toast('قیمت خط‌خورده باید از قیمت فروش سایت بیشتر باشد', 'err'); return;
    }
    setBusy('product:' + p.siteProductId);
    try {
      await api().updateSiteDiscountProduct({
        siteProductId: p.siteProductId, compareAtPrice: compareAt, isPuzzleTime: edit.puzzle,
      });
      s.toast(`تخفیف «${p.name}» روی سایت ثبت شد`);
      await reload(); await s.refresh();
    } catch (e: any) { s.toast(e.message, 'err'); }
    finally { setBusy(''); }
  };

  const editCoupon = (c: SiteCoupon) => setCouponForm({
    id: c.id, code: c.code, type: c.type,
    value: c.value === null ? '' : String(c.value),
    minOrderAmount: c.minOrderToman ? String(c.minOrderToman) : '',
    maxDiscount: c.maxDiscountToman ? String(c.maxDiscountToman) : '',
    usageLimit: c.usageLimit ? String(c.usageLimit) : '',
    expiresAt: c.expiresAt ? String(c.expiresAt).slice(0, 10) : '',
    isActive: c.isActive,
  });
  const saveCoupon = async () => {
    if (!couponForm.code.trim()) { s.toast('کد کوپن را وارد کنید', 'err'); return; }
    const value = parseNum(couponForm.value);
    if (!value) { s.toast('مقدار تخفیف کوپن را وارد کنید', 'err'); return; }
    setBusy('coupon');
    try {
      await api().saveSiteCoupon({
        id: couponForm.id, code: couponForm.code.trim(), type: couponForm.type, value,
        minOrderAmount: couponForm.minOrderAmount ? parseNum(couponForm.minOrderAmount) : null,
        maxDiscount: couponForm.maxDiscount ? parseNum(couponForm.maxDiscount) : null,
        usageLimit: couponForm.usageLimit ? parseNum(couponForm.usageLimit) : null,
        expiresAt: couponForm.expiresAt || null, isActive: couponForm.isActive,
      });
      s.toast(couponForm.id ? 'کوپن روی سایت به‌روز شد' : 'کوپن تازه روی سایت ساخته شد');
      setCouponForm({ ...emptyCouponForm });
      await reload();
    } catch (e: any) { s.toast(e.message, 'err'); }
    finally { setBusy(''); }
  };

  const savePuzzleTime = async () => {
    setBusy('puzzle');
    try {
      await api().updateSitePuzzleTime({
        mode: puzzleMode,
        categoryIds: categories.filter((c: any) => puzzleCats[c.id]).map((c: any) => c.id),
      });
      s.toast('تنظیم پازل تایم روی سایت ثبت شد');
      await reload();
    } catch (e: any) { s.toast(e.message, 'err'); }
    finally { setBusy(''); }
  };

  return (
    <>
      <Card title="تخفیف‌های سایت" icon="tag"
        action={<RefreshBtn busy={loading} onClick={() => void reload()} />}>
        <SiteDataState loading={loading} error={error} reload={reload}
          loadingText="در حال دریافت تخفیف‌ها از سایت…" />
        {!loading && !error && <>
          <SearchBox value={query} onChange={setQuery} placeholder="جست‌وجوی کالا یا دسته‌بندی…" />
          <div style={{ marginTop: 12 }}>
            {!products.length
              ? <Empty text={query.trim() ? 'کالایی با این جست‌وجو پیدا نشد' : 'کالایی از سایت دریافت نشد'} />
              : <DataTable rows={products} emptyText="" cols={[
                { key: 'name', title: 'کالا', render: (p: any) => (
                  <div>{p.name}
                    {p.categoryName && <div className="muted">{p.categoryName}</div>}
                    {p.isActive === false && <Badge kind="warn">غیرفعال در سایت</Badge>}</div>) },
                { key: 'price', title: 'قیمت سایت', className: 'num-cell',
                  render: (p: any) => p.priceToman === null ? '—' : faMoney(p.priceToman * 10) },
                { key: 'compare', title: 'قیمت خط‌خورده (تومان)', render: (p: any) => {
                  const edit = edits[p.siteProductId];
                  const compareAt = edit?.compareAt ? parseNum(edit.compareAt) : 0;
                  const pct = p.priceToman && compareAt > p.priceToman
                    ? Math.round((1 - p.priceToman / compareAt) * 100) : 0;
                  return (
                    <div>
                      <input className="input num" inputMode="numeric" placeholder="بدون تخفیف"
                        aria-label={`قیمت خط‌خوردهٔ ${p.name}`}
                        value={edit?.compareAt ?? ''}
                        onChange={e => setEdits({ ...edits, [p.siteProductId]:
                          { compareAt: e.target.value, puzzle: edit?.puzzle ?? false, dirty: true } })} />
                      {pct > 0 && <div className="muted">{faNum(pct)}٪ تخفیف</div>}
                    </div>); } },
                { key: 'puzzle', title: 'پازل تایم', render: (p: any) => (
                  <label className="row" style={{ cursor: 'pointer' }}>
                    <input type="checkbox" checked={edits[p.siteProductId]?.puzzle ?? false}
                      aria-label={`نشان پازل تایم ${p.name}`}
                      onChange={e => setEdits({ ...edits, [p.siteProductId]: {
                        compareAt: edits[p.siteProductId]?.compareAt ?? '',
                        puzzle: e.target.checked, dirty: true } })} />
                    <span>نشان‌دار</span></label>) },
                { key: 'save', title: '', render: (p: any) => (
                  <button className="btn primary"
                    disabled={!edits[p.siteProductId]?.dirty || busy === 'product:' + p.siteProductId}
                    onClick={() => void saveProduct(p)}>
                    {busy === 'product:' + p.siteProductId ? 'در حال ثبت…' : 'ثبت روی سایت'}</button>) },
              ]} />}
          </div>
          <p className="muted" style={{ marginTop: 10 }}>
            قیمت خط‌خورده به تومان است و خالی گذاشتنش یعنی حذف تخفیف خط‌خورده.
            تغییر فقط با دکمهٔ «ثبت روی سایت» همان ردیف اعمال می‌شود.</p>
        </>}
      </Card>

      {!loading && !error && <>
        <Card title="کوپن‌های تخفیف سایت" icon="percent">
          {!coupons.length
            ? <Empty text="کوپنی روی سایت نیست؛ با فرم زیر کوپن تازه بسازید" />
            : <DataTable rows={coupons.map((c, i) => ({ ...c, id: c.id ?? 'coupon-' + i }))} emptyText="" cols={[
              { key: 'code', title: 'کد', render: (c: any) => <strong dir="ltr">{c.code}</strong> },
              { key: 'value', title: 'تخفیف', render: (c: any) => c.value === null ? '—'
                : c.type === 'percent' ? `${faNum(c.value)}٪` : faMoney(c.value * 10) },
              { key: 'min', title: 'حداقل خرید', className: 'num-cell',
                render: (c: any) => c.minOrderToman ? faMoney(c.minOrderToman * 10) : '—' },
              { key: 'max', title: 'سقف تخفیف', className: 'num-cell',
                render: (c: any) => c.maxDiscountToman ? faMoney(c.maxDiscountToman * 10) : '—' },
              { key: 'usage', title: 'استفاده', render: (c: any) =>
                `${c.usedCount === null ? '—' : faNum(c.usedCount)} از ${c.usageLimit ? faNum(c.usageLimit) : 'نامحدود'}` },
              { key: 'expires', title: 'انقضا', render: (c: any) => fmtDate(c.expiresAt) },
              { key: 'active', title: 'وضعیت', render: (c: any) =>
                <Badge kind={c.isActive ? 'ok' : 'warn'}>{c.isActive ? 'فعال' : 'غیرفعال'}</Badge> },
              { key: 'edit', title: '', render: (c: any) => (
                <button className="btn ghost" onClick={() => editCoupon(c)}>
                  <Icon name="edit" size={15} />ویرایش</button>) },
            ]} />}
          <h4 style={{ margin: '16px 0 8px' }}>{couponForm.id ? 'ویرایش کوپن' : 'کوپن تازه'}</h4>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Field label="کد کوپن">
              <input className="input" dir="ltr" placeholder="مثل PAZEL10" value={couponForm.code}
                onChange={e => setCouponForm({ ...couponForm, code: e.target.value })} /></Field>
            <Field label="نوع تخفیف">
              <select className="input" value={couponForm.type}
                onChange={e => setCouponForm({ ...couponForm, type: e.target.value })}>
                <option value="percent">درصدی</option>
                <option value="fixed">مبلغی (تومان)</option>
              </select></Field>
            <Field label={couponForm.type === 'percent' ? 'درصد تخفیف' : 'مبلغ تخفیف (تومان)'}>
              <input className="input num" inputMode="numeric" value={couponForm.value}
                onChange={e => setCouponForm({ ...couponForm, value: e.target.value })} /></Field>
            <Field label="حداقل خرید (تومان)">
              <input className="input num" inputMode="numeric" placeholder="بدون حداقل"
                value={couponForm.minOrderAmount}
                onChange={e => setCouponForm({ ...couponForm, minOrderAmount: e.target.value })} /></Field>
            {couponForm.type === 'percent' &&
              <Field label="سقف تخفیف (تومان)">
                <input className="input num" inputMode="numeric" placeholder="بدون سقف"
                  value={couponForm.maxDiscount}
                  onChange={e => setCouponForm({ ...couponForm, maxDiscount: e.target.value })} /></Field>}
            <Field label="سقف استفاده">
              <input className="input num" inputMode="numeric" placeholder="نامحدود"
                value={couponForm.usageLimit}
                onChange={e => setCouponForm({ ...couponForm, usageLimit: e.target.value })} /></Field>
            <Field label="تاریخ انقضا (شمسی)">
              <ShamsiDatePicker value={couponForm.expiresAt} ariaLabel="تاریخ انقضای کوپن"
                onChange={expiresAt => setCouponForm({ ...couponForm, expiresAt })} /></Field>
            <label className="row" style={{ cursor: 'pointer', alignSelf: 'end', paddingBottom: 8 }}>
              <input type="checkbox" checked={couponForm.isActive}
                onChange={e => setCouponForm({ ...couponForm, isActive: e.target.checked })} />
              <span>فعال باشد</span></label>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busy === 'coupon'} onClick={() => void saveCoupon()}>
              <Icon name="check" size={16} />
              {busy === 'coupon' ? 'در حال ثبت…' : couponForm.id ? 'ثبت ویرایش روی سایت' : 'ساخت کوپن روی سایت'}</button>
            {couponForm.id &&
              <button className="btn ghost" onClick={() => setCouponForm({ ...emptyCouponForm })}>
                انصراف از ویرایش</button>}
          </div>
        </Card>

        <Card title="پازل تایم" icon="zap">
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Field label="حالت نمایش پازل تایم">
              <select className="input" value={puzzleMode}
                onChange={e => setPuzzleMode(e.target.value)}>
                {PUZZLE_TIME_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                {puzzleMode && !PUZZLE_TIME_MODES.some(m => m.value === puzzleMode) &&
                  <option value={puzzleMode}>{puzzleMode} (حالت فعلی سایت)</option>}
              </select></Field>
          </div>
          {puzzleMode === 'selected-categories' && (
            categories.length
              ? <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
                  {categories.map((c: any) => (
                    <label key={c.id} className="chip" style={{ cursor: 'pointer' }}>
                      <input type="checkbox" checked={!!puzzleCats[c.id]}
                        onChange={e => setPuzzleCats({ ...puzzleCats, [c.id]: e.target.checked })} />
                      <span>{c.name}</span></label>))}
                </div>
              : <p className="muted" style={{ marginTop: 10 }}>دسته‌بندی‌ای از سایت دریافت نشد.</p>)}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busy === 'puzzle'} onClick={() => void savePuzzleTime()}>
              <Icon name="check" size={16} />{busy === 'puzzle' ? 'در حال ثبت…' : 'ثبت تنظیم پازل تایم روی سایت'}</button>
          </div>
          <p className="muted" style={{ marginTop: 10 }}>
            در حالت «فقط کالاهای نشان‌دار»، نشان پازل تایم هر کالا در جدول بالای همین صفحه تنظیم می‌شود.</p>
        </Card>
      </>}
    </>
  );
}

// ---------- وضعیت اتصال سایت ----------
export function SiteConnectionPage({ s }: { s: Store }) {
  return (
    <>
      <SiteSyncSettings s={s} variant="connection" />
      <SiteSyncQueueCard s={s} />
    </>
  );
}
