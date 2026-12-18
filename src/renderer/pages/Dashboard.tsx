import { useEffect, useState } from 'react';
import { api, downloadCsv, faMoney, faNum, isLow, todayIso, type Store } from '../api';
import { Badge, Card, DataTable, Empty, Icon } from '../ui';
import { BarChart, Donut, LineChart } from '../charts';
import { formatQty, toShamsi } from '../../shared/format';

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
              { key: 'stock', title: 'موجودی', render: p => <Badge kind="warn">{formatQty(p.stockQty, p.unit)}</Badge> },
              { key: 'price', title: 'قیمت فروشگاه', className: 'num-cell', render: p => faMoney(p.storePriceRials) },
            ]} />
        </Card>
      </div>
      <Card title="دسترسی سریع" icon="dashboard">
        <div className="quick">
          <button onClick={() => s.go('sale')}><Icon name="cart" size={26} />فاکتور فروش<span className="kbd">F2</span></button>
          <button onClick={() => s.go('purchase')}><Icon name="buy" size={26} />فاکتور خرید</button>
          <button onClick={() => s.go('products')}><Icon name="box" size={26} />کالاها و انبار</button>
          <button onClick={() => s.go('cheques')}><Icon name="cheque" size={26} />چک‌ها</button>
          <button onClick={() => s.go('reports')}><Icon name="chart" size={26} />گزارش‌ها</button>
        </div>
        <p className="muted" style={{ marginTop: 14 }}>سفارش‌های اینترنتی جدید پس از فعال شدن همگام‌سازی سایت اینجا نمایش داده می‌شوند.</p>
      </Card>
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
    api().bestSellers(from, todayIso(), 10).then(setBest).catch(() => setBest([]));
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
          ['تاریخ', 'فروش (ریال)', 'بهای تمام‌شده (ریال)', 'تعداد فاکتور'],
          ...series.map(d => [toShamsi(d.dateIso), d.totalRials, d.cogsRials, d.count])])}>
          <Icon name="download" size={17} />خروجی اکسل</button>
        <button className="btn" onClick={() => window.print()}><Icon name="print" size={17} />چاپ / PDF</button>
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
          ['کالا', 'مقدار', 'فروش خالص (ریال)', 'بهای تمام‌شده (ریال)'],
          ...best.map(b => [b.name, b.qty, b.netRials, b.costRials])])}><Icon name="download" size={16} />اکسل</button>}>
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
