import { useEffect, useMemo, useRef, useState } from 'react';
import { api, asArray, exportPdf, faMoney, faNum, fmtInput, parseTomanToRials, readAttachment, saveAttachmentFile, todayIso, type Product, type Store } from '../api';
import { Badge, Card, CategorySelect, Confirm, Field, Icon, Modal, MoneyInput, ProductThumb } from '../ui';
import { ShamsiDatePicker } from '../ShamsiDatePicker';
import {
  derivedTerms, initialPayRows, newPayRow, paymentsSummary, supplierBalanceAfter,
  type PayMethod, type PayRow,
} from '../../shared/purchasePayments';
import { formatQty, toShamsi } from '../../shared/format';
import {
  exactBarcodeMatch, marginPct, parseFaNumber, parsePasteRows,
  computeLineAmount, parseQtyPriceShorthand, priceChange, quickCreatePrefill, reconcilePaperTotal,
  resolveSearchEnter, searchProducts,
} from '../../shared/purchaseUx';
import { PartyForm } from './PartyForm';

// ثبت فاکتور خرید فقط با کیبورد: کالا ← مقدار ← قیمت ← Enter ← ردیف بعد.
// معیار پذیرش: فاکتور ۱۰ ردیفی کالای موجود در کمتر از ۲ دقیقه بدون ماوس.
// ساخت پیش‌نویس از عکس فاکتور (OCR) فاز بعد است؛ فعلاً ورود دستی و چسباندن از اکسل.

interface PLine {
  key: string; productId: number | null; query: string;
  qty: number; qtyText: string; // مقدار در واحد انتخابی (عدد/کیلو/بسته)
  priceRials: number; priceText: string;
  unitId?: number; receivedText: string; receivedOpen?: boolean; discountRials: number; vatRateBp: number;
  // کالای تازه‌ای که همین‌جا و بی‌صدا داخل ردیف ساخته شده؛ قیمت‌های فروشش در بخش بازشدهٔ ردیف تنظیم می‌شود.
  isNew?: boolean; storePriceText?: string; sitePriceText?: string; categoryId?: number;
}
let keySeq = 0;
const newKey = () => 'r' + (++keySeq) + '-' + Date.now().toString(36);
const emptyLine = (): PLine => ({
  key: newKey(), productId: null, query: '', qty: 1, qtyText: '۱',
  priceRials: 0, priceText: '', receivedText: '', discountRials: 0, vatRateBp: 0,
});
const DRAFT_KEY = 'pazel.purchaseDraft.v1';
const faPct = (v: number) => v.toLocaleString('fa-IR', { maximumFractionDigits: 1 }) + '٪';

