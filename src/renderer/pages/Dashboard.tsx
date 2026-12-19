import { useEffect, useState } from 'react';
import { api, asArray, downloadCsv, exportPdf, faMoney, faNum, isLow, rialsToToman, todayIso, type Store } from '../api';
import { Badge, Card, DataTable, Empty, Icon, ProductThumb } from '../ui';
import { BarChart, Donut, LineChart } from '../charts';
import { formatQty, toShamsi } from '../../shared/format';
import { jalaliCalendarGrid, jalaliParts, JALALI_MONTHS, JALALI_WEEKDAYS } from '../../shared/jalali';

const Kpi = ({ icon, color, label, value, sub }: any) => (
  <div className="glass kpi-card">
    <div className="kpi-icon" style={{ background: `linear-gradient(135deg,${color},${color}cc)` }}><Icon name={icon} size={26} /></div>
    <div><div className="label">{label}</div><div className="value">{value}</div>{sub && <div className="sub">{sub}</div>}</div>
  </div>
);

export function Dashboard({ s }: { s: Store }) {
  const st = s.stats;
  const last7 = s.series.slice(-7);
  const trial = (st?.trial ?? []).filter((t: any) => t.debit || t.credit);
  const bal = (code: string) => trial.find((t: any) => t.code === code)?.balance ?? 0;
  return (
    <div>
      {(s.alerts.length > 0 || s.lowStock.length > 0) && (
        <div className="alert-strip"><Icon name="alert" size={19} />
          {s.alerts.length > 0 && <span>{faNum(s.alerts.length)} چک در ۷ روز آینده سررسید می‌شود.</span>}
          {s.lowStock.length > 0 && <span>{faNum(s.lowStock.length)} کالا کم‌موجودی است.</span>}
          <span className="spacer" style={{ flex: 1 }} />
          <button className="btn ghost" onClick={() => s.go(s.alerts.length ? 'cheques' : 'products')}>مشاهده</button>
        </div>)}
      <div className="grid two clock-cal">
        <Card title="ساعت" icon="trend"><AnalogClock /></Card>
        <Card title="تقویم شمسی" icon="chart"><ShamsiCalendar /></Card>
      </div>
      <div className="grid kpi">
        <Kpi icon="cart" color="#087F65" label="فروش امروز" value={faMoney(st?.salesToday ?? 0)} sub={`${faNum(st?.salesCountToday ?? 0)} فاکتور`} />
        <Kpi icon="buy" color="#2563eb" label="خرید امروز" value={faMoney(st?.purchasesToday ?? 0)} />
        <Kpi icon="wallet" color="#e8a13a" label="دریافت امروز از مشتری" value={faMoney(st?.receiptsToday ?? 0)} />
        <Kpi icon="box" color="#7c3aed" label="موجودی کالا" value={`${faNum(st?.productCount ?? 0)} قلم`} sub={faMoney(st?.stockValueRials ?? 0)} />
      </div>
      <div className="grid two">
        <Card title="روند فروش ۷ روز گذشته" icon="trend">
          <LineChart points={last7.map((d: any) => d.totalRials)} labels={last7.map((d: any) => toShamsi(d.dateIso).slice(5))} />
        </Card>
        <Card title="سهم فروش حضوری و اینترنتی" icon="chart">
          <Donut parts={[
            { name: 'حضوری', value: s.series.reduce((a: number, d: any) => a + d.totalRials, 0), color: '#087F65' },
            { name: 'اینترنتی', value: 0, color: '#2563eb' },
          ]} />
          <p className="muted" style={{ textAlign: 'center' }}>فروش اینترنتی پس از اتصال همگام‌سازی سایت در این نمودار می‌آید.</p>
        </Card>
      </div>
      {(s.categories ?? []).length > 0 && (
        <Card title="دسته‌بندی‌ها" icon="box" action={<button className="btn ghost" onClick={() => s.goIntent?.('products', 'categories')}>همهٔ دسته‌ها</button>}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))', gap: 12 }}>
            {(s.categories ?? []).filter((c: any) => c.active !== 0).map((c: any) => (
              <button key={c.id} className="glass" style={{ padding: 12, borderRadius: 14, textAlign: 'center', cursor: 'pointer', border: 'none', font: 'inherit', color: 'inherit' }}
                onClick={() => s.goIntent?.('products', 'categories')}>
                <ProductThumb product={c} size={64} />
                <div style={{ marginTop: 8 }}><strong>{c.name}</strong></div>
                <div className="muted">{faNum(c.productCount ?? 0)} کالا</div>
              </button>))}
          </div>
        </Card>)}
      <div className="grid two">
        <Card title="خلاصه وضعیت مالی" icon="wallet">
          {trial.length ? <>
            <div className="summary-line"><span>صندوق و بانک</span><strong>{faMoney(bal('1010') + bal('1020'))}</strong></div>
            <div className="summary-line"><span>طلب از مشتریان</span><strong>{faMoney(bal('1030'))}</strong></div>
            <div className="summary-line"><span>بدهی به تأمین‌کنندگان</span><strong>{faMoney(-bal('2010'))}</strong></div>
            <div className="summary-line"><span>چک‌های پرداختنی</span><strong>{faMoney(-bal('2020'))}</strong></div>
            <div className="summary-line"><span>فروش کل</span><strong>{faMoney(-bal('4010'))}</strong></div>
            <div className="summary-line"><span>بهای تمام‌شده</span><strong>{faMoney(bal('5010'))}</strong></div>
          </> : <Empty text="هنوز سندی ثبت نشده است" />}
        </Card>
        <Card title="کالاهای کم‌موجودی" icon="alert" action={<button className="btn ghost" onClick={() => s.go('products')}>همه کالاها</button>}>
          <DataTable rows={s.lowStock.slice(0, 6)} emptyText="کالای کم‌موجودی ندارید"
            cols={[
              { key: 'name', title: 'کالا', render: p => p.name },
              { key: 'stock', title: 'موجودی', render: p => <Badge kind={p.stockQty <= 0 ? 'bad' : 'warn'}>{formatQty(p.stockQty, p.unit)}</Badge> },
              { key: 'price', title: 'قیمت فروشگاه', className: 'num-cell', render: p => faMoney(p.storePriceRials) },
            ]} />
        </Card>
      </div>
    </div>
  );
}

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const faDigits = (v: number | string) => String(v).replace(/[0-9]/g, d => FA_DIGITS[Number(d)]);

