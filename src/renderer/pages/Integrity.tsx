import { useCallback, useEffect, useState } from 'react';
import { api, asArray, faMoney, faNum, type Store } from '../api';
import { Badge, Card, Empty, Icon } from '../ui';
import { toShamsi } from '../../shared/format';

/* صفحهٔ «سلامت دفاتر»: رابط integrityCheck و exportIntegrityCsv هارک.
 * فقط خواندن است؛ هیچ داده‌ای عوض نمی‌شود. خلاصهٔ چکاپ بعد از بازیابی
 * (تنظیم integrity_after_restore) در صفحهٔ پشتیبان نشان داده می‌شود. */

export type IntegrityLevel = 'ok' | 'warn' | 'error';
export const LEVEL_FA: Record<IntegrityLevel, string> = { ok: 'سالم', warn: 'هشدار', error: 'خطا' };
const LEVEL_BADGE: Record<IntegrityLevel, string> = { ok: 'ok', warn: 'warn', error: 'bad' };
const GROUPS: { level: IntegrityLevel; title: string; hint: string }[] = [
  { level: 'error', title: 'خطاها — باید اصلاح شوند', hint: 'تا این‌ها هست، بستن سال مالی هم انجام نمی‌شود.' },
  { level: 'warn', title: 'هشدارها — نگاه کنید', hint: 'دفتر خراب نیست، ولی چیزی نیازمند توجه است.' },
  { level: 'ok', title: 'بندهای سالم', hint: '' },
];

const SAMPLE_LABEL: Record<string, string> = {
  problem: 'مشکل', table: 'جدول', rowid: 'ردیف', parent: 'جدول والد', total: 'کل دفتر',
  entryId: 'سند دفتر', documentId: 'سند', dateIso: 'تاریخ', debit: 'بدهکار', credit: 'بستانکار',
  lineId: 'ردیف دفتر', accountCode: 'کد حساب', level: 'سطح حساب', need: 'تفصیلی لازم',
  tafziliType: 'نوع تفصیلی', tafziliId: 'شمارهٔ تفصیلی', docType: 'نوع سند',
  productId: 'کالا', name: 'نام', qty: 'موجودی', movementId: 'حرکت انبار',
  ledgerRials: 'حساب موجودی کالا', stockValueRials: 'ارزش انبار', differenceRials: 'اختلاف',
  party: 'شخص', partyType: 'نوع شخص', partyId: 'شمارهٔ شخص',
  openInvoicesRials: 'فاکتورهای باز', ledgerBalanceRials: 'ماندهٔ دفتر',
  bankAccountId: 'حساب بانکی', balance: 'مانده', matchId: 'تطبیق',
  statementRials: 'صورت‌حساب بانک', jy: 'سال مالی', quarter: 'فصل',
  savedNet: 'خالص ذخیره‌شده', liveNet: 'خالص فعلی دفتر',
  costDifference: 'اختلاف بهای دارایی', accumulatedDifference: 'اختلاف استهلاک انباشته',
  asset: 'دارایی', month: 'ماه', amountRials: 'مبلغ',
  runId: 'نوبت', dueIso: 'سررسید', status: 'وضعیت', note: 'توضیح',
  activeRuns: 'افتتاحیهٔ فعال', id: 'شماره', eventType: 'رویداد', attempts: 'تلاش',
  createdAt: 'زمان ثبت', lockedAt: 'زمان قفل', count: 'تعداد', max: 'بیشترین شماره',
};
const PARTY_FA: Record<string, string> = { customer: 'مشتری', supplier: 'تأمین‌کننده', bank: 'بانک', person: 'شخص' };

