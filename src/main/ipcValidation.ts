// اعتبارسنجی ورودی در مرز IPC: رابط کاربری هرگز مستقیم به سرویس وصل نیست.
// هر آرگومان باید دادهٔ سادهٔ قابل‌انتقال باشد (نه تابع و نه نمونهٔ کلاس)،
// و برای روش‌های شناخته‌شده نوع آرگومان‌های اصلی هم چک می‌شود تا درخواست
// دستکاری‌شده با خطای فارسی واضح رد شود، نه با خرابی خاموش در دیتابیس.

type ArgKind = 'id' | 'string' | 'number' | 'boolean' | 'object' | 'array' | 'any';

/** نوع مورد انتظار آرگومان‌های اول روش‌های پرکاربرد؛ بقیه فقط چک عمومی می‌شوند. */
const ARG_KINDS: Record<string, ArgKind[]> = {
  createNote: ['object'], completeNote: ['id'], snoozeNote: ['id', 'number'], deleteNote: ['id'],
  createCategory: ['string'], assignProductsCategory: ['array', 'id'],
  createProduct: ['object'], updateProduct: ['id', 'object'],
  createCustomer: ['object'], updateCustomer: ['id', 'object'], findOrCreateClubCustomer: ['string'], clubLookup: ['string'],
  createSupplier: ['object'], updateSupplier: ['id', 'object'],
  postSale: ['object'], postPurchase: ['object'],
  postSalesReturn: ['object'], postPurchaseReturn: ['object'],
  reverseDocument: ['id', 'string'], repairVoidedDocument: ['id'], voidDocument: ['id'],
  issueCheque: ['object'], payCheque: ['id'], bounceCheque: ['id'],
  cancelCheque: ['id'], markChequeLost: ['id'], depositCheque: ['id', 'id'],
  collectCheque: ['id'], endorseCheque: ['id', 'id'], updateChequeFields: ['id', 'object'],
  recordExpense: ['object'], recordPartyPayment: ['object'],
  getDocument: ['id'], getReceipt: ['id'], clubPoints: ['id'], documentDetail: ['id'], invoiceBalance: ['id'],
  getSetting: ['string'], setSetting: ['string'],
  saveSyncSettings: ['object'], convertSiteOrder: ['string'], dismissSiteOrder: ['string'],
  registerSiteTrackingCode: ['string', 'string'], publishProductToSite: ['id'],
  createDraft: ['string', 'object'], updateDraft: ['id', 'object'],
  deleteDraft: ['id'], finalizeDraft: ['id'],
  addProductBarcode: ['id', 'string'], removeProductBarcode: ['id'],
  setSupplierProduct: ['id', 'id'], findProducts: ['string'],
  createUnit: ['object'], setProductUnits: ['id', 'array'],
  allocatePayment: ['id', 'array'], postStockAdjustment: ['object'],
  createBank: ['object'], updateBank: ['id', 'object'], setBankActive: ['id', 'boolean'],
  createBankAccount: ['object'], updateBankAccount: ['id', 'object'],
  createChequeBook: ['object'], setLeafStatus: ['id', 'string'],
  receiveCheque: ['object'],
  login: ['any', 'string'], bootstrapLogin: ['string', 'string'], createMainAdmin: ['object'], selectUser: ['id'], changePassword: ['id', 'string', 'string'],
  createUser: ['object'], updateUser: ['id', 'object'], deleteUser: ['id'],
  createRole: ['object'], updateRole: ['id', 'object'], deleteRole: ['id'], copyRole: ['id'],
  exportEncryptedBackup: ['string'], verifyEncryptedBackup: ['string', 'string'],
  restoreEncryptedBackup: ['string', 'string'],
  decidePriceSuggestion: ['id', 'boolean'], checkPurchasePrices: ['array'],
  globalSearch: ['string'], productKardex: ['id'],
  // سرفصل، حساب‌های پیش‌فرض، دستهٔ هزینه، تفصیلی اشخاص، سند دستی و تراز سطحی (مرحلهٔ ۱ استانداردسازی)
  listAccounts: ['boolean'], createAccount: ['object'], updateAccount: ['string', 'object'], deleteAccount: ['string'],
  nextAccountCode: ['string'], setAccountDefault: ['string', 'string'],
  listExpenseCategories: ['boolean'], createExpenseCategory: ['object'], updateExpenseCategory: ['id', 'object'],
  listTafziliPersons: ['boolean'], createTafziliPerson: ['object'], updateTafziliPerson: ['id', 'object'],
  createVoucherDraft: ['object'], updateVoucherDraft: ['id', 'object'], deleteVoucherDraft: ['id'],
  postVoucher: ['id'], postVoucherDirect: ['object'], makeVoucherPermanent: ['id'], makeVouchersPermanentUntil: ['string'],
  reverseVoucher: ['id', 'string', 'string'], getVoucher: ['id'], listVouchers: ['object'],
  trialBalanceByLevel: ['number', 'string', 'string', 'boolean', 'array'],
  lockPeriod: ['id', 'number'], unlockPeriod: ['id', 'number', 'string'], fiscalCloseCheck: ['id'], closeFiscalYear: ['id'],
  trialBalanceForYear: ['id', 'number', 'boolean'], journalEntryNumber: ['id'],
  journalBook: ['object'], legalJournal: ['object'], trialBalance6: ['object'], accountLedger: ['object'], tafziliLedger: ['object'],
  incomeStatement: ['object'], balanceSheet: ['object'], profitReconciliation: ['object'], vatReconciliation: ['object'],
  exportBookCsv: ['string', 'object'],
  transferFunds: ['object'], vatQuarters: ['number'], settleVatQuarter: ['number', 'number', 'string'], payVat: ['number', 'number', 'object'],
  setBankStatementOpening: ['id', 'number'], importBankStatement: ['id', 'string', 'object'], unmatchedLedgerLines: ['id', 'string'],
  unmatchedStatementLines: ['id', 'string'], autoMatchBank: ['id', 'number'], matchBankLine: ['id', 'id'], unmatchBankLine: ['id'], matchedBankLines: ['id', 'string'],
  recordFromStatement: ['id', 'object'], bankReconciliation: ['id', 'string'], cashFlowStatement: ['object'],
  saveRecurring: ['object'], setRecurringActive: ['id', 'boolean'], recurringRuns: ['number'], postMissedRecurring: ['id', 'string'],
  runScheduledAccounting: ['string'], registerAsset: ['object'], disposeAsset: ['id', 'object'], assetRegister: ['string'], depreciationSchedule: ['id'],
  setOpeningDate: ['string'], saveOpeningLine: ['object'], removeOpeningLine: ['id'], reverseOpening: ['string'],
};

