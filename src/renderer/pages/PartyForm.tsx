import { useRef, useState } from 'react';
import { api, parseNum, type Party, type Store } from '../api';
import { Field, Modal, MoneyInput } from '../ui';

// فرم کامل طرف حساب (تأمین‌کننده/مشتری) در حد نرم‌افزارهای حرفه‌ای حسابداری.
// فقط «نام» اجباری است تا ثبت سریع داخل فاکتور خرید معطل نشود؛ بقیه هر وقت رسید کامل می‌شود.
// Enter در هر فیلد به فیلد بعدی می‌رود؛ در آخرین فیلد، فرم ثبت می‌شود.
export function PartyForm({ s, kind, initial, onClose, onSaved, quick }: {
  s: Store; kind: 'supplier' | 'customer'; initial?: Party;
  onClose: () => void; onSaved?: (id: number, paymentTerms?: string) => void;
  /** حالت سریع داخل فاکتور: فقط نام + تلفن؛ بقیه با «تکمیل اطلاعات بیشتر» باز می‌شود و بعداً هم کامل‌شدنی است. */
  quick?: boolean;
}) {
  const [expanded, setExpanded] = useState(!quick || !!initial);
  const isSupplier = kind === 'supplier';
  const [f, setF] = useState({
    partyType: initial?.party_type ?? 'individual',
    name: initial?.name ?? '', economicCode: initial?.economic_code ?? '',
    nationalId: initial?.national_id ?? '', registrationNumber: initial?.registration_number ?? '',
    address: initial?.address ?? '', city: initial?.city ?? '', postalCode: initial?.postal_code ?? '',
    phone: initial?.phone ?? '', mobile: initial?.mobile ?? '', email: initial?.email ?? '',
    contactName: initial?.contact_name ?? '', iban: initial?.iban ?? '', accountNumber: initial?.account_number ?? '',
    paymentTerms: initial?.payment_terms ?? 'cash', paymentTermDays: initial?.payment_term_days ?? 0,
    creditLimitRials: initial?.credit_limit_rials ?? 0, notes: initial?.notes ?? '',
    active: initial ? initial.active !== 0 : true,
  });
  const [error, setError] = useState('');
  const formRef = useRef<HTMLDivElement>(null);
  const set = (k: string, v: any) => setF(prev => ({ ...prev, [k]: v }));
  const company = f.partyType === 'company';

  function validate(): string {
    const digits = (v: string) => v.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[\s\-]/g, '');
    if (!f.name.trim()) return company ? 'نام شرکت الزامی است' : 'نام الزامی است';
    if (f.mobile && !/^09\d{9}$/.test(digits(f.mobile))) return 'شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود';
    if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return 'ایمیل معتبر نیست';
    if (f.postalCode && !/^\d{10}$/.test(digits(f.postalCode))) return 'کد پستی باید ۱۰ رقم باشد';
    if (f.nationalId && !/^\d{10,11}$/.test(digits(f.nationalId))) return 'کد ملی ۱۰ رقم و شناسه ملی ۱۱ رقم است';
    if (f.economicCode && !/^\d{10,14}$/.test(digits(f.economicCode))) return 'کد اقتصادی معتبر نیست';
    if (f.iban && !/^IR\d{24}$/.test(digits(f.iban).toUpperCase())) return 'شبا باید با IR و ۲۴ رقم باشد';
    return '';
  }

  async function save() {
    const err = validate();
    if (err) { setError(err); return; }
    const payload = { ...f, name: f.name.trim() };
    const id = await s.act(() => initial
      ? (isSupplier ? api().updateSupplier(initial.id, payload) : api().updateCustomer(initial.id, payload))
      : (isSupplier ? api().createSupplier(payload) : api().createCustomer(payload)),
      initial ? 'اطلاعات ذخیره شد' : (isSupplier ? 'تأمین‌کننده ثبت شد' : 'مشتری ثبت شد'));
    // ثبت سریع بدون انتخاب شرایط پرداخت: شرایطی تحمیل نمی‌شود تا روش پرداخت در فاکتور پرسیده شود.
    if (id !== undefined && id !== null) { onSaved?.(Number(id), expanded ? f.paymentTerms : undefined); onClose(); }
  }

  // Enter = فیلد بعدی (به‌جز داخل توضیحات چندخطی)
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Enter' || (e.target as HTMLElement).tagName === 'TEXTAREA') return;
    e.preventDefault();
    const els = Array.from(formRef.current?.querySelectorAll<HTMLElement>('input, select, textarea') ?? [])
      .filter(el => !(el as HTMLInputElement).disabled);
    const idx = els.indexOf(e.target as HTMLElement);
    if (idx >= 0 && idx < els.length - 1) els[idx + 1].focus();
    else void save();
  }

  const title = initial
    ? `ویرایش ${isSupplier ? 'تأمین‌کننده' : 'مشتری'}: ${initial.name}`
    : (isSupplier ? 'تأمین‌کننده جدید' : 'مشتری جدید');
  if (!expanded) return (
    <Modal title={`${isSupplier ? 'تأمین‌کننده' : 'مشتری'} جدید — ثبت سریع`} onClose={onClose}>
      <div ref={formRef} onKeyDown={onKeyDown} style={{ display: 'grid', gap: 14 }}>
        <Field label="نام *"><input className="input" autoFocus value={f.name}
          onChange={e => set('name', e.target.value)} placeholder="نام تأمین‌کننده" /></Field>
        <Field label="تلفن / موبایل"><input className="input num" inputMode="tel" placeholder="09…" value={f.mobile}
          onChange={e => set('mobile', e.target.value)} /></Field>
        <button className="btn ghost" style={{ justifySelf: 'start' }} onClick={() => setExpanded(true)}>
          تکمیل اطلاعات بیشتر ▾</button>
        <p className="muted" style={{ margin: 0 }}>همین دو مورد کافی است؛ بقیهٔ اطلاعات را بعداً از صفحهٔ تأمین‌کنندگان کامل کنید.</p>
        {error && <p className="badge bad" style={{ justifySelf: 'start' }}>{error}</p>}
        <div className="row end">
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn primary" disabled={!f.name.trim()} onClick={() => void save()}>ثبت و انتخاب در فاکتور</button>
        </div>
      </div>
    </Modal>
  );
  return (
    <Modal wide title={title} onClose={onClose}>
      <div ref={formRef} onKeyDown={onKeyDown} style={{ display: 'grid', gap: 14 }}>
        <div className="tabs" style={{ justifySelf: 'start' }}>
          <button className={!company ? 'active' : ''} onClick={() => set('partyType', 'individual')}>حقیقی</button>
          <button className={company ? 'active' : ''} onClick={() => set('partyType', 'company')}>حقوقی (شرکت)</button>
        </div>
        <div className="row">
          <Field label={company ? 'نام شرکت *' : 'نام و نام خانوادگی *'}>
            <input className="input" autoFocus value={f.name} onChange={e => set('name', e.target.value)}
              placeholder={company ? 'مثل شرکت پخش …' : 'نام کامل'} /></Field>
          <Field label="نام رابط / مسئول خرید و فروش">
            <input className="input" value={f.contactName} onChange={e => set('contactName', e.target.value)} /></Field>
        </div>
        <div className="row">
          <Field label="موبایل"><input className="input num" inputMode="tel" placeholder="09…" value={f.mobile}
            onChange={e => set('mobile', e.target.value)} /></Field>
          <Field label="تلفن ثابت"><input className="input num" inputMode="tel" value={f.phone}
            onChange={e => set('phone', e.target.value)} /></Field>
          <Field label="ایمیل"><input className="input num" inputMode="email" value={f.email}
            onChange={e => set('email', e.target.value)} /></Field>
        </div>
        <div className="row">
          <Field label="کد اقتصادی"><input className="input num" inputMode="numeric" value={f.economicCode}
            onChange={e => set('economicCode', e.target.value)} /></Field>
          <Field label={company ? 'شناسه ملی (۱۱ رقم)' : 'کد ملی (۱۰ رقم)'}>
            <input className="input num" inputMode="numeric" value={f.nationalId}
              onChange={e => set('nationalId', e.target.value)} /></Field>
          {company && <Field label="شماره ثبت شرکت"><input className="input num" inputMode="numeric"
            value={f.registrationNumber} onChange={e => set('registrationNumber', e.target.value)} /></Field>}
        </div>
        <div className="row">
          <Field label="شهر"><input className="input" value={f.city} onChange={e => set('city', e.target.value)} /></Field>
          <Field label="کد پستی (۱۰ رقم)"><input className="input num" inputMode="numeric" value={f.postalCode}
            onChange={e => set('postalCode', e.target.value)} /></Field>
        </div>
        <Field label="نشانی کامل"><input className="input" value={f.address}
          onChange={e => set('address', e.target.value)} placeholder="استان، شهر، خیابان، پلاک" /></Field>
        <div className="row">
          <Field label="شماره شبا (IR + ۲۴ رقم)"><input className="input num" value={f.iban}
            onChange={e => set('iban', e.target.value)} placeholder="IR…" /></Field>
          <Field label="شماره حساب / کارت"><input className="input num" inputMode="numeric" value={f.accountNumber}
            onChange={e => set('accountNumber', e.target.value)} /></Field>
        </div>
        <div className="row">
          <Field label="شرایط پرداخت پیش‌فرض">
            <select className="input" value={f.paymentTerms} onChange={e => set('paymentTerms', e.target.value)}>
              <option value="cash">نقدی</option><option value="credit">نسیه</option><option value="cheque">چک</option>
            </select></Field>
          <Field label="مهلت پرداخت (روز)"><input className="input num" inputMode="numeric"
            value={f.paymentTermDays || ''} placeholder="۰"
            onChange={e => set('paymentTermDays', Math.max(0, Math.round(parseNum(e.target.value))))} /></Field>
          <Field label={isSupplier ? 'سقف اعتبار خرید (تومان)' : 'سقف اعتبار نسیه (تومان)'}>
            <MoneyInput value={f.creditLimitRials} onChange={v => set('creditLimitRials', v)} /></Field>
        </div>
        <Field label="توضیحات"><textarea className="input" rows={2} value={f.notes}
          onChange={e => set('notes', e.target.value)} /></Field>
        <label className="row" style={{ alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={f.active} onChange={e => set('active', e.target.checked)} />
          فعال است (در فهرست انتخاب فاکتور دیده می‌شود)
        </label>
        {error && <p className="badge bad" style={{ justifySelf: 'start' }}>{error}</p>}
        <div className="row end">
          <span className="muted" style={{ marginInlineEnd: 'auto' }}>فقط نام اجباری است؛ Enter یعنی فیلد بعدی.</span>
          <button className="btn ghost" onClick={onClose}>انصراف</button>
          <button className="btn primary" disabled={!f.name.trim()} onClick={() => void save()}>
            {initial ? 'ذخیره تغییرات' : 'ثبت و انتخاب در فاکتور'}</button>
        </div>
      </div>
    </Modal>
  );
}