/** ساعت گرد عقربه‌ای، صفحهٔ سفید، اعداد فارسی خوانا، عقربهٔ ثانیه زنده. */
function AnalogClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 250);
    return () => clearInterval(t);
  }, []);
  const s = now.getSeconds() + now.getMilliseconds() / 1000;
  const m = now.getMinutes() + s / 60;
  const h = (now.getHours() % 12) + m / 60;
  const hand = (deg: number, len: number, w: number, color: string) => {
    const rad = (deg - 90) * Math.PI / 180;
    return <line x1={100} y1={100} x2={100 + len * Math.cos(rad)} y2={100 + len * Math.sin(rad)}
      stroke={color} strokeWidth={w} strokeLinecap="round" />;
  };
  return (
    <div className="analog-clock-wrap">
      <svg className="analog-clock" viewBox="0 0 200 200" role="img" aria-label="ساعت">
        <circle cx={100} cy={100} r={96} fill="#ffffff" stroke="#087F65" strokeWidth={5} />
        {Array.from({ length: 60 }, (_, i) => {
          const rad = (i * 6 - 90) * Math.PI / 180;
          const big = i % 5 === 0;
          const r1 = big ? 82 : 87;
          return <line key={i} x1={100 + r1 * Math.cos(rad)} y1={100 + r1 * Math.sin(rad)}
            x2={100 + 91 * Math.cos(rad)} y2={100 + 91 * Math.sin(rad)}
            stroke={big ? '#064E45' : '#b9cdc7'} strokeWidth={big ? 3 : 1.4} strokeLinecap="round" />;
        })}
        {Array.from({ length: 12 }, (_, i) => {
          const n = i + 1;
          const rad = (n * 30 - 90) * Math.PI / 180;
          return <text key={n} x={100 + 68 * Math.cos(rad)} y={100 + 68 * Math.sin(rad)}
            textAnchor="middle" dominantBaseline="central" fontSize={19} fontWeight={800} fill="#102A43">
            {faDigits(n)}</text>;
        })}
        {hand(h * 30, 48, 7, '#102A43')}
        {hand(m * 6, 70, 5, '#064E45')}
        {hand(s * 6, 80, 2, '#d9534a')}
        <circle cx={100} cy={100} r={6} fill="#087F65" stroke="#fff" strokeWidth={2} />
      </svg>
      <div className="clock-digital">
        {faDigits(String(now.getHours()).padStart(2, '0'))}:{faDigits(String(now.getMinutes()).padStart(2, '0'))}:{faDigits(String(now.getSeconds()).padStart(2, '0'))}
      </div>
    </div>
  );
}

