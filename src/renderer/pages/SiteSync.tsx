import { useEffect, useState } from 'react';
import { api, asArray, faMoney, faNum, type Store } from '../api';
import { Badge, Card, DataTable, EmptyState, Field, Icon } from '../ui';
import { EMPTY_STATES } from '../../shared/help';
import { formatQty, toShamsi } from '../../shared/format';
import { DEFAULT_SYNC_BASE_URL } from '../../shared/siteSync';
import { shippingMethodFa } from '../../shared/siteSection';

const STATE_BADGE: Record<string, string> = {
  disabled: '', offline: 'warn', syncing: 'info', uptodate: 'ok', error: 'bad',
};
const ORDER_FA: Record<string, string> = {
  pending: 'در انتظار تأیید', needs_decision: 'نیازمند تصمیم', converted: 'تبدیل به فروش شده',
  cancelled: 'لغو شده در سایت', dismissed: 'رد شده با تصمیم مدیر',
};
const fmtAt = (iso?: string | null) => iso ? `${toShamsi(iso.slice(0, 10))} — ${iso.slice(11, 16)}` : 'هنوز انجام نشده';

/**
 * همگام‌سازی سایت در دو نما:
 * settings = کلید و نشانی و فعال‌سازی (تنظیم فنی، در تنظیمات می‌ماند)؛
 * connection = وضعیت، همگام‌سازی الان و دریافت محصولات (کار روزانه، بخش «سایت»).
 */
