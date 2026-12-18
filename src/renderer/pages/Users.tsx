import { useCallback, useEffect, useState } from 'react';
import { api, asArray, type Store } from '../api';
import { Badge, Card, Confirm, DataTable, Field, Icon, Modal } from '../ui';
import { PERMISSION_ACTIONS, PERMISSION_MODULES, permKey } from '../../shared/auth';
import { toShamsi } from '../../shared/format';

const fmtWhen = (v?: string | null) => v ? `${toShamsi(String(v).slice(0, 10))} ${String(v).slice(11, 16)}` : '—';

/** ماتریس مجوزها: هر ماژول یک ردیف، انتخاب گروهی هر ماژول و همه. */
export function PermissionMatrix({ value, onChange, disabled }: {
  value: string[]; onChange: (v: string[]) => void; disabled?: boolean;
}) {
  const set = new Set(value);
  const toggle = (k: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(k); else next.delete(k);
    onChange([...next]);
  };
  const toggleModule = (m: string, on: boolean) => {
    const next = new Set(set);
    for (const [a] of PERMISSION_ACTIONS) { if (on) next.add(permKey(m, a)); else next.delete(permKey(m, a)); }
    onChange([...next]);
  };
  const all = PERMISSION_MODULES.flatMap(([m]) => PERMISSION_ACTIONS.map(([a]) => permKey(m, a)));
  return (
    <div className="perm-matrix-wrap">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <span className="muted">{set.size} مجوز فعال</span>
        <span className="row" style={{ gap: 6 }}>
          <button type="button" className="btn ghost" disabled={disabled} onClick={() => onChange(all)}>همه</button>
          <button type="button" className="btn ghost" disabled={disabled} onClick={() => onChange([])}>هیچ‌کدام</button>
        </span>
      </div>
      <div className="table-wrap perm-matrix"><table className="table">
        <thead><tr><th>ماژول</th>{PERMISSION_ACTIONS.map(([a, label]) => <th key={a} className="perm-col">{label}</th>)}<th className="perm-col">همه</th></tr></thead>
        <tbody>{PERMISSION_MODULES.map(([m, label]) => {
          const moduleAll = PERMISSION_ACTIONS.every(([a]) => set.has(permKey(m, a)));
          return <tr key={m}><td><strong>{label}</strong></td>
            {PERMISSION_ACTIONS.map(([a, aLabel]) => (
              <td key={a} className="perm-col">
                <input type="checkbox" aria-label={`${label} — ${aLabel}`} disabled={disabled}
                  checked={set.has(permKey(m, a))} onChange={e => toggle(permKey(m, a), e.target.checked)} />
              </td>))}
            <td className="perm-col">
              <input type="checkbox" aria-label={`همهٔ مجوزهای ${label}`} disabled={disabled}
                checked={moduleAll} onChange={e => toggleModule(m, e.target.checked)} />
            </td></tr>;
        })}</tbody>
      </table></div>
    </div>
  );
}

