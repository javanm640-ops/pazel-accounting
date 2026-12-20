export type Unit = 'count' | 'weight';
export type PaymentMethod = 'cash' | 'card_reader' | 'card_to_card' | 'cheque' | 'credit' | 'offset';
export interface ProductInput {
  name: string; barcode?: string | null; unit: Unit; storePriceRials: number; sitePriceRials: number;
  minStock?: number; taxId?: string | null; vatRateBp?: number; category?: string | null; categoryId?: number | null; purchasePriceRials?: number;
  preferredSupplierId?: number | null; safetyStock?: number; priceAlertThresholdBp?: number | null;
  barcodes?: string[];
  /** عکس تازهٔ کالا به‌صورت data URL از فرم؛ روی همین کامپیوتر ذخیره می‌شود. */
  imageDataUrl?: string | null;
}
export interface Product extends Required<Omit<ProductInput, 'barcode' | 'taxId' | 'preferredSupplierId' | 'priceAlertThresholdBp' | 'barcodes' | 'imageDataUrl'>> {
  id: number; barcode: string | null; taxId: string | null; preferredSupplierId: number | null;
  priceAlertThresholdBp: number | null; barcodes: string[];
  active: number; stockQty: number; stockValueRials: number; avgCostScaled: number;
  /** مشخصات سایت از دریافت کاتالوگ؛ موجودی سایت هنگام دریافت، موجودی برنامه را هم تنظیم می‌کند. */
  siteProductId?: string | null; siteCategoryId?: string | null; siteSlug?: string | null;
  siteStockQty?: number | null; siteImageUrl?: string | null; siteUnitLabel?: string | null;
  siteCompareAtPriceRials?: number | null; siteSyncedAt?: string | null;
  /** عکس دانلودشده از سایت روی همین کامپیوتر؛ آفلاین هم دیده می‌شود. */
  localImagePath?: string | null; imageSourceUrl?: string | null;
}
export type PartyKind = 'individual' | 'company';
export type PaymentTerms = 'cash' | 'credit' | 'cheque';
export interface PartyInput {
  name: string; partyType?: PartyKind; phone?: string; mobile?: string; email?: string; contactName?: string;
  address?: string; city?: string; postalCode?: string; nationalId?: string; economicCode?: string;
  registrationNumber?: string; iban?: string; accountNumber?: string;
  paymentTerms?: PaymentTerms; paymentTermDays?: number; creditLimitRials?: number; notes?: string; active?: boolean;
}
export interface DocLineInput {
  productId: number; qty: number; unitPriceRials?: number;
  unitId?: number; qtyBase?: number;
  discountRials?: number; vatRateBp?: number;
  invoicedQty?: number; receivedQty?: number; supplierCode?: string;
}
export interface PaymentInput { method: Exclude<PaymentMethod, 'credit'>; amountRials: number; bankAccountId?: number; dateIso?: string; }
export interface SaleInput { customerId?: number | null; dateIso?: string; lines: DocLineInput[]; discountPercentBp?: number; discountAmountRials?: number; shippingRials?: number; payments?: PaymentInput[]; note?: string;
  /** شناسهٔ یکتای همین سبد خرید در صندوق؛ ثبت دوباره با همین شناسه فاکتور دوم نمی‌سازد و همان فاکتور قبلی برمی‌گردد. */
  clientRequestId?: string;
  /** موبایل باشگاه مشتریان؛ مشتری فقط همراه ثبت فاکتور (در همان تراکنش) پیدا یا ساخته می‌شود. */
  clubMobile?: string; }
export interface ChequeInput {
  bankAccountId: number; chequeNumber: string; dueDateIso: string; amountRials: number;
  leafId?: number; sayadId?: string; series?: string; issueDateIso?: string;
  beneficiaryName?: string; purpose?: string; attachmentPath?: string;
}
export interface PurchaseInput {
  supplierId: number; dateIso?: string; lines: DocLineInput[]; freightRials?: number;
  /** پرداخت چندبخشی: چند ردیف نقد/کارت (هر کدام منبع و تاریخ خودش) + چند چک + مانده نسیه. */
  payments?: PaymentInput[]; cheque?: ChequeInput; cheques?: ChequeInput[]; note?: string;
  supplierInvoiceNo?: string; invoiceDateIso?: string; receivedDateIso?: string; dueDateIso?: string;
  paymentTerms?: PaymentTerms; discountAmountRials?: number; attachmentPath?: string;
  /** چند تصویر فاکتور؛ مسیر فایل‌های کپی‌شده در پوشهٔ دادهٔ برنامه. */
  attachmentPaths?: string[];
}
export interface ReturnInput { originalDocumentId: number; dateIso?: string; lines: { productId: number; qty: number; condition?: 'sellable' | 'defective' }[]; payments?: PaymentInput[]; note?: string; }
