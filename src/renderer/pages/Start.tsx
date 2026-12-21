import { useEffect, useState } from 'react';
import { api, asArray, faNum, type Store } from '../api';
import { Card, Icon } from '../ui';
import { START_DO, START_DONE_ALL, START_PROGRESS, START_STEPS } from '../../shared/help';
import { startStepDone, usersCustomized, type StartSignals } from '../../shared/startChecklist';

/** چک‌لیست «شروع کار»: تیک هر قدم از داده و رویداد واقعی برنامه زده می‌شود، نه دستی. */
export function StartPage({ s }: { s: Store }) {
  const [signals, setSignals] = useState<StartSignals | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const [phone, draft, backup] = await Promise.all([
        api().getSetting('store_phone', '').catch(() => ''),
        api().getOpeningDraft().catch(() => null),
        api().backupStatus().catch(() => null),
      ]);
      if (!alive) return;
      const lines = asArray(draft?.lines);
      const docs = asArray(s.documents);
      setSignals({
        storePhone: String(phone ?? ''),
        usersCustomized: usersCustomized(asArray(s.users), !!s.auth?.authEnabled),
        hasBankAccount: asArray(s.banks).some((b: any) => b.kind === 'bank' && b.active !== 0),
        productCount: asArray(s.products).length,
        openingStockLines: lines.filter((l: any) => l.section === 'stock').length,
        openingBalanceLines: lines.filter((l: any) => l.section !== 'stock').length,
        openCheques: asArray(s.cheques).filter((c: any) => ['issued', 'received', 'deposited'].includes(c.status)).length,
        voidedSales: docs.filter((d: any) => d.doc_type === 'sale' && ['void', 'reversed'].includes(d.status)).length,
        backupCount: Number(backup?.count ?? 0),
      });
    })();
    return () => { alive = false; };
  }, [s.documents, s.products, s.banks, s.cheques, s.users]);

  const done = signals ? startStepDone(signals) : null;
  const doneCount = done ? START_STEPS.filter(st => done[st.id as keyof typeof done]).length : 0;
  return (
    <Card title="شروع کار" icon="check">
      <strong style={{ fontSize: 16 }}>
        {done && doneCount === START_STEPS.length
          ? START_DONE_ALL
          : START_PROGRESS(doneCount, START_STEPS.length).replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)])}
      </strong>
      <div className="start-progress" role="progressbar" aria-valuenow={doneCount}
        aria-valuemin={0} aria-valuemax={START_STEPS.length}>
        <div style={{ width: `${(doneCount / START_STEPS.length) * 100}%` }} />
      </div>
      <div>
        {START_STEPS.map((step, i) => {
          const isDone = !!done?.[step.id as keyof typeof done];
          return (
            <div key={step.id} className={`start-step ${isDone ? 'done' : ''}`}>
              <span className="start-tick" aria-label={isDone ? 'انجام شده' : 'انجام نشده'}>
                <Icon name="check" size={19} />
              </span>
              <span className="start-step-text">
                <strong>{faNum(i + 1)}. {step.title}</strong>
                <span>{step.what}</span>
              </span>
              <button type="button" className={`btn ${isDone ? 'ghost' : 'primary'}`}
                onClick={() => s.goIntent?.(step.page, step.intent)}>{START_DO}</button>
            </div>);
        })}
      </div>
    </Card>
  );
}
