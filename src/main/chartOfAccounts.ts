/* سرفصل استاندارد حساب‌ها (مرحلهٔ ۱ استانداردسازی، ۲۸ آذر ۱۴۰۵)
 * مبنا: سرفصل رایج بازرگانی، با همکاران سیستم به‌عنوان الگوی کیفیت، در مقیاس فروشگاه تک‌شعبه.
 *
 * ساختار کد: گروه ۱ رقم ← کل ۲ رقم ← معین ۴ رقم. کل هر معین = دو رقم اول، گروه = رقم اول.
 * ۱۹ حساب قدیمی (۴ رقمی) خودشان معین‌اند و با همان کد زیر درخت می‌روند؛ هیچ ردیف دفتری عوض نمی‌شود.
 * تفصیلی شناور و جداست (مشتری، تأمین‌کننده، بانک/صندوق، شخص). سند فقط به معین زده می‌شود.
 */

export type AccountNature = 'debit' | 'credit' | 'both';
export type AccountStatement = 'balance' | 'pnl';
export type TafziliType = 'customer' | 'supplier' | 'bank' | 'person';

export interface ChartNode {
  code: string; name: string; level: 1 | 2 | 3; nature: AccountNature; statement: AccountStatement;
  kind: string; tafzili?: TafziliType | null;
}

const G = (code: string, name: string, nature: AccountNature, statement: AccountStatement, kind: string): ChartNode =>
  ({ code, name, level: 1, nature, statement, kind });
const K = (code: string, name: string, nature: AccountNature, statement: AccountStatement, kind: string): ChartNode =>
  ({ code, name, level: 2, nature, statement, kind });
const M = (code: string, name: string, nature: AccountNature, statement: AccountStatement, kind: string, tafzili: TafziliType | null = null): ChartNode =>
  ({ code, name, level: 3, nature, statement, kind, tafzili });

/** کدهای ۱۹ حساب قدیمی؛ این‌ها حساب سیستمی‌اند و حذف یا تغییر کد نمی‌شوند. */
export const LEGACY_ACCOUNT_CODES = ['1010', '1020', '1030', '1040', '1050', '1060', '2010', '2020', '2030', '2040',
  '3010', '4010', '4020', '4030', '5010', '6010', '6020', '6030', '7010'];

