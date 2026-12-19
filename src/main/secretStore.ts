/* نگه‌داری امن رازها (فعلاً فقط کلید اتصال سایت) در دیتابیس.
 * کلید دیگر ساده در جدول settings نمی‌ماند؛ با انبار امن خود ویندوز (DPAPI از طریق safeStorage
 * الکترون) رمز می‌شود و فقط همین کاربر ویندوز روی همین کامپیوتر می‌تواند بازش کند.
 * نتیجه: کپی فایل دیتابیس یا بکاپ‌های خودکار دیگر کلید سایت را لو نمی‌دهد.
 *
 * - مقدار رمزشده با پیشوند ENC_PREFIX ذخیره می‌شود؛ مقدار بدون پیشوند یعنی متن سادهٔ قدیمی.
 * - اگر انبار امن در دسترس نباشد (مثلاً تست‌ها یا لینوکس بدون keyring)، رفتار قبلی حفظ می‌شود.
 * - اگر مقدار رمزشده روی این کامپیوتر باز نشود (دیتابیس به کامپیوتر/کاربر دیگری منتقل شده)،
 *   کلید «خوانا نیست» حساب می‌شود و کاربر باید دوباره واردش کند؛ برنامه از کار نمی‌افتد.
 */

export const ENC_PREFIX = 'enc:os:v1:';

export interface SecretCodec {
  /** آیا رمزنگاری سیستم‌عامل الان قابل استفاده است؟ */
  available(): boolean;
  /** متن ساده → رشتهٔ base64 رمزشده */
  encrypt(plain: string): string;
  /** رشتهٔ base64 رمزشده → متن ساده (در صورت خطا throw) */
  decrypt(cipherB64: string): string;
}

/** رابط حداقلی safeStorage الکترون، تا این فایل به خود electron وابسته نباشد و تست‌پذیر بماند. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export function osSecretCodec(safe: SafeStorageLike): SecretCodec {
  return {
    available: () => { try { return safe.isEncryptionAvailable(); } catch { return false; } },
    encrypt: (plain) => safe.encryptString(plain).toString('base64'),
    decrypt: (b64) => safe.decryptString(Buffer.from(b64, 'base64')),
  };
}

export const isEncryptedSecret = (stored: string): boolean => stored.startsWith(ENC_PREFIX);

export function sealSecret(plain: string, codec: SecretCodec | null): string {
  if (!plain) return '';
  if (!codec || !codec.available()) return plain;
  return ENC_PREFIX + codec.encrypt(plain);
}

/** مقدار ذخیره‌شده → متن ساده. اگر رمزشده باشد و باز نشود، readable=false. */
export function openSecret(stored: string, codec: SecretCodec | null): { value: string; readable: boolean } {
  if (!stored) return { value: '', readable: true };
  if (!isEncryptedSecret(stored)) return { value: stored, readable: true };
  if (!codec || !codec.available()) return { value: '', readable: false };
  try { return { value: codec.decrypt(stored.slice(ENC_PREFIX.length)), readable: true }; }
  catch { return { value: '', readable: false }; }
}
