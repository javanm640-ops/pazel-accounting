import { defineConfig } from 'vitest/config';
// مهلت بیشتر: تست‌های مهاجرت دیتابیس روی ویندوز CI گاهی از ۵ ثانیه پیش‌فرض رد می‌شوند.
export default defineConfig({ test: { testTimeout: 60000, server: { deps: { external: [/^node:/] } } } });