export const STANDARD_CHART: ChartNode[] = [
  G('1', 'دارایی‌ها', 'debit', 'balance', 'asset'),
  K('10', 'دارایی‌های جاری', 'debit', 'balance', 'asset'),
  M('1010', 'صندوق', 'debit', 'balance', 'asset', 'bank'),
  M('1020', 'بانک', 'debit', 'balance', 'asset', 'bank'),
  M('1030', 'حساب‌های دریافتنی مشتریان', 'debit', 'balance', 'asset', 'customer'),
  M('1040', 'موجودی کالا', 'debit', 'balance', 'asset'),
  M('1050', 'مطالبات از درگاه پرداخت', 'debit', 'balance', 'asset'),
  M('1060', 'اسناد دریافتنی (چک مشتری)', 'debit', 'balance', 'asset', 'customer'),
  M('1070', 'تنخواه‌گردان', 'debit', 'balance', 'asset', 'person'),
  M('1080', 'پیش‌پرداخت‌ها', 'debit', 'balance', 'asset'),
  M('1090', 'سایر حساب‌های دریافتنی', 'debit', 'balance', 'asset', 'person'),
  K('11', 'دارایی‌های ثابت', 'debit', 'balance', 'asset'),
  M('1110', 'اثاثه و تجهیزات', 'debit', 'balance', 'asset'),
  M('1120', 'وسایل نقلیه', 'debit', 'balance', 'asset'),
  M('1190', 'استهلاک انباشته', 'credit', 'balance', 'contra_asset'),
  K('12', 'سایر دارایی‌ها', 'debit', 'balance', 'asset'),
  M('1210', 'ودیعهٔ اجاره', 'debit', 'balance', 'asset'),

  G('2', 'بدهی‌ها', 'credit', 'balance', 'liability'),
  K('20', 'بدهی‌های جاری', 'credit', 'balance', 'liability'),
  M('2010', 'حساب‌های پرداختنی تأمین‌کنندگان', 'credit', 'balance', 'liability', 'supplier'),
  M('2020', 'اسناد پرداختنی (چک)', 'credit', 'balance', 'liability', 'supplier'),
  M('2030', 'پیش‌دریافت مشتریان', 'credit', 'balance', 'liability', 'customer'),
  // اعتبار مالیات خرید ماهیت بدهکار دارد ولی کنار مالیات فروش می‌ماند تا تسویهٔ دوره‌ای ساده باشد (روش رایج).
  M('2040', 'اعتبار مالیات بر ارزش افزودهٔ خرید', 'debit', 'balance', 'asset'),
  M('2045', 'حساب تسویهٔ مالیات بر ارزش افزوده', 'both', 'balance', 'liability'),
  M('2050', 'مالیات بر ارزش افزودهٔ فروش پرداختنی', 'credit', 'balance', 'liability'),
  M('2060', 'حقوق و دستمزد پرداختنی', 'credit', 'balance', 'liability', 'person'),
  M('2070', 'بیمهٔ پرداختنی', 'credit', 'balance', 'liability'),
  M('2080', 'وام کوتاه‌مدت', 'credit', 'balance', 'liability'),
  M('2090', 'سایر حساب‌های پرداختنی', 'credit', 'balance', 'liability', 'person'),
  K('21', 'بدهی‌های بلندمدت', 'credit', 'balance', 'liability'),
  M('2110', 'وام بلندمدت', 'credit', 'balance', 'liability'),

  G('3', 'حقوق صاحبان سرمایه', 'credit', 'balance', 'equity'),
  K('30', 'سرمایه و سود انباشته', 'credit', 'balance', 'equity'),
  M('3010', 'سرمایه / افتتاحیه', 'credit', 'balance', 'equity'),
  M('3020', 'برداشت صاحبان', 'debit', 'balance', 'contra_equity', 'person'),
  M('3030', 'سود (زیان) انباشته', 'both', 'balance', 'equity'),
  M('3040', 'خلاصهٔ سود و زیان', 'both', 'balance', 'equity'),
  M('3050', 'تعدیلات سنواتی', 'both', 'balance', 'equity'),

  G('4', 'درآمدها', 'credit', 'pnl', 'income'),
  K('40', 'درآمدهای عملیاتی', 'credit', 'pnl', 'income'),
  M('4010', 'فروش', 'credit', 'pnl', 'income'),
  M('4020', 'برگشت از فروش', 'debit', 'pnl', 'contra_income'),
  M('4025', 'تخفیفات فروش', 'debit', 'pnl', 'contra_income'),
  M('4030', 'درآمد کرایه حمل', 'credit', 'pnl', 'income'),
  K('41', 'سایر درآمدها', 'credit', 'pnl', 'income'),
  M('4110', 'سود سپردهٔ بانکی', 'credit', 'pnl', 'income'),
  M('4120', 'سود (زیان) فروش دارایی ثابت', 'both', 'pnl', 'income'),
  M('4190', 'سایر درآمدها', 'credit', 'pnl', 'income'),

  G('5', 'بهای تمام‌شده', 'debit', 'pnl', 'expense'),
  K('50', 'بهای تمام‌شدهٔ فروش', 'debit', 'pnl', 'expense'),
  M('5010', 'بهای تمام‌شدهٔ کالای فروش‌رفته', 'debit', 'pnl', 'expense'),

  G('6', 'هزینه‌ها', 'debit', 'pnl', 'expense'),
  K('60', 'هزینه‌های عملیاتی', 'debit', 'pnl', 'expense'),
  M('6010', 'سایر هزینه‌ها', 'debit', 'pnl', 'expense'),
  M('6020', 'هزینهٔ کارمزد درگاه', 'debit', 'pnl', 'expense'),
  M('6030', 'کسری و ضایعات انبار', 'debit', 'pnl', 'expense'),
  M('6040', 'اجاره', 'debit', 'pnl', 'expense'),
  M('6050', 'حقوق و دستمزد', 'debit', 'pnl', 'expense'),
  M('6060', 'بیمهٔ سهم کارفرما', 'debit', 'pnl', 'expense'),
  M('6070', 'آب، برق و گاز', 'debit', 'pnl', 'expense'),
  M('6080', 'تلفن و اینترنت', 'debit', 'pnl', 'expense'),
  M('6090', 'حمل و نقل', 'debit', 'pnl', 'expense'),
  K('61', 'سایر هزینه‌های عملیاتی و مالی', 'debit', 'pnl', 'expense'),
  M('6100', 'تبلیغات و بازاریابی', 'debit', 'pnl', 'expense'),
  M('6110', 'بسته‌بندی و ملزومات', 'debit', 'pnl', 'expense'),
  M('6120', 'تعمیر و نگهداری', 'debit', 'pnl', 'expense'),
  M('6130', 'هزینهٔ استهلاک', 'debit', 'pnl', 'expense'),
  M('6140', 'کارمزد بانکی', 'debit', 'pnl', 'expense'),
  M('6150', 'سود و کارمزد وام', 'debit', 'pnl', 'expense'),

  G('7', 'حساب‌های اصلاحی', 'both', 'pnl', 'income'),
  K('70', 'اصلاحات و تهاتر', 'both', 'pnl', 'income'),
  M('7010', 'اصلاح موجودی انبار', 'both', 'pnl', 'income'),
  M('7020', 'تهاتر و تخفیف تسویه', 'both', 'pnl', 'income'),
];