export function UsersPage({ s }: { s: Store }) {
  const [tab, setTab] = useState<'users' | 'roles'>('users');
  const [users, setUsers] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [editUser, setEditUser] = useState<any | null>(null); // null=بسته، {}=جدید
  const [editRole, setEditRole] = useState<any | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ kind: 'user' | 'role'; id: number; name: string } | null>(null);
  const canEdit = (s.auth?.permissions ?? []).includes('users_roles.edit');
  const canCreate = (s.auth?.permissions ?? []).includes('users_roles.create');

  const reload = useCallback(async () => {
    const [u, r] = await Promise.allSettled([api().listUsers(), api().listRoles()]);
    if (u.status === 'fulfilled') setUsers(asArray(u.value));
    if (r.status === 'fulfilled') setRoles(asArray(r.value));
  }, []);
  useEffect(() => { void reload(); }, [reload, s.users]);

  return (
    <div className="settings-section">
      <Card title="مدیریت کاربران" icon="users" action={
        <span className="row" style={{ gap: 8 }}>
          <span className="tabs" role="tablist">
            <button className={tab === 'users' ? 'active' : ''} onClick={() => setTab('users')}>کاربران</button>
            <button className={tab === 'roles' ? 'active' : ''} onClick={() => setTab('roles')}>نقش‌ها</button>
          </span>
          {tab === 'users'
            ? <button className="btn primary" disabled={!canCreate} title={canCreate ? '' : 'اجازهٔ ایجاد کاربر را ندارید'}
                onClick={() => setEditUser({})}><Icon name="plus" size={16} />افزودن کاربر</button>
            : <button className="btn primary" disabled={!canCreate} title={canCreate ? '' : 'اجازهٔ ایجاد نقش را ندارید'}
                onClick={() => setEditRole({ permissions: [] })}><Icon name="plus" size={16} />نقش جدید</button>}
        </span>}>
        {tab === 'users' ? (
          <DataTable rows={users} emptyText="کاربری نیست" cols={[
            { key: 'name', title: 'نام', render: (u: any) => <span><strong>{u.name}</strong>
              {s.currentUser?.id === u.id && <Badge kind="info">کاربر جاری</Badge>}
              <div className="muted" dir="ltr" style={{ textAlign: 'right' }}>{u.username}</div></span> },
            { key: 'role', title: 'نقش', render: (u: any) => u.role_name ?? u.role },
            { key: 'status', title: 'وضعیت', render: (u: any) => u.active
              ? <Badge kind="ok">فعال</Badge> : <Badge kind="bad">غیرفعال</Badge> },
            { key: 'last', title: 'آخرین فعالیت', render: (u: any) => fmtWhen(u.last_activity_at ?? u.last_login_at) },
            { key: 'ops', title: 'عملیات', render: (u: any) => (
              <span className="row" style={{ gap: 6 }}>
                <button className="btn ghost" disabled={!canEdit} title="ویرایش و مدیریت دسترسی"
                  onClick={() => setEditUser(u)}><Icon name="edit" size={15} />ویرایش</button>
                <button className="btn ghost danger" disabled={!canEdit || s.currentUser?.id === u.id}
                  title={s.currentUser?.id === u.id ? 'کاربر جاری حذف نمی‌شود' : 'حذف کاربر'}
                  onClick={() => setConfirmDelete({ kind: 'user', id: u.id, name: u.name })}>
                  <Icon name="trash" size={15} /></button>
              </span>) },
          ]} />
        ) : (
          <DataTable rows={roles} emptyText="نقشی نیست" cols={[
            { key: 'name', title: 'نقش', render: (r: any) => <span><strong>{r.name}</strong>
              {r.is_system && <Badge kind="info">پیش‌فرض</Badge>}
              <div className="muted">{r.description ?? ''}</div></span> },
            { key: 'users', title: 'کاربران', render: (r: any) => r.user_count },
            { key: 'perms', title: 'مجوزها', render: (r: any) => `${asArray(r.permissions).length} مجوز` },
            { key: 'status', title: 'وضعیت', render: (r: any) => r.active
              ? <Badge kind="ok">فعال</Badge> : <Badge kind="bad">غیرفعال</Badge> },
            { key: 'ops', title: 'عملیات', render: (r: any) => (
              <span className="row" style={{ gap: 6 }}>
                <button className="btn ghost" disabled={!canEdit} title="ویرایش نقش و دسترسی‌ها"
                  onClick={() => setEditRole(r)}><Icon name="edit" size={15} />ویرایش</button>
                {!r.is_system && <button className="btn ghost danger" disabled={!canEdit} title="حذف نقش"
                  onClick={() => setConfirmDelete({ kind: 'role', id: r.id, name: r.name })}>
                  <Icon name="trash" size={15} /></button>}
              </span>) },
          ]} />
        )}
        <div className="login-toggle">
          <label>
            <input type="checkbox" checked={!!s.auth?.loginRequiredSetting} disabled={!canEdit}
              onChange={async e => {
                await s.act(() => api().setLoginRequired(e.target.checked),
                  e.target.checked ? 'الزام ورود با رمز روشن شد' : 'الزام ورود با رمز خاموش شد');
                await s.refreshAuth?.();
              }} />
            <strong>الزام ورود با رمز</strong>
          </label>
          {s.auth?.loginRequired && s.currentUser &&
            <button className="btn ghost" style={{ marginTop: 8 }} onClick={() => void s.logout?.()}>خروج از حساب</button>}
        </div>
      </Card>

      {editUser && <UserEditModal s={s} user={editUser} roles={roles}
        onClose={() => setEditUser(null)}
        onDone={async () => { setEditUser(null); await reload(); await s.refreshAuth?.(); await s.refresh(); }} />}
      {editRole && <RoleEditModal s={s} role={editRole}
        onClose={() => setEditRole(null)}
        onDone={async () => { setEditRole(null); await reload(); await s.refreshAuth?.(); }} />}
      {confirmDelete && <Confirm
        text={confirmDelete.kind === 'user'
          ? `کاربر «${confirmDelete.name}» حذف شود؟ سابقهٔ سندها و لاگ او حفظ می‌شود.`
          : `نقش «${confirmDelete.name}» حذف شود؟`}
        onClose={() => setConfirmDelete(null)}
        onYes={async () => {
          await s.act(() => confirmDelete.kind === 'user'
            ? api().deleteUser(confirmDelete.id) : api().deleteRole(confirmDelete.id), 'حذف شد');
          await reload(); await s.refreshAuth?.();
        }} />}
    </div>
  );
}

