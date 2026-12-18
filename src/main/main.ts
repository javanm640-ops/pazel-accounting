import { app, BrowserWindow, ipcMain, Menu, screen } from 'electron';
import * as path from 'node:path';
import { openDb } from './db';
import { AccountingService } from './service';
import { checkForUpdates, registerUpdaterIpc } from './updater';

let service: AccountingService;

function registerIpc(): void {
  const methods = [
    'listProducts', 'createProduct', 'listCustomers', 'createCustomer', 'listSuppliers', 'createSupplier',
    'listBankAccounts', 'postSale', 'postPurchase', 'postSalesReturn', 'postPurchaseReturn', 'reverseDocument',
    'issueCheque', 'payCheque', 'listCheques', 'chequeAlerts', 'recordExpense', 'recordPartyPayment',
    'trialBalance', 'salesReport', 'lowStock', 'getDocument', 'listDocuments', 'partyBalance',
    'updateProduct', 'updateCustomer', 'updateSupplier', 'listUsers', 'dashboardStats', 'salesSeries', 'bestSellers', 'journalList', 'partyStatement', 'listPayments', 'bounceCheque',
    'getSetting','setSetting','listSettings','listAuditLog','listSyncEvents','markSyncEvent','siteStockExport',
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
    'staleProducts','salesPeriodReport','profitReport','cashflowMonthly','vatReport','voidedDocuments','dashboardCards',
  ] as const;
  for (const m of methods) {
    ipcMain.handle(`api:${m}`, (_e, ...args: any[]) => (service as any)[m](...args));
  }
}

function createWindow(): void {
  // اندازهٔ پنجره متناسب با صفحهٔ نمایش: نه بزرگ‌تر از مانیتور، نه آن‌قدر کوچک که صفحه‌ها گیر کنند.
  const area = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(1440, Math.floor(area.width * 0.94)),
    height: Math.min(920, Math.floor(area.height * 0.94)),
    minWidth: Math.min(1024, area.width), minHeight: Math.min(640, area.height),
    center: true, title: 'حسابداری پازل سلامتی', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  // خطای رابط در ترمینال دیده شود تا صفحهٔ سفید بی‌علت نماند.
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) console.error('[رابط]', message);
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('[بارگذاری ناموفق]', code, desc);
    if (devUrl) setTimeout(() => { void win.loadURL(devUrl); }, 1000);
  });
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

if (process.env.VITE_DEV_SERVER_URL) {
  // کش حالت توسعه جدا از برنامهٔ نصبی باشد تا قفل کش و صفحهٔ سفید پیش نیاید؛ دیتابیس همان قبلی است.
  app.setPath('sessionData', path.join(app.getPath('userData'), 'dev-session'));
}
app.whenReady().then(() => {
  // منوی پیش‌فرض Electron (File/Edit/…) حذف است؛ میان‌برها داخل خود برنامه‌اند.
  Menu.setApplicationMenu(null);
  const dbPath = process.env.PAZEL_DB_PATH ?? path.join(app.getPath('userData'), 'pazel-accounting.sqlite');
  service = new AccountingService(openDb(dbPath));
  if (process.env.PAZEL_SEED === '1') service.seedDemo();
  registerIpc();
  registerUpdaterIpc();
  createWindow();
  // بررسی به‌روزرسانی در شروع، بدون مزاحمت برای کار فروشگاه؛
  // دانلود در پس‌زمینه است و نصب فقط با تأیید کاربر انجام می‌شود.
  setTimeout(() => { void checkForUpdates(); }, 8000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
