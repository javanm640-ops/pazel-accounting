/* کاربران، نقش‌ها و مجوزهای ریزدانهٔ حسابداری پازل سلامتی.
   مجوزها در بک‌اند (لایهٔ سرویس) اعمال می‌شوند؛ رابط فقط نمایش می‌دهد. */

export const PERMISSION_MODULES = [
  ['dashboard', 'داشبورد'], ['parties', 'اشخاص'], ['products', 'کالا و خدمات'],
  ['sales', 'فروش'], ['purchases', 'خرید'], ['payments', 'دریافت و پرداخت'],
  ['cashbox', 'صندوق'], ['bank', 'بانک'], ['cheques', 'چک‌ها'],
  ['accounting', 'حسابداری'], ['journal_docs', 'اسناد حسابداری'], ['warehouse', 'انبار'],
  ['reports', 'گزارش‌ها'], ['users_roles', 'کاربران و نقش‌ها'], ['settings', 'تنظیمات'],
  ['backup', 'پشتیبان‌گیری و بازیابی'],
] as const;
export type PermissionModule = typeof PERMISSION_MODULES[number][0];
export const MODULE_FA: Record<string, string> = Object.fromEntries(PERMISSION_MODULES);

export const PERMISSION_ACTIONS = [
  ['view', 'مشاهده'], ['create', 'ایجاد'], ['edit', 'ویرایش'], ['delete_draft', 'حذف پیش‌نویس'],
  ['approve', 'تأیید'], ['finalize', 'قطعی‌سازی'], ['void', 'ابطال'], ['reverse', 'برگشت عملیات'],
  ['print', 'چاپ'], ['export', 'خروجی گرفتن'],
] as const;
export type PermissionAction = typeof PERMISSION_ACTIONS[number][0];
export const ACTION_FA: Record<string, string> = Object.fromEntries(PERMISSION_ACTIONS);

export type PermissionSet = Record<string, string[]>; // module -> actions؛ کلید sensitive = مجوزهای حساس مستقل

/** مجوزهای حساس مستقل از مجوزهای عمومی ماژول‌ها؛ فقط برای قابلیت‌های موجود برنامه. */
export const SENSITIVE_PERMISSIONS = [
  ['view_purchase_price', 'مشاهده قیمت خرید'],
  ['view_cost', 'مشاهده بهای تمام‌شده'],
  ['view_product_profit', 'مشاهده سود کالا'],
  ['view_profit_loss', 'مشاهده سود و زیان'],
  ['view_party_balances', 'مشاهده مانده حساب‌ها'],
  ['view_bank_balance', 'مشاهده موجودی و اطلاعات بانک'],
  ['view_cashbox_balance', 'مشاهده موجودی صندوق'],
  ['change_sale_price', 'تغییر قیمت فروش'],
  ['apply_discount', 'اعمال تخفیف'],
  ['sell_below_price', 'فروش زیر قیمت مجاز'],
  ['sell_negative_stock', 'فروش با موجودی منفی'],
  ['credit_sale', 'فروش نسیه'],
  ['change_doc_date', 'تغییر تاریخ سند'],
  ['change_security_settings', 'تغییر تنظیمات امنیتی'],
  ['lock_period', 'قفل و باز کردن ماه مالی'],
  ['close_fiscal_year', 'بستن سال مالی'],
] as const;
export type SensitivePermission = typeof SENSITIVE_PERMISSIONS[number][0];
export const SENSITIVE_FA: Record<string, string> = Object.fromEntries(SENSITIVE_PERMISSIONS);
export const ALL_SENSITIVE = SENSITIVE_PERMISSIONS.map(([k]) => k);
export const permKey = (m: string, a: string) => `${m}.${a}`;
export const hasPerm = (perms: string[] | Set<string> | undefined, m: string, a: string): boolean =>
  !!perms && (perms instanceof Set ? perms.has(permKey(m, a)) : perms.includes(permKey(m, a)));

const ALL_ACTIONS = PERMISSION_ACTIONS.map(([a]) => a);
const allModules = (actions: string[]): PermissionSet =>
  Object.fromEntries(PERMISSION_MODULES.map(([m]) => [m, [...actions]]));