/** کل هر حساب از روی کد: معین ۴ رقمی ← کل = دو رقم اول؛ کل ۲ رقمی ← گروه = رقم اول. */
export function parentCodeOf(code: string): string | null {
  if (code.length === 4) return code.slice(0, 2);
  if (code.length === 2) return code.slice(0, 1);
  return null;
}
export function levelOfCode(code: string): 1 | 2 | 3 | null {
  return code.length === 1 ? 1 : code.length === 2 ? 2 : code.length === 4 ? 3 : null;
}

/** نقش‌های حساب پیش‌فرض. locked=true یعنی حساب کنترلی است و عوض نمی‌شود (مانده‌ها و گزارش‌ها به آن تکیه دارند). */
export const ACCOUNT_ROLES: { role: string; name: string; code: string; locked: boolean }[] = [
  { role: 'cash', name: 'صندوق', code: '1010', locked: true },
  { role: 'bank', name: 'بانک', code: '1020', locked: true },
  { role: 'receivable', name: 'دریافتنی مشتریان', code: '1030', locked: true },
  { role: 'inventory', name: 'موجودی کالا', code: '1040', locked: true },
  { role: 'gateway_receivable', name: 'مطالبات از درگاه', code: '1050', locked: true },
  { role: 'cheques_receivable', name: 'اسناد دریافتنی', code: '1060', locked: true },
  { role: 'payable', name: 'پرداختنی تأمین‌کنندگان', code: '2010', locked: true },
  { role: 'cheques_payable', name: 'اسناد پرداختنی', code: '2020', locked: true },
  { role: 'customer_prepayment', name: 'پیش‌دریافت مشتریان', code: '2030', locked: true },
  { role: 'vat_input', name: 'اعتبار مالیات خرید', code: '2040', locked: true },
  { role: 'vat_output', name: 'مالیات فروش پرداختنی', code: '2050', locked: true },
  { role: 'vat_settlement', name: 'تسویهٔ مالیات بر ارزش افزوده', code: '2045', locked: true },
  { role: 'capital', name: 'سرمایه / افتتاحیه', code: '3010', locked: true },
  { role: 'retained_earnings', name: 'سود (زیان) انباشته', code: '3030', locked: true },
  { role: 'pnl_summary', name: 'خلاصهٔ سود و زیان', code: '3040', locked: true },
  { role: 'prior_year_adjustments', name: 'تعدیلات سنواتی', code: '3050', locked: true },
  { role: 'inventory_shortage', name: 'کسری و ضایعات', code: '6030', locked: true },
  { role: 'inventory_adjustment', name: 'اصلاح موجودی', code: '7010', locked: true },
  { role: 'sales', name: 'فروش', code: '4010', locked: false },
  { role: 'sales_returns', name: 'برگشت از فروش', code: '4020', locked: false },
  // از v0.43.9 تخفیف فروش و تخفیف تسویهٔ مشتری جدا از مرجوعی ثبت می‌شود تا معلوم باشد چقدر تخفیف داده شده.
  { role: 'sales_discounts', name: 'تخفیفات فروش', code: '4025', locked: false },
  { role: 'shipping_income', name: 'درآمد کرایه حمل', code: '4030', locked: false },
  { role: 'cogs', name: 'بهای تمام‌شده', code: '5010', locked: false },
  { role: 'expense_other', name: 'هزینه‌های بدون دسته', code: '6010', locked: false },
  { role: 'gateway_fee', name: 'کارمزد درگاه', code: '6020', locked: false },
  { role: 'accumulated_depreciation', name: 'استهلاک انباشته', code: '1190', locked: true },
  { role: 'depreciation_expense', name: 'هزینهٔ استهلاک', code: '6130', locked: false },
  { role: 'asset_disposal_result', name: 'سود (زیان) فروش دارایی', code: '4120', locked: false },
  { role: 'bank_fee', name: 'کارمزد بانکی', code: '6140', locked: false },
  { role: 'bank_interest', name: 'سود سپردهٔ بانکی', code: '4110', locked: false },
  { role: 'settlement_offset', name: 'تهاتر و تخفیف تسویه', code: '7020', locked: false },
];