/** یک نمونهٔ مشکل را خوانا می‌کند: مبلغ ریالی به تومان، تاریخ به شمسی. */
export function sampleText(sample: any): string {
  if (sample == null || typeof sample !== 'object') return String(sample ?? '');
  const parts: string[] = [];
  for (const [k, v] of Object.entries(sample)) {
    if (v === null || v === undefined || v === '') continue;
    const label = SAMPLE_LABEL[k] ?? k;
    let text: string;
    if (k === 'total' && v === true) text = 'کل دفتر تراز نیست';
    else if (/Rials$/.test(k) || k === 'debit' || k === 'credit') text = `${label}: ${faMoney(Number(v))} تومان`;
    else if (/Iso$/.test(k) || k === 'createdAt' || k === 'lockedAt') text = `${label}: ${toShamsi(String(v))}`;
    else if (k === 'partyType' || k === 'tafziliType' || k === 'need') text = `${label}: ${PARTY_FA[String(v)] ?? v}`;
    else if (k === 'party') {
      const [t, id] = String(v).split(':');
      text = `${label}: ${PARTY_FA[t] ?? t} شمارهٔ ${faNum(Number(id) || 0)}`;
    } else if (typeof v === 'number') text = `${label}: ${faNum(v)}`;
    else text = k === 'problem' || k === 'name' || k === 'asset' ? String(v) : `${label}: ${v}`;
    parts.push(text);
  }
  return parts.join(' — ');
}

export interface RestoreSummary {
  ranAt: string; level: IntegrityLevel;
  counts: { ok: number; warn: number; error: number }; problems: string[];
}
/** خلاصهٔ ذخیره‌شدهٔ چکاپ بعد از بازیابی را می‌خواند؛ نبودن یا خراب بودنش یعنی null. */
export function parseRestoreSummary(raw: string | null | undefined): RestoreSummary | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || !v.counts) return null;
    return {
      ranAt: String(v.ranAt ?? ''),
      level: (['ok', 'warn', 'error'].includes(v.level) ? v.level : 'warn') as IntegrityLevel,
      counts: { ok: Number(v.counts.ok) || 0, warn: Number(v.counts.warn) || 0, error: Number(v.counts.error) || 0 },
      problems: asArray(v.problems).map(String),
    };
  } catch { return null; }
}

const whenFa = (iso: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso
    : `${toShamsi(iso)} ساعت ${d.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}`;
};