const V = ['view'], VP = ['view', 'print'];
const WORK = ['view', 'create', 'edit', 'delete_draft', 'finalize', 'print', 'export'];
const WORK_NO_FINAL = ['view', 'create', 'edit', 'delete_draft', 'print', 'export'];

export interface DefaultRole { key: string; name: string; description: string; permissions: PermissionSet; }
export const DEFAULT_ROLES: DefaultRole[] = [
  { key: 'system_admin', name: 'مالک سیستم', description: 'دسترسی کامل',
    permissions: { ...allModules(ALL_ACTIONS), sensitive: [...ALL_SENSITIVE] } },
  { key: 'store_manager', name: 'مدیر مجموعه', description: 'نظارت بر عملیات و گزارش‌های مدیریتی',
    permissions: {
      dashboard: V, parties: VP, products: VP, sales: [...VP, 'approve'],
      purchases: [...VP, 'approve'], payments: [...VP, 'approve'], cashbox: VP, bank: V,
      cheques: VP, accounting: VP, journal_docs: VP, warehouse: VP,
      reports: ['view', 'print', 'export'], users_roles: V, settings: [], backup: [],
      sensitive: ['view_purchase_price', 'view_cost', 'view_product_profit', 'view_profit_loss',
        'view_party_balances', 'view_bank_balance', 'view_cashbox_balance'],
    } },
  { key: 'financial_manager', name: 'مدیر مالی', description: 'مدیریت عملیات مالی، اسناد، تأییدها و گزارش‌ها',
    permissions: {
      dashboard: V, parties: WORK, products: WORK, sales: [...WORK, 'approve', 'void', 'reverse'],
      purchases: [...WORK, 'approve', 'void', 'reverse'], payments: [...WORK, 'approve', 'reverse'],
      cashbox: [...WORK, 'approve'], bank: WORK, cheques: [...WORK, 'approve', 'void', 'reverse'],
      accounting: [...WORK, 'approve', 'void', 'reverse'], journal_docs: [...WORK, 'approve', 'void', 'reverse'],
      warehouse: [...WORK, 'approve', 'reverse'], reports: ['view', 'print', 'export'],
      users_roles: V, settings: V, backup: ['view', 'export'],
      sensitive: ALL_SENSITIVE.filter(k => k !== 'change_security_settings'),
    } },
  { key: 'senior_accountant', name: 'حسابدار ارشد', description: 'اسناد، خرید و فروش، چک، گزارش مالی و ابطال با دلیل',
    permissions: {
      dashboard: V, parties: WORK, products: WORK, sales: [...WORK, 'void', 'reverse'],
      purchases: [...WORK, 'void', 'reverse'], payments: [...WORK, 'reverse'],
      cashbox: WORK, bank: WORK, cheques: [...WORK, 'void', 'reverse'],
      accounting: [...WORK, 'void', 'reverse'], journal_docs: [...WORK, 'void', 'reverse'],
      warehouse: [...WORK, 'reverse'], reports: ['view', 'print', 'export'],
      users_roles: [], settings: [], backup: ['view', 'export'],
      sensitive: ALL_SENSITIVE.filter(k => k !== 'change_security_settings'),
    } },
  { key: 'accountant', name: 'حسابدار', description: 'ثبت و مدیریت اسناد مالی مجاز',
    permissions: {
      dashboard: V, parties: WORK, products: WORK_NO_FINAL, sales: WORK, purchases: WORK,
      payments: WORK, cashbox: ['view', 'create', 'edit', 'print'], bank: ['view', 'create', 'edit'],
      cheques: WORK, accounting: WORK, journal_docs: WORK, warehouse: WORK_NO_FINAL,
      reports: ['view', 'print', 'export'], users_roles: [], settings: [], backup: [],
      sensitive: ['view_purchase_price', 'view_cost', 'view_product_profit', 'view_profit_loss',
        'view_party_balances', 'view_bank_balance', 'view_cashbox_balance', 'apply_discount',
        'credit_sale', 'change_doc_date'],
    } },
  { key: 'seller', name: 'فروشنده', description: 'مدیریت فروش، مشتریان و دریافت‌های مرتبط',
    permissions: {
      dashboard: V, parties: ['view', 'create', 'edit'], products: VP, sales: WORK,
      purchases: [], payments: ['view', 'create', 'print'], cashbox: ['view', 'create'],
      bank: [], cheques: ['view', 'create'], accounting: [], journal_docs: [],
      warehouse: V, reports: [], users_roles: [], settings: [], backup: [],
      sensitive: ['apply_discount'],
    } },
  { key: 'cashier', name: 'صندوقدار', description: 'مدیریت صندوق، دریافت‌ها و پرداخت‌های مجاز',
    permissions: {
      dashboard: V, parties: V, products: V, sales: ['view', 'create', 'finalize', 'print'],
      purchases: [], payments: ['view', 'create', 'edit', 'print'],
      cashbox: ['view', 'create', 'edit', 'print'], bank: [], cheques: ['view', 'create', 'edit'],
      accounting: [], journal_docs: [], warehouse: V, reports: [],
      users_roles: [], settings: [], backup: [],
      sensitive: ['view_cashbox_balance'],
    } },
  { key: 'warehouse_keeper', name: 'انباردار', description: 'کالا، موجودی و انبارگردانی؛ بدون اطلاعات مالی',
    permissions: {
      dashboard: V, parties: [], products: WORK_NO_FINAL, sales: [], purchases: [],
      payments: [], cashbox: [], bank: [], cheques: [], accounting: [], journal_docs: [],
      warehouse: [...WORK, 'approve', 'reverse'], reports: ['view', 'print'],
      users_roles: [], settings: [], backup: [], sensitive: [],
    } },
  { key: 'auditor', name: 'حسابرس', description: 'فقط مشاهده اسناد و گزارش‌ها',
    permissions: {
      dashboard: V, parties: VP, products: VP, sales: VP, purchases: VP, payments: VP,
      cashbox: VP, bank: V, cheques: VP, accounting: VP, journal_docs: VP, warehouse: VP,
      reports: VP, users_roles: [], settings: [], backup: [],
      sensitive: ['view_purchase_price', 'view_cost', 'view_product_profit', 'view_profit_loss',
        'view_party_balances', 'view_bank_balance', 'view_cashbox_balance'],
    } },
];
export const flattenPermissions = (p: PermissionSet): string[] =>
  Object.entries(p).flatMap(([m, acts]) => acts.map(a => permKey(m, a)));