function UserEditModal({ s, user, roles, onClose, onDone }: any) {
  const isNew = !user.id;
  const [tab, setTab] = useState<'info' | 'role' | 'security'>('info');
  const [name, setName] = useState(user.name ?? '');
  const [username, setUsername] = useState(user.username ?? '');
  const [roleId, setRoleId] = useState<number>(user.role_id ?? roles[0]?.id ?? 0);
  const [active, setActive] = useState(user.active === undefined ? true : !!user.active);
  const [pw, setPw] = useState(''); const [pw2, setPw2] = useState(''); const [currentPw, setCurrentPw] = useState('');
  const role = roles.find((r: any) => r.id === roleId);
  const save = async () => {
    if (isNew) {
      await s.act(() => api().createUser({ username, name, roleId, active, password: pw || undefined }), 'کاربر ساخته شد');
    } else {
      await s.act(() => api().updateUser(user.id, { name, username, roleId, active }), 'کاربر ذخیره شد');
    }
    await onDone();
  };
  return (
    <Modal wide title={isNew ? 'افزودن کاربر' : `ویرایش کاربر — ${user.name}`} onClose={onClose}>
      <span className="tabs" role="tablist" style={{ marginBottom: 14 }}>
        <button className={tab === 'info' ? 'active' : ''} onClick={() => setTab('info')}>اطلاعات کاربر</button>
        <button className={tab === 'role' ? 'active' : ''} onClick={() => setTab('role')}>نقش و دسترسی‌ها</button>
        <button className={tab === 'security' ? 'active' : ''} onClick={() => setTab('security')}>امنیت و رمز عبور</button>
      </span>
      {tab === 'info' && <>
        <div className="row">
          <Field label="نام نمایشی"><input className="input" value={name} autoFocus onChange={e => setName(e.target.value)} /></Field>
          <Field label="نام کاربری"><input className="input" dir="ltr" value={username}
            placeholder="username" onChange={e => setUsername(e.target.value)} /></Field>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <Field label="نقش"><select className="input" value={roleId} onChange={e => setRoleId(+e.target.value)}>
            {roles.filter((r: any) => r.active).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></Field>
          <div className="field" style={{ flex: '0 0 auto' }}><span>وضعیت حساب</span>
            <label className="check-line"><input type="checkbox" checked={active}
              onChange={e => setActive(e.target.checked)} /> فعال</label></div>
        </div>
        {!isNew && <p className="muted" style={{ marginTop: 10 }}>
          آخرین ورود: {fmtWhen(user.last_login_at)} — آخرین فعالیت: {fmtWhen(user.last_activity_at)}</p>}
      </>}
      {tab === 'role' && <>
        <Field label="نقش کاربر"><select className="input" value={roleId} onChange={e => setRoleId(+e.target.value)}>
          {roles.filter((r: any) => r.active).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select></Field>
        <p className="muted">دسترسی‌های این نقش (ویرایش از تب «نقش‌ها»):</p>
        <PermissionMatrix value={asArray(role?.permissions)} onChange={() => {}} disabled />
      </>}
      {tab === 'security' && <>
        {!isNew && user.has_password && s.currentUser?.id === user.id && (
          <Field label="رمز فعلی"><input className="input" type="password" autoComplete="current-password"
            value={currentPw} onChange={e => setCurrentPw(e.target.value)} /></Field>)}
        <div className="row" style={{ marginTop: 10 }}>
          <Field label={isNew ? 'رمز یا PIN (اختیاری)' : 'رمز یا PIN تازه'}>
            <input className="input" type="password" autoComplete="new-password" value={pw}
              onChange={e => setPw(e.target.value)} placeholder="دست‌کم ۴ نویسه" /></Field>
          <Field label="تکرار رمز"><input className="input" type="password" autoComplete="new-password"
            value={pw2} onChange={e => setPw2(e.target.value)} /></Field>
        </div>
        {!isNew && <div className="row" style={{ marginTop: 12, gap: 8 }}>
          <button className="btn primary" disabled={pw.length < 4 || pw !== pw2}
            onClick={async () => {
              await s.act(() => api().changePassword(user.id, currentPw, pw), 'رمز ذخیره شد');
              setPw(''); setPw2(''); setCurrentPw(''); await onDone();
            }}>ذخیرهٔ رمز</button>
          {user.has_password && <button className="btn danger"
            onClick={async () => {
              await s.act(() => api().removePassword(user.id, currentPw), 'رمز حذف شد');
              await onDone();
            }}>حذف رمز</button>}
          <span className="muted">{user.has_password ? 'رمز دارد' : 'بدون رمز'}</span>
        </div>}
      </>}
      <div className="row end" style={{ marginTop: 16 }}>
        <button className="btn ghost" onClick={onClose}>انصراف</button>
        <button className="btn primary" disabled={!name.trim() || !username.trim() || !!(isNew && pw && (pw.length < 4 || pw !== pw2))}
          onClick={() => void save()}>{isNew ? 'افزودن کاربر' : 'ذخیره'}</button>
      </div>
    </Modal>
  );
}

function RoleEditModal({ s, role, onClose, onDone }: any) {
  const isNew = !role.id;
  const [name, setName] = useState(role.name ?? '');
  const [description, setDescription] = useState(role.description ?? '');
  const [active, setActive] = useState(role.active === undefined ? true : !!role.active);
  const [permissions, setPermissions] = useState<string[]>(asArray(role.permissions));
  const save = async () => {
    if (isNew) await s.act(() => api().createRole({ name, description, permissions }), 'نقش ساخته شد');
    else await s.act(() => api().updateRole(role.id, { name, description, permissions, active }), 'نقش ذخیره شد');
    await onDone();
  };
  return (
    <Modal wide title={isNew ? 'نقش جدید' : `ویرایش نقش — ${role.name}`} onClose={onClose}>
      <div className="row">
        <Field label="نام نقش"><input className="input" value={name} autoFocus onChange={e => setName(e.target.value)} /></Field>
        <Field label="توضیح کوتاه"><input className="input" value={description} onChange={e => setDescription(e.target.value)} /></Field>
        {!isNew && <div className="field" style={{ flex: '0 0 auto' }}><span>وضعیت</span>
          <label className="check-line"><input type="checkbox" checked={active}
            disabled={role.key === 'system_admin'} title={role.key === 'system_admin' ? 'مدیر سیستم غیرفعال نمی‌شود' : ''}
            onChange={e => setActive(e.target.checked)} /> فعال</label></div>}
      </div>
      <div style={{ marginTop: 14 }}>
        <PermissionMatrix value={permissions} onChange={setPermissions} />
      </div>
      <div className="row end" style={{ marginTop: 16 }}>
        <button className="btn ghost" onClick={onClose}>انصراف</button>
        <button className="btn primary" disabled={!name.trim()} onClick={() => void save()}>
          {isNew ? 'ساخت نقش' : 'ذخیرهٔ نقش'}</button>
      </div>
    </Modal>
  );
}