function isPlainData(value: unknown, depth: number): boolean {
  if (value === null || value === undefined) return true;
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return true;
  if (t === 'number') return Number.isFinite(value as number);
  if (t !== 'object' || depth > 12) return false;
  if (Array.isArray(value)) return value.every(v => isPlainData(v, depth + 1));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.values(value as Record<string, unknown>).every(v => isPlainData(v, depth + 1));
}

function kindOk(kind: ArgKind, value: unknown): boolean {
  if (value === undefined || value === null) return true; // اختیاری بودن را خود سرویس چک می‌کند
  switch (kind) {
    case 'any': return true;
    case 'id': return typeof value === 'number' && Number.isInteger(value) && value > 0;
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return typeof value === 'object' && !Array.isArray(value);
  }
}

/** اگر ورودی معتبر نباشد خطای فارسی می‌دهد؛ وگرنه بی‌صدا رد می‌شود. */
export function validateIpcArgs(method: string, args: unknown[]): void {
  for (const arg of args) {
    if (!isPlainData(arg, 0))
      throw new Error('ورودی نامعتبر است؛ لطفاً دوباره تلاش کنید');
  }
  const kinds = ARG_KINDS[method];
  if (!kinds) return;
  kinds.forEach((kind, i) => {
    if (!kindOk(kind, args[i]))
      throw new Error('ورودی نامعتبر است؛ لطفاً دوباره تلاش کنید');
  });
}
