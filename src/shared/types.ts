export type Unit = 'count' | 'weight';
export type PaymentMethod = 'cash' | 'card_reader' | 'card_to_card' | 'cheque' | 'credit';
export interface ProductInput { name: string; barcode?: string | null; unit: Unit; storePriceRials: number; sitePriceRials: number; minStock?: number; taxId?: string | null; vatRateBp?: number; }
export interface Product extends Required<Omit<ProductInput, 'barcode' | 'taxId'>> { id: number; barcode: string | null; taxId: string | null; active: number; stockQty: number; stockValueRials: number; avgCostScaled: number; }
export interface PartyInput { name: string; phone?: string; address?: string; nationalId?: string; economicCode?: string; creditLimitRials?: number; }
export interface DocLineInput { productId: number; qty: number; unitPriceRials?: number; }
export interface PaymentInput { method: Exclude<PaymentMethod, 'credit'>; amountRials: number; bankAccountId?: number; }
export interface SaleInput { customerId?: number | null; dateIso?: string; lines: DocLineInput[]; discountPercentBp?: number; discountAmountRials?: number; shippingRials?: number; payments?: PaymentInput[]; note?: string; }
export interface PurchaseInput { supplierId: number; dateIso?: string; lines: DocLineInput[]; freightRials?: number; payments?: PaymentInput[]; cheque?: { bankAccountId: number; chequeNumber: string; dueDateIso: string; amountRials: number }; note?: string; }
export interface ReturnInput { originalDocumentId: number; dateIso?: string; lines: { productId: number; qty: number; condition?: 'sellable' | 'defective' }[]; payments?: PaymentInput[]; note?: string; }
