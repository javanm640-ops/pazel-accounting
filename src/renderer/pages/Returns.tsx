import { useEffect, useMemo, useState } from 'react';
import { api, asArray, faMoney, faNum, parseNum, type Store } from '../api';
import { Badge, Card, Confirm, Empty, Field, Icon, MoneyInput, SearchBox } from '../ui';
import { formatQty, toShamsi } from '../../shared/format';
import { localIsoDate } from '../../shared/jalali';

interface RLine {
  productId: number; name: string; unit: 'count' | 'weight';
  origQty: number; returnedQty: number; qty: number;
  netRials: number; condition: 'sellable' | 'defective';
}

/** برگشت از فروش / برگشت از خرید — سند برگشتی روی فاکتور اصلی ثبت می‌شود. */
export function ReturnPage({ s, kind }: { s: Store; kind: 'sale' | 'purchase' }) {
  const isSale = kind === 'sale';
  const returnType = isSale ? 'sales_return' : 'purchase_return';
  const [docs, setDocs] = useState<any[]>(s.documents ?? []);
  const [query, setQuery] = useState('');
  const [docId, setDocId] = useState(0);
  const [doc, setDoc] = useState<any>(null);
  const [lines, setLines] = useState<RLine[]>([]);
  const [loadingLines, setLoadingLines] = useState(false);
  const [method, setMethod] = useState('cash');
  const [bankId, setBankId] = useState(0);
  const [paid, setPaid] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);

  const loadDocs = () => api().listDocuments(500).then((d: any) => setDocs(asArray(d))).catch(() => setDocs(s.documents ?? []));
  useEffect(() => { void loadDocs(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const partyName = (d: any) => {
    if (!d?.party_id) return isSale ? 'مشتری نقدی (بدون نام)' : '—';
    const list = d.party_type === 'customer' ? s.customers : s.suppliers;
    return list.find(p => p.id === d.party_id)?.name ?? '—';
  };

  const originals = useMemo(() => docs.filter(d => d.doc_type === kind && d.status === 'posted')
    .filter(d => {
      const q = query.trim();
      return !q || String(d.doc_number).includes(q) || partyName(d).includes(q);
    }), [docs, kind, query, s.customers, s.suppliers]); // eslint-disable-line react-hooks/exhaustive-deps
  const recentReturns = docs.filter(d => d.doc_type === returnType).slice(0, 8);

  async function selectDoc(id: number) {
    setDocId(id); setDoc(null); setLines([]); setPaid(null);
    if (!id) return;
    setLoadingLines(true);
    try {
      const [orig, ...prevReturns] = await Promise.all([
        api().getDocument(id),
        ...docs.filter(d => d.doc_type === returnType && d.reversal_of === id).map(d => api().getDocument(d.id)),
      ]);
      const returned = new Map<number, number>();
      for (const r of prevReturns) for (const l of asArray(r.lines))
        returned.set(l.product_id, (returned.get(l.product_id) ?? 0) + l.qty);
      // ردیف‌های هم‌کالا در فاکتور اصلی یکی می‌شوند تا مقدار برگشتی دوبار شمرده نشود.
      const agg = new Map<number, RLine>();
      for (const l of asArray(orig.lines)) {
        const ex = agg.get(l.product_id);
        if (ex) { ex.origQty += l.qty; ex.netRials += l.net_rials; }
        else agg.set(l.product_id, {
          productId: l.product_id, name: l.product_name, unit: l.unit,
          origQty: l.qty, returnedQty: returned.get(l.product_id) ?? 0,
          qty: 0, netRials: l.net_rials, condition: 'sellable',
        });
      }
      const ls = [...agg.values()].map(l => ({ ...l, qty: Math.max(0, l.origQty - l.returnedQty) }));
      setDoc(orig); setLines(ls);
    } catch (e: any) {
      s.toast(e.message, 'err');
    } finally { setLoadingLines(false); }
  }

  const amountOf = (l: RLine) => l.origQty > 0 ? Math.round((l.netRials * l.qty) / l.origQty) : 0;
  const total = lines.reduce((a, l) => a + amountOf(l), 0);
  const paidAmount = paid ?? total;
  const remainder = total - paidAmount;
  const chosen = lines.filter(l => l.qty > 0);
  const overQty = lines.some(l => l.qty > Math.max(0, l.origQty - l.returnedQty));
  const noCustomer = isSale && doc && !doc.party_id;
  const invalid = !doc || !chosen.length || overQty || remainder < 0 || (noCustomer && remainder > 0);

  async function submit() {
    const banks = s.banks.filter(b => b.kind === 'bank');
    const id = await s.act(() => api()[isSale ? 'postSalesReturn' : 'postPurchaseReturn']({
      originalDocumentId: doc.id,
      lines: chosen.map(l => ({ productId: l.productId, qty: l.qty, condition: l.condition })),
      payments: paidAmount > 0
        ? [{ method, amountRials: paidAmount, bankAccountId: method === 'cash' ? undefined : (bankId || banks[0]?.id) }]
        : [],
      note: reason.trim() || undefined,
    }), isSale ? 'برگشت از فروش ثبت شد' : 'برگشت از خرید ثبت شد');
    if (id) {
      s.showConfirm?.(id);
      setDocId(0); setDoc(null); setLines([]); setPaid(null); setReason('');
      await loadDocs();
    }
  }

  return (
    <div className="grid sale">
      <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
        <Card className="accent-return" title={isSale ? 'برگشت از فروش' : 'برگشت از خرید'} icon="swap"
          action={<span className="chip">{toShamsi(localIsoDate())}</span>}>
          <Field label={isSale ? 'فاکتور فروش اصلی' : 'فاکتور خرید اصلی'}>
            <SearchBox value={query} onChange={setQuery}
              placeholder={isSale ? 'جست‌وجو با شماره فاکتور یا نام مشتری…' : 'جست‌وجو با شماره فاکتور یا نام تأمین‌کننده…'} />
          </Field>
          <div style={{ marginTop: 10 }}>
            <select className="input" value={docId} onChange={e => void selectDoc(+e.target.value)}>
              <option value={0}>{isSale ? 'انتخاب فاکتور فروش…' : 'انتخاب فاکتور خرید…'}</option>
              {originals.map(d => (
                <option key={d.id} value={d.id}>
                  {`فاکتور ${faNum(d.doc_number)} — ${toShamsi(d.date_iso)} — ${partyName(d)} — ${faMoney(d.total_rials)}`}
                </option>))}
            </select>
          </div>
          {originals.length === 0 && (
            <div style={{ marginTop: 12 }}>
              <Empty text={query.trim()
                ? 'فاکتوری با این جست‌وجو پیدا نشد'
                : isSale ? 'هنوز فاکتور فروشی ثبت نشده است؛ اول یک فروش ثبت کنید' : 'هنوز فاکتور خریدی ثبت نشده است؛ اول یک خرید ثبت کنید'} />
              {!query.trim() && (
                <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
                  <button className="btn primary" onClick={() => s.go(kind)}>
                    <Icon name={isSale ? 'cart' : 'buy'} size={17} />{isSale ? 'فاکتور فروش جدید' : 'فاکتور خرید جدید'}
                  </button>
                </div>)}
            </div>)}
          {loadingLines && <p className="muted" style={{ marginTop: 12 }}>در حال خواندن ردیف‌های فاکتور…</p>}
          {doc && !loadingLines && (
            lines.every(l => l.origQty - l.returnedQty <= 0)
              ? <div style={{ marginTop: 12 }}><Empty text="همهٔ اقلام این فاکتور قبلاً برگشت خورده‌اند" /></div>
              : (
                <div className="table-wrap" style={{ marginTop: 14 }}><table className="table">
                  <thead><tr>
                    <th>کالا</th><th>مقدار فاکتور</th><th>قبلاً برگشتی</th><th>مقدار برگشت</th>
                    {isSale && <th>وضعیت کالا</th>}<th>مبلغ برگشت</th>
                  </tr></thead>
                  <tbody>{lines.map(l => {
                    const remain = Math.max(0, l.origQty - l.returnedQty);
                    return <tr key={l.productId}>
                      <td>{l.name}</td>
                      <td>{formatQty(l.origQty, l.unit)}</td>
                      <td>{l.returnedQty ? formatQty(l.returnedQty, l.unit) : '—'}</td>
                      <td><div className="row" style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
                        <input className="input num" style={{ width: 96 }} inputMode="decimal" disabled={remain <= 0}
                          value={l.unit === 'weight' ? String(l.qty / 1000) : String(l.qty)}
                          onChange={e => {
                            const v = parseNum(e.target.value);
                            setLines(ls => ls.map(x => x.productId === l.productId
                              ? { ...x, qty: Math.max(0, Math.round(l.unit === 'weight' ? v * 1000 : v)) } : x));
                          }} />
                        <span className="muted">{l.unit === 'weight' ? 'کیلو' : 'عدد'}</span></div>
                        {l.qty > remain && <Badge kind="bad">بیشتر از ماندهٔ قابل برگشت</Badge>}</td>
                      {isSale && <td>
                        <select className="input" value={l.condition} disabled={l.qty <= 0}
                          onChange={e => setLines(ls => ls.map(x => x.productId === l.productId
                            ? { ...x, condition: e.target.value as RLine['condition'] } : x))}>
                          <option value="sellable">سالم — به انبار برمی‌گردد</option>
                          <option value="defective">معیوب — به انبار برنمی‌گردد</option>
                        </select></td>}
                      <td className="num-cell"><strong>{faMoney(amountOf(l))}</strong></td>
                    </tr>;
                  })}</tbody>
                </table></div>))}
          {doc && (
            <div style={{ marginTop: 14 }}>
              <Field label="علت برگشت (اختیاری)">
                <input className="input" value={reason} onChange={e => setReason(e.target.value)}
                  placeholder={isSale ? 'مثلاً: عیب آشکار کالا' : 'مثلاً: کالای آسیب‌دیده'} />
              </Field>
            </div>)}
        </Card>
        {recentReturns.length > 0 && (
          <Card className="accent-return" title={isSale ? 'برگشت‌های فروش اخیر' : 'برگشت‌های خرید اخیر'} icon="book">
            <div className="table-wrap"><table className="table">
              <thead><tr><th>شماره سند</th><th>تاریخ</th><th>{isSale ? 'مشتری' : 'تأمین‌کننده'}</th><th>مبلغ</th><th>علت</th></tr></thead>
              <tbody>{recentReturns.map(d => (
                <tr key={d.id} className="row-return">
                  <td><Badge kind="return">برگشتی {faNum(d.doc_number)}</Badge></td><td>{toShamsi(d.date_iso)}</td>
                  <td>{partyName(d)}</td><td className="num-cell">{faMoney(d.total_rials)}</td>
                  <td>{d.note ?? '—'}</td>
                </tr>))}</tbody>
            </table></div>
          </Card>)}
      </div>
      <div>
        <Card className="accent-return" title={isSale ? 'بازپرداخت به مشتری' : 'دریافت از تأمین‌کننده'} icon="wallet">
          <div className="summary-line"><span>مبلغ برگشت</span><strong>{faMoney(total)}</strong></div>
          <div className="total-bar" style={{ margin: '14px 0' }}>
            <span>{isSale ? 'قابل بازپرداخت' : 'قابل دریافت'}</span><span>{faMoney(total)}</span>
          </div>
          <Field label={isSale ? 'روش بازپرداخت' : 'روش دریافت'}>
            <select className="input" value={method} onChange={e => setMethod(e.target.value)}>
              <option value="cash">نقدی (صندوق)</option>
              <option value="card_to_card">کارت‌به‌کارت / واریز به بانک</option>
            </select></Field>
          {method !== 'cash' && (
            <div style={{ marginTop: 10 }}><Field label="بانک">
              <select className="input" value={bankId || s.banks.find(b => b.kind === 'bank')?.id || 0}
                onChange={e => setBankId(+e.target.value)}>
                {s.banks.filter(b => b.kind === 'bank').map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select></Field></div>)}
          <div style={{ marginTop: 10 }}>
            <Field label={isSale ? 'مبلغ بازپرداختی (تومان)' : 'مبلغ دریافتی از تأمین‌کننده (تومان)'}>
              <MoneyInput value={paidAmount} onChange={setPaid} /></Field>
          </div>
          {remainder > 0 && (
            <p style={{ marginTop: 12 }}><Badge kind="warn">
              {isSale
                ? `مانده ${faMoney(remainder)} از بدهی مشتری کم می‌شود`
                : `مانده ${faMoney(remainder)} از بدهی ما به تأمین‌کننده کم می‌شود`}
            </Badge>
              {noCustomer && <span className="muted"> فاکتور مشتری ندارد؛ کل مبلغ باید بازپرداخت شود.</span>}</p>)}
          {remainder < 0 && <p style={{ marginTop: 12 }}><Badge kind="bad">مبلغ از مبلغ برگشت بیشتر است</Badge></p>}
          {isSale && chosen.some(l => l.condition === 'defective') && (
            <p className="muted" style={{ marginTop: 12 }}>کالای معیوب به موجودی قابل فروش برنمی‌گردد و بهای آن ضایعات ثبت می‌شود.</p>)}
          <button className="btn return big" style={{ marginTop: 16 }} disabled={invalid}
            onClick={() => setConfirm(true)}>
            <Icon name="check" size={20} />{isSale ? 'ثبت برگشت از فروش' : 'ثبت برگشت از خرید'}
          </button>
          {!doc && <p className="muted" style={{ textAlign: 'center', marginTop: 10 }}>اول فاکتور اصلی را انتخاب کنید.</p>}
        </Card>
      </div>
      {confirm && doc && (
        <Confirm
          text={`${isSale ? 'برگشت از فروش' : 'برگشت از خرید'} روی فاکتور ${faNum(doc.doc_number)} به مبلغ ${faMoney(total)} ثبت شود؟ سند ثبت‌شده قابل ویرایش نیست.`}
          onClose={() => setConfirm(false)} onYes={() => void submit()} />)}
    </div>
  );
}
