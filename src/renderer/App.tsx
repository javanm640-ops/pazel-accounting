import { useEffect, useState } from 'react';
import { formatQty, formatRials, toShamsi } from '../shared/format';
import pkg from '../../package.json';
const APP_VERSION = pkg.version;

declare global { interface Window { api?: Record<string, (...args: any[]) => Promise<any>> } }
const api = () => { if (!window.api) throw new Error('این رابط باید داخل برنامهٔ Electron اجرا شود'); return window.api; };
type Tab = 'products' | 'sale' | 'purchase' | 'stock' | 'cheques' | 'reports' | 'print';
const tabs: [Tab, string][] = [['products', 'کالاها'], ['sale', 'فروش'], ['purchase', 'خرید'], ['stock', 'انبار'], ['cheques', 'چک‌ها'], ['reports', 'گزارش‌ها'], ['print', 'پیش‌نمایش چاپ']];

export default function App() {
  const [tab, setTab] = useState<Tab>('products');
  const [products, setProducts] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [cheques, setCheques] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [report, setReport] = useState<any>(null);
  const [trial, setTrial] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [lastDoc, setLastDoc] = useState<any>(null);

  const [pForm, setPForm] = useState({ name: '', barcode: '', unit: 'count', storePriceRials: 0, sitePriceRials: 0 });
  const [partyName, setPartyName] = useState('');
  const [sale, setSale] = useState({ productId: 0, qty: 1, customerId: 0, discountPercent: 0, discountAmount: 0, shipping: 0, paid: 0, method: 'cash' });
  const [buy, setBuy] = useState({ productId: 0, qty: 1, unitPrice: 0, supplierId: 0, freight: 0, paid: 0 });

  async function refresh() {
    try {
      const [p, c, s, ch, al, rep, tb] = await Promise.all([
        api().listProducts(), api().listCustomers(), api().listSuppliers(), api().listCheques(),
        api().chequeAlerts(7), api().salesReport(), api().trialBalance()]);
      setProducts(p); setCustomers(c); setSuppliers(s); setCheques(ch); setAlerts(al); setReport(rep); setTrial(tb);
    } catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void refresh(); }, []);
  async function act(fn: () => Promise<any>, ok: string) {
    setError(''); setMsg('');
    try { const r = await fn(); setMsg(ok); await refresh(); return r; }
    catch (e: any) { setError(e.message); }
  }
  const productOptions = products.map(p => <option key={p.id} value={p.id}>{p.name} ({formatQty(p.stockQty, p.unit)})</option>);

  return (
    <div>
      <header><strong>🧩 حسابداری و انبارداری پازل سلامتی</strong><span>{toShamsi(new Date().toISOString().slice(0, 10))}</span></header>
      <nav>{tabs.map(([t, label]) => <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{label}</button>)}</nav>
      <main>
        {error && <div className="error">{error}</div>}
        {msg && <div className="alert">{msg}</div>}
        {alerts.length > 0 && <div className="alert">⚠ {alerts.length.toLocaleString('fa-IR')} چک در ۷ روز آینده سررسید می‌شود.</div>}

        {tab === 'products' && <div className="card">
          <h2>کالاها</h2>
          <div className="row">
            <input placeholder="نام کالا" value={pForm.name} onChange={e => setPForm({ ...pForm, name: e.target.value })} />
            <input placeholder="بارکد" value={pForm.barcode} onChange={e => setPForm({ ...pForm, barcode: e.target.value })} />
            <select value={pForm.unit} onChange={e => setPForm({ ...pForm, unit: e.target.value })}>
              <option value="count">عددی</option><option value="weight">وزنی (قیمت هر کیلو)</option></select>
            <input type="number" placeholder="قیمت فروشگاه (ریال)" onChange={e => setPForm({ ...pForm, storePriceRials: +e.target.value })} />
            <input type="number" placeholder="قیمت سایت (ریال)" onChange={e => setPForm({ ...pForm, sitePriceRials: +e.target.value })} />
            <button className="primary" onClick={() => act(() => api().createProduct({ ...pForm, barcode: pForm.barcode || null }), 'کالا ثبت شد')}>افزودن کالا</button>
          </div>
          <div className="row">
            <input placeholder="نام مشتری/تأمین‌کننده" value={partyName} onChange={e => setPartyName(e.target.value)} />
            <button onClick={() => act(() => api().createCustomer({ name: partyName }), 'مشتری ثبت شد')}>افزودن مشتری</button>
            <button onClick={() => act(() => api().createSupplier({ name: partyName }), 'تأمین‌کننده ثبت شد')}>افزودن تأمین‌کننده</button>
          </div>
          <table><thead><tr><th>نام</th><th>بارکد</th><th>واحد</th><th>قیمت فروشگاه</th><th>قیمت سایت</th><th>موجودی</th></tr></thead>
            <tbody>{products.map(p => <tr key={p.id}><td>{p.name}</td><td>{p.barcode ?? '—'}</td><td>{p.unit === 'weight' ? 'وزنی' : 'عددی'}</td>
              <td>{formatRials(p.storePriceRials)}</td><td>{formatRials(p.sitePriceRials)}</td><td>{formatQty(p.stockQty, p.unit)}</td></tr>)}</tbody></table>
        </div>}

        {tab === 'sale' && <div className="card"><h2>فاکتور فروش</h2>
          <div className="row">
            <select value={sale.productId} onChange={e => setSale({ ...sale, productId: +e.target.value })}><option value={0}>انتخاب کالا</option>{productOptions}</select>
            <input type="number" placeholder="مقدار (عدد یا گرم)" onChange={e => setSale({ ...sale, qty: +e.target.value })} />
            <select value={sale.customerId} onChange={e => setSale({ ...sale, customerId: +e.target.value })}><option value={0}>مشتری نقدی</option>
              {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            <input type="number" placeholder="تخفیف درصدی" onChange={e => setSale({ ...sale, discountPercent: +e.target.value })} />
            <input type="number" placeholder="تخفیف مبلغی (ریال)" onChange={e => setSale({ ...sale, discountAmount: +e.target.value })} />
            <input type="number" placeholder="کرایه حمل (ریال)" onChange={e => setSale({ ...sale, shipping: +e.target.value })} />
            <input type="number" placeholder="مبلغ دریافتی (ریال)" onChange={e => setSale({ ...sale, paid: +e.target.value })} />
            <select value={sale.method} onChange={e => setSale({ ...sale, method: e.target.value })}>
              <option value="cash">نقد</option><option value="card_reader">کارتخوان</option><option value="card_to_card">کارت‌به‌کارت</option></select>
            <button className="primary" onClick={async () => {
              const id = await act(() => api().postSale({
                customerId: sale.customerId || null, lines: [{ productId: sale.productId, qty: sale.qty }],
                discountPercentBp: Math.round(sale.discountPercent * 100), discountAmountRials: sale.discountAmount,
                shippingRials: sale.shipping, payments: sale.paid > 0 ? [{ method: sale.method, amountRials: sale.paid }] : [],
              }), 'فاکتور فروش ثبت شد');
              if (id) setLastDoc(await api().getDocument(id));
            }}>ثبت فروش</button>
          </div>
          <p>باقی‌ماندهٔ مبلغ، نسیهٔ مشتری می‌شود. مقدار کالای وزنی به گرم وارد شود.</p>
        </div>}

        {tab === 'purchase' && <div className="card"><h2>فاکتور خرید</h2>
          <div className="row">
            <select value={buy.supplierId} onChange={e => setBuy({ ...buy, supplierId: +e.target.value })}><option value={0}>انتخاب تأمین‌کننده</option>
              {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            <select value={buy.productId} onChange={e => setBuy({ ...buy, productId: +e.target.value })}><option value={0}>انتخاب کالا</option>{productOptions}</select>
            <input type="number" placeholder="مقدار (عدد یا گرم)" onChange={e => setBuy({ ...buy, qty: +e.target.value })} />
            <input type="number" placeholder="قیمت خرید واحد/کیلو (ریال)" onChange={e => setBuy({ ...buy, unitPrice: +e.target.value })} />
            <input type="number" placeholder="کرایه حمل خرید (ریال)" onChange={e => setBuy({ ...buy, freight: +e.target.value })} />
            <input type="number" placeholder="مبلغ پرداختی (ریال)" onChange={e => setBuy({ ...buy, paid: +e.target.value })} />
            <button className="primary" onClick={() => act(() => api().postPurchase({
              supplierId: buy.supplierId, freightRials: buy.freight,
              lines: [{ productId: buy.productId, qty: buy.qty, unitPriceRials: buy.unitPrice }],
              payments: buy.paid > 0 ? [{ method: 'card_to_card', amountRials: buy.paid }] : [],
            }), 'فاکتور خرید ثبت شد')}>ثبت خرید</button>
          </div>
          <p>باقی‌مانده، بدهی به تأمین‌کننده می‌شود؛ چک از بخش چک‌ها/خرید با چک در فاز بعد کامل می‌شود.</p>
        </div>}

        {tab === 'stock' && <div className="card"><h2>موجودی انبار</h2>
          <table><thead><tr><th>کالا</th><th>موجودی</th><th>ارزش موجودی</th><th>وضعیت</th></tr></thead>
            <tbody>{products.map(p => <tr key={p.id}><td>{p.name}</td><td>{formatQty(p.stockQty, p.unit)}</td>
              <td>{formatRials(p.stockValueRials)}</td><td>{p.stockQty <= (p.unit === 'weight' ? p.minStock * 1000 : p.minStock) ? '⚠ کم‌موجودی' : 'عادی'}</td></tr>)}</tbody></table>
        </div>}

        {tab === 'cheques' && <div className="card"><h2>چک‌های پرداختی</h2>
          <table><thead><tr><th>شماره چک</th><th>مبلغ</th><th>سررسید (شمسی)</th><th>وضعیت</th><th></th></tr></thead>
            <tbody>{cheques.map(c => <tr key={c.id}><td>{c.cheque_number}</td><td>{formatRials(c.amount_rials)}</td>
              <td>{toShamsi(c.due_date_iso)}</td><td>{c.status === 'issued' ? 'صادرشده' : c.status === 'paid' ? 'پاس‌شده' : c.status}</td>
              <td>{c.status === 'issued' && <button onClick={() => act(() => api().payCheque(c.id), 'چک پاس شد')}>ثبت پاس شدن</button>}</td></tr>)}</tbody></table>
        </div>}

        {tab === 'reports' && <div className="card"><h2>گزارش‌ها</h2>
          {report && <p>فروش: {report.count.toLocaleString('fa-IR')} فاکتور، جمع {formatRials(report.totalRials)}، بهای تمام‌شده {formatRials(report.cogsRials)}</p>}
          <h3>تراز آزمایشی</h3>
          <table><thead><tr><th>کد</th><th>حساب</th><th>بدهکار</th><th>بستانکار</th><th>مانده</th></tr></thead>
            <tbody>{trial.filter(t => t.debit || t.credit).map(t => <tr key={t.code}><td>{t.code}</td><td>{t.name}</td>
              <td>{formatRials(t.debit)}</td><td>{formatRials(t.credit)}</td><td>{formatRials(t.balance)}</td></tr>)}</tbody></table>
        </div>}

        {tab === 'print' && <div className="card"><h2 className="noprint">پیش‌نمایش چاپ (قالب نهایی بعد از مشخص شدن چاپگر)</h2>
          <div className="receipt">
            <h3>*محصولات رژیمی پازل سلامتی*</h3><div style={{ textAlign: 'center' }}>ارگانیک سالم طبیعی</div>
            <p>تاریخ: {toShamsi(new Date().toISOString().slice(0, 10))}{lastDoc ? ` — فاکتور ${lastDoc.doc_number.toLocaleString('fa-IR')}` : ''}</p>
            <table><thead><tr><th>شرح</th><th>مقدار</th><th>مبلغ کل</th></tr></thead>
              <tbody>{(lastDoc?.lines ?? []).map((l: any) => <tr key={l.id}><td>{l.product_name}</td><td>{formatQty(l.qty, l.unit)}</td><td>{formatRials(l.net_rials)}</td></tr>)}</tbody></table>
            {lastDoc && <><p>تخفیف: {formatRials((lastDoc.gross_rials - lastDoc.lines.reduce((s: number, l: any) => s + l.net_rials, 0)))}</p>
              <p>کرایه حمل: {formatRials(lastDoc.shipping_rials)}</p><p><strong>قابل پرداخت: {formatRials(lastDoc.total_rials)}</strong></p></>}
            <p style={{ textAlign: 'center' }}>فروشگاه سلامت‌محور پازل سلامتی<br />((به امید دیدار مجدد شما مشتری محترم))</p>
            <p>مشهد - شهرک غرب - فلاحی ۳۲ - نبش راستین ۴</p>
          </div>
          {products[0] && <div className="label"><div className="brand">پازل سلامتی</div>
            <div>{products[0].name}</div>
            <div className="barcode">{String(products[0].barcode ?? '0000').split('').map((d: string, i: number) =>
              <span key={i} style={{ width: 2 + (Number(d) % 3) * 2 }} />)}</div>
            <div>{formatRials(products[0].storePriceRials)}</div></div>}
          <button className="primary noprint" onClick={() => window.print()}>چاپ پیش‌نمایش</button>
        </div>}
      </main>
      <footer className="noprint" style={{textAlign:'center',color:'#666',padding:12}}>حسابداری پازل سلامتی — نسخهٔ {APP_VERSION}</footer>
    </div>
  );
}