/** خلاصهٔ چکاپ بعد از بازیابی پشتیبان؛ در صفحهٔ پشتیبان نشان داده می‌شود. */
export function RestoreIntegritySummary({ s }: { s: Store }) {
  const [summary, setSummary] = useState<RestoreSummary | null>(null);
  useEffect(() => {
    let alive = true;
    api().getSetting('integrity_after_restore', '')
      .then((raw: string) => { if (alive) setSummary(parseRestoreSummary(raw)); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!summary) return null;
  return (
    <div className={`alert-strip ${summary.level === 'error' ? 'danger' : summary.level === 'ok' ? 'info' : ''}`}
      role="status" style={{ alignItems: 'flex-start', marginTop: 12 }}>
      <Icon name={summary.level === 'ok' ? 'check' : 'alert'} size={18} />
      <div style={{ flex: 1 }}>
        <strong>چکاپ سلامت بعد از آخرین بازیابی پشتیبان</strong>
        {summary.ranAt ? ` — ${whenFa(summary.ranAt)}` : ''}
        {' '}<Badge kind={LEVEL_BADGE[summary.level]}>{LEVEL_FA[summary.level]}</Badge>
        <div style={{ marginTop: 4 }}>
          {faNum(summary.counts.ok)} بند سالم، {faNum(summary.counts.warn)} هشدار، {faNum(summary.counts.error)} خطا.
          {summary.level === 'ok' && ' دادهٔ بازیابی‌شده سالم است.'}
        </div>
        {summary.problems.length > 0 && (
          <ul style={{ margin: '6px 0 0', paddingInlineStart: 18 }}>
            {summary.problems.map((p, i) => <li key={i}>{p}</li>)}
          </ul>)}
        <button className="btn ghost" style={{ marginTop: 8 }}
          onClick={() => s.goIntent?.('ledger-std', 'ledger:integrity')}>
          دیدن چکاپ کامل سلامت دفاتر
        </button>
      </div>
    </div>
  );
}

export function IntegrityPage({ s }: { s: Store }) {
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const run = useCallback(async () => {
    setBusy(true); setErr('');
    try { setResult(await api().integrityCheck()); }
    catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void run(); }, [run]);

  const exportCsv = async () => {
    try {
      const csv = await api().exportIntegrityCsv();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      a.download = 'pazel-integrity.csv'; a.click(); URL.revokeObjectURL(a.href);
      s.toast('خروجی اکسل چکاپ سلامت ذخیره شد');
    } catch (e: any) { s.toast(e.message, 'err'); }
  };

  const checks = asArray(result?.checks);
  return (
    <Card title="سلامت دفاتر" icon="shield" action={
      <div className="row" style={{ gap: 8 }}>
        <button className="btn ghost" disabled={busy || !result} onClick={() => void exportCsv()}>
          <Icon name="download" size={15} />خروجی اکسل
        </button>
        <button className="btn primary" disabled={busy} onClick={() => void run()}>
          <Icon name="refresh" size={15} />{busy ? 'در حال بررسی…' : 'اجرای دوبارهٔ چکاپ'}
        </button>
      </div>}>
      <p className="muted" style={{ marginTop: 0 }}>
        چکاپ فقط می‌خواند و هیچ داده‌ای را عوض نمی‌کند؛ تراز دفتر، حساب و تفصیلی، سندها، انبار، چک‌ها،
        ماندهٔ اشخاص، صندوق و بانک، شمارهٔ سند و قفل ماه، مالیات، دارایی و استهلاک، سند دوره‌ای،
        افتتاحیه و صف همگام‌سازی سایت بررسی می‌شود.
      </p>
      {err && <div className="alert-strip danger" role="alert"><Icon name="alert" size={17} />{err}</div>}
      {busy && !result && <Empty text="در حال بررسی سلامت دفاتر…" />}
      {result && (
        <>
          <div className={`alert-strip ${result.level === 'error' ? 'danger' : result.level === 'ok' ? 'info' : ''}`} role="status">
            <Icon name={result.level === 'ok' ? 'check' : 'alert'} size={18} />
            <span>
              <strong>{result.level === 'ok' ? 'همهٔ بندها سالم‌اند ✓'
                : result.level === 'error' ? 'در دفاتر خطا هست؛ بندهای قرمز را اصلاح کنید'
                : 'خطایی نیست؛ چند هشدار هست که بهتر است نگاهشان کنید'}</strong>
              {' — '}{faNum(result.counts?.ok ?? 0)} سالم، {faNum(result.counts?.warn ?? 0)} هشدار،{' '}
              {faNum(result.counts?.error ?? 0)} خطا از {faNum(checks.length)} بند
              {result.ranAt ? `؛ ${whenFa(result.ranAt)}` : ''}
              {typeof result.ms === 'number' ? `؛ در ${faNum(result.ms)} میلی‌ثانیه` : ''}
            </span>
          </div>
          {GROUPS.map(g => {
            const rows = checks.filter((c: any) => c.level === g.level);
            if (!rows.length) return null;
            return (
              <div key={g.level} style={{ marginTop: 16 }}>
                <h4 style={{ margin: '0 0 4px' }}>
                  <Badge kind={LEVEL_BADGE[g.level]}>{LEVEL_FA[g.level]}</Badge> {g.title} ({faNum(rows.length)} بند)
                </h4>
                {g.hint && <p className="muted" style={{ margin: '0 0 8px' }}>{g.hint}</p>}
                {rows.map((c: any) => (
                  <div key={c.key} style={{
                    padding: '9px 12px', marginBottom: 8, borderRadius: 12,
                    border: '1px solid rgba(8,127,101,.16)',
                    borderInlineStart: `4px solid ${g.level === 'error' ? 'var(--red)' : g.level === 'warn' ? 'var(--yellow)' : 'var(--green, #087f65)'}`,
                  }}>
                    <div className="row" style={{ alignItems: 'center', gap: 8 }}>
                      <strong style={{ flex: 1 }}>{c.title}</strong>
                      <Badge kind={LEVEL_BADGE[g.level]}>{LEVEL_FA[g.level]}</Badge>
                    </div>
                    <div className="muted" style={{ marginTop: 3 }}>{c.message}</div>
                    {asArray(c.samples).length > 0 && (
                      <ul style={{ margin: '6px 0 0', paddingInlineStart: 18 }}>
                        {asArray(c.samples).map((sample: any, i: number) => (
                          <li key={i}>{sampleText(sample)}</li>))}
                      </ul>)}
                  </div>
                ))}
              </div>
            );
          })}
        </>
      )}
    </Card>
  );
}
