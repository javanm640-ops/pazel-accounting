import { useEffect } from 'react';
import { faMoney, todayIso } from '../api';
import { newPayRow, type PayRow } from '../../shared/purchasePayments';
import { Icon, Modal } from '../ui';

// تکه‌های جدا از صفحهٔ خرید تا خود صفحه کوچک و قابل نگه‌داری بماند:
// نوع ردیف، پیش‌نویس ذخیره‌شده، صدای اسکن و چاپ برچسب قیمت.
export interface PLine {
  key: string; productId: number | null; query: string;
  qty: number; qtyText: string; // مقدار در واحد انتخابی (عدد/کیلو/بسته)
  priceRials: number; priceText: string;
  unitId?: number; receivedText: string; receivedOpen?: boolean; discountRials: number; vatRateBp: number;
  // کالای تازه‌ای که همین‌جا و بی‌صدا داخل ردیف ساخته شده؛ قیمت‌های فروشش در بخش بازشدهٔ ردیف تنظیم می‌شود.
  isNew?: boolean; storePriceText?: string; sitePriceText?: string; categoryId?: number;
}
let keySeq = 0;
export const newKey = () => 'r' + (++keySeq) + '-' + Date.now().toString(36);
export const emptyLine = (): PLine => ({
  key: newKey(), productId: null, query: '', qty: 1, qtyText: '۱',
  priceRials: 0, priceText: '', receivedText: '', discountRials: 0, vatRateBp: 0,
});
export const DRAFT_KEY = 'pazel.purchaseDraft.v1';
export const faPct = (v: number) => v.toLocaleString('fa-IR', { maximumFractionDigits: 1 }) + '٪';

// صدای ملایم اسکن موفق و صدای متفاوت بارکد ناشناخته (WebAudio، قابل قطع).
let audioCtx: AudioContext | null = null;
export function beep(kind: 'ok' | 'unknown') {
  if (localStorage.getItem('pazel.purchaseSound') === 'off') return;
  try {
    audioCtx ??= new (window.AudioContext || (window as any).webkitAudioContext)();
    const t = audioCtx.currentTime;
    const tone = (freq: number, start: number, dur: number) => {
      const o = audioCtx!.createOscillator(); const g = audioCtx!.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t + start);
      g.gain.exponentialRampToValueAtTime(0.12, t + start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + start + dur);
      o.connect(g).connect(audioCtx!.destination);
      o.start(t + start); o.stop(t + start + dur + 0.02);
    };
    if (kind === 'ok') tone(880, 0, 0.12);
    else { tone(220, 0, 0.14); tone(185, 0.17, 0.18); }
  } catch { /* صدا اختیاری است */ }
}

export interface SavedDraft {
  supplierId: number; lines: PLine[]; freight: number;
  header: { supplierInvoiceNo: string; invoiceDate: string; receivedDate: string; discount: number; note: string; attachments: string[] };
  paperText: string; payRows: PayRow[]; savedAt: string;
}
export function loadDraft(): SavedDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as any;
    if (!d.lines?.some((l: PLine) => l.productId)) return null;
    // مهاجرت پیش‌نویس قدیمی (تک‌روش پرداخت + یک پیوست) به ساختار تازه
    d.header = {
      supplierInvoiceNo: d.header?.supplierInvoiceNo ?? '', invoiceDate: d.header?.invoiceDate ?? '',
      receivedDate: d.header?.receivedDate ?? '', discount: d.header?.discount ?? 0,
      note: d.header?.note ?? '',
      attachments: d.header?.attachments ?? (d.header?.attachment ? [d.header.attachment] : []),
    };
    if (!Array.isArray(d.payRows)) {
      const m = d.payMethod;
      d.payRows = m === 'cash' || m === 'card' || m === 'cheque'
        ? [newPayRow(m, { dateIso: m === 'cheque' ? '' : todayIso() })] : [];
    }
    return d as SavedDraft;
  } catch { return null; }
}


export function LabelPrintModal({ items, onClose }: { items: any[]; onClose: () => void }) {
  useEffect(() => {
    document.body.classList.add('printing-labels');
    return () => document.body.classList.remove('printing-labels');
  }, []);
  return (
    <Modal wide title="چاپ برچسب قیمت جدید" onClose={onClose}>
      <div className="labels-print">
        {items.map((x, i) => (
          <div key={i} className="label-preview">
            <div className="brand">پازل سلامتی</div>
            <div style={{ marginTop: 6, fontWeight: 700 }}>{x.product.name}</div>
            <div className="barcode">{String(x.product.barcode ?? '0000').split('').map((d: string, j: number) =>
              <span key={j} style={{ width: 2 + (Number(d) % 3) * 2 }} />)}</div>
            <div>{x.product.barcode ?? ''}</div>
            <div style={{ fontWeight: 800 }}>{faMoney(x.suggestedStoreRials)}</div>
            <div className="muted">قیمت قبلی: {faMoney(x.product.storePriceRials)}</div>
          </div>))}
      </div>
      <p className="muted noprint" style={{ textAlign: 'center', marginTop: 10 }}>
        پیش‌نمایش برچسب است؛ قیمت فروش فقط با تأیید شما در پیشنهاد قیمت اعمال می‌شود و قالب نهایی بعد از مشخص شدن چاپگر و اندازهٔ لیبل تنظیم می‌شود.
      </p>
      <div className="row end noprint" style={{ marginTop: 12 }}>
        <button className="btn ghost" onClick={onClose}>بستن</button>
        <button className="btn primary" onClick={() => window.print()}><Icon name="print" size={17} />چاپ برچسب‌ها</button>
      </div>
    </Modal>
  );
}

