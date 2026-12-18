/* پشتیبان رمزشده: AES-256-GCM با کلید مشتق از رمز کاربر (scrypt + نمک تصادفی).
   قالب فایل JSON است تا نسخه و پارامترها همراهش بماند؛ متن رمز base64. */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const BACKUP_MAGIC = 'pazel-accounting-backup';
const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 32 };

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keyLen, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}
export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  try {
    const [, n, r, p, saltB64, hashB64] = parts;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length,
      { N: Number(n), r: Number(r), p: Number(p) });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}

export interface BackupEnvelope {
  magic: string; version: 1; createdAt: string; app: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  cipher: { name: 'aes-256-gcm'; iv: string; tag: string };
  data: string;
}
export function encryptBackup(plain: Buffer, password: string): string {
  if (!password || password.length < 4) throw new Error('رمز پشتیبان باید دست‌کم ۴ نویسه باشد');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(password, salt, SCRYPT.keyLen, SCRYPT);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  const env: BackupEnvelope = {
    magic: BACKUP_MAGIC, version: 1, createdAt: new Date().toISOString(), app: 'pazel-salamati-accounting',
    kdf: { name: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString('base64') },
    cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
    data: data.toString('base64'),
  };
  return Buffer.from(JSON.stringify(env), 'utf8').toString('base64');
}
export function decryptBackup(encoded: string, password: string): { plain: Buffer; createdAt: string } {
  let env: BackupEnvelope;
  try { env = JSON.parse(Buffer.from(String(encoded).trim(), 'base64').toString('utf8')); }
  catch { throw new Error('فایل پشتیبان معتبر نیست'); }
  if (!env || env.magic !== BACKUP_MAGIC || env.version !== 1) throw new Error('این فایل پشتیبان حسابداری پازل سلامتی نیست');
  try {
    const key = scryptSync(password, Buffer.from(env.kdf.salt, 'base64'), SCRYPT.keyLen,
      { N: env.kdf.N, r: env.kdf.r, p: env.kdf.p });
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(env.cipher.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(env.cipher.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(env.data, 'base64')), decipher.final()]);
    return { plain, createdAt: env.createdAt };
  } catch { throw new Error('رمز پشتیبان اشتباه است یا فایل خراب شده است'); }
}
