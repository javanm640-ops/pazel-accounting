import { contextBridge, ipcRenderer } from 'electron';

const methods = [
  'listNotes','createNote','completeNote','snoozeNote','deleteNote','dueNoteAlarms',
    'listProducts', 'listCategories', 'createCategory', 'assignProductsCategory', 'categoryReport', 'createProduct', 'listCustomers', 'createCustomer', 'findOrCreateClubCustomer', 'clubLookup', 'listSuppliers', 'createSupplier',
  'listBankAccounts', 'postSale', 'postPurchase', 'postSalesReturn', 'postPurchaseReturn', 'reverseDocument', 'repairVoidedDocument',
  'issueCheque', 'payCheque', 'listCheques', 'chequeAlerts', 'recordExpense', 'recordPartyPayment',
  'listAccounts','createAccount','updateAccount','deleteAccount','nextAccountCode','getAccountDefaults','setAccountDefault',
  'listExpenseCategories','createExpenseCategory','updateExpenseCategory','listTafziliPersons','createTafziliPerson','updateTafziliPerson',
  'createVoucherDraft','updateVoucherDraft','deleteVoucherDraft','postVoucher','postVoucherDirect','makeVoucherPermanent',
  'makeVouchersPermanentUntil','reverseVoucher','getVoucher','listVouchers','trialBalanceByLevel',
    'integrityCheck','exportIntegrityCsv',
    'saveRecurring','setRecurringActive','listRecurring','recurringRuns','postMissedRecurring','runScheduledAccounting','registerAsset','disposeAsset','assetRegister','depreciationSchedule',
    'getOpeningDraft','setOpeningDate','saveOpeningLine','removeOpeningLine','previewOpening','postOpening','reverseOpening',
    'transferFunds','vatQuarters','settleVatQuarter','payVat','setBankStatementOpening','importBankStatement','unmatchedLedgerLines','unmatchedStatementLines','autoMatchBank','matchBankLine','unmatchBankLine','matchedBankLines','recordFromStatement','bankReconciliation','cashFlowStatement',
    'journalBook','legalJournal','trialBalance6','accountLedger','tafziliLedger','incomeStatement','balanceSheet','profitReconciliation','vatReconciliation','exportBookCsv',
    'listFiscalYears','openNextFiscalYear','lockPeriod','unlockPeriod','fiscalCloseCheck','closeFiscalYear','trialBalanceForYear','journalEntryNumber',
  'trialBalance', 'salesReport', 'lowStock', 'getDocument', 'getReceipt', 'clubPoints', 'listDocuments', 'partyBalance',
    'updateProduct', 'updateCustomer', 'updateSupplier', 'listUsers', 'dashboardStats', 'salesSeries', 'bestSellers', 'journalList', 'partyStatement', 'listPayments', 'bounceCheque',
  'getSetting','setSetting','listSettings','listAuditLog','listSyncEvents','markSyncEvent','siteStockExport',
    'getSyncSettings','getSyncStatus','saveSyncSettings','testSyncConnection','syncNow','importCatalogFromSite','publishProductToSite','listSiteOrders','convertSiteOrder','dismissSiteOrder',
    'pullSiteOrdersNow','registerSiteTrackingCode','listSiteReturns','getSiteDiscounts','updateSiteDiscountProduct','saveSiteCoupon','updateSitePuzzleTime','listSiteSettlements',
    'createDraft','updateDraft','deleteDraft','finalizeDraft','voidDocument','listDrafts',
    'addProductBarcode','removeProductBarcode','listProductBarcodes','setSupplierProduct','listSupplierProducts',
    'findProducts','listUnits','createUnit','setProductUnits','listProductUnits','supplierHistory','customerHistory',
    'checkPurchasePrices','listPriceSuggestions','decidePriceSuggestion',
    'allocatePayment','unallocatedPayments','invoiceBalance','unsettledInvoices','agingReport','startupReminders',
    'listBanks','createBank','setBankActive','createBankAccount','updateBankAccount','createChequeBook','listChequeBooks',
    'listChequeLeaves','setLeafStatus','receiveCheque','cancelCheque','markChequeLost','depositCheque','collectCheque',
    'endorseCheque','chequeEvents','chequeDashboard','chequeMonthlyCommitments',
    'purchaseReport','priceHistory','inventoryValueReport','reorderSuggestions','discrepancyReport','returnsWasteReport',
    'chequeReport','postStockAdjustment','purchaseUxData',
    'documentDetail','documentsList','globalSearch','supplierBalances','paymentsReport','productKardex',
  'authStatus','setupUsers','login','logout','bootstrapLogin','createMainAdmin','changePassword','updateUser','selectUser','setLoginRequired','dismissDefaultUsersNotice','removePassword','updateBank','updateChequeFields',
    'createUser','deleteUser','listRoles','createRole','updateRole','deleteRole','copyRole','setAutoLock','loginHistory','userActivity',
  'exportEncryptedBackup','verifyEncryptedBackup','restoreEncryptedBackup','backupStatus',
    'staleProducts','salesPeriodReport','profitReport','cashflowMonthly','vatReport','voidedDocuments','dashboardCards',
] as const;

const api: Record<string, (...args: any[]) => Promise<any>> = {};
for (const m of methods) api[m] = (...args: any[]) => ipcRenderer.invoke(`api:${m}`, ...args);
contextBridge.exposeInMainWorld('api', api);

contextBridge.exposeInMainWorld('attachments', {
  save: (name: string, dataBase64: string) => ipcRenderer.invoke('attachments:save', name, dataBase64),
  read: (filePath: string) => ipcRenderer.invoke('attachments:read', filePath),
});

contextBridge.exposeInMainWorld('updater', {
  getState: () => ipcRenderer.invoke('update:getState'),
  check: () => ipcRenderer.invoke('update:check'),
  restart: () => ipcRenderer.invoke('update:restart'),
  onState: (cb: (s: any) => void) => {
    const listener = (_e: any, s: any) => cb(s);
    ipcRenderer.on('update:state', listener);
    return () => ipcRenderer.removeListener('update:state', listener);
  },
});

contextBridge.exposeInMainWorld('fileApi', {
  exportPdf: (title: string) => ipcRenderer.invoke('pdf:export', title),
  printReceipt: (deviceName?: string) => ipcRenderer.invoke('receipt:print', deviceName),
  listPrinters: () => ipcRenderer.invoke('printers:list'),
  saveBackup: (dataBase64: string) => ipcRenderer.invoke('backup:save', dataBase64),
  openBackup: () => ipcRenderer.invoke('backup:open'),
  relaunch: () => ipcRenderer.invoke('app:relaunch'),
});
