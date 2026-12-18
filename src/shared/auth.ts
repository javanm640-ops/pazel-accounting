/* سطوح دسترسی دو کاربر فروشگاه.
   مدیر کامل (manager/owner قدیمی): همه‌چیز.
   کاربر محدود (limited): کار روزانه (فروش/خرید/دریافت/پرداخت/چک) آزاد؛
   ابطال و برگشت سند، تغییر تنظیمات، مدیریت کاربران و بازیابی پشتیبان ممنوع. */
export type Role = 'manager' | 'limited';
export type GuardedAction = 'void_document' | 'change_settings' | 'manage_users' | 'restore_backup' | 'decide_price';
export const normalizeRole = (role: string | null | undefined): Role =>
  role === 'limited' ? 'limited' : 'manager'; // owner قدیمی = مدیر کامل
export const ROLE_FA: Record<Role, string> = { manager: 'مدیر کامل', limited: 'کاربر محدود' };
export function canDo(role: string | null | undefined, _action: GuardedAction): boolean {
  return normalizeRole(role) === 'manager';
}
export const LIMITED_FORBIDDEN_FA =
  'کاربر محدود نمی‌تواند سند باطل یا برگشتی کند، تنظیمات را عوض کند، کاربران را مدیریت کند یا پشتیبان بازیابی کند.';