export function SiteSyncSettings({ s, variant = 'settings' }: { s: Store; variant?: 'settings' | 'connection' }) {
  const [st, setSt] = useState<any>(null);
  const [baseUrl, setBaseUrl] = useState(DEFAULT_SYNC_BASE_URL);
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState('');
  const [catalogResult, setCatalogResult] = useState<any>(null);
  const isManager = !s.currentUser || (s.auth?.permissions ?? []).includes('settings.edit');
  const reload = () => { void api().getSyncSettings().then((d: any) => {
    setSt(d); setBaseUrl(d.baseUrl || DEFAULT_SYNC_BASE_URL); setEnabled(!!d.enabled);
  }).catch(() => {}); };
  useEffect(reload, [s.documents]);
  const run = async (kind: string, fn: () => Promise<any>, ok: string) => {
    setBusy(kind);
    try {
      const r = await fn();
      if (r && r.ok === false && r.error) s.toast(r.error, 'err');
      else s.toast(ok);
      reload(); await s.refresh();
      return r;
    } catch (e: any) { s.toast(e.message, 'err'); reload(); }
    finally { setBusy(''); }
  };
  // دریافت محصولات با کلید ذخیره‌شده (نمای وضعیت اتصال)؛ نیازی به فعال بودن همگام‌سازی خودکار نیست.
  const importCatalog = async () => {
    setBusy('catalog');
    try {
      const r = await api().importCatalogFromSite();
      setCatalogResult(r);
      s.toast(`محصولات سایت دریافت شد: موجودی ${faNum(r.stockUpdated ?? 0)} کالا تنظیم شد، عکس ${faNum(r.imagesDownloaded ?? 0)} کالا و ${faNum(r.categoryImagesDownloaded ?? 0)} دسته‌بندی دانلود شد`);
      reload(); await s.refresh();
    } catch (e: any) { s.toast(e.message, 'err'); reload(); }
    finally { setBusy(''); }
  };
  const shownCatalog = catalogResult ?? st?.lastCatalogSyncResult ?? null;
  if (variant === 'connection') return (
    <Card title="وضعیت اتصال سایت" icon="globe">
      <div className="row" style={{ alignItems: 'center' }}>
        <Badge kind={STATE_BADGE[st?.state ?? 'disabled']}>{st?.stateFa ?? '…'}</Badge>
        <span className="muted">آخرین همگام‌سازی: {fmtAt(st?.lastSyncAt)}</span>
        <span className="chip">در صف ارسال: {faNum(st?.pendingCount ?? 0)} رویداد</span>
        {(st?.failedCount ?? 0) > 0 && <span className="chip warn">ناموفق: {faNum(st.failedCount)}</span>}
        <span className="chip">سفارش در انتظار: {faNum(st?.pendingOrdersCount ?? 0)}</span>
        <span className="chip">{st?.enabled ? 'همگام‌سازی خودکار فعال' : 'همگام‌سازی خودکار غیرفعال'}</span>
      </div>
      {st?.lastError && <p className="muted" style={{ marginTop: 8 }}>آخرین خطا: {st.lastError}</p>}
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn primary" disabled={!!busy || !st?.enabled}
          onClick={() => void run('sync', () => api().syncNow(), 'همگام‌سازی انجام شد')}>
          <Icon name="refresh" size={16} />{busy === 'sync' ? 'در حال همگام‌سازی…' : 'همگام‌سازی الان'}</button>
        <button className="btn" disabled={!isManager || !!busy}
          onClick={() => void importCatalog()}>
          <Icon name="download" size={16} />{busy === 'catalog' ? 'در حال دریافت…' : 'دریافت محصولات از سایت'}</button>
        <button className="btn" disabled={!!busy}
          onClick={() => void run('test', () => api().testSyncConnection(), 'اتصال به سایت برقرار است')}>
          <Icon name="zap" size={16} />تست اتصال</button>
        <button className="btn ghost" onClick={() => s.goIntent?.('settings', 'site-sync')}>
          کلید و نشانی سایت در تنظیمات</button>
      </div>
      {!st?.enabled && <p className="muted" style={{ marginTop: 10 }}>
        همگام‌سازی خودکار غیرفعال است؛ «همگام‌سازی الان» بعد از فعال‌سازی در تنظیمات کار می‌کند،
        ولی دریافت محصولات و دریافت سفارش‌ها با کلید ذخیره‌شده همین حالا هم انجام می‌شود.</p>}
      {shownCatalog && (
        <div className="glass" style={{ padding: 12, borderRadius: 14, marginTop: 12 }}>
          <strong>نتیجهٔ دریافت محصولات از سایت</strong>
          <span className="muted"> — {fmtAt(shownCatalog.syncedAt ?? st?.lastCatalogSyncAt)}</span>
          <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
            <span className="chip">دسته‌بندی تازه: {faNum(shownCatalog.categoriesCreated ?? 0)}</span>
            <span className="chip">دسته‌بندی به‌روز: {faNum(shownCatalog.categoriesUpdated ?? 0)}</span>
            <span className="chip">کالای تازه: {faNum(shownCatalog.productsCreated ?? 0)}</span>
            <span className="chip">کالای به‌روز: {faNum(shownCatalog.productsUpdated ?? 0)}</span>
            <span className="chip">وصل‌شده به کالای موجود: {faNum(shownCatalog.productsLinked ?? shownCatalog.linked ?? 0)}</span>
            {(shownCatalog.inactive ?? 0) > 0 && <span className="chip warn">غیرفعال در سایت: {faNum(shownCatalog.inactive)}</span>}
            <span className="chip">موجودی تنظیم‌شده با سایت: {faNum(shownCatalog.stockUpdated ?? shownCatalog.stockDiffCount ?? 0)} کالا</span>
            <span className="chip">عکس کالا دانلودشده: {faNum(shownCatalog.imagesDownloaded ?? 0)}</span>
            <span className="chip">عکس دسته‌بندی دانلودشده: {faNum(shownCatalog.categoryImagesDownloaded ?? 0)}</span>
            {(shownCatalog.categoryImagesSkipped ?? 0) > 0 && <span className="chip">عکس دسته از قبل موجود: {faNum(shownCatalog.categoryImagesSkipped)}</span>}
            {(shownCatalog.categoryImagesFailed ?? 0) > 0 && <span className="chip warn">عکس دسته دانلودنشده: {faNum(shownCatalog.categoryImagesFailed)}</span>}
            {(shownCatalog.imagesSkipped ?? 0) > 0 && <span className="chip">عکس از قبل موجود: {faNum(shownCatalog.imagesSkipped)}</span>}
            {(shownCatalog.imagesFailed ?? 0) > 0 && <span className="chip warn">عکس دانلودنشده: {faNum(shownCatalog.imagesFailed)}</span>}
          </div>
          <p className="muted" style={{ marginTop: 8 }}>
            موجودی هر کالا با سند تعدیل انبار (علت «همگام‌سازی موجودی سایت») دقیقاً به موجودی سایت رسید
            و عکس‌ها روی همین کامپیوتر دانلود شد تا آفلاین هم دیده شوند.
            قیمت فروشگاه و قیمت خرید دست نخورد.</p>
          {(shownCatalog.stockDiffExamples ?? []).length > 0 && (
            <p className="muted">
              نمونهٔ تغییر موجودی: {(shownCatalog.stockDiffExamples as any[])
                .map(x => `${x.name} (از ${faNum(x.localStock)} به ${faNum(x.siteStock)})`).join('، ')}</p>)}
          {(shownCatalog.warnings ?? []).length > 0 && (
            <p className="muted" style={{ color: 'var(--danger, #c0392b)' }}>
              هشدار: {(shownCatalog.warnings as string[]).slice(0, 5).join('؛ ')}</p>)}
        </div>)}
    </Card>
  );
  return (
    <Card title="همگام‌سازی با سایت پازل سلامتی" icon="swap">
      <div className="row" style={{ alignItems: 'center' }}>
        <Badge kind={STATE_BADGE[st?.state ?? 'disabled']}>{st?.stateFa ?? '…'}</Badge>
        <span className="muted">آخرین همگام‌سازی: {fmtAt(st?.lastSyncAt)}</span>
        <span className="chip">سفارش در انتظار: {faNum(st?.pendingOrdersCount ?? 0)}</span>
      </div>
      {st?.lastError && <p className="muted" style={{ marginTop: 8 }}>آخرین خطا: {st.lastError}</p>}
      <div className="row" style={{ marginTop: 12 }}>
        <Field label="نشانی API سایت">
          <input className="input" dir="ltr" placeholder="https://pazelsalamati.ir" value={baseUrl}
            disabled={!isManager} onChange={e => setBaseUrl(e.target.value)} /></Field>
        <Field label={st?.hasApiKey ? `کلید API (ذخیره‌شده: ${st.apiKeyMasked})` : 'کلید API'}>
          <input className="input" type="password" dir="ltr" autoComplete="new-password"
            placeholder={st?.hasApiKey ? 'برای تغییر، کلید تازه را وارد کنید' : 'کلید مخصوص حسابداری سایت'}
            value={apiKey} disabled={!isManager} onChange={e => setApiKey(e.target.value)} /></Field>
      </div>
      <label className="row" style={{ marginTop: 10, cursor: 'pointer' }}>
        <input type="checkbox" checked={enabled} disabled={!isManager}
          onChange={e => setEnabled(e.target.checked)} />
        <span>همگام‌سازی خودکار فعال باشد (ارسال موجودی و قیمت تأییدشده، دریافت سفارش‌های سایت)</span>
      </label>
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn primary" disabled={!isManager || !!busy}
          onClick={() => void run('save', async () => {
            const r = await api().saveSyncSettings({ enabled, baseUrl, apiKey: apiKey || undefined });
            setApiKey(''); return r;
          }, 'تنظیمات همگام‌سازی ذخیره شد')}>
          <Icon name="check" size={16} />ذخیره تنظیمات</button>
        <button className="btn" disabled={!!busy}
          onClick={() => void run('test', () => api().testSyncConnection({ baseUrl, apiKey: apiKey || undefined }),
            'اتصال به سایت برقرار است')}>
          <Icon name="zap" size={16} />تست اتصال</button>
        <button className="btn ghost" onClick={() => s.goIntent?.('site-connection')}>
          وضعیت اتصال و دریافت محصولات در بخش «سایت»</button>
        {st?.hasApiKey && isManager &&
          <button className="btn danger" disabled={!!busy}
            onClick={() => void run('clear', () => api().saveSyncSettings({ enabled: false, baseUrl, clearApiKey: true }),
              'کلید API حذف و همگام‌سازی غیرفعال شد')}>حذف کلید API</button>}
      </div>
      <p className="muted" style={{ marginTop: 10 }}>
        کلید API فقط روی همین کامپیوتر و داخل دیتابیس برنامه نگه داشته می‌شود؛ در صفحه ماسک‌شده دیده می‌شود و
        در لاگ تغییرات نوشته نمی‌شود. پشتیبان برنامه رمزشده است و تنظیمات را هم دربر می‌گیرد.
        کارهای روزانهٔ سایت (سفارش، ارسال، تخفیف، تسویه و وضعیت اتصال) در بخش «سایت» است؛
        اینجا فقط کلید، نشانی و فعال‌سازی همگام‌سازی خودکار تنظیم می‌شود.
        سفارش پرداخت‌شدهٔ سایت اول در «سفارش‌های سایت» می‌نشیند و فقط با تأیید شما سند فروش
        می‌شود تا موجودی دقیقاً یک بار کم شود.</p>
      {!isManager && <p className="muted">تغییر تنظیمات همگام‌سازی نیازمند مجوز ویرایش تنظیمات است.</p>}
    </Card>
  );
}

