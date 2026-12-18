import { useEffect, useMemo, useRef, useState } from 'react';
import { api, faMoney, faNum, fmtInput, parseNum, parseTomanToRials, type Product, type Store } from '../api';
import { Badge, Card, Confirm, Empty, Field, Icon, Modal, MoneyInput, SearchBox } from '../ui';
import { formatQty, lineAmountRials, toShamsi } from '../../shared/format';
import { PartyForm } from './PartyForm';

interface Line { productId: number; qty: number; }
const PAY = [
  { key: 'cash', label: 'نقدی', icon: 'cash' },
  { key: 'card_reader', label: 'کارتخوان', icon: 'card' },
  { key: 'card_to_card', label: 'کارت‌به‌کارت', icon: 'swap' },
  { key: 'credit', label: 'نسیه', icon: 'users' },
] as const;

export function SalePage({ s, onDoc }: { s: Store; onDoc: (doc: any) => void }) {
  const [query, setQuery] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [customerId, setCustomerId] = useState(0);
  const [discPct, setDiscPct] = useState(0);
  const [discAmt, setDiscAmt] = useState(0);
  const [shipping, setShipping] = useState(0);
  const [method, setMethod] = useState<string>('card_reader');
  const [paid, setPaid] = useState<number | null>(null);
  const [combined, setCombined] = useState(false);
  const [parts, setParts] = useState<Record<string, number>>({ cash: 0, card_reader: 0, card_to_card: 0 });
  const [confirm, setConfirm] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { searchRef.current?.focus(); }, []);

  const byId = (id: number) => s.products.find(p => p.id === id)!;
  const gross = lines.reduce((a, l) => a + lineAmountRials(l.qty, byId(l.productId).storePriceRials, byId(l.productId).unit), 0);
  const pctDisc = lines.reduce((a, l) => a + Math.round(lineAmountRials(l.qty, byId(l.productId).storePriceRials, byId(l.productId).unit) * discPct / 100), 0);
  const total = Math.max(0, gross - pctDisc - discAmt + shipping);
  const paidAmount = combined ? parts.cash + parts.card_reader + parts.card_to_card
    : method === 'credit' ? 0 : (paid ?? total);
  const credit = total - paidAmount;

  const matches = useMemo(() => {
    const q = query.trim();
    if (!q) return [];
    return s.products.filter(p => p.name.includes(q) || (p.barcode && p.barcode.includes(q)) || (p.barcodes ?? []).some(b => b.includes(q))).slice(0, 8);
  }, [query, s.products]);

  function addProduct(p: Product) {
    setLines(ls => {
      const ex = ls.find(l => l.productId === p.id);
      const step = p.unit === 'weight' ? 500 : 1;
      return ex ? ls.map(l => l.productId === p.id ? { ...l, qty: l.qty + step } : l) : [...ls, { productId: p.id, qty: step }];
    });
    setQuery(''); searchRef.current?.focus();
  }
  function onSearchKey(e: React.KeyboardEvent) {
    if (e.key !== 'Enter') return;
    const exact = s.products.find(p => (p.barcode && p.barcode === query.trim()) || (p.barcodes ?? []).includes(query.trim()));
    if (exact) addProduct(exact);
    else if (matches.length === 1) addProduct(matches[0]);
  }
  async function submit() {
    const payments = combined
      ? Object.entries(parts).filter(([, v]) => v > 0).map(([m, v]) => ({ method: m, amountRials: v }))
      : method !== 'credit' && paidAmount > 0 ? [{ method, amountRials: paidAmount }] : [];
    const id = await s.act(() => api().postSale({
      customerId: customerId || null, lines, discountPercentBp: Math.round(discPct * 100),
      discountAmountRials: discAmt, shippingRials: shipping, payments,
    }), 'فاکتور فروش ثبت شد');
    if (id) {
      onDoc(await api().getDocument(id));
      setLines([]); setDiscPct(0); setDiscAmt(0); setShipping(0); setPaid(null);
      setParts({ cash: 0, card_reader: 0, card_to_card: 0 });
    }
  }

  return (
    <div className="grid sale">
      <div>
        <Card title="فاکتور فروش جدید" icon="cart"
          action={<span className="chip">{toShamsi(new Date().toISOString().slice(0, 10))}</span>}>
          <div className="search-box" style={{ marginBottom: 12 }}>
            <Icon name="barcode" size={18} />
            <input ref={searchRef} className="input" placeholder="بارکد را اسکن کنید یا نام کالا را جست‌وجو کنید… (Enter)"
              value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onSearchKey} />
          </div>
          {matches.length > 0 && (
            <div style={{ marginBottom: 12, display: 'grid', gap: 6 }}>
              {matches.map(p => (
                <button key={p.id} className="btn ghost" style={{ justifyContent: 'space-between' }} onClick={() => addProduct(p)}>
                  <span>{p.name} <span className="muted">({formatQty(p.stockQty, p.unit)})</span></span>
                  <strong>{faMoney(p.storePriceRials)}{p.unit === 'weight' ? ' / کیلو' : ''}</strong>
                </button>))}
            </div>)}
          {lines.length === 0 ? <Empty text="کالایی به فاکتور اضافه نشده است؛ بارکد بزنید یا جست‌وجو کنید" /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>ردیف</th><th>کالا</th><th>مقدار</th><th>قیمت واحد (تومان)</th><th>مبلغ کل</th><th></th></tr></thead>
              <tbody>{lines.map((l, i) => {
                const p = byId(l.productId);
                return <tr key={l.productId}>
                  <td>{faNum(i + 1)}</td>
                  <td>{p.name}<div className="muted">موجودی: {formatQty(p.stockQty, p.unit)}</div></td>
                  <td><div className="row" style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
                    <input className="input num" style={{ width: 96 }} inputMode="decimal"
                      value={p.unit === 'weight' ? String(l.qty / 1000) : String(l.qty)}
                      onChange={e => {
                        const v = parseNum(e.target.value);
                        setLines(ls => ls.map(x => x.productId === l.productId
                          ? { ...x, qty: Math.max(0, Math.round(p.unit === 'weight' ? v * 1000 : v)) } : x));
                      }} />
                    <span className="muted">{p.unit === 'weight' ? 'کیلو' : 'عدد'}</span></div></td>
                  <td className="num-cell">{faMoney(p.storePriceRials)}</td>
                  <td className="num-cell"><strong>{faMoney(lineAmountRials(l.qty, p.storePriceRials, p.unit))}</strong></td>
                  <td><button className="icon-btn" aria-label="حذف ردیف" onClick={() => setLines(ls => ls.filter(x => x.productId !== l.productId))}>
                    <Icon name="trash" size={16} /></button></td>
                </tr>;
              })}</tbody>
            </table></div>)}
          <div className="row" style={{ marginTop: 14 }}>
            <Field label="مشتری">
              <select className="input" value={customerId} onChange={e => setCustomerId(+e.target.value)}>
                <option value={0}>مشتری نقدی (بدون نام)</option>
                {s.customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select></Field>
            <Field label="تخفیف درصدی ٪">
              <input className="input num" inputMode="decimal" value={discPct || ''} placeholder="۰"
                onChange={e => setDiscPct(parseNum(e.target.value))} /></Field>
            <Field label="تخفیف مبلغی (تومان)"><MoneyInput value={discAmt} onChange={setDiscAmt} /></Field>
            <Field label="کرایه حمل (تومان)"><MoneyInput value={shipping} onChange={setShipping} /></Field>
          </div>
        </Card>
      </div>
      <div>
        <Card title="پرداخت" icon="wallet">
          <div className="summary-line"><span>جمع اقلام</span><strong>{faMoney(gross)}</strong></div>
          <div className="summary-line"><span>تخفیف</span><strong>{faMoney(pctDisc + discAmt)}</strong></div>
          <div className="summary-line"><span>کرایه حمل</span><strong>{faMoney(shipping)}</strong></div>
          <div className="total-bar" style={{ margin: '14px 0' }}><span>مبلغ قابل پرداخت</span><span>{faMoney(total)}</span></div>
          <div className="pay-methods">
            {PAY.map(m => (
              <button key={m.key} className={`pay-method ${!combined && method === m.key ? 'active' : ''}`}
                onClick={() => { setCombined(false); setMethod(m.key); }}>
                <Icon name={m.icon} size={22} />{m.label}</button>))}
          </div>
          <label className="row" style={{ marginTop: 12, alignItems: 'center', cursor: 'pointer' }}>
            <input type="checkbox" checked={combined} onChange={e => setCombined(e.target.checked)} />
            پرداخت ترکیبی (نقد + کارتخوان + کارت‌به‌کارت)
          </label>
          {combined ? (
            <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
              {(['cash', 'card_reader', 'card_to_card'] as const).map(m => (
                <Field key={m} label={PAY.find(x => x.key === m)!.label + ' (تومان)'}>
                  <MoneyInput value={parts[m]} onChange={v => setParts({ ...parts, [m]: v })} /></Field>))}
            </div>
          ) : method !== 'credit' && (
            <div style={{ marginTop: 12 }}>
              <Field label="مبلغ دریافتی (تومان) — کمتر از مبلغ کل یعنی نسیه">
                <MoneyInput value={paid ?? total} onChange={setPaid} /></Field>
            </div>)}
          {credit > 0 && <p style={{ marginTop: 12 }}><Badge kind="warn">مانده نسیه: {faMoney(credit)}</Badge>
            {!customerId && <span className="muted"> برای نسیه مشتری را انتخاب کنید.</span>}</p>}
          {credit < 0 && <p style={{ marginTop: 12 }}><Badge kind="bad">دریافتی از مبلغ فاکتور بیشتر است</Badge></p>}
          <button className="btn primary big" style={{ marginTop: 16 }} disabled={!lines.length || credit < 0 || (credit > 0 && !customerId)}
            onClick={() => setConfirm(true)}>
            <Icon name="check" size={20} />ثبت و پرداخت <span className="kbd">F9</span>
          </button>
          <p className="muted" style={{ textAlign: 'center', marginTop: 10 }}>
            میان‌برها: <span className="kbd">F2</span> فروش، <span className="kbd">F9</span> ثبت فاکتور، <span className="kbd">Ctrl+K</span> جست‌وجوی سراسری
          </p>
        </Card>
      </div>
      {confirm && <Confirm text={`فاکتور فروش به مبلغ ${faMoney(total)} ثبت شود؟ سند ثبت‌شده قابل ویرایش نیست و اصلاح آن فقط با سند برگشتی ممکن است.`}
        onClose={() => setConfirm(false)} onYes={() => void submit()} />}
    </div>
  );
}

