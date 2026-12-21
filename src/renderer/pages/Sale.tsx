import { useEffect, useMemo, useRef, useState } from 'react';
import { api, faMoney, faNum, parseNum, type Product, type Store } from '../api';
import { ThermalReceipt } from '../Receipt';
import { checkReceipt, type ReceiptData } from '../../shared/receipt';
import { Badge, Card, Confirm, Empty, Field, Icon, Modal, MoneyInput, ProductThumb, SearchBox } from '../ui';
import { formatQty, lineAmountRials, toShamsi } from '../../shared/format';
import { HELD_SALES_KEY, POS_SECTIONS, POS_SETTINGS_KEY, parsePosSettings, type PosSectionKey, type PosSettings, cartCounts, cashChange, cleanMobileInput, cleanPct, mobileHint, needsBankAccount, isScannerSequence, normalizeIranMobile, parseHeldSales, quickCashAmounts, stepQty, stockWarning, type HeldSale } from '../../shared/posUx';
import { beep } from './PurchaseParts';
import { localIsoDate } from '../../shared/jalali';

interface Line { productId: number; qty: number; }
const newRequestId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const PAY = [
  { key: 'cash', label: 'نقدی', icon: 'cash' },
  { key: 'card_reader', label: 'کارتخوان', icon: 'card' },
  { key: 'card_to_card', label: 'کارت‌به‌کارت', icon: 'swap' },
  { key: 'credit', label: 'نسیه', icon: 'users' },
] as const;