/** تقویم ماه جاری شمسی با برجسته‌سازی امروز. */
function ShamsiCalendar() {
  const today = todayIso();
  const { jy, jm, jd } = jalaliParts(today);
  const { leadingBlanks, cells } = jalaliCalendarGrid(jy, jm);
  return (
    <div className="shamsi-cal">
      <div className="shamsi-cal-title">{JALALI_MONTHS[jm - 1]} {faDigits(jy)}</div>
      <div className="shamsi-cal-grid shamsi-cal-head">
        {JALALI_WEEKDAYS.map(d => <span key={d}>{d}</span>)}
      </div>
      <div className="shamsi-cal-grid">
        {Array.from({ length: leadingBlanks }, (_, i) => <span key={`b${i}`} />)}
        {cells.map(c => (
          <span key={c.jd} className={`shamsi-cal-day ${c.jd === jd ? 'today' : ''} ${c.weekday === 6 ? 'friday' : ''}`}>
            {faDigits(c.jd)}
          </span>))}
      </div>
      <div className="muted" style={{ textAlign: 'center', marginTop: 8 }}>
        امروز: {JALALI_WEEKDAYS[cells.find(c => c.jd === jd)?.weekday ?? 0]} {faDigits(jd)} {JALALI_MONTHS[jm - 1]} {faDigits(jy)}
      </div>
    </div>
  );
}