const QUEUE_STATUS_FA: Record<string, string> = {
  pending: 'در صف', sent: 'ارسال‌شده، منتظر تأیید', acked: 'تأییدشده', failed: 'ناموفق',
};
/** صف رویدادهای ارسال به سایت؛ با قطع اینترنت گم نمی‌شوند و ارسال دوباره اثر دوم ندارد. */
export function SiteSyncQueueCard({ s }: { s: Store }) {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    api().listSyncEvents(undefined, 50).then((d: any) => setRows(asArray(d))).catch(() => setRows([]));
  }, [s.documents]);
  return (
    <Card title="صف همگام‌سازی سایت" icon="swap">
      <p className="muted" style={{ marginTop: 0 }}>
        رویدادها اینجا صف می‌شوند و با قطع اینترنت گم نمی‌شوند؛ ارسال دوباره اثر دوم ندارد.</p>
      <DataTable rows={rows.slice(0, 15)} emptyText="رویدادی در صف نیست" cols={[
        { key: 'type', title: 'رویداد', render: (e: any) => e.event_type },
        { key: 'entity', title: 'موجودیت', render: (e: any) => `${e.entity_type} ${e.entity_id ?? ''}` },
        { key: 'status', title: 'وضعیت', render: (e: any) =>
          <Badge kind={e.status === 'acked' ? 'ok' : e.status === 'failed' ? 'bad' : 'warn'}>
            {QUEUE_STATUS_FA[e.status] ?? e.status}</Badge> },
        { key: 'att', title: 'تلاش', render: (e: any) => faNum(e.attempts) },
        { key: 'err', title: 'آخرین خطا', render: (e: any) => e.last_error ?? '—' },
      ]} />
    </Card>
  );
}

