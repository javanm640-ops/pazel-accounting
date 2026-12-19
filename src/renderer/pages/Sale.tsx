import { useEffect, useMemo, useRef, useState } from 'react';
import { api, faMoney, faNum, parseNum, type Product, type Store } from '../api';
import { Badge, Card, CategorySelect, Confirm, Empty, Field, Icon, Modal, MoneyInput, ProductThumb, SearchBox } from '../ui';
import { formatQty, lineAmountRials, toShamsi } from '../../shared/format';
import { applyOp, discountFinal, percentOf, roundCalc, type CalcOp } from '../../shared/calc';

interface Line { productId: number; qty: number; }
const PAY = [
  { key: 'cash', label: 'نقدی', icon: 'cash' },
  { key: 'card_reader', label: 'کارتخوان', icon: 'card' },
  { key: 'card_to_card', label: 'کارت‌به‌کارت', icon: 'swap' },
  { key: 'credit', label: 'نسیه', icon: 'users' },
] as const;

export function SalePage({ s, onDoc }: { s: Store; onDoc: (doc: any) => void }) {
  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState(0);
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
  const [calcOpen, setCalcOpen] = useState(false);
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
    return s.products.filter(p => (!catFilter || p.categoryId === catFilter)
      && (p.name.includes(q) || (p.category ?? '').includes(q) || (p.barcode && p.barcode.includes(q)) || (p.barcodes ?? []).some(b => b.includes(q)))).slice(0, 8);
  }, [query, s.products, catFilter]);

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
          <div className="row" style={{ marginBottom: 12 }}>
            <div style={{ minWidth: 220 }}><CategorySelect categories={s.categories ?? []} value={catFilter} allowAll
              onChange={setCatFilter} onCreated={() => void s.refresh()} /></div>
            {catFilter !== 0 && <span className="chip">جست‌وجو فقط در این دسته</span>}
          </div>
          <div className="search-box" style={{ marginBottom: 12 }}>
            <Icon name="barcode" size={18} />
            <input ref={searchRef} className="input" placeholder="بارکد را اسکن کنید یا نام کالا را جست‌وجو کنید… (Enter)"
              value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onSearchKey} />
          </div>
          {matches.length > 0 && (
            <div style={{ marginBottom: 12, display: 'grid', gap: 6 }}>
              {matches.map(p => (
                <button key={p.id} className="btn ghost" style={{ justifyContent: 'space-between' }} onClick={() => addProduct(p)}>
                  <span className="product-cell"><ProductThumb product={p} size={38} />
                  <span>{p.name} <span className="muted">({p.category ?? 'بدون دسته'} — {formatQty(p.stockQty, p.unit)})</span></span></span>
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
                  <td><div className="product-cell"><ProductThumb product={p} size={38} />
                    <div>{p.name}<div className="muted">موجودی: {formatQty(p.stockQty, p.unit)}</div></div></div></td>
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
          <button className="btn ghost" style={{ width: '100%', marginTop: 6 }} onClick={() => setCalcOpen(o => !o)}>
            🧮 ماشین‌حساب فروش و درصد {calcOpen ? '▴' : '▾'}
          </button>
          {calcOpen && <SaleCalc totalToman={total / 10}
            onDiscountAmount={toman => setDiscAmt(Math.round(toman * 10))}
            onDiscountPercent={pct => setDiscPct(pct)}
            onPaid={toman => { setCombined(false); if (method === 'credit') setMethod('cash'); setPaid(Math.round(toman * 10)); }} />}
        </Card>
      </div>
      {confirm && <Confirm text={`فاکتور فروش به مبلغ ${faMoney(total)} ثبت شود؟ سند ثبت‌شده قابل ویرایش نیست و اصلاح آن فقط با سند برگشتی ممکن است.`}
        onClose={() => setConfirm(false)} onYes={() => void submit()} />}
    </div>
  );
}

/** ماشین‌حساب سادهٔ فروش: چهار عمل اصلی، درصد، و تخفیف درصدی → قیمت نهایی. */
function SaleCalc({ totalToman, onDiscountAmount, onDiscountPercent, onPaid }: {
  totalToman: number;
  onDiscountAmount: (toman: number) => void;
  onDiscountPercent: (pct: number) => void;
  onPaid: (toman: number) => void;
}) {
  const [display, setDisplay] = useState('0');
  const [acc, setAcc] = useState<number | null>(null);
  const [op, setOp] = useState<CalcOp | null>(null);
  const [fresh, setFresh] = useState(true);
  const [pctAmount, setPctAmount] = useState('');
  const [pct, setPct] = useState('');
  const value = parseNum(display);
  const amount = pctAmount === '' ? totalToman : parseNum(pctAmount);
  const pctVal = parseNum(pct);
  const { discount, final } = discountFinal(amount, pctVal);
  const fa = (v: number) => roundCalc(v).toLocaleString('fa-IR', { maximumFractionDigits: 2 });

  const digit = (d: string) => {
    setDisplay(fresh || display === '0' ? (d === '.' ? '0.' : d) : display + d);
    setFresh(false);
  };
  const pressOp = (next: CalcOp) => {
    const cur = acc !== null && op && !fresh ? applyOp(acc, op, value) : value;
    setAcc(cur); setOp(next); setDisplay(String(roundCalc(cur))); setFresh(true);
  };
  const equals = () => {
    if (acc === null || !op) return;
    setDisplay(String(roundCalc(applyOp(acc, op, value))));
    setAcc(null); setOp(null); setFresh(true);
  };
  const percentKey = () => { // درصد از عدد قبلی، مثل ماشین‌حساب ساده: ۵۰۰۰۰۰ + ۱۰٪
    const base = acc ?? value;
    setDisplay(String(roundCalc(percentOf(base, value)))); setFresh(true);
  };
  const clear = () => { setDisplay('0'); setAcc(null); setOp(null); setFresh(true); };
  const onKey = (e: React.KeyboardEvent) => {
    if (/^[0-9.]$/.test(e.key)) digit(e.key);
    else if (['+', '-', '*', '/'].includes(e.key)) pressOp(e.key as CalcOp);
    else if (e.key === 'Enter' || e.key === '=') { e.preventDefault(); equals(); }
    else if (e.key === '%') percentKey();
    else if (e.key === 'Escape') clear();
    else if (e.key === 'Backspace') setDisplay(display.length > 1 ? display.slice(0, -1) : '0');
    else return;
    e.preventDefault();
  };
  const keys: [string, () => void, string?][] = [
    ['C', clear, 'calc-clear'], ['٪', percentKey], ['÷', () => pressOp('/')], ['×', () => pressOp('*')],
    ['۷', () => digit('7')], ['۸', () => digit('8')], ['۹', () => digit('9')], ['−', () => pressOp('-')],
    ['۴', () => digit('4')], ['۵', () => digit('5')], ['۶', () => digit('6')], ['+', () => pressOp('+')],
    ['۱', () => digit('1')], ['۲', () => digit('2')], ['۳', () => digit('3')], ['=', equals, 'calc-eq'],
    ['۰', () => digit('0')], ['.', () => digit('.')], ['⌫', () => setDisplay(display.length > 1 ? display.slice(0, -1) : '0')],
  ];
  return (
    <div className="sale-calc" tabIndex={0} onKeyDown={onKey} aria-label="ماشین‌حساب فروش">
      <div className="calc-display" dir="ltr">{fa(value)}{op ? ` ${op === '*' ? '×' : op === '/' ? '÷' : op}` : ''}</div>
      <div className="calc-keys">
        {keys.map(([label, fn, cls]) => (
          <button key={label} type="button" className={`calc-key ${cls ?? ''}`} onClick={fn}>{label}</button>))}
      </div>
      <div className="calc-insert">
        <button type="button" className="btn ghost" onClick={() => onDiscountAmount(value)}>درج در تخفیف مبلغی</button>
        <button type="button" className="btn ghost" onClick={() => onPaid(value)}>درج در مبلغ دریافتی</button>
      </div>
      <div className="calc-pct">
        <Field label="مبلغ (تومان)">
          <input className="input num" inputMode="decimal" placeholder={fa(totalToman)} value={pctAmount}
            onChange={e => setPctAmount(e.target.value)} /></Field>
        <Field label="درصد تخفیف ٪">
          <input className="input num" inputMode="decimal" placeholder="۰" value={pct}
            onChange={e => setPct(e.target.value)} /></Field>
      </div>
      <div className="summary-line"><span>مبلغ تخفیف</span><strong>{fa(discount)} تومان</strong></div>
      <div className="summary-line"><span>قیمت نهایی</span><strong>{fa(final)} تومان</strong></div>
      <div className="calc-insert">
        <button type="button" className="btn ghost" onClick={() => onDiscountPercent(pctVal)}>درج درصد تخفیف</button>
        <button type="button" className="btn ghost" onClick={() => onDiscountAmount(discount)}>درج مبلغ تخفیف</button>
        <button type="button" className="btn ghost" onClick={() => onPaid(final)}>قیمت نهایی = دریافتی</button>
      </div>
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
