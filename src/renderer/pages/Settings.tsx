import { useEffect, useState } from 'react';
import type { Store, UpdateState } from '../api';
import { Card, Icon } from '../ui';
import { SettingsPage } from './Treasury';
import { SettingsExtra } from './Modules';
import { SiteSyncSettings } from './SiteSync';

export type SettingsSection =
  | 'users' | 'site-sync' | 'backup' | 'reminder'
  | 'update' | 'security' | 'appearance' | 'finance';

export const SETTINGS_SECTIONS: { key: SettingsSection; label: string; icon: string; desc: string }[] = [
  { key: 'users', label: 'کاربران و دسترسی', icon: 'users', desc: 'نام، نقش، رمز و الزام ورود دو صاحب کار' },
  { key: 'site-sync', label: 'همگام‌سازی سایت', icon: 'swap', desc: 'اتصال به سایت، صف رویدادها و سفارش‌ها' },
  { key: 'backup', label: 'پشتیبان رمزشده', icon: 'shield', desc: 'ساخت و بازیابی پشتیبان با رمز' },
  { key: 'reminder', label: 'یادآوری سررسید چک', icon: 'alert', desc: 'چند روز قبل از سررسید یادآوری شود' },
  { key: 'finance', label: 'مالیات و تنظیمات مالی', icon: 'wallet', desc: 'مالیات، هشدار قیمت، موجودی اطمینان و واحدها' },
  { key: 'appearance', label: 'ظاهر و صدا', icon: 'moon', desc: 'تم روشن/تیره و صدای اسکن بارکد' },
  { key: 'update', label: 'بررسی به‌روزرسانی', icon: 'refresh', desc: 'نسخهٔ فعلی و آپدیت خودکار برنامه' },
  { key: 'security', label: 'امنیت و وضعیت برنامه', icon: 'shield', desc: 'وضعیت برنامه و لاگ تغییرات' },
];

const isSection = (v?: string): v is SettingsSection =>
  SETTINGS_SECTIONS.some(x => x.key === v);

/** تنظیمات مثل برنامه‌های حرفه‌ای: فهرست ناوبری + هر بخش صفحهٔ جدا، فقط یکی در هر لحظه. */
export function SettingsShell({ s, version, updateState, intent, theme, scanSound, onToggleTheme, onToggleScanSound }: {
  s: Store; version: string; updateState: UpdateState | null;
  intent?: { type: string; nonce: number } | null;
  theme: string; scanSound: boolean;
  onToggleTheme: () => void; onToggleScanSound: () => void;
}) {
  const [section, setSection] = useState<SettingsSection>(
    isSection(intent?.type) ? intent.type : 'users');
  useEffect(() => {
    if (isSection(intent?.type)) setSection(intent.type);
  }, [intent]);
  const active = SETTINGS_SECTIONS.find(x => x.key === section)!;
  return (
    <div className="settings-layout">
      <nav className="glass settings-nav" aria-label="بخش‌های تنظیمات">
        {SETTINGS_SECTIONS.map(x => (
          <button key={x.key} type="button"
            className={`settings-nav-item ${section === x.key ? 'active' : ''}`}
            aria-current={section === x.key ? 'page' : undefined}
            onClick={() => setSection(x.key)}>
            <Icon name={x.icon} size={19} />
            <span className="settings-nav-text"><strong>{x.label}</strong><small>{x.desc}</small></span>
          </button>))}
      </nav>
      <div className="settings-page" key={section}>
        <div className="settings-page-head">
          <h3>{active.label}</h3>
          <p className="muted">{active.desc}</p>
        </div>
        {section === 'users' &&
          <SettingsPage s={s} version={version} updateState={updateState} section="users" />}
        {section === 'site-sync' && <>
          <SiteSyncSettings s={s} />
          <SettingsExtra s={s} section="site-sync" />
        </>}
        {section === 'backup' &&
          <SettingsPage s={s} version={version} updateState={updateState} section="backup" />}
        {section === 'reminder' && <SettingsExtra s={s} section="reminder" />}
        {section === 'finance' && <SettingsExtra s={s} section="finance" />}
        {section === 'appearance' && (
          <Card title="ظاهر و صدا" icon="moon">
            <div className="settings-row">
              <div>
                <strong>تم برنامه</strong>
                <p className="muted">الان: {theme === 'dark' ? 'تیره' : 'روشن'} — انتخاب شما ذخیره می‌شود.</p>
              </div>
              <button className="btn" onClick={onToggleTheme}>
                <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
                {theme === 'dark' ? 'تم روشن' : 'تم تیره'}
              </button>
            </div>
            <div className="settings-row">
              <div>
                <strong>صدای اسکن بارکد</strong>
                <p className="muted">الان: {scanSound ? 'روشن' : 'خاموش'} — صدای ملایم اسکن موفق و صدای متفاوت بارکد ناشناخته در فاکتور خرید.</p>
              </div>
              <button className="btn" onClick={onToggleScanSound}>
                <Icon name={scanSound ? 'volume' : 'volumeOff'} size={17} />
                {scanSound ? 'خاموش کن' : 'روشن کن'}
              </button>
            </div>
          </Card>)}
        {section === 'update' &&
          <SettingsPage s={s} version={version} updateState={updateState} section="update" />}
        {section === 'security' && <>
          <SettingsPage s={s} version={version} updateState={updateState} section="security" />
          <SettingsExtra s={s} section="security" />
        </>}
      </div>
    </div>
  );
}