export function SalePage({ s, onDoc }: { s: Store; onDoc: (doc: any) => void }) {
  const [query, setQuery] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [customerId, setCustomerId] = useState(0);
  const [clubMobile, setClubMobile] = useState('');
  const [clubMsg, setClubMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const [discPct, setDiscPct] = useState(0);
  const [discAmt, setDiscAmt] = useState(0);
  const [shipping, setShipping] = useState(0);
  // تنظیمات صندوق (چرخ‌دنده): روی همین کامپیوتر می‌ماند.
  const [posCfg, setPosCfg] = useState<PosSettings>(() => parsePosSettings(localStorage.getItem(POS_SETTINGS_KEY)));
  const [showCfg, setShowCfg] = useState(false);
  useEffect(() => { localStorage.setItem(POS_SETTINGS_KEY, JSON.stringify(posCfg)); }, [posCfg]);
  const cfgRef = useRef(posCfg); cfgRef.current = posCfg;
  const show = (k: PosSectionKey) => posCfg.show[k] !== false;
  const showCfgRef = useRef(showCfg); showCfgRef.current = showCfg;
  const [method, setMethod] = useState<string>(posCfg.defaultMethod);
  const [paid, setPaid] = useState<number | null>(null);
  const [combined, setCombined] = useState(false);
  const [parts, setParts] = useState<Record<string, number>>({ cash: 0, card_reader: 0, card_to_card: 0 });
  const [confirm, setConfirm] = useState(false);
  // قفل ثبت: تا فاکتور ذخیره نشده، دکمه و کلیدها دوباره ثبت نمی‌کنند؛ شناسهٔ سبد هم ثبت تکراری را در بک‌اند می‌بندد.
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [requestId, setRequestId] = useState(() => newRequestId());
  const [printDoc, setPrintDoc] = useState<any>(null);
  const [previewDoc, setPreviewDoc] = useState<any>(null); // پیش‌نمایش فیش بعد از ثبت (اگر در تنظیمات روشن باشد)
  const previewRef = useRef<any>(null); previewRef.current = previewDoc;
  const [storePhone, setStorePhone] = useState('');
  useEffect(() => { api().getSetting('store_phone').then((v: any) => setStorePhone(String(v ?? ''))).catch(() => {}); }, []);
  const [printers, setPrinters] = useState<{ name: string; displayName: string; isDefault: boolean }[]>([]);
  const [cashReceived, setCashReceived] = useState<number | null>(null);
  const [held, setHeld] = useState<HeldSale[]>(() => parseHeldSales(localStorage.getItem(HELD_SALES_KEY)));
  const [holdName, setHoldName] = useState('');
  const [deleteHeld, setDeleteHeld] = useState<HeldSale | null>(null);
  const [scanMsg, setScanMsg] = useState<{ kind: 'ok' | 'bad' | 'warn'; text: string } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scanBuf = useRef<{ chars: string; times: number[]; target: EventTarget | null; targetValue: string }>({ chars: '', times: [], target: null, targetValue: '' });
  useEffect(() => { localStorage.setItem(HELD_SALES_KEY, JSON.stringify(held)); }, [held]);
  useEffect(() => { searchRef.current?.focus(); }, []);

  const byId = (id: number) => s.products.find(p => p.id === id)!;
  const gross = lines.reduce((a, l) => a + lineAmountRials(l.qty, byId(l.productId).storePriceRials, byId(l.productId).unit), 0);
  // همان گرد کردن برنامه: درصد به «صدم درصد» (bp) و Math.round روی هر ردیف.
  const pctBp = Math.round(cleanPct(discPct) * 100);
  const pctDisc = lines.reduce((a, l) => a + Math.round(lineAmountRials(l.qty, byId(l.productId).storePriceRials, byId(l.productId).unit) * pctBp / 10000), 0);
  const total = Math.max(0, gross - pctDisc - discAmt + shipping);
  const cash = cashChange(total, cashReceived);
  const paidAmount = combined ? parts.cash + parts.card_reader + parts.card_to_card
    : method === 'credit' ? 0 : method === 'cash' ? cash.recordedRials : (paid ?? total);
  const credit = total - paidAmount;
  const canSubmitBase = lines.length > 0 && credit >= 0 && !(credit > 0 && !customerId && !clubMobile.trim()) && !mobileHint(clubMobile);
  const hasBank = s.banks.some(b => b.kind === 'bank' && (b as any).active !== 0);
  const bankMissing = needsBankAccount(method, combined, parts) && !hasBank;
  const canSubmit = canSubmitBase && !bankMissing;
  const canSubmitRef = useRef(canSubmit); canSubmitRef.current = canSubmit;
  const counts = cartCounts(lines.map(l => ({ qty: l.qty, unit: byId(l.productId).unit })));
  const payLabel = combined ? 'ترکیبی' : (PAY.find(m => m.key === method)?.label ?? method);
  const stockWarnLines = lines.flatMap(l => {
    const p = byId(l.productId); const w = stockWarning(l.qty, p.stockQty);
    return w ? [{ p, w }] : [];
  });

  const matches = useMemo(() => {
    const q = query.trim();
    if (!q) return [];
    return s.products.filter(p => p.name.includes(q) || (p.barcode && p.barcode.includes(q)) || (p.barcodes ?? []).some(b => b.includes(q))).slice(0, 8);
  }, [query, s.products]);

  function addProduct(p: Product, scanned = false) {
    const step = p.unit === 'weight' ? 500 : 1;
    const newQty = (lines.find(l => l.productId === p.id)?.qty ?? 0) + step;
    setLines(ls => {
      const ex = ls.find(l => l.productId === p.id);
      return ex ? ls.map(l => l.productId === p.id ? { ...l, qty: l.qty + step } : l) : [...ls, { productId: p.id, qty: step }];
    });
    const w = stockWarning(newQty, p.stockQty);
    if (w === 'out') setScanMsg({ kind: 'warn', text: `«${p.name}» موجودی ندارد؛ اگر واقعاً در قفسه هست، موجودی را اصلاح کنید.` });
    else if (w === 'over') setScanMsg({ kind: 'warn', text: `مقدار «${p.name}» از موجودی (${formatQty(p.stockQty, p.unit)}) بیشتر شد.` });
    else setScanMsg({ kind: 'ok', text: `«${p.name}» اضافه شد.` });
    if (scanned) beep(w ? 'unknown' : 'ok');
    setQuery(''); searchRef.current?.focus();
  }
  function resetCart() {
    setLines([]); setCustomerId(0); setClubMobile(''); setClubMsg(null); setDiscPct(0); setDiscAmt(0); setShipping(0);
    setPaid(null); setCashReceived(null); setMethod(cfgRef.current.defaultMethod); setCombined(false);
    setParts({ cash: 0, card_reader: 0, card_to_card: 0 }); setQuery(''); setHoldName('');
    setRequestId(newRequestId());
    searchRef.current?.focus();
  }
  function snapshot(label: string): HeldSale {
    return {
      id: Date.now(), label, savedAt: new Date().toISOString(), lines, customerId, clubMobile,
      discPct, discAmt, shipping, method, combined, parts,
    };
  }
  function holdCart() {
    if (!lines.length) return;
    const time = new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    setHeld(h => [snapshot(holdName.trim() || `فاکتور ساعت ${time}`), ...h]);
    resetCart();
    setScanMsg({ kind: 'ok', text: 'فاکتور نگه داشته شد؛ مشتری بعدی را حساب کنید.' });
  }
  function recallHeld(h: HeldSale) {
    // سبد فعلی گم نمی‌شود: خودش نگه داشته می‌شود و جای آن فاکتور قبلی می‌آید.
    setHeld(list => {
      const rest = list.filter(x => x.id !== h.id);
      return lines.length ? [snapshot(`فاکتور ساعت ${new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}`), ...rest] : rest;
    });
    setLines(h.lines.filter(l => s.products.some(p => p.id === l.productId)));
    setCustomerId(h.customerId); setClubMobile(h.clubMobile ?? ''); setClubMsg(null); setDiscPct(h.discPct); setDiscAmt(h.discAmt); setShipping(h.shipping);
    setMethod(h.method); setCombined(h.combined); setParts(h.parts);
    setPaid(null); setCashReceived(null); setQuery('');
    setScanMsg({ kind: 'ok', text: `فاکتور «${h.label}» برگشت.` });
    searchRef.current?.focus();
  }
  function onSearchKey(e: React.KeyboardEvent) {
    if (e.key !== 'Enter') return;
    const exact = s.products.find(p => (p.barcode && p.barcode === query.trim()) || (p.barcodes ?? []).includes(query.trim()));
    if (exact) addProduct(exact, true);
    else if (matches.length === 1) addProduct(matches[0]);
    else if (query.trim()) { beep('unknown'); setScanMsg({ kind: 'bad', text: `کالایی با «${query.trim()}» پیدا نشد.` }); }
  }
  // اسکن از هر جای صفحه: توالی خیلی سریعِ حرف‌ها + Enter یعنی اسکنر، نه تایپ دستی.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (submittingRef.current) { if (e.key === 'Enter' || e.key === cfgRef.current.submitKey) e.preventDefault(); return; }
      if (showCfgRef.current) return; // پنجرهٔ تنظیمات باز است
      if (previewRef.current) {
        if (e.key === 'Enter' || e.key === cfgRef.current.submitKey) {
          e.preventDefault(); e.stopPropagation();
          const d = previewRef.current; setPreviewDoc(null); void printNowRef.current(d, cfgRef.current.printCopies);
        }
        return;
      }
      // کلید ثبت (پیش‌فرض F2): بار اول پیام تأیید، بار دوم (یا Enter) ثبت، چاپ و تمام.
      // اگر در تنظیمات «پیام تأیید» خاموش باشد، همان بار اول ثبت می‌شود.
      if (e.key === cfgRef.current.submitKey) {
        e.preventDefault(); e.stopPropagation();
        if (confirm) { setConfirm(false); void submitRef.current(); }
        else if (linesRef.current.length && canSubmitRef.current) askOrSubmitRef.current();
        return;
      }
      if (confirm) {
        if (e.key === 'Enter') { e.preventDefault(); setConfirm(false); void submitRef.current(); }
        if (e.key === 'Escape') setConfirm(false);
        return;
      }
      if (e.altKey && e.key.toLowerCase() === 'h') { e.preventDefault(); holdRef.current(); return; }
      if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        const k = PAY[Number(e.key) - 1].key;
        if (cfgRef.current.show[('method_' + k) as PosSectionKey] !== false) { setCombined(false); setMethod(k); }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        // پرداخت دقیق با همان روشی که صندوقدار انتخاب کرده (نه همیشه نقدی).
        if (linesRef.current.length && canSubmitRef.current) {
          if (methodRef.current === 'cash') setCashReceived(null); else setPaid(null);
          askOrSubmitRef.current();
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const buf = scanBuf.current;
      if (e.key === 'Enter') {
        if (isScannerSequence(buf.times) && buf.chars.length >= 4) {
          e.preventDefault(); e.stopPropagation();
          const code = buf.chars.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
          const exact = s.products.find(p => (p.barcode && p.barcode === code) || (p.barcodes ?? []).includes(code));
          if (exact) addRef.current(exact, true);
          else { beep('unknown'); setScanMsg({ kind: 'bad', text: `بارکد «${code}» شناخته نشد؛ کالا در برنامه نیست.` }); setQuery(''); searchRef.current?.focus(); }
        }
        scanBuf.current = { chars: '', times: [], target: null, targetValue: '' };
        return;
      }
      if (e.key.length !== 1) { scanBuf.current = { chars: '', times: [], target: null, targetValue: '' }; return; }
      const now = performance.now();
      if (!buf.chars || now - buf.times[buf.times.length - 1] > 50) {
        const t = e.target as HTMLInputElement | null;
        scanBuf.current = { chars: e.key, times: [now], target: e.target, targetValue: t?.value ?? '' };
        return;
      }
      buf.chars += e.key; buf.times.push(now);
      if (buf.chars.length >= 4 && isScannerSequence(buf.times)) {
        // اسکنر قطعی شد: حرف‌های بعدی وارد هیچ کادری نشوند و حرف‌های اولِ رفته در کادر برگردند.
        e.preventDefault();
        const t = buf.target as HTMLInputElement | null;
        if (t && 'value' in t && t.value !== buf.targetValue) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          setter?.call(t, buf.targetValue);
          t.dispatchEvent(new Event('input', { bubbles: true }));
          if (t === searchRef.current) setQuery(buf.targetValue);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [confirm, s.products]);
  const submitRef = useRef(submit); submitRef.current = submit;
  const holdRef = useRef(holdCart); holdRef.current = holdCart;
  const addRef = useRef(addProduct); addRef.current = addProduct;
  const linesRef = useRef(lines); linesRef.current = lines;
  const methodRef = useRef(method); methodRef.current = method;

  /** شماره موبایل باشگاه: اینجا فقط درستی شماره چک می‌شود و عضو بودنش گفته می‌شود؛ اسم کسی نشان داده نمی‌شود.
   * مشتری تازه فقط همراه ثبت خود فاکتور ساخته می‌شود، نه با نوشتن شماره. */
  async function resolveClub(): Promise<string | null | false> {
    const raw = clubMobile.trim();
    if (!raw) return null;
    const mobile = normalizeIranMobile(raw);
    if (!mobile) {
      setClubMsg({ kind: 'bad', text: 'شماره موبایل درست نیست؛ باید ۱۱ رقم و با ۰۹ شروع شود. درستش کنید یا خالی بگذارید تا فروش بدون باشگاه ثبت شود.' });
      return false;
    }
    try {
      const r = await api().clubLookup(mobile);
      setClubMobile(mobile);
      setClubMsg({ kind: 'ok', text: r.member ? 'عضو باشگاه است.' : 'عضو تازه؛ با ثبت فاکتور در باشگاه ثبت می‌شود.' });
      return mobile;
    } catch (e: any) {
      setClubMsg({ kind: 'bad', text: e?.message ?? 'بررسی شماره موبایل انجام نشد.' });
      return false;
    }
  }
  async function submit() {
    if (submittingRef.current || !canSubmit) return;
    submittingRef.current = true; setSubmitting(true);
    try { await submitInner(); } finally { submittingRef.current = false; setSubmitting(false); }
  }
  async function submitInner() {
    const club = customerId ? null : await resolveClub();
    if (club === false) return;
    const payments = combined
      ? Object.entries(parts).filter(([, v]) => v > 0).map(([m, v]) => ({ method: m, amountRials: v }))
      : method !== 'credit' && paidAmount > 0 ? [{ method, amountRials: paidAmount }] : [];
    const id = await s.act(() => api().postSale({
      customerId: customerId || null, clubMobile: club || undefined, clientRequestId: requestId,
      lines, discountPercentBp: Math.round(cleanPct(discPct) * 100),
      discountAmountRials: discAmt, shippingRials: shipping, payments,
    }), 'فاکتور فروش ثبت شد');
    if (id) {
      if (club) void s.refresh();
      const doc = await api().getDocument(id);
      resetCart(); // مشتری و روش پرداخت نفر بعدی از صفر است
      await printReceipt(doc);
    }
  }

  /** چاپ مستقیم فیش روی چاپگر پیش‌فرض؛ اگر چاپ نشد، فاکتور ثبت‌شده باز می‌شود تا از آنجا PDF/چاپ بگیرند. */
  function askOrSubmit() {
    if (cfgRef.current.confirmBeforeSave) setConfirm(true); else void submit();
  }
  const askOrSubmitRef = useRef(askOrSubmit); askOrSubmitRef.current = askOrSubmit;
  const printNowRef = useRef((d: any, c: number) => printNow(d, c)); printNowRef.current = (d: any, c: number) => printNow(d, c);
  async function printReceipt(doc: any) {
    const fa = (window as any).fileApi;
    if (!cfgRef.current.autoPrint && !cfgRef.current.previewBeforePrint) { s.toast('فاکتور ثبت شد'); return; }
    let rd: ReceiptData;
    try { rd = await api().getReceipt(doc.id); } catch (e: any) { s.toast(`فاکتور ثبت شد ولی فیش ساخته نشد: ${e?.message ?? e}`, 'err'); onDoc(doc); return; }
    if (cfgRef.current.previewBeforePrint) { setPreviewDoc(rd); return; }
    if (!fa?.printReceipt) { onDoc(doc); return; }
    await printNow(rd, cfgRef.current.printCopies, false, doc);
  }
  /** چاپ واقعی فیش روی چاپگر انتخاب‌شده (یا پیش‌فرض ویندوز). */
  async function printNow(doc: ReceiptData, copies: number, test = false, rawDoc?: any) {
    const fa = (window as any).fileApi;
    if (!fa?.printReceipt) { s.toast('چاپ فقط داخل برنامهٔ ویندوز کار می‌کند', 'err'); return; }
    // درستی: جمع کالاها − تخفیف + ارسال باید دقیقاً قابل پرداخت باشد؛ وگرنه چاپ نمی‌شود.
    const chk = checkReceipt(doc);
    if (!chk.ok) { s.toast(`فیش چاپ نشد: ${chk.error}`, 'err'); if (rawDoc) onDoc(rawDoc); return; }
    setPrintDoc(doc);
    await new Promise(r => setTimeout(r, 120)); // فیش رندر شود
    document.body.classList.add('printing-receipt');
    try {
      let r: any = { ok: true };
      for (let i = 0; i < copies && r?.ok; i++) r = await fa.printReceipt(cfgRef.current.printerName || undefined);
      if (!r?.ok) {
        if (test) s.toast(`چاپ آزمایشی انجام نشد (${r?.reason ?? 'چاپگر'})؛ چاپگر را عوض کنید یا روشنش کنید`, 'err');
        else { s.toast(`فاکتور ثبت شد ولی چاپ نشد (${r?.reason ?? 'چاپگر'})؛ از پنجرهٔ فاکتور چاپ بگیرید`, 'err'); if (rawDoc) onDoc(rawDoc); }
      } else if (test) s.toast('چاپ آزمایشی فرستاده شد');
    } finally {
      document.body.classList.remove('printing-receipt');
      setPrintDoc(null);
      if (!test) searchRef.current?.focus();
    }
  }
  async function loadPrinters() {
    const fa = (window as any).fileApi;
    if (!fa?.listPrinters) return;
    try { setPrinters(await fa.listPrinters()); } catch { setPrinters([]); }
  }
  useEffect(() => { if (showCfg) void loadPrinters(); }, [showCfg]);
  /** فیش نمونه برای پیش‌نمایش و چاپ آزمایشی در تنظیمات. */
  const sampleDoc: ReceiptData = sampleReceipt(storePhone);

  return (
    <div className="grid sale">
      {printDoc && <div className="print-receipt-only"><ThermalReceipt r={printDoc} invert={posCfg.invertSavings} /></div>}
      <div>
        <Card title="فاکتور فروش جدید" icon="cart"
          action={<span className="row" style={{ alignItems: 'center', gap: 6 }}>
            <span className="chip">{toShamsi(localIsoDate())}</span>
            <button className="icon-btn" aria-label="تنظیمات صندوق" title="تنظیمات صندوق" onClick={() => setShowCfg(true)}>
              <Icon name="settings" size={18} /></button></span>}>
          {scanMsg && <p style={{ marginBottom: 12 }}>
            <Badge kind={scanMsg.kind === 'ok' ? 'ok' : scanMsg.kind === 'warn' ? 'warn' : 'bad'}>{scanMsg.text}</Badge></p>}
          {show('heldList') && held.length > 0 && (
            <div style={{ marginBottom: 12, display: 'grid', gap: 6 }}>
              <strong>فاکتورهای نگه‌داشته ({faNum(held.length)})</strong>
              {held.map(h => (
                <div key={h.id} className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>{h.label} <span className="muted">— {faNum(h.lines.length)} قلم</span></span>
                  <span className="row">
                    <button className="btn ghost" onClick={() => recallHeld(h)}>برگردان</button>
                    <button className="icon-btn" aria-label="حذف فاکتور نگه‌داشته" onClick={() => setDeleteHeld(h)}>
                      <Icon name="trash" size={16} /></button>
                  </span>
                </div>))}
            </div>)}
          <div className="search-box" data-tour="sale-search" style={{ marginBottom: 12 }}>
            <Icon name="barcode" size={18} />
            <input ref={searchRef} className="input" placeholder="بارکد را اسکن کنید یا نام کالا را جست‌وجو کنید… (Enter)"
              value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onSearchKey} />
          </div>
          {matches.length > 0 && (
            <div style={{ marginBottom: 12, display: 'grid', gap: 6 }}>
              {matches.map(p => (
                <button key={p.id} className="btn ghost" style={{ justifyContent: 'space-between' }} onClick={() => addProduct(p)}>
                  <span className="product-cell">{show('thumbs') && <ProductThumb product={p} size={38} />}
                  <span>{p.name} <span className="muted">(موجودی: {formatQty(p.stockQty, p.unit)})</span></span></span>
                  <strong>{faMoney(p.storePriceRials)}{p.unit === 'weight' ? ' / کیلو' : ''}</strong>
                </button>))}
            </div>)}
          <div data-tour="sale-lines">
          {lines.length === 0 ? <Empty text="کالایی به فاکتور اضافه نشده است؛ بارکد بزنید یا جست‌وجو کنید" /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>ردیف</th><th>کالا</th><th>مقدار</th><th>قیمت واحد (تومان)</th><th>مبلغ کل</th><th></th></tr></thead>
              <tbody>{lines.map((l, i) => {
                const p = byId(l.productId);
                return <tr key={l.productId}>
                  <td>{faNum(i + 1)}</td>
                  <td><div className="product-cell">{show('thumbs') && <ProductThumb product={p} size={38} />}
                    <div>{p.name}<div className="muted">موجودی: {formatQty(p.stockQty, p.unit)}
                      {stockWarning(l.qty, p.stockQty) === 'out' && <> <Badge kind="bad">ناموجود</Badge></>}
                      {stockWarning(l.qty, p.stockQty) === 'over' && <> <Badge kind="warn">بیش از موجودی</Badge></>}
                    </div></div></div></td>
                  <td><div className="row" style={{ alignItems: 'center', flexWrap: 'nowrap', gap: 4 }}>
                    <button className="btn ghost" aria-label="کم کردن مقدار" style={{ minWidth: 40, padding: '6px 0', fontSize: 18 }}
                      onClick={() => {
                        const nq = stepQty(l.qty, p.unit, -1);
                        setLines(ls => nq <= 0 ? ls.filter(x => x.productId !== l.productId)
                          : ls.map(x => x.productId === l.productId ? { ...x, qty: nq } : x));
                      }}>−</button>
                    <input className="input num" style={{ width: 76 }} inputMode="decimal"
                      value={p.unit === 'weight' ? String(l.qty / 1000) : String(l.qty)}
                      onChange={e => {
                        const v = parseNum(e.target.value);
                        setLines(ls => ls.map(x => x.productId === l.productId
                          ? { ...x, qty: Math.max(0, Math.round(p.unit === 'weight' ? v * 1000 : v)) } : x));
                      }} />
                    <button className="btn ghost" aria-label="زیاد کردن مقدار" style={{ minWidth: 40, padding: '6px 0', fontSize: 18 }}
                      onClick={() => {
                        const nq = stepQty(l.qty, p.unit, 1);
                        setLines(ls => ls.map(x => x.productId === l.productId ? { ...x, qty: nq } : x));
                        const w = stockWarning(nq, p.stockQty);
                        if (w) setScanMsg({ kind: 'warn', text: w === 'out'
                          ? `«${p.name}» موجودی ندارد؛ اگر واقعاً در قفسه هست، موجودی را اصلاح کنید.`
                          : `مقدار «${p.name}» از موجودی (${formatQty(p.stockQty, p.unit)}) بیشتر شد.` });
                      }}>+</button>
                    <span className="muted">{p.unit === 'weight' ? 'کیلو' : 'عدد'}</span></div></td>
                  <td className="num-cell">{faMoney(p.storePriceRials)}</td>
                  <td className="num-cell"><strong>{faMoney(lineAmountRials(l.qty, p.storePriceRials, p.unit))}</strong></td>
                  <td><button className="icon-btn" aria-label="حذف ردیف" onClick={() => setLines(ls => ls.filter(x => x.productId !== l.productId))}>
                    <Icon name="trash" size={16} /></button></td>
                </tr>;
              })}</tbody>
            </table></div>)}
          </div>
          <div className="row" data-tour="sale-customer" style={{ marginTop: 14 }}>
            {show('clubMobile') && <Field label="شماره موبایل مشتری (باشگاه مشتریان)">
              <input className="input num" inputMode="numeric" dir="ltr" placeholder="09xxxxxxxxx" value={clubMobile} maxLength={11}
                onChange={e => { setClubMobile(cleanMobileInput(e.target.value)); setClubMsg(null); }}
                onBlur={() => { if (clubMobile.trim()) void resolveClub(); }}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void resolveClub(); } }} />
            </Field>}
            {show('customer') && <Field label="مشتری">
              <select className="input" value={customerId} onChange={e => { setCustomerId(+e.target.value); setClubMobile(''); setClubMsg(null); }}>
                <option value={0}>مشتری نقدی (بدون نام)</option>
                {s.customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select></Field>}
            {show('discountPct') && <Field label="تخفیف درصدی ٪">
              <input className="input num" inputMode="decimal" value={discPct || ''} placeholder="۰"
                onChange={e => setDiscPct(cleanPct(parseNum(e.target.value)))} /></Field>}
            {show('discountAmt') && <Field label="تخفیف مبلغی (تومان)"><MoneyInput value={discAmt} onChange={setDiscAmt} /></Field>}
            {show('shipping') && <Field label="کرایه حمل (تومان)"><MoneyInput value={shipping} onChange={setShipping} /></Field>}
          </div>
          {!clubMsg && mobileHint(clubMobile) && <p style={{ marginTop: 10 }}><Badge kind="warn">{mobileHint(clubMobile)}</Badge></p>}
          {clubMsg && <p style={{ marginTop: 10 }}>
            <Badge kind={clubMsg.kind === 'ok' ? 'ok' : 'bad'}>{clubMsg.text}</Badge></p>}
          {show('holdBox') && <div className="row" style={{ marginTop: 14, alignItems: 'end' }}>
            <Field label="نام فاکتور نگه‌داشته (اختیاری)">
              <input className="input" placeholder="مثلاً مشتری عسل" value={holdName}
                onChange={e => setHoldName(e.target.value)} /></Field>
            <button className="btn ghost" disabled={!lines.length} onClick={holdCart}>
              نگه‌داشتن فاکتور <span className="kbd">Alt+H</span></button>
          </div>}
        </Card>
      </div>
      <div>
        <Card title="پرداخت" icon="wallet">
          {show('countLine') && <div className="summary-line"><span>تعداد</span><strong>{faNum(counts.items)} قلم
            {counts.countQty > 0 && <> — {faNum(counts.countQty)} عدد</>}
            {counts.weightGrams > 0 && <> — {formatQty(counts.weightGrams, 'weight')}</>}</strong></div>}
          {show('summaryLines') && <>
          <div className="summary-line"><span>جمع اقلام</span><strong>{faMoney(gross)}</strong></div>
          <div className="summary-line"><span>تخفیف</span><strong>{faMoney(pctDisc + discAmt)}</strong></div>
          <div className="summary-line"><span>کرایه حمل</span><strong>{faMoney(shipping)}</strong></div></>}
          <div className="total-bar" data-tour="sale-total" style={{ margin: '14px 0' }}><span>مبلغ قابل پرداخت</span><span>{faMoney(total)}</span></div>
          <div className="pay-methods" data-tour="sale-pay">
            {PAY.filter(m => show(('method_' + m.key) as PosSectionKey) || (!combined && method === m.key)).map(m => (
              <button key={m.key} className={`pay-method ${!combined && method === m.key ? 'active' : ''}`}
                onClick={() => { setCombined(false); setMethod(m.key); }}>
                <Icon name={m.icon} size={22} />{m.label}</button>))}
          </div>
          {(show('combined') || combined) && <label className="row" style={{ marginTop: 12, alignItems: 'center', cursor: 'pointer' }}>
            <input type="checkbox" checked={combined} onChange={e => setCombined(e.target.checked)} />
            پرداخت ترکیبی (نقد + کارتخوان + کارت‌به‌کارت)
          </label>}
          {combined ? (
            <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
              {(['cash', 'card_reader', 'card_to_card'] as const).map(m => (
                <Field key={m} label={PAY.find(x => x.key === m)!.label + ' (تومان)'}>
                  <MoneyInput value={parts[m]} onChange={v => setParts({ ...parts, [m]: v })} /></Field>))}
            </div>
          ) : method === 'cash' ? (
            <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
              <Field label="پول دریافتی از مشتری (تومان)">
                <MoneyInput value={cash.receivedRials} onChange={setCashReceived} /></Field>
              <div className="row">
                {posCfg.quickCashButtons && quickCashAmounts(total).map((amt, i) => (
                  <button key={amt} className="btn ghost" onClick={() => setCashReceived(amt)}>
                    {i === 0 ? 'دقیق' : faMoney(amt)}</button>))}
              </div>
              {cash.changeRials > 0 && (
                <div className="total-bar"><span>باقی پول مشتری</span><span>{faMoney(cash.changeRials)}</span></div>)}
              {cash.remainingRials > 0 && total > 0 && (
                <p><Badge kind="warn">پول دریافتی {faMoney(cash.remainingRials)} کمتر از مبلغ فاکتور است</Badge></p>)}
            </div>
          ) : method !== 'credit' && (
            <div style={{ marginTop: 12 }}>
              <Field label="مبلغ دریافتی (تومان) — کمتر از مبلغ کل یعنی نسیه">
                <MoneyInput value={paid ?? total} onChange={setPaid} /></Field>
            </div>)}
          {credit > 0 && <p style={{ marginTop: 12 }}><Badge kind="warn">مانده نسیه: {faMoney(credit)}</Badge>
            {!customerId && !clubMobile.trim() && <span className="muted"> برای نسیه مشتری را انتخاب کنید یا شماره موبایل باشگاه را بزنید.</span>}</p>}
          {credit < 0 && <p style={{ marginTop: 12 }}><Badge kind="bad">دریافتی از مبلغ فاکتور بیشتر است</Badge></p>}
          {posCfg.stockWarnings && stockWarnLines.length > 0 && (
            <p style={{ marginTop: 12 }}><Badge kind="warn">
              هشدار موجودی: {stockWarnLines.map(({ p, w }) => w === 'out' ? `«${p.name}» ناموجود است` : `«${p.name}» بیش از موجودی است`).join('؛ ')}
            </Badge></p>)}
          {bankMissing && <p style={{ marginTop: 12 }}><Badge kind="bad">برای کارتخوان و کارت‌به‌کارت اول حساب بانکی فروشگاه را بسازید.</Badge>{' '}
            <button className="btn ghost" onClick={() => s.goIntent?.('cheques', 'banks')}>ساخت حساب بانکی</button></p>}
          <button className="btn primary big" data-tour="sale-submit" style={{ marginTop: 16 }} disabled={!canSubmit || submitting}
            onClick={() => askOrSubmit()}>
            <Icon name="check" size={20} />{submitting ? 'در حال ثبت…' : 'ثبت و چاپ'} <span className="kbd">{posCfg.submitKey}</span>
          </button>
          {show('shortcutsHelp') && <p className="muted" style={{ textAlign: 'center', marginTop: 10 }}>
            میان‌برها: <span className="kbd">{posCfg.submitKey}</span> ثبت و چاپ{posCfg.confirmBeforeSave ? ' (بار دوم تأیید)' : ''}، <span className="kbd">Ctrl+Enter</span> پرداخت دقیق با روش انتخاب‌شده،
            <span className="kbd">Alt+1 تا 4</span> روش پرداخت، <span className="kbd">Alt+H</span> نگه‌داشتن فاکتور،
            <span className="kbd">Enter</span> تأیید، <span className="kbd">Esc</span> بازگشت، <span className="kbd">F11</span> ماشین‌حساب
          </p>}
        </Card>
      </div>
      {previewDoc && (
        <Modal title="پیش‌نمایش فیش" onClose={() => { setPreviewDoc(null); searchRef.current?.focus(); }}>
          <div className="rc-preview"><ThermalReceipt r={previewDoc} invert={posCfg.invertSavings} /></div>
          <div className="row end" style={{ marginTop: 12 }}>
            <button className="btn ghost" onClick={() => { setPreviewDoc(null); searchRef.current?.focus(); }}>بدون چاپ</button>
            <button className="btn primary" autoFocus onClick={() => { const d = previewDoc; setPreviewDoc(null); void printNow(d, posCfg.printCopies); }}>
              <Icon name="print" size={17} />چاپ ({posCfg.submitKey} یا Enter)</button>
          </div>
        </Modal>)}
      {showCfg && (
        <Modal title="تنظیمات صندوق" onClose={() => { setShowCfg(false); searchRef.current?.focus(); }}>
          <div style={{ display: 'grid', gap: 12 }}>
            <Field label="روش پرداخت پیش‌فرض هر فاکتور تازه">
              <select className="input" value={posCfg.defaultMethod}
                onChange={e => { const v = e.target.value as PosSettings['defaultMethod']; setPosCfg(c => ({ ...c, defaultMethod: v, show: { ...c.show, [('method_' + v) as PosSectionKey]: true } })); if (!lines.length) setMethod(v); }}>
                {PAY.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
              </select></Field>
            <Field label="کلید ثبت و چاپ">
              <select className="input" value={posCfg.submitKey} onChange={e => setPosCfg(c => ({ ...c, submitKey: e.target.value === 'F9' ? 'F9' : 'F2' }))}>
                <option value="F2">F2</option><option value="F9">F9</option>
              </select></Field>
            <label className="row" style={{ alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={posCfg.confirmBeforeSave} onChange={e => setPosCfg(c => ({ ...c, confirmBeforeSave: e.target.checked }))} />
              قبل از ثبت پیام تأیید بیاید (خاموش = با یک بار زدن کلید ثبت می‌شود)</label>
            <label className="row" style={{ alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={posCfg.autoPrint} onChange={e => setPosCfg(c => ({ ...c, autoPrint: e.target.checked }))} />
              بعد از ثبت، فیش خودکار چاپ شود</label>
            <label className="row" style={{ alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={posCfg.previewBeforePrint} onChange={e => setPosCfg(c => ({ ...c, previewBeforePrint: e.target.checked }))} />
              بعد از ثبت اول پیش‌نمایش فیش بیاید، بعد چاپ شود</label>
            <Field label="چاپگر فیش">
              <div className="row" style={{ alignItems: 'center', gap: 6 }}>
                <select className="input" value={posCfg.printerName} onChange={e => setPosCfg(c => ({ ...c, printerName: e.target.value }))}>
                  <option value="">چاپگر پیش‌فرض ویندوز{printers.find(p => p.isDefault) ? ` (${printers.find(p => p.isDefault)!.displayName})` : ''}</option>
                  {printers.map(p => <option key={p.name} value={p.name}>{p.displayName}</option>)}
                  {posCfg.printerName && !printers.some(p => p.name === posCfg.printerName) &&
                    <option value={posCfg.printerName}>{posCfg.printerName} (الان پیدا نشد)</option>}
                </select>
                <button className="btn ghost" onClick={() => void loadPrinters()}>به‌روزرسانی فهرست</button>
              </div></Field>
            <Field label="تلفن فروشگاه روی فیش">
              <input className="input num" dir="ltr" placeholder="051xxxxxxxx" value={storePhone} maxLength={30}
                onChange={e => setStorePhone(e.target.value.replace(/[^0-9۰-۹\-\s+]/g, ''))}
                onBlur={() => void s.act(() => api().setSetting('store_phone', storePhone.trim()), 'تلفن ذخیره شد')} /></Field>
            <label className="row" style={{ alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={posCfg.invertSavings} onChange={e => setPosCfg(c => ({ ...c, invertSavings: e.target.checked }))} />
              کادر «سود شما» سفید روی سیاه چاپ شود (اگر چاپگر سیاه کامل نمی‌زند، خاموش کنید تا کادر دوخطی شود)</label>
            <Field label="تعداد چاپ فیش">
              <select className="input" value={posCfg.printCopies} disabled={!posCfg.autoPrint}
                onChange={e => setPosCfg(c => ({ ...c, printCopies: Number(e.target.value) }))}>
                <option value={1}>۱ نسخه</option><option value={2}>۲ نسخه</option><option value={3}>۳ نسخه</option>
              </select></Field>
            <label className="row" style={{ alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={posCfg.quickCashButtons} onChange={e => setPosCfg(c => ({ ...c, quickCashButtons: e.target.checked }))} />
              دکمه‌های سریع پول نقد (دقیق، ۵۰، ۱۰۰، ۵۰۰ هزار)</label>
            <label className="row" style={{ alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={posCfg.stockWarnings} onChange={e => setPosCfg(c => ({ ...c, stockWarnings: e.target.checked }))} />
              هشدار موجودی کم یا تمام‌شده</label>
            <strong style={{ marginTop: 6 }}>پیش‌نمایش فیش</strong>
            <div style={{ maxHeight: 320, overflowY: 'auto', border: '1px dashed rgba(0,0,0,.2)', borderRadius: 10, padding: 8 }}>
              <ThermalReceipt r={sampleDoc} invert={posCfg.invertSavings} />
            </div>
            <div className="row end">
              <button className="btn ghost" onClick={() => void printNow(sampleDoc, 1, true)}><Icon name="print" size={16} />چاپ آزمایشی</button>
            </div>
            <strong style={{ marginTop: 6 }}>نحوهٔ نمایش — هر چیزی را نمی‌خواهید، تیکش را بردارید</strong>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(210px,1fr))', gap: 8 }}>
              {POS_SECTIONS.map(x => {
                const locked = x.key === ('method_' + posCfg.defaultMethod);
                return <label key={x.key} className="row" style={{ alignItems: 'center', cursor: locked ? 'default' : 'pointer', opacity: locked ? .6 : 1 }}
                  title={locked ? 'روش پرداخت پیش‌فرض پنهان نمی‌شود' : ''}>
                  <input type="checkbox" checked={posCfg.show[x.key] !== false} disabled={locked}
                    onChange={e => setPosCfg(c => ({ ...c, show: { ...c.show, [x.key]: e.target.checked } }))} />
                  {x.label}</label>;
              })}
            </div>
            <p className="muted">این تنظیمات فقط روی همین کامپیوتر ذخیره می‌شود و روی حساب‌ها اثری ندارد.</p>
            <div className="row end">
              <button className="btn ghost" onClick={() => { setPosCfg(parsePosSettings(null)); }}>برگشت به پیش‌فرض</button>
              <button className="btn primary" onClick={() => { setShowCfg(false); searchRef.current?.focus(); }}>بستن</button>
            </div>
          </div>
        </Modal>)}
      {deleteHeld && <Confirm text={`فاکتور نگه‌داشتهٔ «${deleteHeld.label}» حذف شود؟ این فاکتور هنوز ثبت نشده و اثری روی موجودی و حساب ندارد.`}
        onClose={() => setDeleteHeld(null)}
        onYes={() => setHeld(list => list.filter(x => x.id !== deleteHeld.id))} />}
      {confirm && <Confirm text={`فاکتور فروش به مبلغ ${faMoney(total)} با پرداخت «${payLabel}»${credit > 0 ? ` (نسیه ${faMoney(credit)})` : ''} ثبت و چاپ شود؟ (${posCfg.submitKey} یا Enter = تأیید، Esc = انصراف) سند ثبت‌شده قابل ویرایش نیست و اصلاح آن فقط با سند برگشتی ممکن است.`}
        onClose={() => setConfirm(false)} onYes={() => void submit()} />}
    </div>
  );
}

export function ReceiptPreview({ doc, products, hideNote }: { doc: any; products: Product[]; hideNote?: boolean }) {
  const [rd, setRd] = useState<ReceiptData | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setRd(null); setErr('');
    if (doc?.id && ['sale', 'sales_return'].includes(doc.doc_type)) api().getReceipt(doc.id).then(setRd).catch((e: any) => setErr(String(e?.message ?? e)));
  }, [doc?.id]);
  const invert = parsePosSettings(localStorage.getItem(POS_SETTINGS_KEY)).invertSavings;
  return (
    <div>
      {rd && <ThermalReceipt r={rd} invert={invert} />}
      {err && <p className="muted">{err}</p>}
      {products[0] && (
        <div className="label-preview">
          <div className="brand">پازل سلامتی</div>
          <div style={{ marginTop: 6 }}>{products[0].name}</div>
          <div className="barcode">{String(products[0].barcode ?? '0000').split('').map((d, i) =>
            <span key={i} style={{ width: 2 + (Number(d) % 3) * 2 }} />)}</div>
          <div>{faMoney(products[0].storePriceRials)}</div>
        </div>)}
      {!hideNote && products[0] && <p className="muted" style={{ textAlign: 'center' }}>قالب لیبل پس از مشخص شدن اندازهٔ لیبل تنظیم می‌شود.</p>}
    </div>
  );
}
/** فیش نمونه برای پیش‌نمایش و چاپ آزمایشی (هیچ فاکتوری ثبت نمی‌شود). */
function sampleReceipt(storePhone: string): ReceiptData {
  return {
    sample: true, docType: 'sale', docNumber: 1254, dateIso: localIsoDate(), time: '18:42', cashier: 'صندوقدار', customer: null,
    storePhone: storePhone.trim() || null,
    lines: [
      { name: 'عسل طبیعی ۵۰۰ گرمی', qty: 2, unit: 'count', unitPriceRials: 4_800_000, grossRials: 9_600_000, discountRials: 960_000, discountLabel: 'یلدا', discountPct: 10 },
      { name: 'بادام درختی', qty: 500, unit: 'weight', unitPriceRials: 11_200_000, grossRials: 5_600_000, discountRials: 0 },
      { name: 'نان جو سبوس‌دار', qty: 1, unit: 'count', unitPriceRials: 950_000, grossRials: 950_000, discountRials: 0 },
    ],
    grossRials: 16_150_000, lineDiscountRials: 960_000, invoiceDiscountRials: 0, invoiceDiscountLabel: null,
    shippingRials: null, totalRials: 15_190_000, methods: ['card_reader'], paidRials: 15_190_000, points: { earned: 1, balance: 8 },
  };
}
export { Modal };
