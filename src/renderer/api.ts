declare global { interface Window { api?: Record<string, (...args: any[]) => Promise<any>> } }
import { asArray } from '../shared/reportRows';
import { wrapApi } from '../shared/apiWrap';
export { asArray };
/** روش‌هایی که همیشه فهرست برمی‌گردانند؛ پاسخ ناقص/undefined در مرز رابط فهرست خالی می‌شود. */
const LIST_METHODS = new Set([
  'listProducts', 'listCategories', 'categoryReport', 'listCustomers', 'listSuppliers', 'listBankAccounts', 'listCheques', 'chequeAlerts', 'lowStock',
  'salesSeries', 'listUsers', 'listRoles', 'listPayments', 'journalList', 'listDocuments', 'bestSellers', 'trialBalance',
  'listSettings', 'listAuditLog', 'listSyncEvents', 'listSiteOrders', 'listDrafts', 'listProductBarcodes', 'listSupplierProducts',
  'findProducts', 'listUnits', 'listProductUnits', 'listPriceSuggestions', 'unallocatedPayments', 'unsettledInvoices',
  'agingReport', 'listBanks', 'listChequeBooks', 'listChequeLeaves', 'chequeEvents', 'chequeMonthlyCommitments',
  'purchaseReport', 'priceHistory', 'reorderSuggestions', 'discrepancyReport', 'documentsList',
  'supplierBalances', 'staleProducts', 'listAccounts', 'getAccountDefaults', 'listExpenseCategories', 'listTafziliPersons', 'listVouchers', 'listFiscalYears', 'listRecurring', 'recurringRuns', 'depreciationSchedule', 'salesPeriodReport', 'profitReport', 'cashflowMonthly', 'voidedDocuments',
]);
export const api = () => {
  if (!window.api) throw new Error('این رابط باید داخل برنامهٔ Electron اجرا شود');
  // Proxy روی آبجکت contextBridge ممنوع است (ویژگی‌هایش read-only و non-configurable‌اند)؛ کپی ساده.
  return wrapApi(window.api, LIST_METHODS);
};

export interface Product { id: number; name: string; barcode: string | null; unit: 'count' | 'weight'; storePriceRials: number; sitePriceRials: number; minStock: number; taxId: string | null; vatRateBp: number; category: string | null; categoryId?: number | null; purchasePriceRials: number; preferredSupplierId?: number | null; safetyStock?: number; priceAlertThresholdBp?: number | null; barcodes?: string[]; active: number; stockQty: number; stockValueRials: number; avgCostScaled: number; siteProductId?: string | null; siteCategoryId?: string | null; siteSlug?: string | null; siteStockQty?: number | null; siteImageUrl?: string | null; siteUnitLabel?: string | null; siteCompareAtPriceRials?: number | null; siteSyncedAt?: string | null; localImagePath?: string | null; imageSourceUrl?: string | null; }
export interface Party {
  id: number; name: string; party_type: 'individual' | 'company'; phone: string | null; mobile: string | null;
  email: string | null; contact_name: string | null; address: string | null; city: string | null;
  postal_code: string | null; national_id: string | null; economic_code: string | null;
  registration_number: string | null; iban: string | null; account_number: string | null;
  payment_terms: 'cash' | 'credit' | 'cheque'; payment_term_days: number;
  credit_limit_rials: number; notes: string | null; active: number;
}
export interface BankAccount { id: number; name: string; kind: 'bank' | 'cash'; account_number: string | null; bank_id?: number | null; branch_name?: string | null; iban?: string | null; account_holder?: string | null; }
export interface Cheque { id: number; bank_account_id: number; cheque_number: string; amount_rials: number; due_date_iso: string; payee_type: string | null; payee_id: number | null; document_id: number | null; status: string; direction?: string; sayad_id?: string | null; beneficiary_name?: string | null; purpose?: string | null; bank_name?: string | null; bank_account_name?: string | null; bounce_reason?: string | null; }
export interface Category { id: number; name: string; slug?: string | null; sortOrder?: number; active: number; imageUrl?: string | null; siteImageUrl?: string | null; localImagePath?: string | null; productCount: number; siteCategoryId?: string | null; }
export interface Store {
  products: Product[]; categories: Category[]; customers: Party[]; suppliers: Party[]; banks: BankAccount[]; cheques: Cheque[];
  alerts: Cheque[]; lowStock: Product[]; stats: any; series: any[]; users: any[]; payments: any[]; journal: any[]; documents: any[];
  currentUser?: any; auth?: any; refreshAuth?: () => Promise<void>; logout?: () => Promise<void>;
  refresh: () => Promise<void>; toast: (msg: string, kind?: 'ok' | 'err') => void;
  act: (fn: () => Promise<any>, ok: string) => Promise<any>; go: (page: string) => void;
  goIntent?: (page: string, intent?: string) => void; showConfirm?: (docId: number) => void;
}