export function Reports({ s }: { s: Store }) {
  const [range, setRange] = useState<'day' | 'week' | 'month'>('month');
  const [best, setBest] = useState<any[]>([]);
  const [report, setReport] = useState<any>(null);
  const days = range === 'day' ? 1 : range === 'week' ? 7 : 30;
  const from = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  useEffect(() => {
    api().bestSellers(from, todayIso(), 10).then((d: any) => setBest(asArray(d))).catch(() => setBest([]));
    api().salesReport(from, todayIso()).then(setReport).catch(() => setReport(null));
  }, [range]);
  const series = s.series.slice(-days);
  const step = days === 30 ? 5 : 1;
  const buckets: any[] = [];
  for (let i = 0; i < series.length; i += step) {
    const chunk = series.slice(i, i + step);
    buckets.push({
      label: toShamsi(chunk[0].dateIso).slice(5),
      sales: chunk.reduce((a, d) => a + d.totalRials, 0),
      profit: chunk.reduce((a, d) => a + d.totalRials - d.cogsRials, 0),
    });
  }
  const grossProfit = (report?.totalRials ?? 0) - (report?.cogsRials ?? 0);
  return (
    <div>
      <div className="row" style={{ marginBottom: 14 }}>
        <div className="tabs">
          {([['day', 'امروز'], ['week', 'هفته'], ['month', 'ماه']] as const).map(([k, l]) =>
            <button key={k} className={range === k ? 'active' : ''} onClick={() => setRange(k)}>{l}</button>)}
        </div>
        <span className="chip">{toShamsi(from)} تا {toShamsi(todayIso())}</span>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => downloadCsv('pazel-sales-report.csv', [
          ['تاریخ', 'فروش (تومان)', 'بهای تمام‌شده (تومان)', 'تعداد فاکتور'],
          ...series.map(d => [toShamsi(d.dateIso), rialsToToman(d.totalRials), rialsToToman(d.cogsRials), d.count])])}>
          <Icon name="download" size={17} />خروجی اکسل</button>
        <button className="btn" onClick={() => void exportPdf('pazel-dashboard').then(p => p && s.toast('PDF داشبورد ذخیره شد')).catch((e: any) => s.toast(e.message, 'err'))}><Icon name="print" size={17} />خروجی PDF</button>
      </div>
      <div className="grid kpi">
        <Kpi icon="cart" color="#087F65" label="فروش دوره" value={faMoney(report?.totalRials ?? 0)} sub={`${faNum(report?.count ?? 0)} فاکتور`} />
        <Kpi icon="trend" color="#10A982" label="سود ناخالص دوره" value={faMoney(grossProfit)} />
        <Kpi icon="box" color="#2563eb" label="بهای تمام‌شده" value={faMoney(report?.cogsRials ?? 0)} />
        <Kpi icon="warehouse" color="#7c3aed" label="ارزش موجودی انبار" value={faMoney(s.stats?.stockValueRials ?? 0)} />
      </div>
      <div className="grid two">
        <Card title="روند فروش و سود ناخالص" icon="chart">
          <BarChart labels={buckets.map(b => b.label)} groups={[
            { name: 'فروش', color: '#087F65', values: buckets.map(b => b.sales) },
            { name: 'سود ناخالص', color: '#e8a13a', values: buckets.map(b => Math.max(0, b.profit)) },
          ]} />
        </Card>
        <Card title="حضوری در برابر اینترنتی" icon="swap">
          <Donut parts={[
            { name: 'حضوری', value: report?.totalRials ?? 0, color: '#087F65' },
            { name: 'اینترنتی', value: 0, color: '#2563eb' },
          ]} />
          <p className="muted" style={{ textAlign: 'center' }}>بخش اینترنتی پس از همگام‌سازی سایت فعال می‌شود.</p>
        </Card>
      </div>
      <Card title="پرفروش‌ترین کالاهای دوره" icon="trend"
        action={<button className="btn ghost" onClick={() => downloadCsv('pazel-best-sellers.csv', [
          ['کالا', 'مقدار', 'فروش خالص (تومان)', 'بهای تمام‌شده (تومان)'],
          ...best.map(b => [b.name, b.qty, rialsToToman(b.netRials), rialsToToman(b.costRials)])])}><Icon name="download" size={16} />اکسل</button>}>
        <DataTable rows={best} emptyText="در این دوره فروشی ثبت نشده است" cols={[
          { key: 'name', title: 'کالا', render: b => b.name, sortVal: b => b.name },
          { key: 'qty', title: 'مقدار فروش', render: b => formatQty(b.qty, b.unit), sortVal: b => b.qty },
          { key: 'net', title: 'فروش خالص', className: 'num-cell', render: b => faMoney(b.netRials), sortVal: b => b.netRials },
          { key: 'profit', title: 'سود ناخالص', className: 'num-cell', render: b => faMoney(b.netRials - b.costRials), sortVal: b => b.netRials - b.costRials },
        ]} />
      </Card>
      <Card title="جدول خلاصه گزارش" icon="book">
        <div className="summary-line"><span>فروش کل دوره</span><strong>{faMoney(report?.totalRials ?? 0)}</strong></div>
        <div className="summary-line"><span>بهای تمام‌شده کالای فروش‌رفته</span><strong>{faMoney(report?.cogsRials ?? 0)}</strong></div>
        <div className="summary-line"><span>سود ناخالص</span><strong>{faMoney(grossProfit)}</strong></div>
        <div className="summary-line"><span>کالاهای کم‌موجودی</span><strong>{faNum(s.products.filter(isLow).length)} قلم</strong></div>
      </Card>
    </div>
  );
}
