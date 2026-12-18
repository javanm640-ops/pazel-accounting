import { useEffect, useMemo, useRef, useState } from 'react';
import { api, faMoney, faNum, parseNum, type Product, type Store } from '../api';
import { Badge, Card, Confirm, Empty, Field, Icon, Modal, MoneyInput, SearchBox } from '../ui';
import { formatQty, lineAmountRials, toShamsi } from '../../shared/format';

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
    return s.products.filter(p => p.name.includes(q) || (p.barcode && p.barcode.includes(q))).slice(0, 8);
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
    const exact = s.products.find(p => p.barcode && p.barcode === query.trim());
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
              <thead><tr><th>ردیف</th><th>کالا</th><th>مقدار</th><th>قیمت واحد</th><th>مبلغ کل</th><th></th></tr></thead>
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
            <Field label="تخفیف مبلغی (ریال)"><MoneyInput value={discAmt} onChange={setDiscAmt} /></Field>
            <Field label="کرایه حمل (ریال)"><MoneyInput value={shipping} onChange={setShipping} /></Field>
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
                <Field key={m} label={PAY.find(x => x.key === m)!.label + ' (ریال)'}>
                  <MoneyInput value={parts[m]} onChange={v => setParts({ ...parts, [m]: v })} /></Field>))}
            </div>
          ) : method !== 'credit' && (
            <div style={{ marginTop: 12 }}>
              <Field label="مبلغ دریافتی (ریال) — کمتر از مبلغ کل یعنی نسیه">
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

export function PurchasePage({ s }: { s: Store }) {
  const [supplierId, setSupplierId] = useState(0);
  const [lines, setLines] = useState<{ productId: number; qty: number; unitPrice: number }[]>([]);
  const [freight, setFreight] = useState(0);
  const [paid, setPaid] = useState(0);
  const [method, setMethod] = useState('card_to_card');
  const [cheque, setCheque] = useState({ number: '', amount: 0, due: '', bankId: 1 });
  const [useCheque, setUseCheque] = useState(false);
  const byId = (id: number) => s.products.find(p => p.id === id)!;
  const gross = lines.reduce((a, l) => a + lineAmountRials(l.qty, l.unitPrice, byId(l.productId).unit), 0);
  const total = gross + freight;
  const credit = total - paid - (useCheque ? cheque.amount : 0);
  return (
    <div className="grid sale">
      <Card title="فاکتور خرید" icon="buy">
        <div className="row">
          <Field label="تأمین‌کننده">
            <select className="input" value={supplierId} onChange={e => setSupplierId(+e.target.value)}>
              <option value={0}>انتخاب تأمین‌کننده</option>
              {s.suppliers.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select></Field>
          <Field label="افزودن کالا">
            <select className="input" value={0} onChange={e => {
              const id = +e.target.value; if (!id) return;
              const p = byId(id);
              setLines(ls => [...ls, { productId: id, qty: p.unit === 'weight' ? 1000 : 1, unitPrice: 0 }]);
            }}>
              <option value={0}>انتخاب کالا…</option>
              {s.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></Field>
        </div>
        {lines.length === 0 ? <Empty text="کالایی به فاکتور خرید اضافه نشده است" /> : (
          <div className="table-wrap" style={{ marginTop: 14 }}><table className="table">
            <thead><tr><th>کالا</th><th>مقدار</th><th>قیمت خرید واحد/کیلو</th><th>مبلغ</th><th></th></tr></thead>
            <tbody>{lines.map((l, i) => {
              const p = byId(l.productId);
              return <tr key={i}><td>{p.name}</td>
                <td><div className="row" style={{ flexWrap: 'nowrap', alignItems: 'center' }}>
                  <input className="input num" style={{ width: 96 }} value={p.unit === 'weight' ? String(l.qty / 1000) : String(l.qty)}
                    onChange={e => setLines(ls => ls.map((x, j) => j === i
                      ? { ...x, qty: Math.max(0, Math.round(p.unit === 'weight' ? parseNum(e.target.value) * 1000 : parseNum(e.target.value))) } : x))} />
                  <span className="muted">{p.unit === 'weight' ? 'کیلو' : 'عدد'}</span></div></td>
                <td style={{ minWidth: 170 }}><MoneyInput value={l.unitPrice}
                  onChange={v => setLines(ls => ls.map((x, j) => j === i ? { ...x, unitPrice: v } : x))} /></td>
                <td className="num-cell"><strong>{faMoney(lineAmountRials(l.qty, l.unitPrice, p.unit))}</strong></td>
                <td><button className="icon-btn" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))}><Icon name="trash" size={16} /></button></td>
              </tr>;
            })}</tbody></table></div>)}
        <div className="row" style={{ marginTop: 14 }}>
          <Field label="کرایه حمل خرید (ریال) — به نسبت ارزش ردیف‌ها سرشکن می‌شود">
            <MoneyInput value={freight} onChange={setFreight} /></Field>
        </div>
      </Card>
      <Card title="پرداخت خرید" icon="wallet">
        <div className="summary-line"><span>جمع اقلام</span><strong>{faMoney(gross)}</strong></div>
        <div className="summary-line"><span>کرایه حمل</span><strong>{faMoney(freight)}</strong></div>
        <div className="total-bar" style={{ margin: '14px 0' }}><span>مبلغ کل خرید</span><span>{faMoney(total)}</span></div>
        <Field label="روش پرداخت">
          <select className="input" value={method} onChange={e => setMethod(e.target.value)}>
            <option value="cash">نقدی</option><option value="card_reader">کارتخوان</option><option value="card_to_card">کارت‌به‌کارت</option>
          </select></Field>
        <div style={{ marginTop: 10 }}><Field label="مبلغ پرداختی (ریال)"><MoneyInput value={paid} onChange={setPaid} /></Field></div>
        <label className="row" style={{ marginTop: 12, alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={useCheque} onChange={e => setUseCheque(e.target.checked)} />بخشی با چک پرداختی
        </label>
        {useCheque && <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
          <Field label="بانک"><select className="input" value={cheque.bankId} onChange={e => setCheque({ ...cheque, bankId: +e.target.value })}>
            {s.banks.filter(b => b.kind === 'bank').map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
          <Field label="شماره چک"><input className="input num" value={cheque.number} onChange={e => setCheque({ ...cheque, number: e.target.value })} /></Field>
          <Field label="مبلغ چک (ریال)"><MoneyInput value={cheque.amount} onChange={v => setCheque({ ...cheque, amount: v })} /></Field>
          <Field label="تاریخ سررسید"><input className="input" type="date" value={cheque.due} onChange={e => setCheque({ ...cheque, due: e.target.value })} /></Field>
        </div>}
        {credit > 0 && <p style={{ marginTop: 12 }}><Badge kind="warn">مانده بدهی به تأمین‌کننده: {faMoney(credit)}</Badge></p>}
        {credit < 0 && <p style={{ marginTop: 12 }}><Badge kind="bad">پرداخت و چک از مبلغ خرید بیشتر است</Badge></p>}
        <button className="btn primary big" style={{ marginTop: 16 }}
          disabled={!supplierId || !lines.length || credit < 0 || lines.some(l => l.unitPrice <= 0 || l.qty <= 0)}
          onClick={async () => {
            const id = await s.act(() => api().postPurchase({
              supplierId, freightRials: freight,
              lines: lines.map(l => ({ productId: l.productId, qty: l.qty, unitPriceRials: l.unitPrice })),
              payments: paid > 0 ? [{ method, amountRials: paid }] : [],
              cheque: useCheque ? { bankAccountId: cheque.bankId, chequeNumber: cheque.number, dueDateIso: cheque.due, amountRials: cheque.amount } : undefined,
            }), 'فاکتور خرید ثبت شد');
            if (id) { setLines([]); setFreight(0); setPaid(0); setUseCheque(false); }
          }}><Icon name="check" size={20} />ثبت خرید</button>
      </Card>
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
