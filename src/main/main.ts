import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, screen } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { openDb } from './db';
import { AccountingService } from './service';
import { osSecretCodec } from './secretStore';
import { validateIpcArgs } from './ipcValidation';
import { checkForUpdates, registerUpdaterIpc } from './updater';
import { localIsoDate } from '../shared/jalali';

let service: AccountingService;

function registerIpc(): void {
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
  // راه‌اندازی اول نصب تازه: تا مدیر اصلی ساخته نشده، هیچ کار دیگری در برنامه
  // انجام نمی‌شود؛ فقط ورود موقت و ساخت مدیر اصلی (و خواندن تنظیم تم) مجاز است.
  const bootstrapAllowed = new Set(['authStatus', 'bootstrapLogin', 'createMainAdmin', 'logout', 'getSetting']);
  for (const m of methods) {
    ipcMain.handle(`api:${m}`, (_e, ...args: any[]) => {
      validateIpcArgs(m, args);
      if (!bootstrapAllowed.has(m) && service.bootstrapPending())
        throw new Error('اول مدیر اصلی را بسازید');
      return (service as any)[m](...args);
    });
  }
  // پیوست‌ها (تصویر فاکتور): فایل داخل پوشهٔ دادهٔ برنامه کپی می‌شود تا با جابه‌جایی
  // فایل اصلی از بین نرود؛ مسیر برگشتی در سند ذخیره می‌شود.
  const attachDir = () => path.join(app.getPath('userData'), 'attachments');
  ipcMain.handle('attachments:save', (_e, name: string, dataBase64: string) => {
    const safe = path.basename(String(name || 'image')).replace(/[^\w.\-؀-ۿ ]/g, '_') || 'image';
    const now = new Date();
    const dir = path.join(attachDir(), `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${Date.now().toString(36)}-${safe}`);
    fs.writeFileSync(target, Buffer.from(String(dataBase64), 'base64'));
    return target;
  });
  // خروجی PDF واقعی از همان صفحهٔ جاری (گزارش/فاکتور) با printToPDF و دیالوگ ذخیره.
  ipcMain.handle('pdf:export', async (e, title: string) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const safe = String(title || 'pazel-report').replace(/[\\/:*?"<>|]/g, '-').slice(0, 80);
    const res = await dialog.showSaveDialog(win!, { title: 'ذخیرهٔ PDF', defaultPath: safe + '.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (res.canceled || !res.filePath) return null;
    const pdf = await e.sender.printToPDF({ printBackground: true, pageSize: 'A4',
});
    fs.writeFileSync(res.filePath, pdf);
    return res.filePath;
  });
  // چاپ مستقیم فیش فروش روی چاپگر پیش‌فرض ویندوز (بدون پنجرهٔ چاپ).
  // فهرست چاپگرهای ویندوز برای انتخاب در تنظیمات صندوق.
  ipcMain.handle('printers:list', async (e) => (await e.sender.getPrintersAsync())
    .map(p => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!(p as any).isDefault })));
  ipcMain.handle('receipt:print', (e, deviceName?: string) => new Promise<{ ok: boolean; reason?: string }>(resolve => {
    const dev = typeof deviceName === 'string' && deviceName.trim() ? { deviceName: deviceName.trim().slice(0, 200) } : {};
    e.sender.print({ silent: true, printBackground: true, margins: { marginType: 'none' }, ...dev },
      (ok, reason) => resolve(ok ? { ok: true } : { ok: false, reason: String(reason || 'چاپگر پیدا نشد') }));
  }));
  // فایل پشتیبان رمزشده: ذخیره و خواندن با دیالوگ سیستم‌عامل.
  ipcMain.handle('backup:save', async (e, dataBase64: string) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const stamp = localIsoDate();
    const res = await dialog.showSaveDialog(win!, { title: 'ذخیرهٔ پشتیبان رمزشده',
      defaultPath: `pazel-backup-${stamp}.pazelbak`, filters: [{ name: 'پشتیبان پازل سلامتی', extensions: ['pazelbak'] }] });
    if (res.canceled || !res.filePath) return null;
    fs.writeFileSync(res.filePath, Buffer.from(String(dataBase64), 'base64'));
    return res.filePath;
  });
  ipcMain.handle('backup:open', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const res = await dialog.showOpenDialog(win!, { title: 'انتخاب فایل پشتیبان', properties: ['openFile'],
      filters: [{ name: 'پشتیبان پازل سلامتی', extensions: ['pazelbak'] }] });
    if (res.canceled || !res.filePaths[0]) return null;
    return { path: res.filePaths[0], data: fs.readFileSync(res.filePaths[0]).toString('base64') };
  });
  ipcMain.handle('app:relaunch', () => { app.relaunch(); app.exit(0); });
  ipcMain.handle('attachments:read', (_e, filePath: string) => {
    const resolved = path.resolve(String(filePath));
    const allowed = [attachDir(), path.join(app.getPath('userData'), 'product-images')];
    if (!allowed.some(d => resolved.startsWith(path.resolve(d) + path.sep)))
      throw new Error('مسیر پیوست معتبر نیست');
    const ext = path.extname(resolved).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp'
      : ext === '.gif' ? 'image/gif' : ext === '.pdf' ? 'application/pdf' : 'image/jpeg';
    return `data:${mime};base64,${fs.readFileSync(resolved).toString('base64')}`;
  });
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
  // بازیابی پشتیبانِ آماده‌شده: نسخهٔ فعلی نگه داشته می‌شود، بعد فایل بازیابی جایش می‌نشیند.
  const pendingRestore = dbPath + '.restore-pending';
  const restoring = fs.existsSync(pendingRestore);
  if (fs.existsSync(pendingRestore)) {
    try {
      if (fs.existsSync(dbPath)) {
        const keep = dbPath + '.pre-restore-' + new Date().toISOString().replace(/[:.]/g, '-') + '.bak';
        fs.copyFileSync(dbPath, keep);
        for (const suffix of ['-wal', '-shm']) if (fs.existsSync(dbPath + suffix)) fs.copyFileSync(dbPath + suffix, keep + suffix);
      }
      for (const suffix of ['-wal', '-shm']) { try { fs.rmSync(dbPath + suffix); } catch { /* نبود */ } }
      fs.renameSync(pendingRestore, dbPath);
    } catch (err) { console.error('[بازیابی پشتیبان ناموفق]', err); }
  }
  // نصب تازه روی کامپیوتر مسئول مغازه: فایل دیتابیس نیست و بازیابی هم در کار نیست؛
  // راه‌اندازی اول (ورود موقت و ساخت مدیر اصلی) اجباری می‌شود. نصب موجود دست نمی‌خورد.
  const freshInstall = !restoring && process.env.PAZEL_SEED !== '1'
    && !(fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0);
  try { service = new AccountingService(openDb(dbPath, { firstRunBootstrap: freshInstall }), dbPath); }
  catch (err: any) {
    dialog.showErrorBox('حسابداری پازل سلامتی', String(err?.message ?? err));
    app.quit(); return;
  }
  // کلید اتصال سایت با انبار امن ویندوز (DPAPI) رمز می‌شود؛ کلید سادهٔ قدیمی همین‌جا یک‌بار منتقل می‌شود.
  try { service.setSecretCodec(osSecretCodec(safeStorage)); }
  catch (err) { console.error('[انبار امن ویندوز در دسترس نیست؛ کلید سایت مثل قبل نگه داشته می‌شود]', err); }
  setInterval(() => { try { service.autoBackup(); } catch { /* دفعهٔ بعد */ } }, 6 * 3600 * 1000);
  // بعد از بازیابی پشتیبان چکاپ سلامت اجرا و خلاصه‌اش ذخیره می‌شود تا صفحهٔ تنظیمات نشان دهد.
  if (restoring) {
    try {
      const r = service.withBypass(() => service.integrityCheck());
      service.writeSetting('integrity_after_restore', JSON.stringify({ ranAt: r.ranAt, level: r.level, counts: r.counts,
        problems: r.checks.filter((c: any) => c.level !== 'ok').map((c: any) => c.title + ': ' + c.message) }));
    } catch (err) { console.error('[چکاپ بعد از بازیابی]', err); }
  }
  // سند دوره‌ای و استهلاک ماهانه: در شروع و هر ۶ ساعت؛ تکراری ساخته نمی‌شود.
  const runSchedule = () => { try { service.runScheduledAccounting(); } catch (err) { console.error('[سند خودکار]', err); } };
  runSchedule();
  setInterval(runSchedule, 6 * 3600 * 1000);
  if (process.env.PAZEL_SEED === '1') service.seedDemo();
  registerIpc();
  registerUpdaterIpc();
  createWindow();
  // بررسی به‌روزرسانی در شروع، بدون مزاحمت برای کار فروشگاه؛
  // دانلود در پس‌زمینه است و نصب فقط با تأیید کاربر انجام می‌شود.
  setTimeout(() => { void checkForUpdates(); }, 8000);
  // همگام‌سازی خودکار سایت (فقط اگر در تنظیمات فعال باشد): کمی بعد از شروع و بعد هر دقیقه.
  // خطا صف را نگه می‌دارد و در نشانگر وضعیت دیده می‌شود؛ کار فروشگاه هیچ‌وقت منتظر شبکه نمی‌ماند.
  const autoSync = () => { void service.syncNow({ auto: true }).catch(() => { /* وضعیت در تنظیمات دیده می‌شود */ }); };
  setTimeout(autoSync, 15000);
  setInterval(autoSync, 60000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
