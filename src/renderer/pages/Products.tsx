import { useEffect, useMemo, useState } from 'react';
import { api, asArray, downloadCsv, exportPdf, faMoney, faNum, isLow, rialsToToman, type Party, type Product, type Store } from '../api';
import { Badge, Card, CategorySelect, Confirm, DataTable, EmptyState, Field, Icon, Modal, MoneyInput, ProductThumb, SearchBox } from '../ui';
import { EMPTY_STATES } from '../../shared/help';
import { formatQty, toShamsi } from '../../shared/format';
import { ReceiptPreview } from './Sale';
import { PartyForm } from './PartyForm';

const emptyForm = { name: '', barcode: '', barcodes: '', unit: 'count', categoryId: 0, purchasePriceRials: 0, storePriceRials: 0, sitePriceRials: 0, minStock: 2, vatPercent: 0, taxId: '', preferredSupplierId: 0, safetyStock: 0 };

function ProductForm({ s, initial, onClose }: { s: Store; initial?: Product; onClose: () => void }) {
  const [f, setF] = useState(initial ? {
    name: initial.name, barcode: initial.barcode ?? '', unit: initial.unit,
    categoryId: initial.categoryId ?? 0, purchasePriceRials: initial.purchasePriceRials ?? 0,
    storePriceRials: initial.storePriceRials, sitePriceRials: initial.sitePriceRials, minStock: initial.minStock,
    barcodes: (initial.barcodes ?? []).filter(b => b !== initial.barcode).join('، '),
    vatPercent: (initial.vatRateBp ?? 0) / 100, taxId: initial.taxId ?? '',
    preferredSupplierId: initial.preferredSupplierId ?? 0, safetyStock: initial.safetyStock ?? 0,
  } : emptyForm);
  const [photo, setPhoto] = useState<string | null>(null);
  const [publish, setPublish] = useState(true);
  const [drag, setDrag] = useState(false);
  function pickPhoto(file?: File | null) {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) { s.toast('فقط عکس JPG، PNG، WEBP یا GIF بگذارید', 'err'); return; }
    if (file.size > 5 * 1024 * 1024) { s.toast('حجم عکس بیش از ۵ مگابایت است', 'err'); return; }
    const r = new FileReader();
    r.onload = () => setPhoto(String(r.result));
    r.onerror = () => s.toast('خواندن عکس ناموفق بود', 'err');
    r.readAsDataURL(file);
  }
  return (
    <Modal title={initial ? 'ویرایش کالا' : 'افزودن کالا'} onClose={onClose}>
      <div style={{ display: 'grid', gap: 12 }}>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <label className="glass" style={{ width: 132, minHeight: 132, borderRadius: 16, display: 'grid', placeItems: 'center',
              textAlign: 'center', padding: 10, cursor: 'pointer', outline: drag ? '2px dashed var(--accent, #10a982)' : 'none' }}
            onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={e => { e.preventDefault(); setDrag(false); pickPhoto(e.dataTransfer.files?.[0]); }}>
            {photo ? <img src={photo} alt="عکس کالا" style={{ maxWidth: '100%', maxHeight: 150, borderRadius: 12 }} />
              : initial ? <ProductThumb product={initial} size={96} /> : <span><Icon name="image" size={40} /><br />عکس کالا</span>}
            <span className="muted" style={{ marginTop: 8 }}>کلیک کنید یا عکس را اینجا بکشید</span>
            <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden
              onChange={e => { pickPhoto(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          <div style={{ display: 'grid', gap: 8 }}>
            {photo && <button className="btn ghost" onClick={() => setPhoto(null)}>حذف عکس انتخابی</button>}
            <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
              <input type="checkbox" checked={publish} onChange={e => setPublish(e.target.checked)} />
              <strong>انتشار در سایت</strong>
            </label>
            <span className="muted">{publish
              ? 'با ثبت کالا، خودش و عکسش روی سایت هم می‌رود.'
              : 'کالا فقط در برنامه می‌ماند و روی سایت نمی‌رود.'}</span>
            {initial?.siteProductId && <span className="muted">این کالا روی سایت هست؛ انتشار، همان را به‌روز می‌کند.</span>}
          </div>
        </div>
        <Field label="نام کالا"><input className="input" autoFocus value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
        <div className="row">
          <Field label="بارکد"><input className="input num" value={f.barcode} onChange={e => setF({ ...f, barcode: e.target.value })} /></Field>
          <Field label="واحد"><select className="input" value={f.unit} onChange={e => setF({ ...f, unit: e.target.value })}>
            <option value="count">عددی</option><option value="weight">وزنی (قیمت هر کیلو)</option></select></Field>
        </div>
        <div className="row">
          <Field label="دسته‌بندی *"><CategorySelect categories={s.categories ?? []} value={f.categoryId}
            onChange={id => setF({ ...f, categoryId: id })} onCreated={() => void s.refresh()} /></Field>
          <Field label="قیمت خرید پیش‌فرض (تومان)"><MoneyInput value={f.purchasePriceRials} onChange={v => setF({ ...f, purchasePriceRials: v })} /></Field>
        </div>
        <div className="row">
          <Field label="قیمت فروشگاه (تومان)"><MoneyInput value={f.storePriceRials} onChange={v => setF({ ...f, storePriceRials: v })} /></Field>
          <Field label="قیمت سایت (تومان)"><MoneyInput value={f.sitePriceRials} onChange={v => setF({ ...f, sitePriceRials: v })} /></Field>
          <Field label="حداقل موجودی هشدار"><input className="input num" type="number" value={f.minStock}
            onChange={e => setF({ ...f, minStock: +e.target.value })} /></Field>
        </div>
        <div className="row">
          <Field label="بارکدهای دیگر (با ویرگول جدا کنید)"><input className="input num" value={f.barcodes}
            onChange={e => setF({ ...f, barcodes: e.target.value })} placeholder="بارکد دوم، سوم…" /></Field>
          <Field label="نرخ مالیات بر ارزش افزوده (درصد؛ صفر یعنی معاف)"><input className="input num" type="number" value={f.vatPercent}
            onChange={e => setF({ ...f, vatPercent: +e.target.value })} /></Field>
          <Field label="شناسه مالیاتی کالا (مودیان)"><input className="input num" value={f.taxId}
            onChange={e => setF({ ...f, taxId: e.target.value })} /></Field>
        </div>
        <div className="row">
          <Field label="تأمین‌کننده ترجیحی"><select className="input" value={f.preferredSupplierId}
            onChange={e => setF({ ...f, preferredSupplierId: +e.target.value })}>
            <option value={0}>ندارد</option>{s.suppliers.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          <Field label="موجودی اطمینان سایت (واحد پایه)"><input className="input num" type="number" value={f.safetyStock}
            onChange={e => setF({ ...f, safetyStock: +e.target.value })} /></Field>
        </div>
        <div className="row end">
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn primary" disabled={!f.name.trim() || !f.categoryId} onClick={async () => {
            const { barcodes, vatPercent, preferredSupplierId, ...rest } = f;
            const payload = { ...rest, barcode: f.barcode || null, categoryId: f.categoryId,
              barcodes: barcodes.split(/[،,]/).map(x => x.trim()).filter(Boolean),
              vatRateBp: Math.round(vatPercent * 100), taxId: f.taxId.trim() || null,
              preferredSupplierId: preferredSupplierId || null, imageDataUrl: photo };
            const saved = await s.act(() => initial ? api().updateProduct(initial.id, payload) : api().createProduct(payload),
              initial ? 'کالا ویرایش شد' : 'کالا ثبت شد');
            if (saved !== undefined) {
              if (publish && saved?.id) {
                const pub = await s.act(() => api().publishProductToSite(saved.id), 'کالا روی سایت منتشر شد');
                if (pub === undefined) return; // خطای انتشار فارسی نشان داده شد؛ فرم باز می‌ماند تا دوباره تلاش شود
              }
              onClose();
            }
          }}>{initial ? 'ذخیره ویرایش' : 'ثبت کالا'}</button>
        </div>
      </div>
    </Modal>
  );
}

export function ProductsPage({ s, warehouseOnly, intent }: { s: Store; warehouseOnly?: boolean; intent?: { type: string; nonce: number } | null }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'low' | 'weight' | 'count'>('all');
  const [form, setForm] = useState<null | { p?: Product }>(null);
  const [detail, setDetail] = useState<Product | null>(null);
  const [view, setView] = useState<'products' | 'categories'>('products');
  const [catFilter, setCatFilter] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkCat, setBulkCat] = useState(0);
  const categories = s.categories ?? [];
  useEffect(() => {
    if (intent?.type === 'new-product') { setView('products'); setForm({}); }
    else if (intent?.type === 'categories') setView('categories');
    else if (intent?.type === 'low-stock') { setView('products'); setFilter('low'); }
    else if (intent?.type === 'all-stock') { setView('products'); setFilter('all'); }
  }, [intent]);
  useEffect(() => { if (view === 'categories') void s.refresh(); }, [view]);
  const rows = useMemo(() => s.products.filter(p =>
    (filter === 'all' || (filter === 'low' ? isLow(p) : p.unit === filter)) &&
    (!catFilter || p.categoryId === catFilter) &&
    (!q.trim() || p.name.includes(q.trim()) || (p.category ?? '').includes(q.trim()) || (p.barcode ?? '').includes(q.trim()) || (p.barcodes ?? []).some(b => b.includes(q.trim())))), [s.products, q, filter, catFilter]);
  return (
    <Card title={warehouseOnly ? 'مدیریت موجودی و انبار' : 'مدیریت کالا و انبار'} icon="warehouse"
      action={<div className="row">
        <button className="btn ghost" onClick={() => downloadCsv('pazel-products.csv', [
          ['نام', 'بارکد', 'واحد', 'موجودی', 'قیمت فروشگاه (تومان)', 'قیمت سایت (تومان)', 'ارزش موجودی (تومان)'],
          ...rows.map(p => [p.name, p.barcode ?? '', p.unit === 'weight' ? 'وزنی' : 'عددی', p.stockQty, rialsToToman(p.storePriceRials), rialsToToman(p.sitePriceRials), rialsToToman(p.stockValueRials)])])}>
          <Icon name="download" size={16} />خروجی اکسل</button>
        <button className="btn primary" onClick={() => setForm({})}><Icon name="plus" size={17} />افزودن کالا</button>
      </div>}>
      <div className="row" style={{ marginBottom: 14 }}>
        <div className="tabs">
          <button className={view === 'products' ? 'active' : ''} onClick={() => setView('products')}>کالاها</button>
          <button className={view === 'categories' ? 'active' : ''} onClick={() => setView('categories')}>دسته‌بندی‌ها</button>
        </div>
        {view === 'products' && <SearchBox value={q} onChange={setQ} placeholder="جست‌وجو با نام، دسته یا بارکد…" />}
        {view === 'products' && <div style={{ minWidth: 220 }}><CategorySelect categories={categories} value={catFilter} allowAll
          onChange={setCatFilter} onCreated={() => void s.refresh()} /></div>}
        {view === 'products' && <div className="tabs">
          {([['all', 'همه'], ['low', 'کم‌موجودی'], ['weight', 'وزنی'], ['count', 'عددی']] as const).map(([k, l]) =>
            <button key={k} className={filter === k ? 'active' : ''} onClick={() => setFilter(k)}>{l}</button>)}
        </div>}
      </div>
      {view === 'categories' ? (
        categories.length ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(180px,1fr))', gap: 14 }}>
            {categories.map(c => (
              <button key={c.id} className="glass" style={{ padding: 14, borderRadius: 16, textAlign: 'center', cursor: 'pointer', border: 'none', font: 'inherit', color: 'inherit' }}
                title="دیدن کالاهای این دسته" onClick={() => { setCatFilter(c.id); setView('products'); }}>
                <ProductThumb product={c} size={96} />
                <div style={{ marginTop: 10 }}><strong>{c.name}</strong></div>
                <div className="muted">{faNum(c.productCount ?? 0)} کالا{c.active === 0 ? ' — غیرفعال' : ''}</div>
                {!c.localImagePath && <div className="muted">عکس هنوز دانلود نشده؛ «دریافت محصولات از سایت» را بزنید</div>}
                <div className="muted" style={{ marginTop: 6 }}>برای دیدن کالاها کلیک کنید</div>
              </button>))}
          </div>
        ) : <EmptyState icon="box" text={EMPTY_STATES.categories.text} button={EMPTY_STATES.categories.button}
            onAction={() => { setView('products'); setForm({}); }} />
      ) : (<>
      {selected.size > 0 && <div className="row" style={{ marginBottom: 12 }}>
        <span className="chip">{faNum(selected.size)} کالا انتخاب شده</span>
        <div style={{ minWidth: 220 }}><CategorySelect categories={categories} value={bulkCat} onChange={setBulkCat}
          onCreated={() => void s.refresh()} placeholder="انتقال به دسته…" /></div>
        <button className="btn primary" disabled={!bulkCat} onClick={async () => {
          const ok = await s.act(() => api().assignProductsCategory([...selected], bulkCat), 'دستهٔ کالاهای انتخابی عوض شد');
          if (ok !== undefined) { setSelected(new Set()); setBulkCat(0); }
        }}>انتقال گروهی</button>
        <button className="btn ghost" onClick={() => setSelected(new Set())}>لغو انتخاب</button>
      </div>}
      <DataTable rows={rows} empty={s.products.length === 0
          ? <EmptyState icon="box" text={EMPTY_STATES.products.text} button={EMPTY_STATES.products.button} onAction={() => setForm({})} />
          : <EmptyState icon="search" text={EMPTY_STATES.filtered.text} button={EMPTY_STATES.filtered.button}
              onAction={() => { setQ(''); setFilter('all'); setCatFilter(0); }} />} rowClass={p => p.stockQty <= 0 ? 'row-critical' : isLow(p) ? 'low' : ''} cols={[
        { key: 'name', title: 'کالا', sortVal: p => p.name, render: p => <div className="product-cell">
          <input type="checkbox" checked={selected.has(p.id)} aria-label="انتخاب کالا"
            onChange={e => setSelected(prev => { const n = new Set(prev); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n; })} />
          <ProductThumb product={p} size={44} />
          <div><strong>{p.name}</strong>
          <div className="muted">{p.barcode ? `بارکد ${p.barcode}` : 'بدون بارکد'}</div></div></div> },
        { key: 'category', title: 'دسته‌بندی', sortVal: p => p.category ?? '', render: p =>
          <button className="btn ghost" style={{ padding: '4px 8px' }} title="فیلتر این دسته"
            onClick={() => p.categoryId && setCatFilter(p.categoryId)}>{p.category ?? 'بدون دسته'}</button> },
        { key: 'unit', title: 'واحد', render: p => p.unit === 'weight' ? 'وزنی' : 'عددی' },
        { key: 'stock', title: 'موجودی', sortVal: p => p.stockQty, render: p => isLow(p)
          ? <Badge kind={p.stockQty <= 0 ? 'bad' : 'warn'}>{formatQty(p.stockQty, p.unit)} — {p.stockQty <= 0 ? 'بحرانی' : 'کم‌موجودی'}</Badge> : formatQty(p.stockQty, p.unit) },
        { key: 'avg', title: 'میانگین بهای خرید', className: 'num-cell', sortVal: p => p.avgCostScaled,
          render: p => p.avgCostScaled ? faMoney(Math.round(p.avgCostScaled / 10000 * (p.unit === 'weight' ? 1000 : 1))) : '—' },
        { key: 'store', title: 'قیمت فروشگاه', className: 'num-cell', sortVal: p => p.storePriceRials, render: p => faMoney(p.storePriceRials) },
        { key: 'site', title: 'قیمت سایت', className: 'num-cell', sortVal: p => p.sitePriceRials, render: p => <span className="text-blue">{faMoney(p.sitePriceRials)}</span> },
        { key: 'value', title: 'ارزش موجودی', className: 'num-cell', sortVal: p => p.stockValueRials, render: p => faMoney(p.stockValueRials) },
        { key: 'ops', title: 'عملیات', render: p => <div className="row" style={{ flexWrap: 'nowrap' }}>
          <button className="icon-btn" title="جزئیات" onClick={() => setDetail(p)}><Icon name="eye" size={16} /></button>
          <button className="icon-btn" title="ویرایش" onClick={() => setForm({ p })}><Icon name="edit" size={16} /></button>
        </div> },
      ]} />
      <p className="muted" style={{ marginTop: 12 }}>نمایش {faNum(rows.length)} کالا از {faNum(s.products.length)} کالا — موجودی از روی حرکت‌های انبار محاسبه می‌شود.</p>
      </>)}
      {form && <ProductForm s={s} initial={form.p} onClose={() => setForm(null)} />}
      {detail && <Modal title={detail.name} onClose={() => setDetail(null)}>
        <div className="product-cell" style={{ marginBottom: 10 }}><ProductThumb product={detail} size={96} />
          <div><strong>{detail.name}</strong><div className="muted">{detail.category ?? ''}</div></div></div>
        <div className="summary-line"><span>بارکد</span><strong>{detail.barcode ?? '—'}</strong></div>
        <div className="summary-line"><span>واحد</span><strong>{detail.unit === 'weight' ? 'وزنی' : 'عددی'}</strong></div>
        <div className="summary-line"><span>موجودی</span><strong>{formatQty(detail.stockQty, detail.unit)}</strong></div>
        <div className="summary-line"><span>ارزش موجودی</span><strong>{faMoney(detail.stockValueRials)}</strong></div>
        <div className="summary-line"><span>قیمت فروشگاه / سایت</span><strong>{faMoney(detail.storePriceRials)} / {faMoney(detail.sitePriceRials)}</strong></div>
        <div className="summary-line"><span>حداقل موجودی هشدار</span><strong>{faNum(detail.minStock)}</strong></div>
        <ReceiptPreview doc={null} products={[detail]} />
      </Modal>}
    </Card>
  );
}

