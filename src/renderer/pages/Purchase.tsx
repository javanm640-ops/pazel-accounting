import { useEffect, useMemo, useRef, useState } from 'react';
import { api, asArray, faMoney, faNum, fmtInput, parseTomanToRials, type Product, type Store } from '../api';
import { Badge, Card, Confirm, Field, Icon, Modal, MoneyInput } from '../ui';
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
  unitId?: number; receivedText: string; discountRials: number; vatRateBp: number;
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
function beep(kind: 'ok' | 'unknown', enabled: boolean) {
  if (!enabled) return;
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
  header: { supplierInvoiceNo: string; invoiceDate: string; receivedDate: string; dueDate: string; discount: number; attachment: string };
  paperText: string; payMethod: string; savedAt: string;
}
function loadDraft(): SavedDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as SavedDraft;
    if (!d.lines?.some(l => l.productId)) return null;
    return d;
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
    supplierInvoiceNo: '', invoiceDate: '', receivedDate: '', dueDate: '', discount: 0, attachment: '',
  });
  const [paperText, setPaperText] = useState(saved?.paperText ?? '');
  const [payMethod, setPayMethod] = useState(saved?.payMethod ?? 'credit'); // cash|card|cheque|credit
  const [payAmount, setPayAmount] = useState<number | null>(null);
  const [cheque, setCheque] = useState({ bankAccountId: 0, leafId: 0, number: '', amount: 0, due: '', sayad: '' });
  const [leaves, setLeaves] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [ux, setUx] = useState<any>({ codes: [], defaults: {}, lastInvoice: null });
  const [allCodes, setAllCodes] = useState<Record<number, string[]>>({});
  const [warnings, setWarnings] = useState<any[]>([]);
  const [drafts, setDrafts] = useState<any[]>([]);
  const [supplierForm, setSupplierForm] = useState(false);
  const [productForm, setProductForm] = useState<null | { rowKey: string; name: string; barcode: string }>(null);
  const [confirmDiff, setConfirmDiff] = useState(false);
  const [summary, setSummary] = useState<any>(null);
  const [labelItems, setLabelItems] = useState<any[] | null>(null);
  const [payAfter, setPayAfter] = useState<null | { amount: number; method: string }>(null);
  const [activeRow, setActiveRow] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [theme, setTheme] = useState(() => localStorage.getItem('pazel.theme') ?? 'light');
  const [sound, setSound] = useState(() => localStorage.getItem('pazel.purchaseSound') !== 'off');
  const [past, setPast] = useState<PLine[][]>([]);
  const [future, setFuture] = useState<PLine[][]>([]);
  const [created, setCreated] = useState<Record<number, Product>>({});
  const refs = useRef<Record<string, { search?: HTMLInputElement | null; qty?: HTMLInputElement | null; price?: HTMLInputElement | null }>>({});
  const focusReq = useRef<{ key: string; field: 'search' | 'qty' | 'price' } | null>(null);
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
  useEffect(() => {
    if (!supplierId) { setUx({ codes: [], defaults: {}, lastInvoice: null }); return; }
    api().purchaseUxData(supplierId).then((d: any) => setUx({ codes: asArray(d?.codes), defaults: d?.defaults ?? {}, lastInvoice: d?.lastInvoice ?? null })).catch(() => {});
  }, [supplierId, s.documents]);
  useEffect(() => { // تم ذخیره‌شده از تنظیمات برنامه
    api().getSetting('ui_theme', '').then((v: string) => {
      if (v === 'dark' || v === 'light') { setTheme(v); localStorage.setItem('pazel.theme', v); }
    }).catch(() => {});
    api().getSetting('purchase_sound', '').then((v: string) => { if (v) setSound(v !== 'off'); }).catch(() => {});
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);

  // ----- ذخیرهٔ خودکار پیش‌نویس و بازیابی بعد از بسته شدن ناگهانی -----
  useEffect(() => {
    if (submittedRef.current) return;
    const t = setTimeout(() => {
      if (!lines.some(l => l.productId)) { localStorage.removeItem(DRAFT_KEY); return; }
      const d: SavedDraft = {
        supplierId, lines, freight, header, paperText, payMethod, savedAt: new Date().toISOString(),
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    }, 400);
    return () => clearTimeout(t);
  }, [supplierId, lines, freight, header, paperText, payMethod]);

  // ----- فوکوس برنامه‌ریزی‌شده بعد از رندر -----
  useEffect(() => {
    const req = focusReq.current;
    if (!req || productForm || supplierForm) return; // تا پنجره بسته نشده فوکوس را نگه دار
    const el = refs.current[req.key]?.[req.field];
    if (el) {
      el.focus(); el.select();
      if (document.activeElement === el) focusReq.current = null;
    }
  }, [lines, productForm, supplierForm]);
  useEffect(() => { // فوکوس اولیه روی جستجوی ردیف اول
    const first = lines[0];
    if (first) { const el = refs.current[first.key]?.search; el?.focus(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const searchable = useMemo(() => products.map(p => ({
    ...p, supplierCodes: allCodes[p.id] ?? [],
  })), [products, allCodes]);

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
  const paidNow = payMethod === 'cash' || payMethod === 'card' ? (payAmount ?? total) : 0;
  const chequeAmt = payMethod === 'cheque' ? cheque.amount : 0;
  const credit = total - paidNow - chequeAmt;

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
  function focusField(key: string, field: 'search' | 'qty' | 'price') {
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
    beep('ok', sound);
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
      vatRateBp: p.vatRateBp ?? 0,
      qty: 1, qtyText: '۱',
    });
    setHighlight(0);
    focusField(rowKey, 'qty');
    void scanned;
  }
  function openQuickCreate(rowKey: string, query: string) {
    if (!query.trim()) return;
    beep('unknown', sound);
    setProductForm({ rowKey, ...quickCreatePrefill(query) });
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
    else if (res.action === 'create') openQuickCreate(l.key, l.query); // کالای جدید: ساخت سریع همان‌جا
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
    if (added) { setLinesH(next); beep('ok', sound); }
    s.toast(unmatched.length
      ? `${faNum(added)} ردیف چسبانده شد؛ پیدا نشد: ${unmatched.slice(0, 4).join('، ')}`
      : `${faNum(added)} ردیف از کلیپ‌بورد اضافه شد`, unmatched.length ? 'err' : 'ok');
  }

  function pickSupplier(id: number) {
    setSupplierId(id);
    const sup = s.suppliers.find(x => x.id === id);
    if (sup) setPayMethod(sup.payment_terms === 'cheque' ? 'cheque' : sup.payment_terms === 'credit' ? 'credit' : 'cash');
    const first = lines.find(l => !l.productId) ?? lines[0];
    if (first) focusField(first.key, 'search');
  }
  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    localStorage.setItem('pazel.theme', next);
    void api().setSetting('ui_theme', next).catch(() => {});
  }
  function toggleSound() {
    const next = !sound;
    setSound(next);
    localStorage.setItem('pazel.purchaseSound', next ? 'on' : 'off');
    void api().setSetting('purchase_sound', next ? 'on' : 'off').catch(() => {});
    if (next) beep('ok', true);
  }

  // ----- ثبت نهایی -----
  function validate(): string | null {
    if (!supplierId) return 'اول تأمین‌کننده را انتخاب کنید';
    if (!filled.length) return 'حداقل یک کالا به فاکتور اضافه کنید';
    if (filled.some(l => !(l.qty > 0))) return 'مقدار همهٔ ردیف‌ها باید مثبت باشد';
    if (filled.some(l => !(l.priceRials > 0))) return 'قیمت خرید همهٔ ردیف‌ها را وارد کنید';
    if (credit < 0) return 'پرداخت و چک از مبلغ خرید بیشتر است';
    if (payMethod === 'cheque') {
      if (!cheque.bankAccountId) return 'حساب بانکی چک را انتخاب کنید';
      if (!cheque.number.trim() && !cheque.leafId) return 'برگ چک یا شماره چک را مشخص کنید';
      if (!(cheque.amount > 0)) return 'مبلغ چک را وارد کنید';
      if (!cheque.due) return 'تاریخ سررسید چک را وارد کنید';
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
    const payload = {
      supplierId, freightRials: freight,
      supplierInvoiceNo: header.supplierInvoiceNo.trim() || undefined,
      invoiceDateIso: header.invoiceDate || undefined, receivedDateIso: header.receivedDate || undefined,
      dueDateIso: header.dueDate || undefined, discountAmountRials: header.discount,
      attachmentPath: header.attachment || undefined,
      paymentTerms: payMethod === 'cheque' ? 'cheque' : payMethod === 'credit' ? 'credit' : 'cash',
      lines: filled.map(l => ({
        productId: l.productId!, qty: l.unitId ? Math.round(l.qty) : qtyBase(l), unitId: l.unitId,
        receivedQty: l.receivedText.trim() === '' ? undefined : receivedBase(l),
        discountRials: l.discountRials, vatRateBp: l.vatRateBp, unitPriceRials: l.priceRials,
        supplierCode: (ux.codes ?? []).find((c: any) => c.product_id === l.productId)?.supplier_code ?? undefined,
      })),
      payments: paidNow > 0 ? [{ method: payMethod === 'cash' ? 'cash' : 'card_to_card', amountRials: paidNow }] : [],
      cheque: payMethod === 'cheque' ? {
        bankAccountId: cheque.bankAccountId, chequeNumber: cheque.number, leafId: cheque.leafId || undefined,
        dueDateIso: cheque.due, amountRials: cheque.amount, sayadId: cheque.sayad || undefined,
      } : undefined,
    };
    const id = await s.act(() => api().postPurchase(payload), 'فاکتور خرید ثبت شد');
    if (!id) return;
    const doc = await api().getDocument(id).catch(() => null);
    submittedRef.current = true;
    localStorage.removeItem(DRAFT_KEY);
    setSummary({
      doc, docId: id, supplierId, totalRials: total, creditRemaining: Math.max(0, credit),
      items: before.length,
      increases: before.filter(x => x.prev > 0 && x.price > x.prev),
      lowMargin: before.filter(x => x.margin < 15),
      changed: before.filter(x => x.prev > 0 && x.price !== x.prev).map(x => ({
        product: x.p, prev: x.prev, price: x.price,
        suggestedStoreRials: Math.round(x.p.storePriceRials * x.price / x.prev),
      })),
    });
    setLines([emptyLine()]); setPast([]); setFuture([]);
    setFreight(0); setPayAmount(null); setPaperText(''); setRecovered(false);
    setHeader({ supplierInvoiceNo: '', invoiceDate: '', receivedDate: '', dueDate: '', discount: 0, attachment: '' });
    setCheque({ bankAccountId: cheque.bankAccountId, leafId: 0, number: '', amount: 0, due: '', sayad: '' });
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
    setSupplierId(0); setFreight(0); setPaperText('');
    setHeader({ supplierInvoiceNo: '', invoiceDate: '', receivedDate: '', dueDate: '', discount: 0, attachment: '' });
  }

  // ----- میان‌برهای صفحه -----
  function onPageKey(e: React.KeyboardEvent) {
    if (productForm || supplierForm || labelItems || payAfter || confirmDiff) return; // میان‌بر صفحه داخل پنجره‌ها کار نمی‌کند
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
  const bankAccounts = s.banks.filter(b => b.kind === 'bank');
  const blankLeaves = leaves.filter(l => !cheque.bankAccountId || l.bank_account_id === cheque.bankAccountId);

  return (
    <div className="purchase-page" onKeyDown={onPageKey} onPaste={onPaste}>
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
            <button className="btn ghost" onClick={() => window.print()}><Icon name="print" size={16} />چاپ رسید دریافت</button>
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

      {/* سربرگ فشرده */}
      <Card title="فاکتور خرید" icon="buy" className="purchase-head"
        action={<span className="row" style={{ alignItems: 'center' }}>
          <span className="chip">{toShamsi(new Date().toISOString().slice(0, 10))}</span>
          <button className="btn ghost" onClick={toggleTheme} title="تم تیره/روشن">{theme === 'dark' ? 'تم روشن' : 'تم تیره'}</button>
          <button className="btn ghost" onClick={toggleSound} title="صدای اسکن">{sound ? 'صدای اسکن: روشن' : 'صدای اسکن: خاموش'}</button>
        </span>}>
        <div className="row">
          <Field label="تأمین‌کننده">
            <select className="input" value={supplierId} onChange={e => pickSupplier(+e.target.value)}>
              <option value={0}>انتخاب تأمین‌کننده</option>
              {s.suppliers.filter(x => x.active !== 0).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select></Field>
          <div className="field" style={{ flex: '0 0 auto' }}><span>&nbsp;</span>
            <button className="btn" onClick={() => setSupplierForm(true)}>
              <Icon name="plus" size={16} />تأمین‌کننده جدید</button></div>
          <Field label="شماره فاکتور تأمین‌کننده"><input className="input num" value={header.supplierInvoiceNo}
            onChange={e => setHeader({ ...header, supplierInvoiceNo: e.target.value })} placeholder="یکتا برای هر تأمین‌کننده" /></Field>
          <Field label="تاریخ فاکتور"><input className="input" type="date" value={header.invoiceDate}
            onChange={e => setHeader({ ...header, invoiceDate: e.target.value })} /></Field>
          <Field label="تاریخ دریافت"><input className="input" type="date" value={header.receivedDate}
            onChange={e => setHeader({ ...header, receivedDate: e.target.value })} /></Field>
          <Field label="سررسید پرداخت"><input className="input" type="date" value={header.dueDate}
            onChange={e => setHeader({ ...header, dueDate: e.target.value })} /></Field>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <Field label="تخفیف کلی (تومان)"><MoneyInput value={header.discount}
            onChange={v => setHeader({ ...header, discount: v })} /></Field>
          <Field label="کرایه حمل (تومان)"><MoneyInput value={freight} onChange={setFreight} /></Field>
          <Field label="تصویر فاکتور"><input className="input" type="file" accept="image/*,.pdf"
            onChange={e => setHeader({ ...header, attachment: (e.target.files?.[0] as any)?.path ?? e.target.files?.[0]?.name ?? '' })} /></Field>
          <div className="field" style={{ flex: '1 1 auto' }}><span>ساخت سریع ردیف‌ها</span>
            <span className="row">
              <button className="btn" disabled={!supplierId} onClick={copyLastInvoice}>کپی از آخرین فاکتور این تأمین‌کننده</button>
              <button className="btn" onClick={() => void buildFromShortage()}>ساخت از لیست کمبود موجودی</button>
              <button className="btn ghost" disabled={!past.length} onClick={undo}>↩ بازگشت</button>
              <button className="btn ghost" disabled={!future.length} onClick={redo}>↪ جلو</button>
            </span></div>
        </div>
        {supplier && <p className="muted" style={{ marginTop: 8 }}>
          {supplier.party_type === 'company' ? 'حقوقی' : 'حقیقی'}
          {supplier.mobile ? ` — موبایل ${supplier.mobile}` : ''}
          {supplier.contact_name ? ` — رابط: ${supplier.contact_name}` : ''}
          {` — شرایط پرداخت: ${supplier.payment_terms === 'credit' ? 'نسیه' : supplier.payment_terms === 'cheque' ? 'چک' : 'نقدی'}${supplier.payment_term_days ? ` (${faNum(supplier.payment_term_days)} روزه)` : ''}`}
          {ux.lastInvoice ? ` — آخرین فاکتور: سند ${faNum(ux.lastInvoice.doc_number)}` : ''}
        </p>}
        {drafts.length > 0 && <div className="alert-strip" style={{ marginTop: 10 }}>
          <Icon name="alert" size={17} /><span>{faNum(drafts.length)} پیش‌نویس سرور ثبت‌نشده دارید.</span>
          {drafts.slice(0, 3).map(d => <span key={d.id} className="row">
            <button className="btn ghost" onClick={() => void s.act(() => api().finalizeDraft(d.id), 'پیش‌نویس نهایی شد')}>نهایی کردن {faNum(d.doc_number)}</button>
            <button className="btn ghost danger" onClick={() => void s.act(() => api().deleteDraft(d.id), 'پیش‌نویس حذف شد')}>حذف</button>
          </span>)}
        </div>}
      </Card>

      {/* جدول ردیف‌ها */}
      <Card title="ردیف‌های فاکتور" icon="box" className="purchase-rows">
        <div className="table-wrap"><table className="table purchase-table">
          <thead><tr>
            <th style={{ minWidth: 230 }}>کالا (بارکد/نام/کد تأمین‌کننده)</th><th>مقدار</th><th>واحد</th>
            <th style={{ minWidth: 150 }}>قیمت خرید (تومان)</th><th>تغییر قیمت و حاشیه</th>
            <th>دریافتی</th><th>تخفیف ردیف</th><th>مالیات ٪</th><th>مبلغ ردیف</th><th></th>
          </tr></thead>
          <tbody>{lines.map((l, i) => {
            const p = byId(l.productId);
            const matches = activeRow === l.key && !l.productId ? searchProducts(searchable, l.query, 8) : [];
            const prev = p ? defaultFor(p).prevRials : 0;
            const chg = priceChange(prev, l.priceRials);
            const costPerSale = p ? (l.unitId ? l.priceRials / unitFactor(l) : l.priceRials) : 0;
            const margin = p ? marginPct(p.storePriceRials, costPerSale) : 0;
            return (
              <tr key={l.key} className={activeRow === l.key ? 'row-active' : ''}>
                <td style={{ position: 'relative' }}>
                  <input ref={el => { (refs.current[l.key] ??= {}).search = el; }} className="input"
                    placeholder={i === lines.length - 1 ? 'بارکد اسکن کنید یا نام کالا… (Enter)' : 'نام/بارکد کالا'}
                    value={l.query}
                    onFocus={() => { setActiveRow(l.key); setHighlight(0); }}
                    onChange={e => { patchLine(l.key, { query: e.target.value, productId: null }); setHighlight(0); }}
                    onKeyDown={e => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Delete') { e.preventDefault(); deleteRow(l.key); return; }
                      onSearchKey(l, e);
                    }} />
                  {p && <div className="muted">موجودی: {formatQty(p.stockQty, p.unit)}
                    {(allCodes[p.id] ?? []).length ? ` — کد تأمین‌کننده: ${allCodes[p.id].join('، ')}` : ''}</div>}
                  {activeRow === l.key && !l.productId && l.query.trim() && (
                    <div className="suggest-box">
                      {matches.map((m, mi) => (
                        <button key={m.id} className={`suggest-item ${mi === highlight ? 'hl' : ''}`}
                          onMouseDown={e => { e.preventDefault(); pickProduct(l.key, m, false); }}>
                          <span>{m.name} <span className="muted">({formatQty(m.stockQty, m.unit)})</span></span>
                          <strong>{defaultFor(m).priceRials ? faMoney(defaultFor(m).priceRials) : 'بدون سابقه'}</strong>
                        </button>))}
                      <button className={`suggest-item create ${highlight === matches.length ? 'hl' : ''}`}
                        onMouseDown={e => { e.preventDefault(); openQuickCreate(l.key, l.query); }}>
                        <span>{matches.length === 0
                          ? 'کالای جدید است؛ Enter را بزن تا همین‌جا ساخته شود'
                          : `+ ساخت کالای جدید «${l.query.trim()}» همین‌جا`}</span>
                        <span className="kbd">{matches.length === 0 ? 'Enter' : 'Shift+Enter'}</span>
                      </button>
                    </div>)}
                </td>
                <td><input ref={el => { (refs.current[l.key] ??= {}).qty = el; }} className="input num" style={{ width: 96 }}
                  inputMode="decimal" placeholder="مقدار یا مقدار*قیمت" value={l.qtyText}
                  onFocus={() => { setActiveRow(l.key); focusSnapshot.current = clone(lines); }}
                  onChange={e => {
                    const t = e.target.value;
                    if (t.includes('*') || t.includes('×')) patchLine(l.key, { qtyText: t });
                    else patchLine(l.key, { qtyText: t, qty: parseFaNumber(t) });
                  }}
                  onBlur={() => { if (focusSnapshot.current) { pushHistory(focusSnapshot.current); focusSnapshot.current = null; } }}
                  onKeyDown={e => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Delete') { e.preventDefault(); deleteRow(l.key); return; }
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    if (applyShorthand(l, l.qtyText)) nextRowAfter(l.key);
                    else focusField(l.key, 'price');
                  }} /></td>
                <td><select className="input" style={{ width: 104 }} value={l.unitId ?? 0}
                  onChange={e => patchLine(l.key, { unitId: +e.target.value || undefined })}>
                  <option value={0}>{p?.unit === 'weight' ? 'کیلو' : 'عدد'}</option>
                  {packUnits.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select></td>
                <td><input ref={el => { (refs.current[l.key] ??= {}).price = el; }} className="input num" style={{ width: 140 }}
                  inputMode="decimal" placeholder="قیمت (تومان)" value={l.priceText}
                  onFocus={() => { setActiveRow(l.key); focusSnapshot.current = clone(lines); }}
                  onChange={e => {
                    const t = e.target.value;
                    if (t.includes('*') || t.includes('×')) patchLine(l.key, { priceText: t });
                    else { const r = parseTomanToRials(t); patchLine(l.key, { priceRials: r, priceText: fmtInput(r) }); }
                  }}
                  onBlur={() => { if (focusSnapshot.current) { pushHistory(focusSnapshot.current); focusSnapshot.current = null; } }}
                  onKeyDown={e => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Delete') { e.preventDefault(); deleteRow(l.key); return; }
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    applyShorthand(l, l.priceText);
                    nextRowAfter(l.key); // Enter در آخرین فیلد یعنی ردیف بعد
                  }} /></td>
                <td>{p && l.priceRials > 0 ? (
                  <span className="row" style={{ flexWrap: 'nowrap', gap: 5 }}>
                    {chg.direction === 'up' && <Badge kind="bad">▲ {faPct(chg.pct)}</Badge>}
                    {chg.direction === 'down' && <Badge kind="ok">▼ {faPct(Math.abs(chg.pct))}</Badge>}
                    {chg.direction === 'same' && <Badge>بدون تغییر</Badge>}
                    {chg.direction === 'none' && <Badge>خرید اول</Badge>}
                    <Badge kind={margin < 15 ? 'warn' : 'ok'}>حاشیه {faPct(margin)}</Badge>
                  </span>) : <span className="muted">—</span>}</td>
                <td><input className="input num" style={{ width: 80 }} placeholder="همان مقدار" value={l.receivedText}
                  onChange={e => patchLine(l.key, { receivedText: e.target.value })} /></td>
                <td style={{ minWidth: 110 }}><MoneyInput value={l.discountRials}
                  onChange={v => patchLine(l.key, { discountRials: v })} /></td>
                <td><input className="input num" style={{ width: 64 }} inputMode="decimal"
                  value={l.vatRateBp ? String(l.vatRateBp / 100) : ''} placeholder="۰"
                  onChange={e => patchLine(l.key, { vatRateBp: Math.round(parseFaNumber(e.target.value) * 100) })} /></td>
                <td className="num-cell"><strong>{lineAmount(l) > 0 || p ? faMoney(lineAmount(l)) : '—'}</strong>
                  {p && l.receivedText.trim() !== '' && receivedBase(l) !== qtyBase(l) &&
                    <div><Badge kind="bad">مغایرت دریافتی</Badge></div>}</td>
                <td><button className="icon-btn" aria-label="حذف ردیف (Ctrl+Del)" onClick={() => deleteRow(l.key)}>
                  <Icon name="trash" size={16} /></button></td>
              </tr>);
          })}</tbody>
        </table></div>
        {warnings.map(w => <p key={w.productId} style={{ marginTop: 8 }}><Badge kind="bad">
          هشدار افزایش قیمت {w.name}: {faPct(w.riseBp / 100)} — حاشیه سود فروشگاه {faPct(w.storeMarginBp / 100)}؛ قیمت فروش خودکار عوض نمی‌شود.
        </Badge></p>)}
        <p className="muted" style={{ marginTop: 10 }}>
          ردیف‌ها را می‌توانید از اکسل بچسبانید (نام/بارکد، مقدار، قیمت تومان) و در فیلد مقدار یا قیمت
          میان‌بر «مقدار*قیمت» بزنید؛ مثل ۱۰*۲۵۰۰۰۰.
        </p>
      </Card>

      {/* جمع‌ها، تطبیق کاغذی و نوار پرداخت همان صفحه */}
      <Card title="جمع و پرداخت" icon="wallet" className="purchase-pay">
        <div className="row" style={{ alignItems: 'stretch' }}>
          <div style={{ flex: '1 1 300px' }}>
            <div className="summary-line"><span>جمع اقلام پس از تخفیف ردیف</span><strong>{faMoney(gross)}</strong></div>
            <div className="summary-line"><span>تخفیف کلی</span><strong>{faMoney(header.discount)}</strong></div>
            <div className="summary-line"><span>کرایه حمل</span><strong>{faMoney(freight)}</strong></div>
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

        <div className="pay-methods" style={{ marginTop: 14, gridTemplateColumns: 'repeat(4,1fr)' }}>
          {([['cash', 'نقد', 'cash'], ['card', 'کارت', 'card'], ['cheque', 'چک', 'cheque'], ['credit', 'نسیه', 'users']] as const).map(([k, label, icon]) => (
            <button key={k} className={`pay-method ${payMethod === k ? 'active' : ''}`}
              onClick={() => {
                setPayMethod(k);
                if (k === 'cheque' && !cheque.amount) setCheque(c => ({ ...c, amount: total, bankAccountId: c.bankAccountId || bankAccounts[0]?.id || 0 }));
              }}>
              <Icon name={icon} size={22} />{label}</button>))}
        </div>
        {(payMethod === 'cash' || payMethod === 'card') && (
          <div style={{ marginTop: 12, maxWidth: 340 }}>
            <Field label={`مبلغ پرداختی ${payMethod === 'cash' ? 'نقدی' : 'کارت‌به‌کارت'} (تومان) — کمتر از کل یعنی مانده نسیه`}>
              <MoneyInput value={payAmount ?? total} onChange={setPayAmount} /></Field>
          </div>)}
        {payMethod === 'cheque' && (
          <div className="row" style={{ marginTop: 12 }}>
            <Field label="حساب بانکی چک"><select className="input" value={cheque.bankAccountId}
              onChange={e => setCheque({ ...cheque, bankAccountId: +e.target.value, leafId: 0, number: '' })}>
              <option value={0}>انتخاب حساب</option>
              {bankAccounts.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
            <Field label="برگ سفید دسته‌چک"><select className="input" value={cheque.leafId}
              onChange={e => {
                const leaf = blankLeaves.find(x => x.id === +e.target.value);
                setCheque({ ...cheque, leafId: +e.target.value, number: leaf?.cheque_number ?? cheque.number });
              }}>
              <option value={0}>بدون برگ (شماره دستی)</option>
              {blankLeaves.map(l => <option key={l.id} value={l.id}>برگ {l.cheque_number}{l.series ? ` — سری ${l.series}` : ''}</option>)}
            </select></Field>
            <Field label="شماره چک"><input className="input num" value={cheque.number}
              onChange={e => setCheque({ ...cheque, number: e.target.value })} /></Field>
            <Field label="مبلغ چک (تومان)"><MoneyInput value={cheque.amount}
              onChange={v => setCheque({ ...cheque, amount: v })} /></Field>
            <Field label="سررسید چک"><input className="input" type="date" value={cheque.due}
              onChange={e => setCheque({ ...cheque, due: e.target.value })} /></Field>
            <Field label="شناسه صیادی (۱۶ رقم)"><input className="input num" value={cheque.sayad}
              onChange={e => setCheque({ ...cheque, sayad: e.target.value })} /></Field>
          </div>)}
        {credit > 0 && payMethod !== 'credit' && <p style={{ marginTop: 12 }}>
          <Badge kind="warn">مانده بدهی به تأمین‌کننده: {faMoney(credit)}</Badge></p>}
        {payMethod === 'credit' && total > 0 && <p style={{ marginTop: 12 }}>
          <Badge kind="warn">کل مبلغ نسیه و بدهی به تأمین‌کننده ثبت می‌شود: {faMoney(total)}</Badge></p>}
        {credit < 0 && <p style={{ marginTop: 12 }}><Badge kind="bad">پرداخت و چک از مبلغ خرید بیشتر است</Badge></p>}

        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn primary big" style={{ flex: '2 1 260px', width: 'auto' }} onClick={() => void submit()}>
            <Icon name="check" size={20} />ثبت نهایی خرید <span className="kbd">Ctrl+Enter</span></button>
          <button className="btn big" style={{ flex: '1 1 180px', width: 'auto' }} onClick={() => void saveServerDraft()}>
            ذخیره پیش‌نویس</button>
        </div>
        <p className="muted" style={{ textAlign: 'center', marginTop: 12, lineHeight: 2 }}>
          میان‌برها: <span className="kbd">F2</span> جستجوی کالا، <span className="kbd">Enter</span> انتخاب کالا (کالای تازه باشد همان‌جا ساخته می‌شود) و رفتن به مقدار/قیمت/ردیف بعد،
          <span className="kbd">Shift+Enter</span> ساخت کالای جدید،
          <span className="kbd">↑</span><span className="kbd">↓</span> انتخاب از فهرست، <span className="kbd">Tab</span> فیلدهای فرعی،
          <span className="kbd">Ctrl+Del</span> حذف ردیف، <span className="kbd">Ctrl+Z</span> بازگشت،
          <span className="kbd">Ctrl+Y</span> جلو، <span className="kbd">Ctrl+Enter</span> ثبت نهایی.
          پیش‌نویس خودکار ذخیره می‌شود و بعد از بسته شدن ناگهانی برمی‌گردد.
        </p>
      </Card>

      {supplierForm && <PartyForm s={s} kind="supplier" onClose={() => setSupplierForm(false)}
        onSaved={id => pickSupplier(id)} />}
      {productForm && <QuickProductForm s={s} prefill={productForm}
        onClose={() => { setProductForm(null); focusField(productForm.rowKey, 'search'); }}
        onSaved={(p, price) => {
          setCreated(c => ({ ...c, [p.id]: p }));
          const rowKey = productForm.rowKey;
          const existing = lines.find(l => l.productId === p.id && l.key !== rowKey);
          if (existing) { // همین کالا در ردیف دیگری هست: مقدارش یکی زیاد، ردیف جاری خالی
            const qty = existing.qty + 1;
            patchLine(existing.key, { qty, qtyText: qty.toLocaleString('fa-IR', { maximumFractionDigits: 3 }) });
            patchLine(rowKey, { query: '' });
            setProductForm(null);
            focusField(existing.key, 'qty');
            return;
          }
          const cur = lines.find(l => l.key === rowKey);
          const qty = cur && cur.qty > 0 ? cur.qty : 1;
          patchLine(rowKey, {
            productId: p.id, query: p.name, qty,
            qtyText: qty.toLocaleString('fa-IR', { maximumFractionDigits: 3 }),
            priceRials: price, priceText: fmtInput(price), vatRateBp: p.vatRateBp ?? 0,
          });
          setProductForm(null);
          focusField(rowKey, 'qty'); // برگشت به همان ردیف، فوکوس روی مقدار
        }} />}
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

// ساخت سریع کالا از داخل ردیف: نام، واحد، قیمت خرید، قیمت فروش؛ بعد به همان ردیف برمی‌گردد.
function QuickProductForm({ s, prefill, onClose, onSaved }: {
  s: Store; prefill: { rowKey: string; name: string; barcode: string };
  onClose: () => void; onSaved: (p: Product, purchasePrice: number) => void;
}) {
  const [f, setF] = useState({
    name: prefill.name, barcode: prefill.barcode, unit: 'count',
    purchasePriceRials: 0, storePriceRials: 0,
  });
  const formRef = useRef<HTMLDivElement>(null);
  const set = (k: string, v: any) => setF(prev => ({ ...prev, [k]: v }));
  async function save() {
    if (!f.name.trim()) return;
    const created = await s.act(() => api().createProduct({
      name: f.name.trim(), barcode: f.barcode.trim() || null, unit: f.unit,
      purchasePriceRials: f.purchasePriceRials,
      storePriceRials: f.storePriceRials, sitePriceRials: f.storePriceRials, minStock: 2,
    }), 'کالا ثبت شد و به همان ردیف برگشت');
    if (created) onSaved(created, f.purchasePriceRials);
  }
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const els = Array.from(formRef.current?.querySelectorAll<HTMLElement>('input, select') ?? []);
    const idx = els.indexOf(e.target as HTMLElement);
    if (idx >= 0 && idx < els.length - 1) els[idx + 1].focus();
    else void save();
  }
  return (
    <Modal title="کالای جدید — ساخت سریع داخل فاکتور خرید" onClose={onClose}>
      <div ref={formRef} onKeyDown={onKeyDown} style={{ display: 'grid', gap: 12 }}>
        <p className="muted" style={{ margin: 0 }}>
          این کالا قبلاً در سیستم نبود؛ همین‌جا ساخته می‌شود و به همان ردیف فاکتور برمی‌گردد.
          {prefill.barcode ? ' بارکدی که اسکن کردی از قبل پر شده؛ فقط نامش را بنویس.' : ' نامی که تایپ کردی از قبل پر شده است.'}
        </p>
        <Field label="نام کالا *"><input className="input" autoFocus value={f.name}
          onChange={e => set('name', e.target.value)} placeholder="نام کالا" /></Field>
        <div className="row">
          <Field label="واحد"><select className="input" value={f.unit} onChange={e => set('unit', e.target.value)}>
            <option value="count">عددی</option><option value="weight">وزنی (قیمت هر کیلو)</option></select></Field>
          <Field label="بارکد"><input className="input num" value={f.barcode}
            onChange={e => set('barcode', e.target.value)} placeholder="بارکد روی کالا" /></Field>
        </div>
        <div className="row">
          <Field label="قیمت خرید (تومان)"><MoneyInput value={f.purchasePriceRials}
            onChange={v => set('purchasePriceRials', v)} /></Field>
          <Field label="قیمت فروش فروشگاه (تومان)"><MoneyInput value={f.storePriceRials}
            onChange={v => set('storePriceRials', v)} /></Field>
        </div>
        <div className="row end">
          <span className="muted" style={{ marginInlineEnd: 'auto' }}>Enter یعنی فیلد بعدی؛ آخرش کالا به همان ردیف برمی‌گردد.</span>
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn primary" disabled={!f.name.trim()} onClick={() => void save()}>ثبت کالا و برگشت به ردیف</button>
        </div>
      </div>
    </Modal>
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