/** دسته‌های پایهٔ هزینه و کلیدواژه‌هایی که دستهٔ متنی قدیمی را به معین درست می‌برند. */
export const EXPENSE_CATEGORY_SEED: { name: string; code: string; keywords: string[] }[] = [
  { name: 'اجاره', code: '6040', keywords: ['اجاره'] },
  { name: 'حقوق و دستمزد', code: '6050', keywords: ['حقوق', 'دستمزد', 'پاداش', 'عیدی'] },
  { name: 'بیمه', code: '6060', keywords: ['بیمه'] },
  { name: 'آب، برق و گاز', code: '6070', keywords: ['آب', 'برق', 'گاز'] },
  { name: 'تلفن و اینترنت', code: '6080', keywords: ['تلفن', 'اینترنت', 'موبایل'] },
  { name: 'حمل و نقل', code: '6090', keywords: ['حمل', 'پیک', 'ارسال', 'پست', 'باربری'] },
  { name: 'تبلیغات', code: '6100', keywords: ['تبلیغ', 'بازاریابی', 'اینستاگرام'] },
  { name: 'بسته‌بندی و ملزومات', code: '6110', keywords: ['بسته', 'کیسه', 'ملزومات', 'نایلون', 'کارتن'] },
  { name: 'تعمیر و نگهداری', code: '6120', keywords: ['تعمیر', 'نگهداری', 'سرویس'] },
  { name: 'کارمزد بانکی', code: '6140', keywords: ['کارمزد بانک'] },
  { name: 'سایر', code: '6010', keywords: [] },
];
export function guessExpenseAccount(category: string): string {
  const c = category.trim();
  for (const s of EXPENSE_CATEGORY_SEED) if (s.name === c) return s.code;
  for (const s of EXPENSE_CATEGORY_SEED) if (s.keywords.some(k => c.includes(k))) return s.code;
  return '6010';
}

/** خط هر حساب در صورت‌های مالی (مرحلهٔ ۳). حساب تازه از والدش ارث می‌برد و مدیر می‌تواند عوضش کند. */
export const STATEMENT_LINES: Record<string, { fa: string; statement: 'balance' | 'pnl' }> = {
  current_assets: { fa: 'دارایی‌های جاری', statement: 'balance' },
  noncurrent_assets: { fa: 'دارایی‌های غیرجاری', statement: 'balance' },
  current_liabilities: { fa: 'بدهی‌های جاری', statement: 'balance' },
  longterm_liabilities: { fa: 'بدهی‌های بلندمدت', statement: 'balance' },
  equity: { fa: 'حقوق صاحبان سرمایه', statement: 'balance' },
  sales: { fa: 'فروش ناخالص', statement: 'pnl' },
  sales_returns: { fa: 'برگشت از فروش و تخفیفات', statement: 'pnl' },
  service_revenue: { fa: 'درآمد خدمات و حمل', statement: 'pnl' },
  cogs: { fa: 'بهای تمام‌شدهٔ کالای فروش‌رفته', statement: 'pnl' },
  opex: { fa: 'هزینه‌های عملیاتی', statement: 'pnl' },
  other_income: { fa: 'سایر درآمدها', statement: 'pnl' },
  financial: { fa: 'هزینه‌های مالی', statement: 'pnl' },
  adjustments: { fa: 'اصلاح موجودی و تهاتر', statement: 'pnl' },
};
export function statementLineFor(code: string): string {
  const exact: Record<string, string> = { '4010': 'sales', '4020': 'sales_returns', '4025': 'sales_returns', '4030': 'service_revenue', '6140': 'financial', '6150': 'financial' };
  if (exact[code]) return exact[code];
  const k = code.slice(0, 2), g = code.slice(0, 1);
  if (k === '10') return 'current_assets';
  if (g === '1') return 'noncurrent_assets';
  if (k === '20') return 'current_liabilities';
  if (g === '2') return 'longterm_liabilities';
  if (g === '3') return 'equity';
  if (k === '40') return 'sales';
  if (g === '4') return 'other_income';
  if (g === '5') return 'cogs';
  if (g === '6') return 'opex';
  return 'adjustments';
}
