// به‌روزرسانی خودکار با electron-updater از GitHub Releases.
//
// نکتهٔ امنیتی مهم: مخزن گیت‌هاب خصوصی است و electron-updater بدون توکن
// نمی‌تواند Release خصوصی را بخواند. هیچ توکنی داخل برنامه یا مخزن گذاشته
// نمی‌شود. دو راه بدون رازِ داخل برنامه پشتیبانی می‌شود:
//   ۱) اگر مخزن عمومی شود، آپدیت بدون هیچ تنظیم اضافه‌ای کار می‌کند.
//   ۲) روی کامپیوتر فروشگاه فایل update-config.json در پوشهٔ دادهٔ برنامه
//      گذاشته شود: یا {"githubToken":"..."} (توکن فقط‌خواندنی، فقط روی همان
//      کامپیوتر) یا {"feedUrl":"https://..."} برای میزبانی فید آپدیت روی
//      سرور خودمان. این فایل هرگز داخل برنامه بسته‌بندی نمی‌شود.
import { app, BrowserWindow, ipcMain } from 'electron';
import { autoUpdater } from 'electron-updater';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { UpdateState } from '../shared/update';

const GITHUB_OWNER = 'javanm640-ops';
const GITHUB_REPO = 'pazel-accounting';

let state: UpdateState = { status: 'idle', currentVersion: app.getVersion() };
let configured = false;

function broadcast(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:state', state);
  }
}

function setState(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch, currentVersion: app.getVersion() };
  broadcast();
}

interface LocalUpdateConfig { githubToken?: string; feedUrl?: string }

function readLocalConfig(): LocalUpdateConfig {
  try {
    const p = path.join(app.getPath('userData'), 'update-config.json');
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      githubToken: typeof parsed.githubToken === 'string' ? parsed.githubToken : undefined,
      feedUrl: typeof parsed.feedUrl === 'string' ? parsed.feedUrl : undefined,
    };
  } catch {
    return {};
  }
}

function configure(): boolean {
  if (configured) return true;
  if (!app.isPackaged) {
    setState({ status: 'disabled', message: 'به‌روزرسانی خودکار فقط در نسخهٔ نصبی برنامه کار می‌کند.' });
    return false;
  }
  const local = readLocalConfig();
  if (local.feedUrl) {
    autoUpdater.setFeedURL({ provider: 'generic', url: local.feedUrl });
  } else if (local.githubToken) {
    autoUpdater.setFeedURL({
      provider: 'github', owner: GITHUB_OWNER, repo: GITHUB_REPO,
      private: true, token: local.githubToken,
    });
  } else {
    // بدون توکن: فقط وقتی کار می‌کند که مخزن عمومی باشد.
    autoUpdater.setFeedURL({ provider: 'github', owner: GITHUB_OWNER, repo: GITHUB_REPO });
  }
  autoUpdater.autoDownload = true;          // دانلود در پس‌زمینه
  autoUpdater.autoInstallOnAppQuit = false; // هرگز بدون تأیید کاربر نصب/بسته نشود
  autoUpdater.logger = null;

  autoUpdater.on('checking-for-update', () => setState({ status: 'checking', message: undefined }));
  autoUpdater.on('update-available', info =>
    setState({ status: 'available', newVersion: info.version, message: undefined }));
  autoUpdater.on('update-not-available', () =>
    setState({ status: 'up-to-date', newVersion: undefined, percent: undefined }));
  autoUpdater.on('download-progress', p =>
    setState({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', info =>
    setState({ status: 'downloaded', newVersion: info.version, percent: 100 }));
  autoUpdater.on('error', err => {
    const raw = String(err?.message ?? err);
    const privateRepo = /404|not found/i.test(raw);
    setState({
      status: 'error',
      message: privateRepo
        ? 'دسترسی به مخزن به‌روزرسانی ممکن نشد؛ مخزن خصوصی است و برای آپدیت خودکار باید عمومی شود یا دسترسی محلی روی این کامپیوتر تنظیم شود.'
        : 'بررسی به‌روزرسانی ناموفق بود؛ اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.',
    });
  });
  configured = true;
  return true;
}

export async function checkForUpdates(): Promise<UpdateState> {
  if (!configure()) return state;
  if (state.status === 'checking' || state.status === 'downloading') return state;
  try {
    await autoUpdater.checkForUpdates();
  } catch {
    // خطا از رویداد error گزارش شده است؛ اینجا فقط وضعیت فعلی برگردانده می‌شود.
  }
  return state;
}

export function registerUpdaterIpc(): void {
  ipcMain.handle('update:getState', () => state);
  ipcMain.handle('update:check', () => checkForUpdates());
  ipcMain.handle('update:restart', () => {
    // فقط با تأیید صریح کاربر در رابط صدا زده می‌شود؛ کار ذخیره‌نشده با
    // هشدار در رابط پوشش داده می‌شود و اینجا هیچ بستن اجباری دیگری نیست.
    if (state.status === 'downloaded') autoUpdater.quitAndInstall(false, true);
    return state;
  });
}
