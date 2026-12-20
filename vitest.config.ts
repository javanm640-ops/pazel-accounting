import { defineConfig } from 'vitest/config';
// مهلت بیشتر: تست‌های مهاجرت دیتابیس روی ویندوز CI گاهی از ۵ ثانیه پیش‌فرض رد می‌شوند.
// روی CI تعداد کارگر کم است: تست‌های سنگین دیتابیس همزمان روی رانر ویندوز باعث خطای
// «Timeout calling onTaskUpdate» می‌شدند در حالی که همهٔ تست‌ها سبز بودند (v0.43.10).
export default defineConfig({ test: {
  testTimeout: 60000,
  server: { deps: { external: [/^node:/] } },
  ...(process.env.CI ? { pool: 'forks' as const, poolOptions: { forks: { maxForks: 2, minForks: 1 } } } : {}),
} });