export const faNum = (v: number) => Math.round(v).toLocaleString('fa-IR');
import { formatToman, formatTomanInput, parseTomanToRials, rialsToToman } from '../shared/format';
/** ورودی: ریال ذخیره‌شده؛ خروجی نمایشی: تومان. */
export const faMoney = (rials: number) => formatToman(rials);
export { parseTomanToRials, rialsToToman };
export const parseNum = (s: string): number => {
  const en = String(s).replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  const n = Number(en.replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
/** ورودی: ریال ذخیره‌شده؛ متن کادر: تومان. */
export const fmtInput = (rials: number) => formatTomanInput(rials);
export const todayIso = () => localIsoDate();
export const isLow = (p: Product) => p.stockQty <= (p.unit === 'weight' ? p.minStock * 1000 : p.minStock);
export const METHOD_FA: Record<string, string> = { cash: 'نقدی', card_reader: 'کارتخوان', card_to_card: 'کارت‌به‌کارت', cheque: 'چک', credit: 'نسیه', offset: 'تهاتر/تخفیف تسویه' };
export const DOC_FA: Record<string, string> = {
  sale: 'فروش', purchase: 'خرید', sales_return: 'برگشت از فروش', purchase_return: 'برگشت خرید',
  cheque_issue: 'صدور چک', cheque_payment: 'پرداخت چک', cheque_bounce: 'برگشت چک', expense: 'هزینه',
  customer_receipt: 'دریافت از مشتری', supplier_payment: 'پرداخت به تأمین‌کننده', cheque_receive: 'دریافت چک', cheque_collect: 'وصول چک', cheque_endorse: 'خرج چک', cheque_cancel: 'ابطال چک', cheque_lost: 'مفقودی چک', cheque_deposit: 'خواباندن چک', stock_adjustment: 'تعدیل انبار', stock_waste: 'ضایعات انبار',
};
export function downloadCsv(name: string, rows: (string | number)[][]) {
  const csv = '﻿' + asArray(rows).map((r: any) => asArray(r).map((c: any) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

import type { UpdateState } from '../shared/update';
import { localIsoDate } from '../shared/jalali';
export type { UpdateState };
declare global {
  interface Window {
    updater?: {
      getState: () => Promise<UpdateState>;
      check: () => Promise<UpdateState>;
      restart: () => Promise<UpdateState>;
      onState: (cb: (s: UpdateState) => void) => () => void;
    };
  }
}
export const updaterApi = () => window.updater;

declare global {
  interface Window {
    attachments?: {
      save: (name: string, dataBase64: string) => Promise<string>;
      read: (filePath: string) => Promise<string>;
    };
  }
}
/** تصویر پیوست را در پوشهٔ دادهٔ برنامه کپی می‌کند و مسیر ذخیره‌شده را برمی‌گرداند. */
export async function saveAttachmentFile(file: File): Promise<{ path: string; dataUrl: string }> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
  const base64 = dataUrl.split(',')[1] ?? '';
  if (!window.attachments) throw new Error('ذخیرهٔ پیوست فقط داخل برنامهٔ Electron کار می‌کند');
  const savedPath = await window.attachments.save(file.name, base64);
  return { path: savedPath, dataUrl };
}
export const readAttachment = (filePath: string): Promise<string> =>
  window.attachments ? window.attachments.read(filePath) : Promise.reject(new Error('پیوست در دسترس نیست'));

declare global {
  interface Window {
    fileApi?: {
      exportPdf: (title: string) => Promise<string | null>;
      printReceipt?: (deviceName?: string) => Promise<{ ok: boolean; reason?: string }>;
      listPrinters?: () => Promise<{ name: string; displayName: string; isDefault: boolean }[]>;
      saveBackup: (dataBase64: string) => Promise<string | null>;
      openBackup: () => Promise<{ path: string; data: string } | null>;
      relaunch: () => Promise<void>;
    };
  }
}
export const fileApi = () => window.fileApi;
/** خروجی PDF واقعی (فایل) از صفحهٔ جاری؛ جای window.print برای گزارش و فاکتور. */
export async function exportPdf(title: string): Promise<string | null> {
  if (!window.fileApi) throw new Error('خروجی PDF فقط داخل برنامهٔ Electron کار می‌کند');
  return window.fileApi.exportPdf(title);
}