// ثبت سریع کالای جدید از داخل فاکتور خرید؛ بعد از ثبت، خودش ردیف فاکتور می‌شود.
function QuickProductForm({ s, prefill, categories, onClose, onSaved }: {
  s: Store; prefill: { name: string; barcode: string }; categories: string[];
  onClose: () => void; onSaved: (p: Product, purchasePrice: number) => void;
}) {
  const [f, setF] = useState({
    name: prefill.name, barcode: prefill.barcode, unit: 'count', category: '',
    purchasePriceRials: 0, storePriceRials: 0, sitePriceRials: 0, minStock: 2,
  });
  const formRef = useRef<HTMLDivElement>(null);
  const set = (k: string, v: any) => setF(prev => ({ ...prev, [k]: v }));
  function autoBarcode() {
    // بارکد داخلی فروشگاه: ۲ + زمان؛ یکتا و قابل چاپ روی لیبل
    set('barcode', '2' + String(Date.now()).slice(-12));
  }
  async function save() {
    if (!f.name.trim()) return;
    const created = await s.act(() => api().createProduct({
      name: f.name.trim(), barcode: f.barcode.trim() || null, unit: f.unit,
      category: f.category.trim() || null, purchasePriceRials: f.purchasePriceRials,
      storePriceRials: f.storePriceRials, sitePriceRials: f.sitePriceRials || f.storePriceRials,
      minStock: f.minStock,
    }), 'کالا ثبت شد و به فاکتور اضافه شد');
    if (created) { onSaved(created, f.purchasePriceRials); onClose(); }
  }
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const els = Array.from(formRef.current?.querySelectorAll<HTMLElement>('input, select') ?? []);
    const idx = els.indexOf(e.target as HTMLElement);
    if (idx >= 0 && idx < els.length - 1) els[idx + 1].focus();
    else void save();
  }
  return (
    <Modal wide title="کالای جدید — ثبت سریع داخل فاکتور خرید" onClose={onClose}>
      <div ref={formRef} onKeyDown={onKeyDown} style={{ display: 'grid', gap: 12 }}>
        <div className="row">
          <Field label="نام کالا *"><input className="input" autoFocus value={f.name}
            onChange={e => set('name', e.target.value)} placeholder="نام کالا" /></Field>
          <Field label="دسته‌بندی"><input className="input" list="pazel-categories" value={f.category}
            onChange={e => set('category', e.target.value)} placeholder="مثل عسل، کره مغزیجات…" />
            <datalist id="pazel-categories">{categories.map(c => <option key={c} value={c} />)}</datalist></Field>
        </div>
        <div className="row">
          <Field label="بارکد (اسکن یا دستی)"><input className="input num" value={f.barcode}
            onChange={e => set('barcode', e.target.value)} placeholder="بارکد روی کالا" /></Field>
          <div className="field" style={{ flex: '0 0 auto' }}><span>&nbsp;</span>
            <button className="btn ghost" onClick={autoBarcode}>ساخت بارکد داخلی</button></div>
          <Field label="واحد"><select className="input" value={f.unit} onChange={e => set('unit', e.target.value)}>
            <option value="count">عددی</option><option value="weight">وزنی (قیمت هر کیلو)</option></select></Field>
        </div>
        <div className="row">
          <Field label="قیمت خرید (تومان)"><MoneyInput value={f.purchasePriceRials}
            onChange={v => set('purchasePriceRials', v)} /></Field>
          <Field label="قیمت فروش فروشگاه (تومان)"><MoneyInput value={f.storePriceRials}
            onChange={v => set('storePriceRials', v)} /></Field>
          <Field label="قیمت فروش سایت (تومان)"><MoneyInput value={f.sitePriceRials}
            onChange={v => set('sitePriceRials', v)} placeholder="خالی = قیمت فروشگاه" /></Field>
          <Field label="حداقل موجودی هشدار"><input className="input num" inputMode="numeric" value={f.minStock}
            onChange={e => set('minStock', Math.max(0, Math.round(parseNum(e.target.value))))} /></Field>
        </div>
        <div className="row end">
          <span className="muted" style={{ marginInlineEnd: 'auto' }}>Enter یعنی فیلد بعدی؛ بعد از ثبت، کالا ردیف فاکتور می‌شود.</span>
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn primary" disabled={!f.name.trim()} onClick={() => void save()}>ثبت کالا و افزودن به فاکتور</button>
        </div>
      </div>
    </Modal>
  );
}

