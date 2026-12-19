import { describe, it, expect } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { ENC_PREFIX, osSecretCodec, type SafeStorageLike } from '../src/main/secretStore';

/** شبیه‌ساز safeStorage: رمز برگشت‌پذیر ساده با «شناسهٔ کاربر ویندوز» تا انتقال به کامپیوتر دیگر شبیه‌سازی شود. */
function fakeSafe(owner = 'mahdi-pc', available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (p) => Buffer.from(owner + '|' + Buffer.from(p).reverse().toString('latin1'), 'latin1'),
    decryptString: (b) => {
      const s = b.toString('latin1'); const i = s.indexOf('|');
      if (s.slice(0, i) !== owner) throw new Error('DPAPI: wrong user');
      return Buffer.from(s.slice(i + 1), 'latin1').reverse().toString();
    },
  };
}
const KEY = 'live_secret_key_ABCD1234';
const stored = (s: AccountingService) => (s as any).rawSetting('sync_api_key') as string;

describe('کلید سایت در انبار امن سیستم‌عامل', () => {
  it('کلید تازه رمزشده ذخیره می‌شود و در دیتابیس متن ساده نیست', () => {
    const s = new AccountingService(openDb(':memory:'));
    s.setSecretCodec(osSecretCodec(fakeSafe()));
    s.saveSyncSettings({ enabled: true, baseUrl: 'https://example.test', apiKey: KEY });
    expect(stored(s).startsWith(ENC_PREFIX)).toBe(true);
    expect(stored(s)).not.toContain(KEY);
    expect(s.syncApiKey()).toBe(KEY);
    const st = s.getSyncSettings();
    expect(st.hasApiKey).toBe(true);
    expect(st.apiKeyUnreadable).toBe(false);
    expect(JSON.stringify(st)).not.toContain(KEY);
    expect(JSON.stringify((s as any).listAuditLog(50))).not.toContain(KEY);
  });
  it('کلید سادهٔ قدیمی هنگام راه‌اندازی یک‌بار رمز می‌شود و همان کلید می‌ماند', () => {
    const s = new AccountingService(openDb(':memory:'));
    s.saveSyncSettings({ enabled: true, baseUrl: 'https://example.test', apiKey: KEY }); // بدون انبار امن = رفتار قدیم
    expect(stored(s)).toBe(KEY);
    s.setSecretCodec(osSecretCodec(fakeSafe()));
    expect(stored(s).startsWith(ENC_PREFIX)).toBe(true);
    expect(s.syncApiKey()).toBe(KEY);
    s.setSecretCodec(osSecretCodec(fakeSafe())); // اجرای دوباره کاری نمی‌کند
    expect(s.syncApiKey()).toBe(KEY);
  });
  it('دیتابیس منتقل‌شده به کاربر/کامپیوتر دیگر: کلید خوانا نیست، برنامه سالم می‌ماند و پیام روشن می‌دهد', () => {
    const db = openDb(':memory:');
    const a = new AccountingService(db);
    a.setSecretCodec(osSecretCodec(fakeSafe('mahdi-pc')));
    a.saveSyncSettings({ enabled: true, baseUrl: 'https://example.test', apiKey: KEY });
    const b = new AccountingService(db);
    b.setSecretCodec(osSecretCodec(fakeSafe('other-pc')));
    expect(b.syncApiKey()).toBe('');
    expect(b.getSyncSettings().apiKeyUnreadable).toBe(true);
    expect(() => (b as any).syncConfig()).toThrow(/قابل خواندن نیست/);
    b.saveSyncSettings({ enabled: true, baseUrl: 'https://example.test', apiKey: 'new_key_9999' });
    expect(b.syncApiKey()).toBe('new_key_9999');
    expect(b.getSyncSettings().apiKeyUnreadable).toBe(false);
  });
  it('بدون انبار امن (در دسترس نبودن DPAPI) رفتار قبلی حفظ می‌شود', () => {
    const s = new AccountingService(openDb(':memory:'));
    s.setSecretCodec(osSecretCodec(fakeSafe('x', false)));
    s.saveSyncSettings({ enabled: true, baseUrl: 'https://example.test', apiKey: KEY });
    expect(s.syncApiKey()).toBe(KEY);
  });
  it('پاک کردن کلید کار می‌کند', () => {
    const s = new AccountingService(openDb(':memory:'));
    s.setSecretCodec(osSecretCodec(fakeSafe()));
    s.saveSyncSettings({ enabled: false, baseUrl: 'https://example.test', apiKey: KEY });
    s.saveSyncSettings({ enabled: false, clearApiKey: true });
    expect(stored(s)).toBe('');
    expect(s.getSyncSettings().hasApiKey).toBe(false);
  });
});
