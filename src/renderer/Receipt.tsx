// فیش حرارتی ۸۰ میلی‌متری (طرح تأییدشدهٔ مهدی، نمونهٔ ۲). فقط نمایش؛ اعداد از فاکتور ثبت‌شده.
import logoMono from './logo-mono.png';
import { SITE_QR_PATH, SITE_QR_VIEWBOX } from '../shared/siteQr';
import {
  STORE_ADDRESS, balanceLines, checkReceipt, code128B, faDigits, isReturnDoc, methodLabel, payStatus, rcptMoney, rcptQty,
  receiptBarcodeText, type ReceiptData,
} from '../shared/receipt';
import { toShamsi } from '../shared/format';

const WEEKDAYS = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه', 'شنبه'];
function shamsiLong(iso: string): string {
  const d = new Date(iso + 'T12:00:00');
  const s = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { year: 'numeric', month: 'long', day: 'numeric' }).format(d);
  return `${WEEKDAYS[d.getDay()]} ${s}`;
}

function Barcode({ text }: { text: string }) {
  const bars = code128B(text);
  const total = bars.reduce((a, b) => a + b, 0);
  let x = 0;
  const rects: JSX.Element[] = [];
  bars.forEach((w, i) => { if (i % 2 === 0) rects.push(<rect key={i} x={x} y={0} width={w} height={40} />); x += w; });
  return <svg className="rc-bc" viewBox={`-6 0 ${total + 12} 40`} preserveAspectRatio="none">{rects}</svg>;
}

export function ThermalReceipt({ r, invert = true }: { r: ReceiptData; invert?: boolean }) {
  const chk = checkReceipt(r);
  const ret = isReturnDoc(r.docType);
  const [a1, a2] = balanceLines(STORE_ADDRESS);
  if (!chk.ok) return <div className="rc rc-error">فیش چاپ نمی‌شود: {chk.error}</div>;
  const savings = ret ? 0 : chk.discountRials;
  return (
    <div className={invert ? 'rc' : 'rc no-invert'}>
      <img className="rc-logo" src={logoMono} alt="" />
      <div className="rc-name">پازل سلامتی</div>
      <div className="rc-tag">فروشگاه غذای سالم و رژیمی</div>
      <div className="rc-contact">
        {r.storePhone && <><span>تلفن: {faDigits(r.storePhone)}</span><span className="rc-sep">|</span></>}
        <span dir="ltr">pazelsalamati.ir</span></div>
      {ret && <div className="rc-ret">مرجوعی</div>}
      {r.sample && <div className="rc-ret">فیش نمونه</div>}
      <hr className="rc-dash" />
      <table className="rc-info"><tbody>
        <tr><td>شمارهٔ فاکتور</td><td>{faDigits(r.docNumber)}</td></tr>
        <tr><td>تاریخ</td><td>{shamsiLong(r.dateIso) || toShamsi(r.dateIso)}</td></tr>
        {r.time && <tr><td>ساعت</td><td>{faDigits(r.time)}</td></tr>}
        {r.cashier && <tr><td>صندوقدار</td><td>{r.cashier}</td></tr>}
        <tr><td>مشتری</td><td>{r.customer || 'مهمان'}</td></tr>
      </tbody></table>
      <hr className="rc-dash" />
      <table className="rc-items">
        <colgroup><col /><col className="c2" /><col className="c3" /><col className="c4" /></colgroup>
        <thead><tr><th>شرح کالا</th><th>تعداد</th><th>فی</th><th>جمع</th></tr></thead>
        {r.lines.map((l, i) => (
          <tbody key={i}>
            <tr className="it"><td className="nm"><div>{l.name}</div></td><td className="q">{rcptQty(l.qty, l.unit)}</td>
              <td className="n">{rcptMoney(l.unitPriceRials)}</td><td className="n">{rcptMoney(l.grossRials)}</td></tr>
            {l.discountRials > 0 && <tr className="dl"><td colSpan={4}>
              تخفیف{l.discountLabel ? ` ${l.discountLabel}` : ''}{l.discountPct ? ` ${faDigits(l.discountPct)}٪` : ''}: <span dir="ltr">{rcptMoney(-l.discountRials)}</span></td></tr>}
          </tbody>))}
      </table>
      <hr className="rc-dash" />
      <table className="rc-sum"><tbody>
        <tr><td>جمع کالاها</td><td className="n">{rcptMoney(r.grossRials)}</td></tr>
        {r.lineDiscountRials > 0 && <tr><td>تخفیف کالاها</td><td className="n">{rcptMoney(-r.lineDiscountRials)}</td></tr>}
        {r.invoiceDiscountRials > 0 && <tr><td>تخفیف فاکتور{r.invoiceDiscountLabel ? ` ${/^[\d.]+٪$/.test(r.invoiceDiscountLabel) ? faDigits(r.invoiceDiscountLabel.replace('.', '٫')) : r.invoiceDiscountLabel}` : ''}</td><td className="n">{rcptMoney(-r.invoiceDiscountRials)}</td></tr>}
        {r.lineDiscountRials > 0 && r.invoiceDiscountRials > 0 && <tr className="sub"><td>جمع تخفیف</td><td className="n">{rcptMoney(-chk.discountRials)}</td></tr>}
        {r.shippingRials !== null && <tr><td>هزینهٔ ارسال</td><td className="n">{r.shippingRials === 0 ? 'رایگان' : rcptMoney(r.shippingRials)}</td></tr>}
      </tbody></table>
      <div className="rc-pay"><span>{ret ? 'مبلغ برگشتی' : 'قابل پرداخت'}</span><b>{rcptMoney(r.totalRials)} <small>تومان</small></b></div>
      {savings > 0 && <div className="rc-save">سود شما از این فاکتور<br /><b>{rcptMoney(savings)} تومان</b></div>}
      <table className="rc-pm"><tbody>
        <tr><td>روش پرداخت</td><td>{methodLabel(r.methods)}</td></tr>
        <tr><td>وضعیت</td><td>{payStatus(r)}</td></tr>
        {r.points && <><tr><td>امتیاز این خرید</td><td>{faDigits(r.points.earned)}</td></tr>
          <tr><td>موجودی امتیاز</td><td>{faDigits(r.points.balance)}</td></tr></>}
      </tbody></table>
      <hr className="rc-dash" />
      <div className="rc-foot">
        <svg className="rc-qr" viewBox={SITE_QR_VIEWBOX} shapeRendering="crispEdges"><path d={SITE_QR_PATH} /></svg>
        <div className="rc-bcw"><Barcode text={receiptBarcodeText(r)} /><div>{faDigits(r.docNumber)}</div></div>
      </div>
      <div className="rc-thanks">سپاس از اعتماد شما</div>
      <div className="rc-ig" dir="ltr">@pazellsalamati&nbsp;&nbsp; @pazelsalamati2025</div>
      <div className="rc-addr">{a1}<br />{a2}</div>
    </div>
  );
}