// صدای ملایم اسکن موفق و صدای متفاوت بارکد ناشناخته (WebAudio، قابل قطع).
let audioCtx: AudioContext | null = null;
function beep(kind: 'ok' | 'unknown') {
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

interface SavedDraft {
  supplierId: number; lines: PLine[]; freight: number;
  header: { supplierInvoiceNo: string; invoiceDate: string; receivedDate: string; discount: number; note: string; attachments: string[] };
  paperText: string; payRows: PayRow[]; savedAt: string;
}
function loadDraft(): SavedDraft | null {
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

export function PurchasePage({ s }: { s: Store }) {
  const saved = useMemo(loadDraft, []);
  const [supplierId, setSupplierId] = useState(saved?.supplierId ?? 0);
  const [lines, setLines] = useState<PLine[]>(() => {
    const ls = saved?.lines?.length ? saved.lines : [emptyLine()];
    return ls[ls.length - 1].productId ? [...ls, emptyLine()] : ls;
  });
  const [recovered, setRecovered] = useState(!!saved);
  const [freight, setFreight] = useState(saved?.freight ?? 0);
  const [header, setHeader] = useState(saved?.header ?? {
    supplierInvoiceNo: '', invoiceDate: '', receivedDate: '', discount: 0, note: '', attachments: [] as string[],
  });
  const [paperText, setPaperText] = useState(saved?.paperText ?? '');
  // پرداخت چندبخشی؛ نسیه هرگز از پیش انتخاب نیست (روش را کاربر مشخص می‌کند).
  const [payRows, setPayRows] = useState<PayRow[]>(saved?.payRows ?? []);
  const [supplierBalance, setSupplierBalance] = useState<number | null>(null);
  const [supplierQuery, setSupplierQuery] = useState('');
  const [comboOpen, setComboOpen] = useState(false);
  const [comboHl, setComboHl] = useState(0);
  const [quickOpen, setQuickOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [leaves, setLeaves] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [ux, setUx] = useState<any>({ codes: [], defaults: {}, lastInvoice: null });
  const [allCodes, setAllCodes] = useState<Record<number, string[]>>({});
  const [warnings, setWarnings] = useState<any[]>([]);
  const [drafts, setDrafts] = useState<any[]>([]);
  const [supplierForm, setSupplierForm] = useState(false);
  const [confirmDiff, setConfirmDiff] = useState(false);
  const [summary, setSummary] = useState<any>(null);
  const [labelItems, setLabelItems] = useState<any[] | null>(null);
  const [payAfter, setPayAfter] = useState<null | { amount: number; method: string }>(null);
  const [activeRow, setActiveRow] = useState<string | null>(null);
  const [catFilter, setCatFilter] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [past, setPast] = useState<PLine[][]>([]);
  const [future, setFuture] = useState<PLine[][]>([]);
  const [created, setCreated] = useState<Record<number, Product>>({});
  const refs = useRef<Record<string, { search?: HTMLInputElement | null; qty?: HTMLInputElement | null; price?: HTMLInputElement | null; store?: HTMLInputElement | null; site?: HTMLInputElement | null }>>({});
  const focusReq = useRef<{ key: string; field: 'search' | 'qty' | 'price' | 'store' | 'site' } | null>(null);
  const focusSnapshot = useRef<PLine[] | null>(null);
  const submittedRef = useRef(false);

  const products = useMemo(() => {
    const map = new Map(s.products.map(p => [p.id, p]));
    for (const p of Object.values(created)) if (!map.has(p.id)) map.set(p.id, p);
    return [...map.values()];
  }, [s.products, created]);
  const byId = (id: number | null) => products.find(p => p.id === id);
  const supplier = s.suppliers.find(x => x.id === supplierId);
  const packUnits = units.filter(u => u.base_factor > 1);
  const unitFactor = (l: PLine) => l.unitId ? Number(units.find(u => u.id === l.unitId)?.base_factor ?? 1) : 1;

  // ----- بارگذاری کمکی -----
  useEffect(() => { api().listUnits().then(setUnits).catch(() => {}); }, []);
  useEffect(() => { api().listChequeLeaves().then(setLeaves).catch(() => {}); }, [s.cheques]);
  useEffect(() => { api().listDrafts().then(setDrafts).catch(() => {}); }, [s.documents]);
  useEffect(() => {
    api().listSupplierProducts().then((rows: any[]) => {
      const map: Record<number, string[]> = {};
      for (const r of rows) if (r.supplier_code) (map[r.product_id] ??= []).push(r.supplier_code);
      setAllCodes(map);
    }).catch(() => {});
  }, [s.products]);
  useEffect(() => { // بستن منوی شروع سریع با کلیک بیرون
    if (!quickOpen) return;
    const onDoc = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.menu-wrap')) setQuickOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [quickOpen]);
  useEffect(() => { // نام تأمین‌کنندهٔ پیش‌نویس بازیابی‌شده در کمبوباکس
    if (supplierId && !supplierQuery) {
      const sup = s.suppliers.find(x => x.id === supplierId);
      if (sup) setSupplierQuery(sup.name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierId, s.suppliers]);
  useEffect(() => { // ماندهٔ فعلی تأمین‌کننده برای «قبل ← بعد از این فاکتور»
    if (!supplierId) { setSupplierBalance(null); return; }
    api().partyBalance('supplier', supplierId).then((v: number) => setSupplierBalance(Number(v) || 0)).catch(() => setSupplierBalance(null));
  }, [supplierId, s.documents]);
  useEffect(() => { // پیش‌نمایش پیوست‌های بازیابی‌شده از پوشهٔ دادهٔ برنامه
    for (const path of header.attachments) {
      if (!previews[path]) readAttachment(path).then(url => setPreviews(prev => ({ ...prev, [path]: url }))).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [header.attachments.join('|')]);
  useEffect(() => {
    if (!supplierId) { setUx({ codes: [], defaults: {}, lastInvoice: null }); return; }
    api().purchaseUxData(supplierId).then((d: any) => setUx({ codes: asArray(d?.codes), defaults: d?.defaults ?? {}, lastInvoice: d?.lastInvoice ?? null })).catch(() => {});
  }, [supplierId, s.documents]);

  // ----- ذخیرهٔ خودکار پیش‌نویس و بازیابی بعد از بسته شدن ناگهانی -----
  useEffect(() => {
    if (submittedRef.current) return;
    const t = setTimeout(() => {
      if (!lines.some(l => l.productId)) { localStorage.removeItem(DRAFT_KEY); return; }
      const d: SavedDraft = {
        supplierId, lines, freight, header, paperText, payRows, savedAt: new Date().toISOString(),
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    }, 400);
    return () => clearTimeout(t);
  }, [supplierId, lines, freight, header, paperText, payRows]);

  // ----- فوکوس برنامه‌ریزی‌شده بعد از رندر -----
  useEffect(() => {
    const req = focusReq.current;
    if (!req || supplierForm) return; // تا پنجره بسته نشده فوکوس را نگه دار
    const el = refs.current[req.key]?.[req.field];
    if (el) {
      el.focus(); el.select();
      if (document.activeElement === el) focusReq.current = null;
    }
  }, [lines, supplierForm]);
  useEffect(() => { // فوکوس اولیه روی جستجوی ردیف اول
    const first = lines[0];
    if (first) { const el = refs.current[first.key]?.search; el?.focus(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const searchable = useMemo(() => products
    .filter(p => !catFilter || p.categoryId === catFilter)
    .map(p => ({ ...p, supplierCodes: allCodes[p.id] ?? [] })), [products, allCodes, catFilter]);

  // ----- محاسبات ردیف و جمع‌ها (آینهٔ محاسبهٔ سرویس) -----
  const qtyBase = (l: PLine) => {
    const p = byId(l.productId); if (!p) return 0;
    if (l.unitId) return Math.round(l.qty * unitFactor(l));
    return p.unit === 'weight' ? Math.round(l.qty * 1000) : Math.round(l.qty);
  };
  const receivedBase = (l: PLine) => {
    const p = byId(l.productId); if (!p || l.receivedText.trim() === '') return qtyBase(l);
    const v = parseFaNumber(l.receivedText);
    return p.unit === 'weight' && !l.unitId ? Math.round(v * 1000) : Math.round(v * (l.unitId ? unitFactor(l) : 1));
  };
  // محاسبهٔ زنده از متن خام فیلدها با هر کلید؛ میان‌بر مقدار*قیمت هم همان لحظه.
  const liveLine = (l: PLine) => computeLineAmount({
    qtyText: l.qtyText, priceText: l.priceText, qty: l.qty, priceRials: l.priceRials,
    discountRials: l.discountRials, vatRateBp: l.vatRateBp,
  });
  const lineGross = (l: PLine) => {
    const gross = liveLine(l).grossRials;
    const qb = qtyBase(l);
    if (!byId(l.productId) || !qb) return gross;
    return Math.round((gross * receivedBase(l)) / qb); // مغایرت دریافتی روی مبلغ اثر می‌گذارد
  };
  const lineVat = (l: PLine) => Math.round((Math.max(0, lineGross(l) - l.discountRials) * l.vatRateBp) / 10000);
  const lineAmount = (l: PLine) => Math.max(0, lineGross(l) - l.discountRials) + lineVat(l);
  const filled = lines.filter(l => l.productId);
  const displayLines = lines.filter(l => l.productId || lineAmount(l) > 0);
  const gross = displayLines.reduce((a, l) => a + Math.max(0, lineGross(l) - l.discountRials), 0);
  const vatTotal = displayLines.reduce((a, l) => a + lineVat(l), 0);
  const total = gross - header.discount + freight + vatTotal;
  const rec = reconcilePaperTotal(total, paperText);
  const paySum = paymentsSummary(payRows, total);
  const credit = paySum.remainingRials; // ماندهٔ تعیین‌تکلیف‌نشده (منفی = پرداخت اضافه)
  const increasedCount = filled.filter(l => { const prev = defaultFor(byId(l.productId)!).prevRials; return prev > 0 && l.priceRials > prev; }).length;
  const margins = filled.filter(l => l.priceRials > 0).map(l => {
    const p = byId(l.productId)!;
    return marginPct(p.storePriceRials, l.unitId ? l.priceRials / unitFactor(l) : l.priceRials);
  });
  const avgMargin = margins.length ? margins.reduce((a, b) => a + b, 0) / margins.length : 0;

  useEffect(() => {
    const ls = filled.filter(l => !l.unitId && l.priceRials > 0)
      .map(l => ({ productId: l.productId!, qty: qtyBase(l), unitPriceRials: l.priceRials }));
    if (!ls.length) { setWarnings([]); return; }
    api().checkPurchasePrices(ls).then((w: any[]) => setWarnings(w.filter(x => x.warn))).catch(() => setWarnings([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(filled.map(l => [l.productId, l.priceRials, l.unitId]))]);

  // ----- Undo/Redo ردیف‌ها -----
  const clone = (ls: PLine[]) => ls.map(l => ({ ...l }));
  function pushHistory(prev: PLine[]) {
    setPast(p => [...p.slice(-49), clone(prev)]);
    setFuture([]);
  }
  function undo() {
    setPast(p => {
      if (!p.length) return p;
      const prev = p[p.length - 1];
      setFuture(f => [clone(lines), ...f].slice(0, 50));
      setLines(clone(prev));
      return p.slice(0, -1);
    });
  }
  function redo() {
    setFuture(f => {
      if (!f.length) return f;
      setPast(p => [...p.slice(-49), clone(lines)]);
      setLines(clone(f[0]));
      return f.slice(1);
    });
  }
  const withTrailing = (ls: PLine[]) => (ls.length && !ls[ls.length - 1].productId ? ls : [...ls, emptyLine()]);
  function setLinesH(next: PLine[]) { pushHistory(lines); setLines(withTrailing(next)); }
  function patchLine(key: string, patch: Partial<PLine>) {
    setLines(ls => withTrailing(ls.map(l => l.key === key ? { ...l, ...patch } : l)));
  }
  function focusField(key: string, field: 'search' | 'qty' | 'price' | 'store' | 'site') {
    focusReq.current = { key, field };
    // بعد از رندر بعدی (مثلاً بسته شدن پنجرهٔ ساخت کالا) فوکوس را بنشان؛
    // اگر همان لحظه نشد، اثر بالا با تغییر lines/productForm دوباره تلاش می‌کند.
    requestAnimationFrame(() => {
      const req = focusReq.current;
      if (!req || req.key !== key || req.field !== field) return;
      const el = refs.current[key]?.[field];
      if (el) {
        el.focus(); el.select();
        if (document.activeElement === el) focusReq.current = null;
      }
    });
  }

  // ----- قیمت و واحد پیش‌فرض: آخرین خرید همان کالا از همان تأمین‌کننده -----
  function defaultFor(p: Product): { priceRials: number; unitId?: number; prevRials: number } {
    const d = ux.defaults?.[p.id];
    if (d?.unitPriceRials > 0) return { priceRials: d.unitPriceRials, unitId: d.unitId ?? undefined, prevRials: d.unitPriceRials };
    const code = (ux.codes ?? []).find((c: any) => c.product_id === p.id);
    if (code?.last_price_rials > 0) return { priceRials: code.last_price_rials, prevRials: code.last_price_rials };
    if (p.purchasePriceRials > 0) return { priceRials: p.purchasePriceRials, prevRials: p.purchasePriceRials };
    const avg = p.avgCostScaled ? Math.round(p.avgCostScaled / 10000 * (p.unit === 'weight' ? 1000 : 1)) : 0;
    return { priceRials: avg, prevRials: 0 };
  }
  function pickProduct(rowKey: string, p: Product, scanned: boolean) {
    const def = defaultFor(p);
    const existing = lines.find(l => l.productId === p.id && l.key !== rowKey);
    beep('ok');
    if (existing) { // همان کالا دوباره اسکن شد: مقدارش یکی زیاد و فوکوس روی مقدارش
      const step = p.unit === 'weight' && !existing.unitId ? 1 : 1;
      const qty = existing.qty + step;
      patchLine(existing.key, { qty, qtyText: qty.toLocaleString('fa-IR', { maximumFractionDigits: 3 }) });
      patchLine(rowKey, { query: '' });
      focusField(existing.key, 'qty');
      return;
    }
    patchLine(rowKey, {
      productId: p.id, query: p.name, unitId: def.unitId,
      priceRials: def.priceRials, priceText: fmtInput(def.priceRials),
      vatRateBp: p.vatRateBp ?? 0, isNew: false,
      storePriceText: fmtInput(p.storePriceRials), sitePriceText: fmtInput(p.sitePriceRials),
      qty: 1, qtyText: '۱',
    });
    setHighlight(0);
    focusField(rowKey, 'qty');
    void scanned;
  }
  // کالای ناشناس در فاکتور خرید یعنی کالای جدید؛ سیستم خودش می‌فهمد و بی‌هیچ پیام و پنجره‌ای
  // همان‌جا داخل ردیف می‌سازدش. قیمت فروش حضوری و سایت در بخش بازشدهٔ همان ردیف تنظیم می‌شود.
  async function createInlineProduct(rowKey: string, query: string, categoryId?: number) {
    const pre = quickCreatePrefill(query);
    if (!pre.name && !pre.barcode) return;
    // محافظ تکراری نامحسوس: نام دقیقِ موجود یعنی همان کالا، نه کالای دوم.
    if (pre.name) {
      const norm = (x: string) => x.trim().replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ');
      const dup = products.find(x => norm(x.name) === norm(pre.name));
      if (dup) { pickProduct(rowKey, dup, false); return; }
    }
    const chosenCat = categoryId || catFilter;
    if (!chosenCat) { // دسته اجباری است: ردیف باز می‌شود تا کاربر دسته را همان‌جا انتخاب کند
      patchLine(rowKey, { isNew: true, query: pre.name || pre.barcode, qty: 1, qtyText: '۱',
        priceRials: 0, priceText: '', storePriceText: '', sitePriceText: '' });
      s.toast('کالای تازه است؛ دسته‌بندی‌اش را در ردیف بازشده انتخاب کنید', 'err');
      return;
    }
    try {
      const created = await api().createProduct({
        name: pre.name || pre.barcode, barcode: pre.barcode || null, unit: 'count', categoryId: chosenCat,
        purchasePriceRials: 0, storePriceRials: 0, sitePriceRials: 0, minStock: 2,
        preferredSupplierId: supplierId || null,
      });
      setCreated(c => ({ ...c, [created.id]: created }));
      beep('ok');
      patchLine(rowKey, {
        productId: created.id, query: created.name, isNew: true,
        qty: 1, qtyText: '۱', priceRials: 0, priceText: '', vatRateBp: 0,
        storePriceText: '', sitePriceText: '', categoryId: chosenCat,
      });
      setHighlight(0);
      focusField(rowKey, 'qty');
    } catch (e: any) {
      s.toast(e?.message ?? 'ساخت کالا ممکن نشد', 'err');
    }
  }
  // ذخیرهٔ قیمت‌های فروش کالای تازه (و نام/واحد) روی خود کالا، بی‌صدا.
  async function saveNewProductFields(l: PLine, patch: Partial<PLine> & { name?: string; unit?: string }) {
    const p = byId(l.productId); if (!p) return;
    const store = parseTomanToRials(patch.storePriceText ?? l.storePriceText ?? '');
    const site = parseTomanToRials(patch.sitePriceText ?? l.sitePriceText ?? '');
    try {
      const updated = await api().updateProduct(p.id, {
        name: (patch.name ?? p.name).trim() || p.name, barcode: p.barcode,
        unit: patch.unit ?? p.unit, storePriceRials: store, sitePriceRials: site,
        minStock: p.minStock, taxId: p.taxId, vatRateBp: p.vatRateBp, categoryId: p.categoryId ?? undefined, category: p.category,
        purchasePriceRials: l.priceRials || p.purchasePriceRials,
        preferredSupplierId: p.preferredSupplierId ?? (supplierId || null),
        safetyStock: p.safetyStock, priceAlertThresholdBp: p.priceAlertThresholdBp,
      });
      setCreated(c => ({ ...c, [updated.id]: updated }));
    } catch (e: any) { s.toast(e?.message ?? 'ذخیرهٔ قیمت کالا ممکن نشد', 'err'); }
  }
  function onSearchKey(l: PLine, e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return; // تایپ در حال ترکیب را Enter حساب نکن
    const matches = searchProducts(searchable, l.query, 8);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      // آخرین گزینهٔ فهرست «ساخت کالای جدید» است (highlight برابر تعداد نتایج).
      const max = l.query.trim() ? matches.length : Math.max(0, matches.length - 1);
      setHighlight(h => Math.max(0, Math.min(max, h + (e.key === 'ArrowDown' ? 1 : -1))));
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const res = resolveSearchEnter(searchable, l.query, highlight, e.shiftKey);
    if (res.action === 'pick') pickProduct(l.key, res.product, true);
    else if (res.action === 'create') void createInlineProduct(l.key, l.query); // کالای جدید: بی‌صدا داخل همان ردیف ساخته می‌شود
  }
  function applyShorthand(l: PLine, text: string): boolean {
    const sh = parseQtyPriceShorthand(text);
    if (!sh) return false;
    patchLine(l.key, {
      qty: sh.qty, qtyText: sh.qty.toLocaleString('fa-IR', { maximumFractionDigits: 3 }),
      priceRials: sh.priceRials, priceText: fmtInput(sh.priceRials),
    });
    return true;
  }
  function nextRowAfter(key: string) {
    const idx = lines.findIndex(l => l.key === key);
    const next = lines[idx + 1] ?? emptyLine();
    if (!lines[idx + 1]) setLines(ls => [...ls, next]);
    focusField(next.key, 'search');
  }
  function deleteRow(key: string) {
    const rest = lines.filter(l => l.key !== key);
    setLinesH(rest.length ? rest : [emptyLine()]);
    s.toast('ردیف حذف شد؛ با Ctrl+Z برمی‌گردد');
    const idx = lines.findIndex(l => l.key === key);
    const target = rest[Math.min(idx, rest.length - 1)];
    if (target) focusField(target.key, 'search');
  }

  // ----- کپی از آخرین فاکتور و ساخت از کمبود موجودی -----
  function copyLastInvoice() {
    const inv = ux.lastInvoice;
    if (!inv?.lines?.length) { s.toast('برای این تأمین‌کننده فاکتور خرید قبلی نیست', 'err'); return; }
    const rows: PLine[] = asArray(inv.lines).filter((x: any) => byId(x.product_id)).map((x: any) => {
      const p = byId(x.product_id)!;
      const qty = x.unit_id ? Math.max(1, Math.round((x.invoiced_qty ?? x.qty) / (units.find(u => u.id === x.unit_id)?.base_factor ?? 1)))
        : p.unit === 'weight' ? (x.invoiced_qty ?? x.qty) / 1000 : (x.invoiced_qty ?? x.qty);
      return {
        ...emptyLine(), productId: p.id, query: p.name, qty,
        qtyText: qty.toLocaleString('fa-IR', { maximumFractionDigits: 3 }),
        priceRials: x.unit_price_rials, priceText: fmtInput(x.unit_price_rials),
        unitId: x.unit_id ?? undefined, discountRials: 0, vatRateBp: x.vat_rate_bp ?? p.vatRateBp ?? 0,
      };
    });
    setLinesH(rows);
    s.toast(`از آخرین فاکتور این تأمین‌کننده (سند ${faNum(inv.doc_number)}) کپی شد`);
    if (rows[0]) focusField(rows[0].key, 'qty');
  }
  async function buildFromShortage() {
    const sug: any[] = await api().reorderSuggestions().catch(() => []);
    const rows: PLine[] = [];
    for (const r of sug) {
      const p = byId(r.productId); if (!p) continue;
      if (filled.some(l => l.productId === p.id)) continue;
      const def = defaultFor(p);
      const qty = p.unit === 'weight' ? r.suggestedQty / 1000 : r.suggestedQty;
      rows.push({
        ...emptyLine(), productId: p.id, query: p.name, qty,
        qtyText: qty.toLocaleString('fa-IR', { maximumFractionDigits: 3 }),
        priceRials: def.priceRials || r.lastPurchasePriceRials || 0,
        priceText: fmtInput(def.priceRials || r.lastPurchasePriceRials || 0),
        vatRateBp: p.vatRateBp ?? 0,
      });
    }
    if (!rows.length) { s.toast('کالای زیر حداقل موجودی برای افزودن نیست', 'err'); return; }
    setLinesH([...filled, ...rows]);
    s.toast(`${faNum(rows.length)} کالای کم‌موجودی با مقدار پیشنهادی اضافه شد`);
    focusField(rows[0].key, 'qty');
  }

  // ----- چسباندن از اکسل/کلیپ‌بورد -----
  function onPaste(e: React.ClipboardEvent) {
    const text = e.clipboardData.getData('text');
    if (!text || (!text.includes('\t') && !text.includes('\n'))) return;
    e.preventDefault();
    pasteText(text);
  }
  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) { s.toast('کلیپ‌بورد خالی است؛ از اکسل کپی کنید و دوباره بزنید', 'err'); return; }
      pasteText(text);
    } catch { s.toast('خواندن کلیپ‌بورد ممکن نشد؛ روی جدول Ctrl+V بزنید', 'err'); }
  }
  function pasteText(text: string) {
    const parsed = parsePasteRows(text);
    if (!parsed.length) return;
    const next = clone(filled);
    const unmatched: string[] = [];
    let added = 0;
    for (const r of parsed) {
      const p = exactBarcodeMatch(searchable, r.key) ?? searchProducts(searchable, r.key, 1)[0];
      if (!p) { unmatched.push(r.key); continue; }
      const def = defaultFor(p);
      const price = r.priceRials || def.priceRials;
      const ex = next.find(l => l.productId === p.id);
      if (ex) {
        ex.qty += r.qty;
        ex.qtyText = ex.qty.toLocaleString('fa-IR', { maximumFractionDigits: 3 });
        if (r.priceRials) { ex.priceRials = price; ex.priceText = fmtInput(price); }
      } else {
        next.push({
          ...emptyLine(), productId: p.id, query: p.name, qty: r.qty,
          qtyText: r.qty.toLocaleString('fa-IR', { maximumFractionDigits: 3 }),
          priceRials: price, priceText: fmtInput(price), vatRateBp: p.vatRateBp ?? 0,
        });
      }
      added++;
    }
    if (added) { setLinesH(next); beep('ok'); }
    s.toast(unmatched.length
      ? `${faNum(added)} ردیف چسبانده شد؛ پیدا نشد: ${unmatched.slice(0, 4).join('، ')}`
      : `${faNum(added)} ردیف از کلیپ‌بورد اضافه شد`, unmatched.length ? 'err' : 'ok');
  }

  const cashBoxes = s.banks.filter(b => b.kind === 'cash');
  const bankAccounts = s.banks.filter(b => b.kind === 'bank');
  function defaultSource(method: PayMethod): number {
    return method === 'cash' ? (cashBoxes[0]?.id ?? 0) : method === 'credit' ? 0 : (bankAccounts[0]?.id ?? 0);
  }
  function pickSupplier(id: number, termsOverride?: string) {
    setSupplierId(id);
    setComboOpen(false);
    const sup = s.suppliers.find(x => x.id === id);
    setSupplierQuery(sup?.name ?? '');
    // پیش‌فرض از شرایط تأمین‌کننده؛ نسیه هرگز از پیش انتخاب نیست.
    setPayRows(initialPayRows(termsOverride ?? sup?.payment_terms, {
      cashBoxId: cashBoxes[0]?.id, bankAccountId: bankAccounts[0]?.id, todayIso: todayIso(),
    }));
    const first = lines.find(l => !l.productId) ?? lines[0];
    if (first) focusField(first.key, 'search');
  }
  function addPayRow(method: PayMethod) {
    setPayRows(rows => [...rows, newPayRow(method, {
      bankAccountId: defaultSource(method),
      dateIso: method === 'cash' || method === 'card' ? todayIso() : '',
    })]);
  }
  function patchPayRow(key: string, patch: Partial<PayRow>) {
    setPayRows(rows => rows.map(r => r.key === key ? { ...r, ...patch } : r));
  }
  // ----- پیوست تصویر فاکتور: کشیدن‌ورها کردن روی کل صفحه -----
  async function addAttachmentFiles(files: FileList | File[]) {
    const imgs = [...files].filter(f => f.type.startsWith('image/') || f.type === 'application/pdf');
    if (!imgs.length) { s.toast('فقط تصویر یا PDF فاکتور را رها کنید', 'err'); return; }
    for (const f of imgs) {
      try {
        const saved = await saveAttachmentFile(f);
        setPreviews(prev => ({ ...prev, [saved.path]: saved.dataUrl }));
        setHeader(h => ({ ...h, attachments: [...h.attachments, saved.path] }));
      } catch (e: any) { s.toast(e.message, 'err'); }
    }
    setDetailsOpen(true);
    s.toast(`${faNum(imgs.length)} تصویر فاکتور پیوست شد`);
  }

  // ----- ثبت نهایی -----
  function validate(): string | null {
    if (!supplierId) return 'اول تأمین‌کننده را انتخاب کنید';
    if (lines.some(l => l.isNew && !l.productId)) return 'برای کالای تازه دسته‌بندی را انتخاب کنید';
    if (!filled.length) return 'حداقل یک کالا به فاکتور اضافه کنید';
    if (filled.some(l => !(l.qty > 0))) return 'مقدار همهٔ ردیف‌ها باید مثبت باشد';
    if (filled.some(l => !(l.priceRials > 0))) return 'قیمت خرید همهٔ ردیف‌ها را وارد کنید';
    if (!payRows.length) return 'روش پرداخت را مشخص کنید';
    if (paySum.overpay) return 'جمع پرداخت‌ها از مبلغ خرید بیشتر است';
    if (paySum.remainingRials > 0) return `ماندهٔ ${faMoney(paySum.remainingRials)} تعیین تکلیف نشده؛ ردیف نسیه، چک یا پرداخت اضافه کنید`;
    for (const [i, r] of payRows.entries()) {
      if (!(paySum.amounts[i] > 0)) return 'مبلغ همهٔ ردیف‌های پرداخت باید مثبت باشد';
      if (r.method === 'cash' && !r.bankAccountId) return 'صندوق پرداخت نقدی را انتخاب کنید';
      if (r.method === 'card' && !r.bankAccountId) return 'حساب بانکی ما برای کارت‌به‌کارت/واریز را انتخاب کنید';
      if (r.method === 'cheque') {
        if (!r.bankAccountId) return 'حساب بانکی چک را انتخاب کنید';
        if (!r.chequeNumber.trim() && !r.leafId) return 'برگ چک یا شماره چک را مشخص کنید';
        if (!r.dateIso) return 'تاریخ سررسید چک را وارد کنید';
      }
      if (r.method === 'credit' && !r.dateIso) return 'سررسید نسیه را مشخص کنید';
    }
    return null;
  }
  async function submit() {
    const strayIdx = lines.findIndex(l => !l.productId && l.query.trim());
    if (strayIdx >= 0) { // ردیف نیمه‌کاره بی‌صدا حذف نمی‌شود
      s.toast(`ردیف ${faNum(strayIdx + 1)} هنوز کالا ندارد؛ Enter بزن تا ساخته شود یا متنش را پاک کن`, 'err');
      focusField(lines[strayIdx].key, 'search');
      return;
    }
    const err = validate();
    if (err) { s.toast(err, 'err'); return; }
    for (const l of filled.filter(x => x.isNew)) await saveNewProductFields(l, {});
    if (rec.entered && !rec.matched) { setConfirmDiff(true); return; }
    await doSubmit();
  }
  async function doSubmit() {
    setConfirmDiff(false);
    const before = filled.map(l => {
      const p = byId(l.productId)!;
      const prev = defaultFor(p).prevRials;
      const costPerSale = l.unitId ? l.priceRials / unitFactor(l) : l.priceRials;
      return { p, prev, price: l.priceRials, margin: marginPct(p.storePriceRials, costPerSale) };
    });
    const creditRow = payRows.find(r => r.method === 'credit');
    const payload = {
      supplierId, freightRials: freight, note: header.note.trim() || undefined,
      supplierInvoiceNo: header.supplierInvoiceNo.trim() || undefined,
      invoiceDateIso: header.invoiceDate || undefined, receivedDateIso: header.receivedDate || undefined,
      dueDateIso: creditRow?.dateIso || undefined, discountAmountRials: header.discount,
      attachmentPaths: header.attachments.length ? header.attachments : undefined,
      paymentTerms: derivedTerms(payRows),
      lines: filled.map(l => ({
        productId: l.productId!, qty: l.unitId ? Math.round(l.qty) : qtyBase(l), unitId: l.unitId,
        receivedQty: l.receivedText.trim() === '' ? undefined : receivedBase(l),
        discountRials: l.discountRials, vatRateBp: l.vatRateBp, unitPriceRials: l.priceRials,
        supplierCode: (ux.codes ?? []).find((c: any) => c.product_id === l.productId)?.supplier_code ?? undefined,
      })),
      // هر ردیف پرداخت جدا ثبت و به همین فاکتور تخصیص می‌یابد؛ چک‌ها هم به ماژول چک وصل‌اند.
      payments: payRows.flatMap((r, i) => r.method === 'cash' || r.method === 'card' ? [{
        method: r.method === 'cash' ? 'cash' : 'card_to_card',
        amountRials: paySum.amounts[i], bankAccountId: r.bankAccountId || undefined,
        dateIso: r.dateIso || undefined,
      }] : []),
      cheques: payRows.flatMap((r, i) => r.method === 'cheque' ? [{
        bankAccountId: r.bankAccountId, chequeNumber: r.chequeNumber, leafId: r.leafId || undefined,
        dueDateIso: r.dateIso, amountRials: paySum.amounts[i], sayadId: r.sayad || undefined,
      }] : []),
    };
    const id = await s.act(() => api().postPurchase(payload), 'فاکتور خرید ثبت شد');
    if (!id) return;
    const doc = await api().getDocument(id).catch(() => null);
    submittedRef.current = true;
    localStorage.removeItem(DRAFT_KEY);
    setSummary({
      doc, docId: id, supplierId, totalRials: total, creditRemaining: paySum.creditRials,
      items: before.length,
      increases: before.filter(x => x.prev > 0 && x.price > x.prev),
      lowMargin: before.filter(x => x.margin < 15),
      changed: before.filter(x => x.prev > 0 && x.price !== x.prev).map(x => ({
        product: x.p, prev: x.prev, price: x.price,
        suggestedStoreRials: Math.round(x.p.storePriceRials * x.price / x.prev),
      })),
    });
    setLines([emptyLine()]); setPast([]); setFuture([]);
    setFreight(0); setPaperText(''); setRecovered(false);
    setHeader({ supplierInvoiceNo: '', invoiceDate: '', receivedDate: '', discount: 0, note: '', attachments: [] });
    // برای فاکتور بعدی همان تأمین‌کننده: پیش‌فرض پرداخت از شرایط او (نسیه از پیش انتخاب نیست)
    setPayRows(initialPayRows(supplier?.payment_terms, {
      cashBoxId: cashBoxes[0]?.id, bankAccountId: bankAccounts[0]?.id, todayIso: todayIso(),
    }));
    setTimeout(() => { submittedRef.current = false; }, 600);
  }
  async function saveServerDraft() {
    if (!supplierId || !filled.length) { s.toast('برای پیش‌نویس، تأمین‌کننده و حداقل یک کالا لازم است', 'err'); return; }
    await s.act(() => api().createDraft('purchase', {
      supplierId, freightRials: freight, supplierInvoiceNo: header.supplierInvoiceNo.trim() || undefined,
      discountAmountRials: header.discount,
      lines: filled.map(l => ({
        productId: l.productId!, qty: l.unitId ? Math.round(l.qty) : qtyBase(l), unitId: l.unitId,
        receivedQty: l.receivedText.trim() === '' ? undefined : receivedBase(l),
        discountRials: l.discountRials, vatRateBp: l.vatRateBp, unitPriceRials: l.priceRials,
      })),
    }), 'پیش‌نویس ذخیره شد؛ اثر موجودی و حساب ندارد');
  }
  function discardRecovered() {
    localStorage.removeItem(DRAFT_KEY);
    setRecovered(false);
    setLinesH([emptyLine()]);
    setSupplierId(0); setSupplierQuery(''); setPayRows([]); setFreight(0); setPaperText('');
    setHeader({ supplierInvoiceNo: '', invoiceDate: '', receivedDate: '', discount: 0, note: '', attachments: [] });
  }

  // ----- میان‌برهای صفحه -----
  function onPageKey(e: React.KeyboardEvent) {
    if (supplierForm || labelItems || payAfter || confirmDiff) return; // میان‌بر صفحه داخل پنجره‌ها کار نمی‌کند
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void submit(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
      e.preventDefault(); redo(); return;
    }
    if (e.key === 'F2') {
      e.preventDefault();
      const target = lines.find(l => l.key === activeRow && !l.productId) ?? lines.find(l => !l.productId) ?? lines[lines.length - 1];
      if (target) focusField(target.key, 'search');
    }
  }
  const submitReason = validate();
  const detailCount = (header.receivedDate ? 1 : 0) + (header.note.trim() ? 1 : 0) + header.attachments.length;
  const comboMatches = s.suppliers.filter(x => x.active !== 0
    && (!supplierQuery.trim() || x.name.includes(supplierQuery.trim()))).slice(0, 8);

  return (
    <div className={`purchase-page ${dragOver ? 'drag-over' : ''}`} onKeyDown={onPageKey} onPaste={onPaste}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={e => { e.preventDefault(); setDragOver(false); void addAttachmentFiles(e.dataTransfer.files); }}>
      {dragOver && <div className="drop-overlay"><Icon name="image" size={34} />تصویر فاکتور را رها کنید تا پیوست شود</div>}
      <div className="recent-purchases">
        <button className="btn ghost" onClick={() => s.go('purchase-invoices')}>لیست فاکتورهای خرید</button>
        <span className="muted">۵ فاکتور آخر:</span>
        {s.documents.filter((d: any) => d.doc_type === 'purchase' && d.status !== 'draft').slice(0, 5).map((d: any) => (
          <button key={d.id} className="btn ghost" title="مشاهده فاکتور" onClick={() => s.showConfirm?.(d.id)}>
            شماره {faNum(d.doc_number)} — {s.suppliers.find((x: any) => x.id === d.party_id)?.name ?? '—'} — {faMoney(d.total_rials)}
            {d.status === 'void' || d.status === 'reversed' ? ' (ابطال‌شده)' : ''}
          </button>))}
        {!s.documents.some((d: any) => d.doc_type === 'purchase') && <span className="muted">هنوز فاکتور خریدی ثبت نشده است</span>}
      </div>
      {recovered && (
        <div className="alert-strip">
          <Icon name="alert" size={17} />
          <span>پیش‌نویس ذخیره‌شدهٔ قبلی بازیابی شد{saved?.savedAt ? ` (${toShamsi(saved.savedAt.slice(0, 10))})` : ''}؛ ادامه بدهید یا دورش بیندازید.</span>
          <button className="btn ghost" onClick={() => setRecovered(false)}>ادامهٔ همین فاکتور</button>
          <button className="btn ghost danger" onClick={discardRecovered}>دور انداختن پیش‌نویس</button>
        </div>)}
      {summary && (
        <Card title={`فاکتور خرید شماره ${faNum(summary.doc?.doc_number ?? summary.docId)} از تأمین‌کننده ${s.suppliers.find(x => x.id === summary.supplierId)?.name ?? ''} ثبت شد`} icon="check"
          action={<button className="icon-btn" aria-label="بستن خلاصه" onClick={() => setSummary(null)}><Icon name="x" size={16} /></button>}>
          <div className="row" style={{ alignItems: 'center' }}>
            <Badge kind="ok">{faNum(summary.items)} کالا</Badge>
            <Badge kind={summary.increases.length ? 'bad' : 'ok'}>{faNum(summary.increases.length)} افزایش قیمت</Badge>
            <Badge kind={summary.lowMargin.length ? 'warn' : 'ok'}>{faNum(summary.lowMargin.length)} کالای کم‌حاشیه</Badge>
            <span>جمع فاکتور: <strong>{faMoney(summary.totalRials)}</strong></span>
            {summary.creditRemaining > 0 && <Badge kind="warn">مانده بدهی: {faMoney(summary.creditRemaining)}</Badge>}
          </div>
          {summary.lowMargin.length > 0 && <p className="muted" style={{ marginTop: 8 }}>
            کم‌حاشیه‌ها: {asArray(summary.lowMargin).map((x: any) => `${x.p.name} (${faPct(x.margin)})`).join('، ')}</p>}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn" disabled={!summary.changed.length}
              onClick={() => setLabelItems(summary.changed)}>
              <Icon name="print" size={16} />چاپ برچسب قیمت جدید{summary.changed.length ? ` (${faNum(summary.changed.length)})` : ''}</button>
            <button className="btn" disabled={summary.creditRemaining <= 0}
              onClick={() => setPayAfter({ amount: summary.creditRemaining, method: 'card_to_card' })}>
              <Icon name="wallet" size={16} />ثبت پرداخت{summary.creditRemaining <= 0 ? ' (تسویه شده)' : ''}</button>
            <button className="btn ghost" onClick={() => void exportPdf('pazel-purchase-receipt').then(p => p && s.toast('PDF رسید ذخیره شد')).catch((e: any) => s.toast(e.message, 'err'))}><Icon name="print" size={16} />PDF رسید دریافت</button>
            <button className="btn" onClick={() => s.showConfirm?.(summary.docId)}><Icon name="eye" size={16} />مشاهده فاکتور</button>
            <button className="btn" onClick={() => setSummary(null)}><Icon name="plus" size={16} />فاکتور جدید</button>
            <button className="btn" onClick={() => s.go('purchase-invoices')}>لیست فاکتورهای خرید</button>
          </div>
          {summary.doc && <div className="table-wrap" style={{ marginTop: 12 }}><table className="table">
            <thead><tr><th>کالا</th><th>دریافتی</th><th>مبلغ</th></tr></thead>
            <tbody>{(summary.doc.lines ?? []).map((l: any) => <tr key={l.id}><td>{l.product_name}</td>
              <td>{formatQty(l.received_qty ?? l.qty, l.unit)}</td><td>{faMoney(l.net_rials)}</td></tr>)}</tbody>
          </table></div>}
        </Card>)}

      {/* سربرگ فشرده: یک ردیف اصلی + خط خلاصهٔ تأمین‌کننده (بسته ≤ حدود ۱۴۰px) */}
      <section className="glass card purchase-head">
        <div className="purchase-head-row">
          <div className="field supplier-combo">
            <span>تأمین‌کننده</span>
            <div className="combo-wrap">
              <input className="input" dir="auto" placeholder="نام تأمین‌کننده را بنویسید…"
                value={supplierQuery} aria-label="تأمین‌کننده"
                onFocus={e => { setComboOpen(true); setComboHl(0); e.target.select(); }}
                onBlur={() => setTimeout(() => setComboOpen(false), 150)}
                onChange={e => { setSupplierQuery(e.target.value); setComboOpen(true); setComboHl(0); if (supplierId) { setSupplierId(0); setPayRows([]); } }}
                onKeyDown={e => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault(); setComboOpen(true);
                    setComboHl(h => Math.max(0, Math.min(comboMatches.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))));
                  } else if (e.key === 'Enter' && comboOpen && comboMatches[comboHl]) {
                    e.preventDefault(); pickSupplier(comboMatches[comboHl].id);
                  } else if (e.key === 'Escape') setComboOpen(false);
                }} />
              <button className="btn combo-plus" title="تأمین‌کننده جدید (نام + تلفن)" aria-label="تأمین‌کننده جدید"
                onClick={() => setSupplierForm(true)}><Icon name="plus" size={17} /></button>
              {comboOpen && (
                <div className="suggest-box combo-list">
                  {comboMatches.map((x, i) => (
                    <button key={x.id} className={`suggest-item ${i === comboHl ? 'hl' : ''}`}
                      onMouseDown={e => { e.preventDefault(); pickSupplier(x.id); }}>
                      <span>{x.name}</span>
                      <span className="muted">{x.payment_terms === 'credit' ? 'نسیه' : x.payment_terms === 'cheque' ? 'چک' : 'نقدی'}</span>
                    </button>))}
                  {!comboMatches.length && <span className="muted" style={{ padding: '6px 10px' }}>پیدا نشد؛ با دکمهٔ + همان‌جا بسازید.</span>}
                </div>)}
            </div>
          </div>
          <Field label="شماره فاکتور تأمین‌کننده"><input className="input num" value={header.supplierInvoiceNo}
            onChange={e => setHeader({ ...header, supplierInvoiceNo: e.target.value })} placeholder="یکتا برای هر تأمین‌کننده" /></Field>
          <Field label="تاریخ فاکتور"><ShamsiDatePicker value={header.invoiceDate} ariaLabel="تاریخ فاکتور"
            onChange={invoiceDate => setHeader({ ...header, invoiceDate })} /></Field>
          <div className="field head-actions"><span>&nbsp;</span>
            <span className="row" style={{ flexWrap: 'nowrap' }}>
              <span className="menu-wrap">
                <button className="btn" disabled={!supplierId} aria-haspopup="menu" aria-expanded={quickOpen}
                  title={supplierId ? 'شروع سریع فاکتور' : 'اول تأمین‌کننده را انتخاب کنید'}
                  onClick={() => setQuickOpen(o => !o)}><Icon name="zap" size={16} />شروع سریع ⚡</button>
                {quickOpen && supplierId && (
                  <span className="menu-pop glass-strong" role="menu">
                    <button role="menuitem" onClick={() => { setQuickOpen(false); copyLastInvoice(); }}>کپی آخرین فاکتور</button>
                    <button role="menuitem" onClick={() => { setQuickOpen(false); void buildFromShortage(); }}>ساخت از کمبود</button>
                    <button role="menuitem" onClick={() => { setQuickOpen(false); void pasteFromClipboard(); }}>چسباندن اکسل</button>
                  </span>)}
              </span>
              <button className="btn ghost" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(o => !o)}>
                جزئیات بیشتر {detailsOpen ? '▴' : '▾'}
                {detailCount > 0 && <span className="badge info">{faNum(detailCount)} مورد</span>}
              </button>
            </span></div>
        </div>
        {supplier && <p className="supplier-summary">
          <span>مانده بدهی فعلی: <strong className={supplierBalance && supplierBalance > 0 ? 'text-yellow' : ''}>
            {supplierBalance === null ? '…' : faMoney(supplierBalance)}</strong></span>
          <span>آخرین خرید: {ux.lastInvoice ? toShamsi(ux.lastInvoice.date_iso) : 'ندارد'}</span>
          <span>شرایط پرداخت: {supplier.payment_terms === 'credit' ? 'نسیه' : supplier.payment_terms === 'cheque' ? 'چک' : 'نقدی'}
            {supplier.payment_term_days ? ` (${faNum(supplier.payment_term_days)} روزه)` : ''}</span>
          {supplier.mobile && <span>موبایل {supplier.mobile}</span>}
        </p>}
        {detailsOpen && (
          <div className="purchase-details">
            <div className="row">
              <Field label="تاریخ دریافت"><ShamsiDatePicker value={header.receivedDate} ariaLabel="تاریخ دریافت"
                onChange={receivedDate => setHeader({ ...header, receivedDate })} /></Field>
              <Field label="توضیحات"><input className="input" value={header.note}
                onChange={e => setHeader({ ...header, note: e.target.value })} placeholder="یادداشت این فاکتور" /></Field>
            </div>
            <label className="dropzone">
              <Icon name="image" size={20} />
              <span>تصویر فاکتور را اینجا یا هر جای صفحه بکشید و رها کنید، یا برای انتخاب کلیک کنید (چند تصویر ممکن است)</span>
              <input type="file" accept="image/*,.pdf" multiple hidden
                onChange={e => { if (e.target.files) void addAttachmentFiles(e.target.files); e.target.value = ''; }} />
            </label>
            {header.attachments.length > 0 && (
              <div className="attach-thumbs">
                {header.attachments.map(path => (
                  <span key={path} className="attach-thumb">
                    {previews[path]
                      ? <img src={previews[path]} alt="تصویر فاکتور" onClick={() => setZoom(previews[path])} />
                      : <span className="attach-loading"><Icon name="image" size={22} /></span>}
                    <button className="attach-del" aria-label="حذف تصویر" title="حذف تصویر"
                      onClick={() => setHeader(h => ({ ...h, attachments: h.attachments.filter(x => x !== path) }))}>
                      <Icon name="x" size={13} /></button>
                  </span>))}
              </div>)}
          </div>)}
        {drafts.length > 0 && <div className="alert-strip" style={{ marginTop: 10 }}>
          <Icon name="alert" size={17} /><span>{faNum(drafts.length)} پیش‌نویس سرور ثبت‌نشده دارید.</span>
          {drafts.slice(0, 3).map(d => <span key={d.id} className="row">
            <button className="btn ghost" onClick={() => void s.act(() => api().finalizeDraft(d.id), 'پیش‌نویس نهایی شد')}>نهایی کردن {faNum(d.doc_number)}</button>
            <button className="btn ghost danger" onClick={() => void s.act(() => api().deleteDraft(d.id), 'پیش‌نویس حذف شد')}>حذف</button>
          </span>)}
        </div>}
      </section>

      {/* جدول ردیف‌ها */}
      <Card title="ردیف‌های فاکتور" icon="box" className="purchase-rows"
        action={<span className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
          <span style={{ minWidth: 200 }}><CategorySelect categories={s.categories ?? []} value={catFilter} allowAll
            onChange={setCatFilter} onCreated={() => void s.refresh()} placeholder="فیلتر دسته / دستهٔ کالای تازه" /></span>
          <button className="icon-btn small" disabled={!past.length} onClick={undo} title="بازگشت (Ctrl+Z)" aria-label="بازگشت"><Icon name="undo" size={16} /></button>
          <button className="icon-btn small" disabled={!future.length} onClick={redo} title="جلو (Ctrl+Y)" aria-label="جلو"><Icon name="redo" size={16} /></button>
        </span>}>
        <div className="table-wrap purchase-table-wrap"><table className="table purchase-table">
          <colgroup>
            <col style={{ width: '29%' }} /><col style={{ width: '14%' }} /><col style={{ width: '15%' }} />
            <col className="col-change" style={{ width: '13%' }} /><col style={{ width: '9%' }} />
            <col style={{ width: '11%' }} /><col style={{ width: '12%' }} /><col style={{ width: 38 }} />
          </colgroup>
          <thead><tr>
            <th>کالا</th><th>مقدار و واحد</th>
            <th>قیمت خرید (تومان)</th><th className="col-change">تغییر قیمت و حاشیه</th>
            <th>دریافتی</th><th>تخفیف / مالیات ٪</th><th>مبلغ ردیف</th><th aria-label="حذف"></th>
          </tr></thead>
          <tbody>{lines.map((l) => {
            const p = byId(l.productId);
            const matches = activeRow === l.key && !l.productId ? searchProducts(searchable, l.query, 8) : [];
            const prev = p ? defaultFor(p).prevRials : 0;
            const chg = priceChange(prev, l.priceRials);
            const costPerSale = p ? (l.unitId ? l.priceRials / unitFactor(l) : l.priceRials) : 0;
            const margin = p ? marginPct(l.isNew ? parseTomanToRials(l.storePriceText ?? '') || p.storePriceRials : p.storePriceRials, costPerSale) : 0;
            const discrepancy = !!p && l.receivedText.trim() !== '' && receivedBase(l) !== qtyBase(l);
            return (
              <>
              <tr key={l.key} className={activeRow === l.key ? 'row-active' : ''}>
                <td style={{ position: 'relative' }}>
                  <input ref={el => { (refs.current[l.key] ??= {}).search = el; }} className="input product-search"
                    dir="auto" placeholder="بارکد یا نام کالا"
                    value={l.query}
                    onFocus={() => { setActiveRow(l.key); setHighlight(0); }}
                    onChange={e => { patchLine(l.key, { query: e.target.value, productId: null }); setHighlight(0); }}
                    onKeyDown={e => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Delete') { e.preventDefault(); deleteRow(l.key); return; }
                      onSearchKey(l, e);
                    }} />
                  {p && <div className="muted line-subinfo product-cell" style={{ gap: 6 }}>
                    <ProductThumb product={p} size={30} /><span>موجودی: {formatQty(p.stockQty, p.unit)}
                    {(allCodes[p.id] ?? []).length ? ` — کد تأمین‌کننده: ${allCodes[p.id].join('، ')}` : ''}
                    {l.priceRials > 0 && <span className="narrow-only"> — حاشیه {faPct(margin)}
                      {chg.direction === 'up' ? `، گران‌تر ${faPct(chg.pct)}` : chg.direction === 'down' ? `، ارزان‌تر ${faPct(Math.abs(chg.pct))}` : ''}</span>}</span>
                  </div>}
                  {activeRow === l.key && !l.productId && l.query.trim() && matches.length > 0 && (
                    <div className="suggest-box">
                      {matches.map((m, mi) => (
                        <button key={m.id} className={`suggest-item ${mi === highlight ? 'hl' : ''}`}
                          onMouseDown={e => { e.preventDefault(); pickProduct(l.key, m, false); }}>
                          <span className="product-cell"><ProductThumb product={m} size={38} />
                          <span>{m.name} <span className="muted">({(m as any).category ?? 'بدون دسته'} — {formatQty(m.stockQty, m.unit)})</span></span></span>
                          <strong>{defaultFor(m).priceRials ? faMoney(defaultFor(m).priceRials) : 'بدون سابقه'}</strong>
                        </button>))}
                    </div>)}
                </td>
                <td><div className="qty-cell">
                  <input ref={el => { (refs.current[l.key] ??= {}).qty = el; }} className="input num"
                    inputMode="decimal" placeholder="مقدار یا مقدار*قیمت" value={l.qtyText}
                    onFocus={() => { setActiveRow(l.key); focusSnapshot.current = clone(lines); }}
                    onChange={e => {
                      const t2 = e.target.value;
                      if (t2.includes('*') || t2.includes('×')) patchLine(l.key, { qtyText: t2 });
                      else patchLine(l.key, { qtyText: t2, qty: parseFaNumber(t2) });
                    }}
                    onBlur={() => { if (focusSnapshot.current) { pushHistory(focusSnapshot.current); focusSnapshot.current = null; } }}
                    onKeyDown={e => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Delete') { e.preventDefault(); deleteRow(l.key); return; }
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      if (applyShorthand(l, l.qtyText)) nextRowAfter(l.key);
                      else focusField(l.key, 'price');
                    }} />
                  <select className="input unit-select" value={l.unitId ?? 0} aria-label="واحد"
                    onChange={e => patchLine(l.key, { unitId: +e.target.value || undefined })}>
                    <option value={0}>{p?.unit === 'weight' ? 'کیلو' : 'عدد'}</option>
                    {packUnits.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </div></td>
                <td><input ref={el => { (refs.current[l.key] ??= {}).price = el; }} className="input num"
                  inputMode="decimal" placeholder="قیمت (تومان)" value={l.priceText}
                  onFocus={() => { setActiveRow(l.key); focusSnapshot.current = clone(lines); }}
                  onChange={e => {
                    const t2 = e.target.value;
                    if (t2.includes('*') || t2.includes('×')) patchLine(l.key, { priceText: t2 });
                    else { const r = parseTomanToRials(t2); patchLine(l.key, { priceRials: r, priceText: fmtInput(r) }); }
                  }}
                  onBlur={() => { if (focusSnapshot.current) { pushHistory(focusSnapshot.current); focusSnapshot.current = null; } }}
                  onKeyDown={e => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Delete') { e.preventDefault(); deleteRow(l.key); return; }
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    applyShorthand(l, l.priceText);
                    if (l.isNew) focusField(l.key, 'store'); // کالای تازه: قیمت فروش حضوری و سایت همین ردیف
                    else nextRowAfter(l.key); // Enter در آخرین فیلد یعنی ردیف بعد
                  }} /></td>
                <td className="col-change">{p && l.priceRials > 0 ? (
                  <span className="change-cell">
                    {chg.direction === 'up' && <Badge kind="bad">▲ {faPct(chg.pct)}</Badge>}
                    {chg.direction === 'down' && <Badge kind="ok">▼ {faPct(Math.abs(chg.pct))}</Badge>}
                    {chg.direction === 'same' && <Badge>بدون تغییر</Badge>}
                    {chg.direction === 'none' && <Badge>خرید اول</Badge>}
                    <Badge kind={margin < 15 ? 'warn' : 'ok'}>حاشیه {faPct(margin)}</Badge>
                  </span>) : <span className="muted">—</span>}</td>
                <td>{l.receivedOpen || discrepancy ? (
                  <span className="received-cell">
                    <input className="input num" placeholder="دریافتی واقعی" value={l.receivedText} autoFocus={l.receivedOpen}
                      onChange={e => patchLine(l.key, { receivedText: e.target.value })} />
                    {discrepancy && <Badge kind="bad">مغایرت دریافتی</Badge>}
                  </span>) : (
                  <span className="received-cell">
                    <span className="muted">همان مقدار</span>
                    <button className="icon-btn small" title="مقدار دریافتی با فاکتور فرق دارد" aria-label="ثبت مغایرت دریافتی"
                      onClick={() => patchLine(l.key, { receivedOpen: true, receivedText: l.qtyText })}>
                      <Icon name="alert" size={15} /></button>
                  </span>)}</td>
                <td><div className="disc-cell">
                  <MoneyInput value={l.discountRials} placeholder="تخفیف (تومان)"
                    onChange={v => patchLine(l.key, { discountRials: v })} />
                  <input className="input num vat-input" inputMode="decimal" aria-label="مالیات درصد"
                    value={l.vatRateBp ? String(l.vatRateBp / 100) : ''} placeholder="مالیات ٪"
                    onChange={e => patchLine(l.key, { vatRateBp: Math.round(parseFaNumber(e.target.value) * 100) })} />
                </div></td>
                <td className="num-cell amount-cell"><strong>{faMoney(lineAmount(l))}</strong></td>
                <td><button className="icon-btn" aria-label="حذف ردیف (Ctrl+Del)" title="حذف ردیف (Ctrl+Del)" onClick={() => deleteRow(l.key)}>
                  <Icon name="trash" size={16} /></button></td>
              </tr>
              {l.isNew && (
                <tr key={l.key + '-new'} className="new-product-row">
                  <td colSpan={8}>
                    <div className="new-product-fields">
                      <Field label="نام کالا"><input className="input" value={l.query}
                        onChange={e => patchLine(l.key, { query: e.target.value })}
                        onBlur={() => { if (p) void saveNewProductFields(l, { name: l.query }); }} /></Field>
                      <Field label="دسته‌بندی *"><CategorySelect categories={s.categories ?? []}
                        value={l.categoryId ?? p?.categoryId ?? 0}
                        onCreated={() => void s.refresh()}
                        onChange={id => { patchLine(l.key, { categoryId: id });
                          if (!p) void createInlineProduct(l.key, l.query, id);
                          else void api().assignProductsCategory([p.id], id).then(() => s.refresh()).catch((e: any) => s.toast(e.message, 'err')); }} /></Field>
                      {p && <><Field label="واحد"><select className="input" value={p.unit}
                        onChange={e => void saveNewProductFields(l, { unit: e.target.value })}>
                        <option value="count">عددی</option><option value="weight">وزنی (قیمت هر کیلو)</option></select></Field>
                      <Field label="قیمت فروش حضوری (تومان)">
                        <input ref={el => { (refs.current[l.key] ??= {}).store = el; }} className="input num"
                          inputMode="decimal" placeholder="اختیاری" value={l.storePriceText ?? ''}
                          onFocus={() => setActiveRow(l.key)}
                          onChange={e => { const r = parseTomanToRials(e.target.value); patchLine(l.key, { storePriceText: e.target.value.trim() === '' ? '' : fmtInput(r) }); }}
                          onBlur={() => void saveNewProductFields(l, {})}
                          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void saveNewProductFields(l, {}); focusField(l.key, 'site'); } }} /></Field>
                      <Field label="قیمت فروش سایت (تومان)">
                        <input ref={el => { (refs.current[l.key] ??= {}).site = el; }} className="input num"
                          inputMode="decimal" placeholder="اختیاری" value={l.sitePriceText ?? ''}
                          onFocus={() => setActiveRow(l.key)}
                          onChange={e => { const r = parseTomanToRials(e.target.value); patchLine(l.key, { sitePriceText: e.target.value.trim() === '' ? '' : fmtInput(r) }); }}
                          onBlur={() => void saveNewProductFields(l, {})}
                          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void saveNewProductFields(l, {}); nextRowAfter(l.key); } }} /></Field></>}
                    </div>
                  </td>
                </tr>)}
              </>);
          })}</tbody>
        </table></div>
        {warnings.map(w => <p key={w.productId} style={{ marginTop: 8 }}><Badge kind="bad">
          هشدار افزایش قیمت {w.name}: {faPct(w.riseBp / 100)} — حاشیه سود فروشگاه {faPct(w.storeMarginBp / 100)}؛ قیمت فروش خودکار عوض نمی‌شود.
        </Badge></p>)}
      </Card>

      {/* جمع‌ها، تطبیق کاغذی و پرداخت چندبخشی همان صفحه */}
      <Card title="جمع و پرداخت" icon="wallet" className="purchase-pay">
        <div className="row" style={{ alignItems: 'stretch' }}>
          <div style={{ flex: '1 1 300px' }}>
            <div className="summary-line"><span>جمع اقلام پس از تخفیف ردیف</span><strong>{faMoney(gross)}</strong></div>
            <div className="row" style={{ marginTop: 8 }}>
              <Field label="تخفیف کلی (تومان)"><MoneyInput value={header.discount}
                onChange={v => setHeader({ ...header, discount: v })} /></Field>
              <Field label="کرایه حمل (تومان)"><MoneyInput value={freight} onChange={setFreight} /></Field>
            </div>
            <div className="summary-line"><span>مالیات بر ارزش افزوده</span><strong>{faMoney(vatTotal)}</strong></div>
            <div className="total-bar" style={{ marginTop: 10 }}><span>مبلغ کل خرید</span><span>{faMoney(total)}</span></div>
          </div>
          <div style={{ flex: '1 1 300px' }} className={`reconcile ${rec.entered ? (rec.matched ? 'ok' : 'bad') : ''}`}>
            <Field label="تطبیق با فاکتور کاغذی — جمع فاکتور کاغذی (تومان)">
              <input className="input num" inputMode="decimal" placeholder="جمع روی کاغذ"
                value={paperText} onChange={e => {
                  const r = parseTomanToRials(e.target.value);
                  setPaperText(e.target.value.trim() === '' ? '' : fmtInput(r));
                }} />
            </Field>
            {rec.entered && (rec.matched
              ? <p className="reconcile-msg ok"><Icon name="check" size={18} />تطبیق کامل است؛ اختلاف صفر.</p>
              : <p className="reconcile-msg bad"><Icon name="alert" size={18} />
                اختلاف: {faMoney(Math.abs(rec.diffRials))} {rec.diffRials > 0 ? 'بیشتر از کاغذی' : 'کمتر از کاغذی'}؛ ثبت با اختلاف تأیید صریح می‌خواهد.</p>)}
            {!rec.entered && <p className="muted" style={{ marginTop: 8 }}>جمع فاکتور کاغذی را وارد کنید تا اختلاف زنده دیده شود.</p>}
          </div>
        </div>

        <h4 className="pay-title">پرداخت این فاکتور — می‌تواند چندبخشی باشد</h4>
        <div className="pay-methods" style={{ gridTemplateColumns: 'repeat(4,1fr)' }}>
          {([['cash', 'نقد', 'cash'], ['card', 'کارت‌به‌کارت / واریز', 'card'], ['cheque', 'چک', 'cheque'], ['credit', 'نسیه', 'users']] as const).map(([k, label, icon]) => (
            <button key={k} className="pay-method" onClick={() => addPayRow(k)} title={`افزودن ردیف ${label}`}>
              <Icon name={icon} size={22} />{label}<span className="muted">+ افزودن</span></button>))}
        </div>
        {!payRows.length && (
          <p className="pay-none"><Icon name="alert" size={17} />روش پرداخت را مشخص کنید</p>)}
        <div className="pay-rows">
          {payRows.map((r, i) => {
            const rowLeaves = leaves.filter(l => !r.bankAccountId || l.bank_account_id === r.bankAccountId);
            return (
            <div key={r.key} className={`pay-row method-${r.method}`}>
              <span className="pay-row-label">
                <Icon name={r.method === 'cash' ? 'cash' : r.method === 'card' ? 'card' : r.method === 'cheque' ? 'cheque' : 'users'} size={18} />
                {r.method === 'cash' ? 'نقد' : r.method === 'card' ? 'کارت‌به‌کارت / واریز' : r.method === 'cheque' ? 'چک' : 'نسیه'}
              </span>
              <Field label="مبلغ (تومان)">
                <MoneyInput value={paySum.amounts[i]}
                  onChange={v => patchPayRow(r.key, { amountRials: v, autoAmount: false })} /></Field>
              {r.method === 'cash' && (
                <Field label="صندوق"><select className="input" value={r.bankAccountId}
                  onChange={e => patchPayRow(r.key, { bankAccountId: +e.target.value })}>
                  <option value={0}>انتخاب صندوق</option>
                  {cashBoxes.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>)}
              {(r.method === 'card' || r.method === 'cheque') && (
                <Field label={r.method === 'cheque' ? 'حساب بانکی چک' : 'حساب بانکی ما'}>
                  <select className="input" value={r.bankAccountId}
                    onChange={e => patchPayRow(r.key, { bankAccountId: +e.target.value, leafId: 0, chequeNumber: '' })}>
                    <option value={0}>انتخاب حساب</option>
                    {bankAccounts.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>)}
              <Field label={r.method === 'cheque' ? 'سررسید چک' : r.method === 'credit' ? 'سررسید نسیه' : 'تاریخ پرداخت'}>
                <ShamsiDatePicker value={r.dateIso} ariaLabel="تاریخ پرداخت"
                  onChange={dateIso => patchPayRow(r.key, { dateIso })} /></Field>
              {r.method === 'cheque' && <>
                <Field label="برگ سفید دسته‌چک"><select className="input" value={r.leafId}
                  onChange={e => {
                    const leaf = rowLeaves.find(x => x.id === +e.target.value);
                    patchPayRow(r.key, { leafId: +e.target.value, chequeNumber: leaf?.cheque_number ?? r.chequeNumber });
                  }}>
                  <option value={0}>بدون برگ (شماره دستی)</option>
                  {rowLeaves.map(l => <option key={l.id} value={l.id}>برگ {l.cheque_number}{l.series ? ` — سری ${l.series}` : ''}</option>)}
                </select></Field>
                <Field label="شماره چک"><input className="input num" value={r.chequeNumber}
                  onChange={e => patchPayRow(r.key, { chequeNumber: e.target.value })} /></Field>
                <Field label="شناسه صیادی (۱۶ رقم)"><input className="input num" value={r.sayad}
                  onChange={e => patchPayRow(r.key, { sayad: e.target.value })} /></Field>
              </>}
              <button className="icon-btn" aria-label="حذف ردیف پرداخت" title="حذف ردیف پرداخت"
                onClick={() => setPayRows(rows => rows.filter(x => x.key !== r.key))}>
                <Icon name="trash" size={16} /></button>
            </div>); })}
        </div>
        <div className="pay-summary">
          <span>جمع پرداخت‌ها: <strong>{faMoney(paySum.allocatedRials)}</strong></span>
          <span className={paySum.overpay ? 'text-red' : paySum.remainingRials > 0 ? 'text-yellow' : ''}>
            مانده: <strong>{faMoney(Math.abs(paySum.remainingRials))}</strong>
            {paySum.overpay ? ' پرداخت اضافه!' : paySum.remainingRials > 0 ? ' تعیین تکلیف نشده' : ' تسویه کامل'}</span>
          {supplier && supplierBalance !== null && (
            <span>مانده تأمین‌کننده: {faMoney(supplierBalance)} ← <strong>{faMoney(supplierBalanceAfter(supplierBalance, paySum))}</strong> بعد از این فاکتور</span>)}
        </div>
      </Card>

      {/* نوار چسبان پایین: همیشه دیده می‌شود */}
      <div className="purchase-sticky glass-strong">
        <span className="sticky-summary">
          {faNum(filled.length)} قلم
          {increasedCount > 0 && <> · <span className="text-red">{faNum(increasedCount)} گران‌ترشده</span></>}
          {filled.length > 0 && <> · میانگین حاشیه سود {faPct(avgMargin)}</>}
        </span>
        <span className="sticky-total">مبلغ کل: <strong>{faMoney(total)}</strong></span>
        <span className={paySum.overpay ? 'text-red' : paySum.remainingRials > 0 ? 'text-yellow' : ''}>
          مانده: <strong>{faMoney(Math.abs(paySum.remainingRials))}</strong></span>
        <button className="btn" onClick={() => void saveServerDraft()}>ذخیره پیش‌نویس</button>
        <span title={submitReason ?? 'ثبت نهایی خرید'}>
          <button className="btn primary" disabled={!!submitReason} onClick={() => void submit()}>
            <Icon name="check" size={18} />ثبت نهایی<span className="kbd">Ctrl+Enter</span></button>
        </span>
      </div>

      {supplierForm && <PartyForm s={s} kind="supplier" quick onClose={() => setSupplierForm(false)}
        onSaved={(id, terms) => pickSupplier(id, terms)} />}
      {zoom && <Modal wide title="تصویر فاکتور" onClose={() => setZoom(null)}>
        <img src={zoom} alt="تصویر فاکتور" className="attach-zoom" />
      </Modal>}
      {confirmDiff && <Confirm
        text={`جمع برنامه ${faMoney(total)} با فاکتور کاغذی ${faMoney(rec.paperRials)} اختلاف دارد (${faMoney(Math.abs(rec.diffRials))}). با همین اختلاف ثبت نهایی شود؟`}
        onClose={() => setConfirmDiff(false)} onYes={() => void doSubmit()} />}
      {labelItems && <LabelPrintModal items={labelItems} onClose={() => setLabelItems(null)} />}
      {payAfter && summary && (
        <Modal title="ثبت پرداخت به تأمین‌کننده" onClose={() => setPayAfter(null)}>
          <div style={{ display: 'grid', gap: 12 }}>
            <p className="muted">مانده بدهی این فاکتور: {faMoney(summary.creditRemaining)}</p>
            <Field label="روش پرداخت"><select className="input" value={payAfter.method}
              onChange={e => setPayAfter({ ...payAfter, method: e.target.value })}>
              <option value="cash">نقدی</option><option value="card_to_card">کارت‌به‌کارت</option>
              <option value="card_reader">کارتخوان</option></select></Field>
            <Field label="مبلغ پرداخت (تومان)"><MoneyInput value={payAfter.amount}
              onChange={v => setPayAfter({ ...payAfter, amount: v })} /></Field>
            <div className="row end">
              <button className="btn ghost" onClick={() => setPayAfter(null)}>انصراف</button>
              <button className="btn primary" disabled={!(payAfter.amount > 0)} onClick={async () => {
                const alloc = Math.min(payAfter.amount, summary.creditRemaining);
                const id = await s.act(() => api().recordPartyPayment({
                  partyType: 'supplier', partyId: summary.supplierId,
                  payment: { method: payAfter.method, amountRials: payAfter.amount },
                  allocations: alloc > 0 ? [{ documentId: summary.docId, amountRials: alloc }] : [],
                }), 'پرداخت به تأمین‌کننده ثبت شد');
                if (id) {
                  setSummary((sm: any) => ({ ...sm, creditRemaining: Math.max(0, sm.creditRemaining - alloc) }));
                  setPayAfter(null);
                  s.showConfirm?.(id);
                }
              }}>ثبت پرداخت</button>
            </div>
          </div>
        </Modal>)}
    </div>
  );
}

// پیش‌نمایش چاپ برچسب قیمت جدید کالاهای تغییرقیمت؛ قالب نهایی بعد از مشخص شدن چاپگر و اندازهٔ لیبل.
function LabelPrintModal({ items, onClose }: { items: any[]; onClose: () => void }) {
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
