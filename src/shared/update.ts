// وضعیت به‌روزرسانی خودکار — مشترک بین Main و Renderer
export type UpdateStatus =
  | 'idle'        // هنوز بررسی نشده
  | 'disabled'    // در حالت توسعه (نسخهٔ نصبی نیست)
  | 'checking'    // در حال بررسی
  | 'available'   // نسخهٔ تازه هست، دانلود در پس‌زمینه شروع می‌شود
  | 'downloading' // در حال دانلود
  | 'downloaded'  // آمادهٔ نصب با راه‌اندازی دوباره (با تأیید کاربر)
  | 'up-to-date'  // آخرین نسخه نصب است
  | 'error';      // خطا (مثلاً مخزن خصوصی بدون دسترسی، یا قطعی اینترنت)

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  newVersion?: string;
  percent?: number;
  message?: string;
}
