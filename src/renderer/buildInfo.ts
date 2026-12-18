import pkg from '../../package.json';
import { toShamsi } from '../shared/format';

/** اطلاعات ساخت، هنگام بیلد/حالت توسعه از گیت تزریق می‌شود (vite define). */
export const APP_VERSION: string = pkg.version;
export const BUILD_COMMIT: string = typeof __BUILD_COMMIT__ !== 'undefined' ? __BUILD_COMMIT__ : 'نامشخص';
export const BUILD_DATE: string = typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : '';
export const IS_DEV: boolean = import.meta.env.DEV;

const fa = (v: string) => v.replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

/** برچسب یک‌خطی نسخه برای فوتر سایدبار و تنظیمات؛ کاربر با یک نگاه می‌فهمد آپدیت شده یا نه. */
export function versionLabel(): string {
  const base = `نسخهٔ ${fa(APP_VERSION)}`;
  const build = BUILD_COMMIT && BUILD_COMMIT !== 'نامشخص' ? ` • ساخت ${BUILD_COMMIT}` : '';
  const date = BUILD_DATE ? ` • ${fa(toShamsi(BUILD_DATE))}` : '';
  return `${base}${build}${date}${IS_DEV ? ' • حالت توسعه' : ''}`;
}