function DataTableMini({ doc }: { doc: any }) {
  return <div className="table-wrap"><table className="table">
    <thead><tr><th>کالا</th><th>دریافتی</th><th>مبلغ</th></tr></thead>
    <tbody>{(doc.lines ?? []).map((l: any) => <tr key={l.id}><td>{l.product_name}</td>
      <td>{formatQty(l.received_qty ?? l.qty, l.unit)}</td><td>{faMoney(l.net_rials)}</td></tr>)}</tbody>
  </table><p><strong>جمع سند: {faMoney(doc.total_rials)}</strong>{doc.vat_rials ? ` — مالیات: ${faMoney(doc.vat_rials)}` : ''}</p></div>;
}

export function PurchasePage({ s }: { s: Store }) {
  const [supplierId, setSupplierId] = useState(0);
  const [lines, setLines] = useState<{ productId: number; qty: number; unitPrice: number; receivedQty?: number; discount?: number; supplierCode?: string; unitId?: number }[]>([]);
  const [freight, setFreight] = useState(0);
  const [paid, setPaid] = useState(0);
  const [method, setMethod] = useState('card_to_card');
  const [cheque, setCheque] = useState({ number: '', amount: 0, due: '', bankId: 1, sayad: '' });
  const [useCheque, setUseCheque] = useState(false);
  const [query, setQuery] = useState('');
  const [header, setHeader] = useState({ supplierInvoiceNo: '', invoiceDate: '', receivedDate: '', dueDate: '', discount: 0, attachment: '' });
  const [warnings, setWarnings] = useState<any[]>([]);
  const [drafts, setDrafts] = useState<any[]>([]);
  const [lastPurchase, setLastPurchase] = useState<any>(null);
  const [units, setUnits] = useState<any[]>([]);
  useEffect(() => { api().listUnits().then(setUnits).catch(() => {}); }, []);
  useEffect(() => { api().listDrafts().then(setDrafts).catch(() => {}); }, [s.documents]);
  useEffect(() => {
    if (!lines.length) { setWarnings([]); return; }
    api().checkPurchasePrices(lines.map(l => ({ productId: l.productId, qty: l.qty, unitPriceRials: l.unitPrice })))
      .then((w: any[]) => setWarnings(w.filter(x => x.warn))).catch(() => setWarnings([]));
  }, [lines]);
  const [supplierForm, setSupplierForm] = useState(false);
  const [productForm, setProductForm] = useState<null | { name: string; barcode: string }>(null);
  const [focusLine, setFocusLine] = useState<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const qtyRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const priceRefs = useRef<Record<number, HTMLInputElement | null>>({});
  useEffect(() => { searchRef.current?.focus(); }, []);
  useEffect(() => {
    if (focusLine === null) return;
    const el = qtyRefs.current[focusLine];
    if (el) { el.focus(); el.select(); setFocusLine(null); }
  }, [focusLine, lines]);

  const byId = (id: number) => s.products.find(p => p.id === id)!;
  const gross = lines.reduce((a, l) => a + (l.unitId ? Math.round(((l.receivedQty ?? l.qty) * l.unitPrice)) : lineAmountRials(l.receivedQty ?? l.qty, l.unitPrice, byId(l.productId).unit)) - (l.discount ?? 0), 0);
  const total = gross - header.discount + freight;
  const credit = total - paid - (useCheque ? cheque.amount : 0);
  const supplier = s.suppliers.find(x => x.id === supplierId);
  const categories = useMemo(() => Array.from(new Set(s.products.map(p => p.category).filter(Boolean) as string[])), [s.products]);
  const matches = useMemo(() => {
    const q = query.trim();
    if (!q) return [];
    return s.products.filter(p => p.name.includes(q) || (p.barcode && p.barcode.includes(q)) || (p.barcodes ?? []).some(b => b.includes(q))).slice(0, 8);
  }, [query, s.products]);

  function defaultPrice(p: Product) {
    if (p.purchasePriceRials > 0) return p.purchasePriceRials;
    // میانگین بهای خرید فعلی، اگر سابقه خرید دارد
    return p.avgCostScaled ? Math.round(p.avgCostScaled / 10000 * (p.unit === 'weight' ? 1000 : 1)) : 0;
  }
  function addLine(p: Product, unitPrice: number) {
    setLines(ls => {
      const ex = ls.findIndex(l => l.productId === p.id);
      if (ex >= 0) {
        setFocusLine(ex);
        return ls.map((l, j) => j === ex ? { ...l, qty: l.qty + (p.unit === 'weight' ? 1000 : 1) } : l);
      }
      setFocusLine(ls.length);
      return [...ls, { productId: p.id, qty: p.unit === 'weight' ? 1000 : 1, unitPrice }];
    });
    setQuery('');
  }
  function openProductForm() {
    const q = query.trim();
    const isBarcode = /^\d{6,}$/.test(q.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))));
    setProductForm(isBarcode ? { name: '', barcode: q } : { name: q, barcode: '' });
  }
  function onSearchKey(e: React.KeyboardEvent) {
    if (e.key !== 'Enter') return;
    const exact = s.products.find(p => (p.barcode && p.barcode === query.trim()) || (p.barcodes ?? []).includes(query.trim()));
    if (exact) addLine(exact, defaultPrice(exact));
    else if (matches.length === 1) addLine(matches[0], defaultPrice(matches[0]));
    else if (query.trim()) openProductForm(); // کالای تازه: همان‌جا تعریفش کن
  }
  function pickSupplier(id: number) {
    setSupplierId(id);
    const sup = s.suppliers.find(x => x.id === id);
    if (sup?.payment_terms === 'cheque') setUseCheque(true);
    else if (sup) setUseCheque(false);
    searchRef.current?.focus();
  }
  return (
    <div className="grid sale">
      <Card title="فاکتور خرید" icon="buy">
        <div className="row">
          <Field label="تأمین‌کننده">
            <select className="input" value={supplierId} onChange={e => pickSupplier(+e.target.value)}>
              <option value={0}>انتخاب تأمین‌کننده</option>
              {s.suppliers.filter(x => x.active !== 0).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select></Field>
          <div className="field" style={{ flex: '0 0 auto' }}><span>&nbsp;</span>
            <button className="btn" onClick={() => setSupplierForm(true)}>
              <Icon name="plus" size={16} />تأمین‌کننده جدید</button></div>
        </div>
        {supplier && <p className="muted" style={{ marginTop: 8 }}>
          {supplier.party_type === 'company' ? 'حقوقی' : 'حقیقی'}
          {supplier.mobile ? ` — موبایل ${supplier.mobile}` : ''}
          {supplier.contact_name ? ` — رابط: ${supplier.contact_name}` : ''}
          {` — شرایط پرداخت: ${supplier.payment_terms === 'credit' ? 'نسیه' : supplier.payment_terms === 'cheque' ? 'چک' : 'نقدی'}${supplier.payment_term_days ? ` (${supplier.payment_term_days} روزه)` : ''}`}
        </p>}
        <div className="row" style={{ marginTop: 12 }}>
          <Field label="شماره فاکتور تأمین‌کننده"><input className="input num" value={header.supplierInvoiceNo}
            onChange={e => setHeader({ ...header, supplierInvoiceNo: e.target.value })} placeholder="یکتا برای هر تأمین‌کننده" /></Field>
          <Field label="تاریخ فاکتور"><input className="input" type="date" value={header.invoiceDate}
            onChange={e => setHeader({ ...header, invoiceDate: e.target.value })} /></Field>
          <Field label="تاریخ دریافت کالا"><input className="input" type="date" value={header.receivedDate}
            onChange={e => setHeader({ ...header, receivedDate: e.target.value })} /></Field>
          <Field label="سررسید پرداخت"><input className="input" type="date" value={header.dueDate}
            onChange={e => setHeader({ ...header, dueDate: e.target.value })} /></Field>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <Field label="تخفیف کلی خرید (تومان)"><MoneyInput value={header.discount}
            onChange={v => setHeader({ ...header, discount: v })} /></Field>
          <Field label="تصویر فاکتور (پیوست)"><input className="input" type="file" accept="image/*,.pdf"
            onChange={e => setHeader({ ...header, attachment: (e.target.files?.[0] as any)?.path ?? e.target.files?.[0]?.name ?? '' })} /></Field>
          {header.attachment && <span className="chip">{header.attachment}</span>}
        </div>
        {drafts.length > 0 && <div className="alert-strip" style={{ marginTop: 12 }}>
          <Icon name="alert" size={17} /><span>{drafts.length} پیش‌نویس ثبت‌نشده دارید.</span>
          {drafts.slice(0, 3).map(d => <span key={d.id} className="row">
            <button className="btn ghost" onClick={() => void s.act(() => api().finalizeDraft(d.id), 'پیش‌نویس نهایی شد')}>نهایی کردن پیش‌نویس {d.doc_number}</button>
            <button className="btn ghost danger" onClick={() => void s.act(() => api().deleteDraft(d.id), 'پیش‌نویس حذف شد')}>حذف</button>
          </span>)}
        </div>}
        <div className="row" style={{ marginTop: 14 }}>
          <div className="search-box" style={{ flex: 1 }}>
            <Icon name="barcode" size={18} />
            <input ref={searchRef} className="input"
              placeholder="بارکد کالا را اسکن کنید یا نامش را بنویسید… (Enter)"
              value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onSearchKey} />
          </div>
          <button className="btn" onClick={openProductForm}><Icon name="plus" size={16} />کالای جدید</button>
        </div>
        {matches.length > 0 && (
          <div style={{ marginTop: 10, display: 'grid', gap: 6 }}>
            {matches.map(p => (
              <button key={p.id} className="btn ghost" style={{ justifyContent: 'space-between' }}
                onClick={() => addLine(p, defaultPrice(p))}>
                <span>{p.name} <span className="muted">(موجودی {formatQty(p.stockQty, p.unit)})</span></span>
                <strong>{defaultPrice(p) ? faMoney(defaultPrice(p)) : 'بدون سابقه خرید'}</strong>
              </button>))}
          </div>)}
        {query.trim() && matches.length === 0 && (
          <p className="muted" style={{ marginTop: 10 }}>این کالا در سیستم نیست؛ Enter بزنید تا همان‌جا تعریفش کنید.</p>)}
        {lines.length === 0 ? <Empty text="کالایی به فاکتور خرید اضافه نشده است؛ بارکد بزنید یا کالای جدید بسازید" /> : (
          <div className="table-wrap" style={{ marginTop: 14 }}><table className="table">
            <thead><tr><th>کالا</th><th>مقدار فاکتور</th><th>دریافتی واقعی</th><th>قیمت خرید واحد/کیلو (تومان)</th><th>تخفیف ردیف</th><th>مبلغ</th><th></th></tr></thead>
            <tbody>{lines.map((l, i) => {
              const p = byId(l.productId);
              return <tr key={l.productId}><td>{p.name}
                <div className="muted">موجودی فعلی: {formatQty(p.stockQty, p.unit)}</div></td>
                <td><div className="row" style={{ flexWrap: 'nowrap', alignItems: 'center' }}>
                  <input ref={el => { qtyRefs.current[i] = el; }} className="input num" style={{ width: 96 }}
                    value={p.unit === 'weight' ? String(l.qty / 1000) : String(l.qty)}
                    onChange={e => setLines(ls => ls.map((x, j) => j === i
                      ? { ...x, qty: Math.max(0, Math.round(p.unit === 'weight' ? parseNum(e.target.value) * 1000 : parseNum(e.target.value))) } : x))}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); priceRefs.current[i]?.focus(); priceRefs.current[i]?.select(); } }} />
                  <select className="input" style={{ width: 110 }} value={l.unitId ?? 0}
                    onChange={e => setLines(ls => ls.map((x, j) => j === i ? { ...x, unitId: +e.target.value || undefined } : x))}>
                    <option value={0}>{p.unit === 'weight' ? 'کیلو' : 'عدد'}</option>
                    {units.filter(u => u.base_factor > 1).map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select></div></td>
                <td><input className="input num" style={{ width: 84 }} placeholder="همان مقدار"
                  value={l.receivedQty === undefined ? '' : String(p.unit === 'weight' ? l.receivedQty / 1000 : l.receivedQty)}
                  onChange={e => setLines(ls => ls.map((x, j) => j === i ? { ...x, receivedQty: e.target.value === '' ? undefined : Math.max(0, Math.round(p.unit === 'weight' ? parseNum(e.target.value) * 1000 : parseNum(e.target.value))) } : x))} /></td>
                <td style={{ minWidth: 170 }}>
                  <input ref={el => { priceRefs.current[i] = el; }} className="input num" inputMode="numeric"
                    value={fmtInput(l.unitPrice)} placeholder="قیمت خرید (تومان)"
                    onChange={e => setLines(ls => ls.map((x, j) => j === i ? { ...x, unitPrice: parseTomanToRials(e.target.value) } : x))}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); searchRef.current?.focus(); } }} /></td>
                <td style={{ minWidth: 120 }}><MoneyInput value={l.discount ?? 0}
                  onChange={v => setLines(ls => ls.map((x, j) => j === i ? { ...x, discount: v } : x))} /></td>
                <td className="num-cell"><strong>{faMoney(lineAmountRials(l.receivedQty ?? l.qty, l.unitPrice, p.unit) - (l.discount ?? 0))}</strong>
                  {l.receivedQty !== undefined && l.receivedQty !== l.qty && <div><Badge kind="bad">مغایرت دریافتی</Badge></div>}</td>
                <td><button className="icon-btn" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))}><Icon name="trash" size={16} /></button></td>
              </tr>;
            })}</tbody></table></div>)}
        <div className="row" style={{ marginTop: 14 }}>
          <Field label="کرایه حمل خرید (تومان) — به نسبت ارزش ردیف‌ها سرشکن می‌شود">
            <MoneyInput value={freight} onChange={setFreight} /></Field>
        </div>
        <p className="muted" style={{ marginTop: 10 }}>
          روال سریع: تأمین‌کننده را انتخاب یا همان‌جا ثبت کنید، بارکد کالاها را بزنید،
          کالای تازه با Enter تعریف می‌شود، مقدار و قیمت با Enter جلو می‌روند و آخرش ثبت خرید.
        </p>
      </Card>
      <Card title="پرداخت خرید" icon="wallet">
{warnings.map(w => <p key={w.productId} style={{ marginBottom: 8 }}><Badge kind="bad">
          هشدار افزایش قیمت {w.name}: {(w.riseBp / 100).toFixed(1)}٪ — حاشیه سود فروشگاه {(w.storeMarginBp / 100).toFixed(1)}٪
        </Badge></p>)}
        <div className="summary-line"><span>جمع اقلام پس از تخفیف ردیف</span><strong>{faMoney(gross)}</strong></div>
        <div className="summary-line"><span>تخفیف کلی</span><strong>{faMoney(header.discount)}</strong></div>
        <div className="summary-line"><span>کرایه حمل</span><strong>{faMoney(freight)}</strong></div>
        <div className="total-bar" style={{ margin: '14px 0' }}><span>مبلغ کل خرید</span><span>{faMoney(total)}</span></div>
        <Field label="روش پرداخت">
          <select className="input" value={method} onChange={e => setMethod(e.target.value)}>
            <option value="cash">نقدی</option><option value="card_reader">کارتخوان</option><option value="card_to_card">کارت‌به‌کارت</option>
          </select></Field>
        <div style={{ marginTop: 10 }}><Field label="مبلغ پرداختی (تومان)"><MoneyInput value={paid} onChange={setPaid} /></Field></div>
        <label className="row" style={{ marginTop: 12, alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={useCheque} onChange={e => setUseCheque(e.target.checked)} />بخشی با چک پرداختی
        </label>
        {useCheque && <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
          <Field label="بانک"><select className="input" value={cheque.bankId} onChange={e => setCheque({ ...cheque, bankId: +e.target.value })}>
            {s.banks.filter(b => b.kind === 'bank').map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
          <Field label="شماره چک"><input className="input num" value={cheque.number} onChange={e => setCheque({ ...cheque, number: e.target.value })} /></Field>
          <Field label="مبلغ چک (تومان)"><MoneyInput value={cheque.amount} onChange={v => setCheque({ ...cheque, amount: v })} /></Field>
          <Field label="تاریخ سررسید"><input className="input" type="date" value={cheque.due} onChange={e => setCheque({ ...cheque, due: e.target.value })} /></Field>
          <Field label="شناسه صیادی (۱۶ رقم)"><input className="input num" value={cheque.sayad} onChange={e => setCheque({ ...cheque, sayad: e.target.value })} /></Field>
        </div>}
        {credit > 0 && <p style={{ marginTop: 12 }}><Badge kind="warn">مانده بدهی به تأمین‌کننده: {faMoney(credit)}</Badge></p>}
        {credit < 0 && <p style={{ marginTop: 12 }}><Badge kind="bad">پرداخت و چک از مبلغ خرید بیشتر است</Badge></p>}
        <button className="btn primary big" style={{ marginTop: 16 }}
          disabled={!supplierId || !lines.length || credit < 0 || lines.some(l => l.unitPrice <= 0 || l.qty <= 0)}
          onClick={async () => {
            const payload = {
              supplierId, freightRials: freight,
              supplierInvoiceNo: header.supplierInvoiceNo.trim() || undefined,
              invoiceDateIso: header.invoiceDate || undefined, receivedDateIso: header.receivedDate || undefined,
              dueDateIso: header.dueDate || undefined, discountAmountRials: header.discount,
              attachmentPath: header.attachment || undefined,
              lines: lines.map(l => ({ productId: l.productId, qty: l.qty, unitId: l.unitId, receivedQty: l.receivedQty, discountRials: l.discount ?? 0, unitPriceRials: l.unitPrice })),
              payments: paid > 0 ? [{ method, amountRials: paid }] : [],
              cheque: useCheque ? { bankAccountId: cheque.bankId, chequeNumber: cheque.number, dueDateIso: cheque.due, amountRials: cheque.amount, sayadId: cheque.sayad || undefined } : undefined,
            };
            const id = await s.act(() => api().postPurchase(payload), 'فاکتور خرید ثبت شد');
            if (id) {
              setLastPurchase(await api().getDocument(id));
              setLines([]); setFreight(0); setPaid(0); setUseCheque(false);
              setHeader({ supplierInvoiceNo: '', invoiceDate: '', receivedDate: '', dueDate: '', discount: 0, attachment: '' });
              searchRef.current?.focus();
            }
          }}><Icon name="check" size={20} />ثبت خرید</button>
        <button className="btn big" style={{ marginTop: 10 }} disabled={!supplierId || !lines.length}
          onClick={() => void s.act(() => api().createDraft('purchase', {
            supplierId, freightRials: freight, supplierInvoiceNo: header.supplierInvoiceNo.trim() || undefined,
            discountAmountRials: header.discount,
            lines: lines.map(l => ({ productId: l.productId, qty: l.qty, unitId: l.unitId, receivedQty: l.receivedQty, discountRials: l.discount ?? 0, unitPriceRials: l.unitPrice })),
          }), 'پیش‌نویس ذخیره شد؛ اثر موجودی و حساب ندارد')}>
          ذخیره پیش‌نویس</button>
        {lastPurchase && <div style={{ marginTop: 14 }}>
          <h4>رسید دریافت کالا — سند {lastPurchase.doc_number}</h4>
          <DataTableMini doc={lastPurchase} />
          <button className="btn" onClick={() => window.print()}><Icon name="print" size={16} />چاپ رسید دریافت</button>
        </div>}
      </Card>
      {supplierForm && <PartyForm s={s} kind="supplier" onClose={() => setSupplierForm(false)}
        onSaved={id => { setSupplierId(id); setTimeout(() => searchRef.current?.focus(), 50); }} />}
      {productForm && <QuickProductForm s={s} prefill={productForm} categories={categories}
        onClose={() => { setProductForm(null); searchRef.current?.focus(); }}
        onSaved={(p, price) => addLine(p, price)} />}
    </div>
  );
}

export function ReceiptPreview({ doc, products }: { doc: any; products: Product[] }) {
  return (
    <div>
      <div className="receipt">
        <h3>*محصولات رژیمی پازل سلامتی*</h3>
        <div style={{ textAlign: 'center' }}>ارگانیک سالم طبیعی</div>
        <p>تاریخ: {doc ? toShamsi(doc.date_iso) : toShamsi(new Date().toISOString().slice(0, 10))}
          {doc ? ` — فاکتور ${faNum(doc.doc_number)}` : ''}</p>
        <table className="table"><thead><tr><th>شرح</th><th>مقدار</th><th>مبلغ کل</th></tr></thead>
          <tbody>{(doc?.lines ?? []).map((l: any) => (
            <tr key={l.id}><td>{l.product_name}</td><td>{formatQty(l.qty, l.unit)}</td><td>{faMoney(l.net_rials)}</td></tr>))}
          </tbody></table>
        {doc && <>
          <p>کرایه حمل: {faMoney(doc.shipping_rials)}</p>
          <p><strong>قابل پرداخت: {faMoney(doc.total_rials)}</strong></p></>}
        <p style={{ textAlign: 'center' }}>فروشگاه سلامت‌محور پازل سلامتی<br />((به امید دیدار مجدد شما مشتری محترم))</p>
        <p>مشهد - شهرک غرب - فلاحی ۳۲ - نبش راستین ۴</p>
      </div>
      {products[0] && (
        <div className="label-preview">
          <div className="brand">پازل سلامتی</div>
          <div style={{ marginTop: 6 }}>{products[0].name}</div>
          <div className="barcode">{String(products[0].barcode ?? '0000').split('').map((d, i) =>
            <span key={i} style={{ width: 2 + (Number(d) % 3) * 2 }} />)}</div>
          <div>{faMoney(products[0].storePriceRials)}</div>
        </div>)}
      <p className="muted" style={{ textAlign: 'center' }}>پیش‌نمایش چاپ است؛ قالب نهایی پس از مشخص شدن مدل چاپگر و اندازهٔ لیبل تنظیم می‌شود.</p>
    </div>
  );
}
export { Modal };