export function PartiesPage({ s, intent }: { s: Store; intent?: { type: string; nonce: number } | null }) {
  const [tab, setTab] = useState<'customer' | 'supplier'>('customer');
  const [q, setQ] = useState('');
  const [form, setForm] = useState<null | { party?: Party }>(null);
  const [statement, setStatement] = useState<{ party: Party; rows: any[]; balance: number } | null>(null);
  useEffect(() => { if (intent?.type === 'new-customer') { setTab('customer'); setForm({}); } else if (intent?.type === 'new-supplier') { setTab('supplier'); setForm({}); } else if (intent?.type === 'customers') setTab('customer'); else if (intent?.type === 'suppliers') setTab('supplier'); }, [intent]);
  const list = (tab === 'customer' ? s.customers : s.suppliers).filter(p => !q.trim() || p.name.includes(q.trim()) || (p.phone ?? '').includes(q.trim()) || (p.mobile ?? '').includes(q.trim()) || (p.city ?? '').includes(q.trim()));
  async function openStatement(p: Party) {
    const [rows, balance] = await Promise.all([api().partyStatement(tab, p.id), api().partyBalance(tab, p.id)]);
    setStatement({ party: p, rows, balance });
  }
  return (
    <Card title="مشتریان و تأمین‌کنندگان" icon="users"
      action={<button className="btn primary" onClick={() => setForm({})}><Icon name="plus" size={17} />
        {tab === 'customer' ? 'مشتری جدید' : 'تأمین‌کننده جدید'}</button>}>
      <div className="row" style={{ marginBottom: 14 }}>
        <div className="tabs">
          <button className={tab === 'customer' ? 'active' : ''} onClick={() => setTab('customer')}>مشتریان</button>
          <button className={tab === 'supplier' ? 'active' : ''} onClick={() => setTab('supplier')}>تأمین‌کنندگان</button>
        </div>
        <SearchBox value={q} onChange={setQ} placeholder="جست‌وجو با نام یا تلفن…" />
      </div>
      <DataTable rows={list} empty={(tab === 'customer' ? s.customers : s.suppliers).length === 0
          ? <EmptyState icon="users" text={EMPTY_STATES[tab === 'customer' ? 'customers' : 'suppliers'].text}
              button={EMPTY_STATES[tab === 'customer' ? 'customers' : 'suppliers'].button} onAction={() => setForm({})} />
          : <EmptyState icon="search" text={EMPTY_STATES.filtered.text} button={EMPTY_STATES.filtered.button}
              onAction={() => setQ('')} />} cols={[
        { key: 'name', title: 'نام', sortVal: p => p.name, render: p => <div><strong>{p.name}</strong>
          <div className="muted">{p.party_type === 'company' ? 'حقوقی' : 'حقیقی'}{p.active === 0 ? ' — غیرفعال' : ''}
          {p.contact_name ? ` — رابط: ${p.contact_name}` : ''}</div></div> },
        { key: 'phone', title: 'موبایل / تلفن', render: p => p.mobile ?? p.phone ?? '—' },
        { key: 'addr', title: 'شهر و نشانی', render: p => [p.city, p.address].filter(Boolean).join(' — ') || '—' },
        { key: 'terms', title: 'شرایط پرداخت', render: p => (p.payment_terms === 'credit' ? 'نسیه' : p.payment_terms === 'cheque' ? 'چک' : 'نقدی')
          + (p.payment_term_days ? ` ${faNum(p.payment_term_days)} روزه` : '') },
        { key: 'ops', title: 'عملیات', render: p => <div className="row" style={{ flexWrap: 'nowrap' }}>
          <button className="btn ghost" onClick={() => void openStatement(p)}><Icon name="book" size={16} />صورت‌حساب</button>
          <button className="icon-btn" title="ویرایش اطلاعات کامل" onClick={() => setForm({ party: p })}><Icon name="edit" size={16} /></button>
        </div> },
      ]} />
      {form && <PartyForm s={s} kind={tab} initial={form.party} onClose={() => setForm(null)} />}
      {statement && <Modal wide title={`گردش حساب ${statement.party.name}`} onClose={() => setStatement(null)}>
        <div className="row" style={{ marginBottom: 12 }}>
          <span className="chip">{tab === 'customer' ? 'مانده بدهی مشتری' : 'مانده بدهی ما'}: <strong>{faMoney(statement.balance)}</strong></span>
          {statement.party.phone && <span className="chip">تلفن: {statement.party.phone}</span>}
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={() => downloadCsv('statement.csv', [
            ['تاریخ', 'شرح', 'بدهکار (تومان)', 'بستانکار (تومان)', 'مانده (تومان)'],
            ...asArray(statement.rows).map(r => [toShamsi(r.date_iso), r.description, rialsToToman(r.debit_rials), rialsToToman(r.credit_rials), rialsToToman(r.balance)])])}>
            <Icon name="download" size={16} />اکسل</button>
          <button className="btn" onClick={() => void exportPdf('pazel-statement').then(p => p && s.toast('PDF صورت‌حساب ذخیره شد')).catch((e: any) => s.toast(e.message, 'err'))}><Icon name="print" size={16} />PDF صورت‌حساب</button>
        </div>
        <DataTable rows={asArray(statement.rows).map((r, i) => ({ ...r, id: i }))} emptyText="گردشی برای این حساب ثبت نشده است" cols={[
          { key: 'date', title: 'تاریخ', render: r => toShamsi(r.date_iso) },
          { key: 'desc', title: 'شرح', render: r => r.description + (r.doc_number ? ` — سند ${faNum(r.doc_number)}` : '') },
          { key: 'debit', title: 'بدهکار', className: 'num-cell', render: r => r.debit_rials ? faMoney(r.debit_rials) : '—' },
          { key: 'credit', title: 'بستانکار', className: 'num-cell', render: r => r.credit_rials ? faMoney(r.credit_rials) : '—' },
          { key: 'bal', title: 'مانده', className: 'num-cell', render: r => <strong>{faMoney(r.balance)}</strong> },
        ]} />
      </Modal>}
    </Card>
  );
}
export { Confirm };
