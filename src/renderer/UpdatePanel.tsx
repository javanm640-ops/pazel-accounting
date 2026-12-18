import { useEffect, useState } from 'react';
import { faNum, updaterApi, type UpdateState } from './api';
import { Confirm, Icon } from './ui';

export function useUpdateState(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    const up = updaterApi();
    if (!up) return;
    let alive = true;
    up.getState().then(s => { if (alive) setState(s); }).catch(() => undefined);
    const off = up.onState(s => setState(s));
    return () => { alive = false; off(); };
  }, []);
  return state;
}

const faVer = (v?: string) => (v ?? '').replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

export function updateText(s: UpdateState, currentVersion?: string): string {
  switch (s.status) {
    case 'checking': return 'در حال بررسی به‌روزرسانی…';
    case 'available': return `نسخهٔ فعلی ${faVer(currentVersion)} ← نسخهٔ تازهٔ ${faVer(s.newVersion)} پیدا شد؛ دانلود در پس‌زمینه شروع می‌شود.`;
    case 'downloading': return `نسخهٔ فعلی ${faVer(currentVersion)} ← در حال دانلود نسخهٔ ${faVer(s.newVersion)}… ${faNum(s.percent ?? 0)}٪`;
    case 'downloaded': return `نسخهٔ فعلی ${faVer(currentVersion)} ← نسخهٔ ${faVer(s.newVersion)} دانلود شد و آمادهٔ نصب است.`;
    case 'up-to-date': return `برنامه آخرین نسخه است (${faVer(currentVersion)}).`;
    case 'disabled': return s.message ?? 'به‌روزرسانی خودکار فقط در نسخهٔ نصبی کار می‌کند.';
    case 'error': return s.message ?? 'بررسی به‌روزرسانی ناموفق بود.';
    default: return 'برای بررسی نسخهٔ تازه، دکمهٔ بررسی به‌روزرسانی را بزنید.';
  }
}

/** بنر بالای برنامه؛ فقط وقتی نسخهٔ تازه در راه است یا آمادهٔ نصب است دیده می‌شود. */
export function UpdateBanner({ state, currentVersion }: { state: UpdateState | null; currentVersion?: string }) {
  const [confirmRestart, setConfirmRestart] = useState(false);
  if (!state || !['available', 'downloading', 'downloaded'].includes(state.status)) return null;
  return (
    <div className="update-banner" role="status">
      <Icon name="refresh" size={18} />
      <span>{updateText(state, currentVersion)}</span>
      {state.status === 'downloading' && (
        <span className="update-progress"><span style={{ width: `${state.percent ?? 0}%` }} /></span>
      )}
      {state.status === 'downloaded' && (
        <button className="btn primary" onClick={() => setConfirmRestart(true)}>
          نصب و راه‌اندازی دوباره
        </button>
      )}
      {confirmRestart && (
        <Confirm
          text="برنامه بسته و نسخهٔ تازه نصب می‌شود. اگر فاکتور یا فرم ذخیره‌نشده‌ای باز است، اول آن را ثبت کنید. ادامه می‌دهید؟"
          onYes={() => { void updaterApi()?.restart(); }}
          onClose={() => setConfirmRestart(false)}
        />
      )}
    </div>
  );
}

/** کارت به‌روزرسانی در صفحهٔ تنظیمات با دکمهٔ بررسی دستی. */
export function UpdateCard({ state, currentVersion }: { state: UpdateState | null; currentVersion?: string }) {
  const [confirmRestart, setConfirmRestart] = useState(false);
  const busy = state?.status === 'checking' || state?.status === 'downloading';
  return (
    <div>
      <div className="summary-line"><span>نسخهٔ فعلی شما</span><strong>{faVer(currentVersion)}</strong></div>
      {state?.newVersion && <div className="summary-line"><span>نسخهٔ تازهٔ موجود</span><strong>{faVer(state.newVersion)}</strong></div>}
      <div className="summary-line"><span>وضعیت به‌روزرسانی</span>
        <strong>{state ? updateText(state, currentVersion) : 'در حال خواندن وضعیت…'}</strong></div>
      {state?.status === 'downloading' && (
        <div className="update-progress wide"><span style={{ width: `${state.percent ?? 0}%` }} /></div>
      )}
      <div className="row" style={{ marginTop: 12, gap: 10 }}>
        <button className="btn" disabled={busy}
          onClick={() => { void updaterApi()?.check(); }}>
          <Icon name="refresh" size={17} />بررسی به‌روزرسانی
        </button>
        {state?.status === 'downloaded' && (
          <button className="btn primary" onClick={() => setConfirmRestart(true)}>
            نصب و راه‌اندازی دوباره
          </button>
        )}
      </div>
      <p className="muted" style={{ marginTop: 12 }}>
        برنامه هنگام باز شدن نسخهٔ تازه را بررسی می‌کند، در پس‌زمینه دانلود می‌کند و
        نصب فقط با تأیید شما و راه‌اندازی دوباره انجام می‌شود؛ کار ذخیره‌نشده هرگز خودکار بسته نمی‌شود.
      </p>
      {confirmRestart && (
        <Confirm
          text="برنامه بسته و نسخهٔ تازه نصب می‌شود. اگر فاکتور یا فرم ذخیره‌نشده‌ای باز است، اول آن را ثبت کنید. ادامه می‌دهید؟"
          onYes={() => { void updaterApi()?.restart(); }}
          onClose={() => setConfirmRestart(false)}
        />
      )}
    </div>
  );
}