/* ---- سازگاری با مدل قبلی (مدیر کامل/کاربر محدود) ---- */
export type Role = 'manager' | 'limited';
export type GuardedAction = 'void_document' | 'change_settings' | 'manage_users' | 'restore_backup' | 'decide_price';
export const normalizeRole = (role: string | null | undefined): Role =>
  ['limited','accountant','seller','cashier','warehouse_keeper','auditor','store_manager'].includes(role ?? '') ? 'limited' : 'manager';
export const ROLE_FA: Record<string, string> = {
  manager: 'مدیر کامل', limited: 'کاربر محدود', owner: 'مدیر سیستم',
  system_admin: 'مالک سیستم', store_manager: 'مدیر مجموعه', financial_manager: 'مدیر مالی',
  senior_accountant: 'حسابدار ارشد', accountant: 'حسابدار',
  seller: 'فروشنده', cashier: 'صندوقدار', warehouse_keeper: 'انباردار', auditor: 'حسابرس',
};
export function canDo(role: string | null | undefined, _action: GuardedAction): boolean {
  return normalizeRole(role) === 'manager';
}
export const LIMITED_FORBIDDEN_FA =
  'کاربر محدود نمی‌تواند سند باطل یا برگشتی کند، تنظیمات را عوض کند، کاربران را مدیریت کند یا پشتیبان بازیابی کند.';
/** نقش قدیمی ذخیره‌شده ← کلید نقش تازه. */
export const legacyRoleKey = (role: string | null | undefined): string =>
  role === 'limited' ? 'accountant'
    : DEFAULT_ROLES.some(r => r.key === role) ? String(role) : 'system_admin';
