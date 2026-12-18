import { asArray } from './reportRows';

/**
 * آبجکت contextBridge الکترون ویژگی‌های read-only و non-configurable دارد؛
 * پیچیدن آن در Proxy قانون‌های Proxy را نقض می‌کند و با خطای
 * "'get' on proxy: property ... is a read-only and non-configurable data property"
 * برنامه را هنگام شروع می‌اندازد. پس متدها در یک آبجکت سادهٔ تازه کپی و پیچیده می‌شوند.
 */
export function wrapApi<T extends Record<string, any>>(raw: T, listMethods: ReadonlySet<string>): T {
  const wrapped: Record<string, any> = {};
  for (const key of Object.keys(raw)) {
    const fn = raw[key];
    if (typeof fn !== 'function') { wrapped[key] = fn; continue; }
    wrapped[key] = async (...args: any[]) => {
      const r = await fn(...args);
      return listMethods.has(key) ? asArray(r) : r;
    };
  }
  return wrapped as T;
}
