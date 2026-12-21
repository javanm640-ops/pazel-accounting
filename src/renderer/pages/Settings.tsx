import { useEffect, useState } from 'react';
import type { Store, UpdateState } from '../api';
import { Card, Icon, setFieldHelpEnabled, useFieldHelpEnabled } from '../ui';
import { SettingsPage } from './Treasury';
import { SettingsExtra } from './Modules';
import { SiteSyncSettings } from './SiteSync';
import { UsersPage } from './Users';

export type SettingsSection =
  | 'users' | 'site-sync' | 'backup' | 'reminder'
  | 'update' | 'security' | 'appearance' | 'finance';

export const SETTINGS_SECTIONS: { key: SettingsSection; label: string; icon: string; desc: string }[] = [
  { key: 'users', label: 'کاربران و دسترسی', icon: 'users', desc: 'کاربران، نقش‌ها و مجوزهای دسترسی' },
  { key: 'site-sync', label: 'همگام‌سازی سایت', icon: 'swap', desc: 'کلید و نشانی سایت و فعال‌سازی همگام‌سازی خودکار؛ وضعیت و صف در بخش «سایت»' },
  { key: 'backup', label: 'پشتیبان رمزشده', icon: 'shield', desc: 'ساخت و بازیابی پشتیبان با رمز' },
  { key: 'reminder', label: 'یادآوری سررسید چک', icon: 'alert', desc: 'چند روز قبل از سررسید یادآوری شود' },
  { key: 'finance', label: 'مالیات و تنظیمات مالی', icon: 'wallet', desc: 'مالیات، هشدار قیمت، موجودی اطمینان و واحدها' },
  { key: 'appearance', label: 'ظاهر و صدا', icon: 'moon', desc: 'تم روشن/تیره و صدای اسکن بارکد' },
  { key: 'update', label: 'بررسی به‌روزرسانی', icon: 'refresh', desc: 'نسخهٔ فعلی و آپدیت خودکار برنامه' },
  { key: 'security', label: 'امنیت و وضعیت برنامه', icon: 'shield', desc: 'وضعیت برنامه و لاگ تغییرات' },
];

const isSection = (v?: string): v is SettingsSection =>
  SETTINGS_SECTIONS.some(x => x.key === v);

/** تنظیمات: هر بخش صفحهٔ جدا و تمام‌عرض؛ انتخاب بخش فقط از زیرمنوی «تنظیمات» در سایدبار. */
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
  const fieldHelpOn = useFieldHelpEnabled();
  return (
    <div className="settings-layout">
      <div className="settings-page" key={section}>
        <div className="settings-page-head">
          <h3>{active.label}</h3>
          <p className="muted">{active.desc}</p>
        </div>
        {section === 'users' && <UsersPage s={s} />}
        {section === 'site-sync' && <SiteSyncSettings s={s} />}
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
            <div className="settings-row">
              <div>
                <strong>نمایش علامت سؤال کنار خانه‌ها</strong>
                <p className="muted">الان: {fieldHelpOn ? 'روشن' : 'خاموش'} — کنار هر خانه یک «؟» می‌آید و با رفتن موس رویش، توضیح همان خانه را نشان می‌دهد.</p>
              </div>
              <label className="switch" title="نمایش علامت سؤال کنار خانه‌ها">
                <input type="checkbox" checked={fieldHelpOn}
                  onChange={e => setFieldHelpEnabled(e.target.checked)} />
                <span />
              </label>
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
