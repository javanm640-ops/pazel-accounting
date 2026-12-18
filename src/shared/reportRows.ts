/** ردیف‌های گزارش چک با محافظ شکل داده؛ دادهٔ ناقص/قبلی = فهرست خالی، نه کرش. */
export function chequeReportRows(key: string, data: any): any[] {
  if (key === 'cheques-all') return Array.isArray(data) ? data : [];
  if (key === 'cheque-due') return Array.isArray(data?.rows) ? data.rows : [];
  if (key === 'cheque-bounced') {
    const bounced = Array.isArray(data?.bounced) ? data.bounced : [];
    const overdue = Array.isArray(data?.overdue) ? data.overdue.filter((c: any) => c.status !== 'bounced') : [];
    return [...bounced, ...overdue];
  }
  return [];
}