/** سفارش‌های دریافتی سایت: تأیید و تبدیل به سند فروش، یا رد با تصمیم مدیر. */
export function SiteOrdersPanel({ s, compact = false }: { s: Store; compact?: boolean }) {
  const [orders, setOrders] = useState<any[]>([]);
  const [mappings, setMappings] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState('');
  const reload = () => { void api().listSiteOrders().then((d: any) => setOrders(asArray(d))).catch(() => setOrders([])); };
  useEffect(reload, [s.documents]);
  const visible = compact
    ? orders.filter(o => ['pending', 'needs_decision'].includes(o.effectiveStatus))
    : orders;
  // دریافت دستی سفارش‌ها؛ حتی وقتی همگام‌سازی خودکار خاموش است.
  const pullOrders = async () => {
    setBusy('pull');
    try {
      const r = await api().pullSiteOrdersNow();
      const fresh = Number(r?.created ?? 0);
      s.toast(fresh > 0
        ? `${faNum(fresh)} سفارش تازه از سایت دریافت شد`
        : 'سفارش‌ها از سایت دریافت شد؛ سفارش تازه‌ای نبود');
      reload(); await s.refresh();
    } catch (e: any) { s.toast(e.message, 'err'); }
    finally { setBusy(''); }
  };
  if (compact && !visible.length) return null;
  const convert = async (o: any, allowShortage = false) => {
    setBusy(o.site_order_id);
    try {
      const docId = await api().convertSiteOrder(o.site_order_id, { mappings, allowShortage });
      s.toast('سفارش سایت سند فروش شد و موجودی یک بار کم شد');
      reload(); await s.refresh();
      if (docId) s.showConfirm?.(docId);
    } catch (e: any) {
      s.toast(e.message, 'err'); reload();
      if (!allowShortage && String(e.message).includes('موجودی کافی')
        && window.confirm('موجودی کافی نیست. با تصمیم مدیر، سند فروش با موجودی منفی ثبت شود؟'))
        await convert(o, true);
    } finally { setBusy(''); }
  };
  return (
    <Card title="سفارش‌های سایت" icon="cart"
      action={compact
        ? <button className="btn ghost" onClick={() => s.goIntent?.('site-orders')}>همه سفارش‌ها</button>
        : <button className="btn primary" disabled={busy === 'pull'} onClick={() => void pullOrders()}>
            <Icon name="download" size={16} />{busy === 'pull' ? 'در حال دریافت…' : 'دریافت سفارش‌های سایت'}</button>}>
      {!visible.length
        ? <EmptyState icon="cart" text={EMPTY_STATES.siteOrders.text} button={EMPTY_STATES.siteOrders.button}
            onAction={() => void pullOrders()} />
        : <div style={{ display: 'grid', gap: 12 }}>
          {visible.map(o => (
            <div key={o.site_order_id} className="glass" style={{ padding: 12, borderRadius: 14 }}>
              <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <strong>سفارش سایت {o.site_order_id}</strong>
                <Badge kind={o.effectiveStatus === 'converted' ? 'ok' : o.effectiveStatus === 'needs_decision' ? 'bad' : o.effectiveStatus === 'pending' ? 'warn' : ''}>
                  {ORDER_FA[o.effectiveStatus] ?? o.effectiveStatus}</Badge>
                <Badge kind={o.paid ? 'info' : 'warn'}>{o.paid ? 'پرداخت‌شده' : 'پرداخت‌نشده'}</Badge>
                <span className="muted">{o.customer_name ?? 'مشتری سایت'}{o.customer_phone ? ` — ${o.customer_phone}` : ''}</span>
                <span style={{ flex: 1 }} />
                <strong>{faMoney(o.total_rials)}</strong>
                {o.site_created_at && <span className="muted">{toShamsi(String(o.site_created_at).slice(0, 10))}</span>}
              </div>
              <DataTable rows={o.lines} emptyText="ردیفی ندارد" cols={[
                { key: 'name', title: 'کالا', render: (l: any) => l.product_name ?? l.name ?? '—' },
                { key: 'qty', title: 'مقدار', render: (l: any) => l.unit ? formatQty(l.qty, l.unit) : faNum(l.qty) },
                { key: 'price', title: 'قیمت سایت', className: 'num-cell', render: (l: any) => faMoney(l.unit_price_rials) },
                { key: 'total', title: 'جمع ردیف', className: 'num-cell', render: (l: any) => faMoney(l.total_rials) },
                { key: 'stock', title: 'موجودی برنامه', render: (l: any) => l.product_id
                  ? <Badge kind={l.stockQty < l.qty ? 'bad' : 'ok'}>{l.unit ? formatQty(l.stockQty, l.unit) : faNum(l.stockQty)}</Badge>
                  : <select className="input" aria-label="وصل کردن به کالا" value={mappings[l.site_line_id] ?? 0}
                      onChange={e => setMappings({ ...mappings, [l.site_line_id]: +e.target.value })}>
                      <option value={0}>کالا پیدا نشد؛ انتخاب کنید</option>
                      {s.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select> },
              ]} />
              {(o.shipping_rials > 0 || o.discount_rials > 0) &&
                <p className="muted">کرایه ارسال: {faMoney(o.shipping_rials)} — تخفیف سایت: {faMoney(o.discount_rials)}</p>}
              {(o.shippingMethod || o.trackingCode) &&
                <p className="muted">روش ارسال: {shippingMethodFa(o.shippingMethod)}
                  {o.trackingCode ? ` — کد رهگیری: ${o.trackingCode}` : ' — کد رهگیری هنوز ثبت نشده'}</p>}
              {o.shortage?.length > 0 && o.effectiveStatus !== 'converted' &&
                <p className="muted" style={{ color: 'var(--danger, #c0392b)' }}>
                  هشدار کسری: {o.shortage.map((x: any) => `${x.name} (نیاز ${faNum(x.needQty)}، موجودی ${faNum(x.stockQty)})`).join('، ')}
                  {' '}— تا تأمین موجودی یا تصمیم مدیر، سند فروش ساخته نمی‌شود.</p>}
              {o.decision_reason && <p className="muted">{o.decision_reason}</p>}
              {['pending', 'needs_decision'].includes(o.effectiveStatus) && (
                <div className="row" style={{ marginTop: 10 }}>
                  <button className="btn primary" disabled={!o.paid || busy === o.site_order_id}
                    onClick={() => void convert(o)}>
                    <Icon name="check" size={16} />تأیید و تبدیل به سند فروش</button>
                  <button className="btn danger" disabled={busy === o.site_order_id}
                    onClick={async () => {
                      const reason = window.prompt('علت رد سفارش (برای لاگ):', '') ?? undefined;
                      if (reason === undefined) return;
                      await s.act(() => api().dismissSiteOrder(o.site_order_id, reason), 'سفارش با تصمیم مدیر رد شد');
                      reload();
                    }}>رد سفارش</button>
                  {!o.paid && <span className="muted">سفارش پرداخت‌نشده سند فروش نمی‌شود.</span>}
                </div>)}
              {o.effectiveStatus === 'converted' && o.document_id &&
                <button className="btn ghost" style={{ marginTop: 8 }} onClick={() => s.showConfirm?.(o.document_id)}>
                  مشاهده سند فروش</button>}
            </div>))}
        </div>}
    </Card>
  );
}
