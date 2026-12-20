import { useCallback, useEffect, useState } from 'react';
import { remindLabel } from './Notes';
import { ReminderCalendarPicker, shamsiDayLabel } from '../ReminderCalendar';
import { effectiveRemindMs, isOverdue, reminderMsFromIsoTime } from '../../shared/reminders';
import { api, asArray, downloadCsv, exportPdf, faMoney, faNum, isLow, rialsToToman, todayIso, type Store } from '../api';
import { Badge, Card, DataTable, Empty, Icon } from '../ui';
import { BarChart, Donut, LineChart } from '../charts';
import { formatQty, toShamsi } from '../../shared/format';
import { jalaliParts, jalaliWeekday, JALALI_MONTHS, JALALI_WEEKDAYS } from '../../shared/jalali';
import { localIsoDate } from '../../shared/jalali';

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
      <div className="dash-top">
        <Card title="ساعت" icon="trend"><AnalogClock /></Card>
        <DashboardReminders s={s} />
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

/** پنل یادداشت و یادآوری کنار ساعت: افزودن سریع + یادآوری‌های پیش‌رو. */
function DashboardReminders({ s }: { s: Store }) {
  const [notes, setNotes] = useState<any[]>([]);
  const [title, setTitle] = useState('');
  const [when, setWhen] = useState<'custom' | 'evening' | 'tomorrow'>('tomorrow');
  const [customIso, setCustomIso] = useState('');
  const [customTime, setCustomTime] = useState('09:00');
  const [calOpen, setCalOpen] = useState(false);
  const reload = useCallback(async () => {
    try { const r = await api().listNotes(); setNotes(r.notes ?? []); } catch { /* قبل از ورود */ }
  }, []);
  useEffect(() => { void reload(); const t = setInterval(() => void reload(), 20000); return () => clearInterval(t); }, [reload]);
  const add = async () => {
    if (!title.trim()) { s.toast('متن یادداشت را بنویسید', 'err'); return; }
    let remindAtMs: number;
    if (when === 'custom') {
      const ms = customIso ? reminderMsFromIsoTime(customIso, customTime) : null;
      if (ms === null) { s.toast('روز یادآوری را از تقویم انتخاب کنید', 'err'); setCalOpen(true); return; }
      remindAtMs = ms;
    } else {
      const d = new Date();
      if (when === 'evening') d.setHours(18, 0, 0, 0);
      else { d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); }
      remindAtMs = d.getTime();
    }
    try {
      await api().createNote({ title: title.trim(), body: '', remindAtMs });
      setTitle(''); s.toast('یادآوری ثبت شد'); await reload();
    } catch (e: any) { s.toast(e.message, 'err'); }
  };
  const act = async (fn: () => Promise<any>, msg: string) => {
    try { await fn(); s.toast(msg); await reload(); } catch (e: any) { s.toast(e.message, 'err'); }
  };
  const now = Date.now();
  const upcoming = notes.filter(n => n.status !== 'done')
    .sort((a, b) => (effectiveRemindMs(a) ?? Infinity) - (effectiveRemindMs(b) ?? Infinity));
  return (
    <Card title="یادداشت و یادآوری" icon="bell">
      <div className="dash-remind-add">
        <input className="input" placeholder="یادداشت تازه… مثلاً زنگ به تأمین‌کنندهٔ عسل"
          value={title} onChange={e => setTitle(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void add(); }} />
        <div className="tabs dash-remind-when">
          <button className={when === 'custom' ? 'active' : ''} title="تقویم باز می‌شود تا روز مورد نظر را انتخاب کنید"
            onClick={() => setCalOpen(true)}>
            <Icon name="calendar" size={15} />{' '}
            {when === 'custom' && customIso
              ? `${shamsiDayLabel(customIso)} — ساعت ${faDigits(customTime)}`
              : 'انتخاب روز'}
          </button>
          {([['evening', 'امروز ساعت ۱۸'], ['tomorrow', 'فردا ساعت ۹']] as const).map(([k, l]) =>
            <button key={k} className={when === k ? 'active' : ''} onClick={() => setWhen(k)}>{l}</button>)}
        </div>
        <button className="btn primary" onClick={() => void add()}>ثبت یادآوری</button>
      </div>
      {calOpen && (
        <ReminderCalendarPicker initialIso={customIso} initialTime={customTime}
          onClose={() => setCalOpen(false)}
          onConfirm={(iso, time) => {
            setCustomIso(iso); setCustomTime(time); setWhen('custom'); setCalOpen(false);
          }} />)}
      <div className="dash-remind-list">
        {upcoming.length === 0 && <Empty text="یادآوری پیش‌رویی نیست؛ از همین‌جا یکی ثبت کنید" />}
        {upcoming.slice(0, 6).map(n => {
          const t = effectiveRemindMs(n); const overdue = isOverdue(n, now);
          return (
            <div key={n.id} className={`note-row ${overdue ? 'overdue' : ''}`}>
              <div className="note-main">
                <strong>{n.title}</strong>
                {t !== null && <div className={overdue ? 'note-overdue-text' : 'muted'}>
                  {overdue ? '⏰ سررسید گذشته: ' : 'یادآوری: '}{remindLabel(t)}</div>}
              </div>
              <button className="btn ghost" onClick={() => void act(() => api().completeNote(n.id), 'انجام شد')}>انجام شد</button>
              {t !== null && <button className="btn ghost" onClick={() => void act(() => api().snoozeNote(n.id, 10), '۱۰ دقیقه دیگر یادآوری می‌کنم')}>۱۰ دقیقه بعد</button>}
              <button className="btn ghost danger" onClick={() => void act(() => api().deleteNote(n.id), 'حذف شد')}>حذف</button>
            </div>);
        })}
        {upcoming.length > 6 && <p className="muted" style={{ textAlign: 'center' }}>
          و {faNum(upcoming.length - 6)} یادآوری دیگر در دکمهٔ «یادداشت و یادآوری» بالای صفحه</p>}
      </div>
    </Card>
  );
}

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
      <div className="clock-date">{(() => {
        const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const { jy, jm, jd } = jalaliParts(iso);
        return `${JALALI_WEEKDAYS[jalaliWeekday(iso)]} ${faDigits(jd)} ${JALALI_MONTHS[jm - 1]} ${faDigits(jy)}`;
      })()}</div>
    </div>
  );
}

export function Reports({ s }: { s: Store }) {
  const [range, setRange] = useState<'day' | 'week' | 'month'>('month');
  const [best, setBest] = useState<any[]>([]);
  const [report, setReport] = useState<any>(null);
  const days = range === 'day' ? 1 : range === 'week' ? 7 : 30;
  const from = localIsoDate(new Date(Date.now() - (days - 1) * 86400000));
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
