import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, asArray, type Store } from '../api';
import { Badge, Card, Confirm, DataTable, EmptyState, Field, Icon, Modal, MoneyInput, SearchBox } from '../ui';
import { EMPTY_STATES } from '../../shared/help';
import { PERMISSION_ACTIONS, PERMISSION_MODULES, SENSITIVE_PERMISSIONS, permKey } from '../../shared/auth';
import { toShamsi } from '../../shared/format';

const fmtWhen = (v?: string | null) => v ? `${toShamsi(String(v).slice(0, 10))} ${String(v).slice(11, 16)}` : '—';

/** مجوزها آکاردئونی: هر ماژول یک دسته، مجوزهای حساس دستهٔ جدا و مستقل. */
export function PermissionEditor({ value, onChange, disabled }: {
  value: string[]; onChange: (v: string[]) => void; disabled?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const set = new Set(value);
  const toggle = (k: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(k); else next.delete(k);
    onChange([...next]);
  };
  const toggleGroup = (keys: string[], on: boolean) => {
    const next = new Set(set);
    for (const k of keys) { if (on) next.add(k); else next.delete(k); }
    onChange([...next]);
  };
  const groups = [
    ...PERMISSION_MODULES.map(([m, label]) => ({
      key: m as string, label: label as string, sensitive: false,
      items: PERMISSION_ACTIONS.map(([a, aLabel]) => ({ key: permKey(m, a), label: aLabel as string })),
    })),
    { key: 'sensitive', label: 'مجوزهای حساس', sensitive: true,
      items: SENSITIVE_PERMISSIONS.map(([k, label]) => ({ key: permKey('sensitive', k), label: label as string })) },
  ];
  const query = q.trim();
  return (
    <div className="perm-editor">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <span className="muted">{set.size} مجوز فعال</span>
        <SearchBox value={q} onChange={setQ} placeholder="جستجو در مجوزها" />
      </div>
      {groups.map(g => {
        const items = query ? g.items.filter(i => i.label.includes(query) || g.label.includes(query)) : g.items;
        if (query && !items.length) return null;
        const keys = g.items.map(i => i.key);
        const activeCount = keys.filter(k => set.has(k)).length;
        const isOpen = query ? true : open === g.key;
        return (
          <div key={g.key} className={`perm-group ${g.sensitive ? 'sensitive' : ''}`}>
            <button type="button" className="perm-group-head" aria-expanded={isOpen}
              onClick={() => setOpen(isOpen && !query ? null : g.key)}>
              <strong>{g.label}</strong>
              <span className="muted">{activeCount} از {keys.length}</span>
              <span className={`nav-chev ${isOpen ? 'open' : ''}`}><Icon name="chevron" size={14} /></span>
            </button>
            {isOpen && (
              <div className="perm-items">
                {!g.sensitive && (
                  <label className="check-line perm-all">
                    <input type="checkbox" disabled={disabled}
                      checked={activeCount === keys.length}
                      onChange={e => toggleGroup(keys, e.target.checked)} /> انتخاب همه
                  </label>)}
                {items.map(i => (
                  <label key={i.key} className="check-line">
                    <input type="checkbox" disabled={disabled} checked={set.has(i.key)}
                      onChange={e => toggle(i.key, e.target.checked)} /> {i.label}
                  </label>))}
              </div>)}
          </div>);
      })}
    </div>
  );
}

type Tab = 'users' | 'roles' | 'security';

export function UsersPage({ s }: { s: Store }) {
  const [tab, setTab] = useState<Tab>('users');
  const [users, setUsers] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [editUser, setEditUser] = useState<any | null>(null);
  const [editRole, setEditRole] = useState<any | null>(null);
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [activityFor, setActivityFor] = useState<any | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'user' | 'role'; id: number; name: string } | null>(null);
  const [q, setQ] = useState(''); const [roleFilter, setRoleFilter] = useState(''); const [statusFilter, setStatusFilter] = useState('');
  const perms: string[] = s.auth?.permissions ?? [];
  const canEdit = perms.includes('users_roles.edit');
  const canCreate = perms.includes('users_roles.create');

  const reload = useCallback(async () => {
    const [u, r] = await Promise.allSettled([api().listUsers(), api().listRoles()]);
    if (u.status === 'fulfilled') setUsers(asArray(u.value));
    if (r.status === 'fulfilled') setRoles(asArray(r.value));
  }, []);
  useEffect(() => { void reload(); }, [reload, s.users]);

  const shownUsers = useMemo(() => users.filter(u =>
    (!q.trim() || u.name.includes(q.trim()) || String(u.username).includes(q.trim().toLowerCase()))
    && (!roleFilter || String(u.role_id) === roleFilter)
    && (!statusFilter || String(u.active ? 1 : 0) === statusFilter)), [users, q, roleFilter, statusFilter]);

  const toggleActive = async (u: any) => {
    setMenuFor(null);
    await s.act(() => api().updateUser(u.id, { active: !u.active }), u.active ? 'کاربر غیرفعال شد' : 'کاربر فعال شد');
    await reload(); await s.refreshAuth?.();
  };

  return (
    <div className="settings-section">
      <Card title="کاربران و دسترسی‌ها" icon="users" action={
        tab === 'users'
          ? <button className="btn primary" disabled={!canCreate} onClick={() => setEditUser({})}>
              <Icon name="plus" size={16} />افزودن کاربر</button>
          : tab === 'roles'
            ? <button className="btn primary" disabled={!canCreate} onClick={() => setEditRole({ permissions: [] })}>
                <Icon name="plus" size={16} />افزودن نقش</button>
            : undefined}>
        <span className="tabs" role="tablist" style={{ marginBottom: 14 }}>
          <button className={tab === 'users' ? 'active' : ''} onClick={() => setTab('users')}>کاربران</button>
          <button className={tab === 'roles' ? 'active' : ''} onClick={() => setTab('roles')}>نقش‌ها و مجوزها</button>
          <button className={tab === 'security' ? 'active' : ''} onClick={() => setTab('security')}>امنیت</button>
        </span>

        {tab === 'users' && <>
          <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <SearchBox value={q} onChange={setQ} placeholder="جستجوی کاربر" />
            <select className="input" style={{ width: 'auto' }} value={roleFilter} onChange={e => setRoleFilter(e.target.value)}>
              <option value="">همهٔ نقش‌ها</option>
              {roles.map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <select className="input" style={{ width: 'auto' }} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="">همهٔ وضعیت‌ها</option><option value="1">فعال</option><option value="0">غیرفعال</option>
            </select>
          </div>
          <DataTable rows={shownUsers} empty={users.length === 0
              ? <EmptyState icon="users" text={EMPTY_STATES.users.text} button={EMPTY_STATES.users.button}
                  onAction={() => setEditUser({})} />
              : <EmptyState icon="search" text={EMPTY_STATES.filtered.text} button={EMPTY_STATES.filtered.button}
                  onAction={() => { setQ(''); setRoleFilter(''); setStatusFilter(''); }} />} cols={[
            { key: 'name', title: 'نام کاربر', render: (u: any) => (
              <span><strong>{u.name}</strong>
                {s.currentUser?.id === u.id && <Badge kind="info">شما</Badge>}
                <div className="muted" dir="ltr" style={{ textAlign: 'right' }}>{u.username}</div></span>) },
            { key: 'role', title: 'نقش', render: (u: any) => u.role_name ?? u.role },
            { key: 'status', title: 'وضعیت', render: (u: any) => u.active
              ? <Badge kind="ok">فعال</Badge> : <Badge>غیرفعال</Badge> },
            { key: 'last', title: 'آخرین ورود', render: (u: any) => fmtWhen(u.last_login_at) },
            { key: 'ops', title: 'عملیات', render: (u: any) => (
              <span className="menu-wrap">
                <button className="icon-btn" aria-label="عملیات کاربر" disabled={!canEdit}
                  onClick={() => setMenuFor(menuFor === u.id ? null : u.id)}>⋮</button>
                {menuFor === u.id && (
                  <span className="menu-pop" onMouseLeave={() => setMenuFor(null)}>
                    <button onClick={() => { setMenuFor(null); setEditUser({ ...u, _tab: 'info' }); }}>ویرایش اطلاعات</button>
                    <button onClick={() => { setMenuFor(null); setEditUser({ ...u, _tab: 'role' }); }}>تغییر نقش و دسترسی</button>
                    <button onClick={() => { setMenuFor(null); setEditUser({ ...u, _tab: 'security' }); }}>تغییر رمز عبور</button>
                    <button onClick={() => { setMenuFor(null); setActivityFor(u); }}>مشاهده فعالیت‌ها</button>
                    <button disabled={s.currentUser?.id === u.id} onClick={() => void toggleActive(u)}>
                      {u.active ? 'غیرفعال‌سازی' : 'فعال‌سازی'}</button>
                    <button className="danger-text" disabled={s.currentUser?.id === u.id}
                      onClick={() => { setMenuFor(null); setConfirm({ kind: 'user', id: u.id, name: u.name }); }}>حذف</button>
                  </span>)}
              </span>) },
          ]} />
        </>}

        {tab === 'roles' && (
          <DataTable rows={roles} empty={<EmptyState icon="users" text={EMPTY_STATES.roles.text}
              button={EMPTY_STATES.roles.button} onAction={() => setEditRole({ permissions: [] })} />} cols={[
            { key: 'name', title: 'نقش', render: (r: any) => (
              <span><strong>{r.name}</strong>{r.is_system && <Badge kind="info">پیش‌فرض</Badge>}</span>) },
            { key: 'users', title: 'کاربران', render: (r: any) => r.user_count },
            { key: 'perms', title: 'مجوزها', render: (r: any) => `${asArray(r.permissions).length} مجوز` },
            { key: 'status', title: 'وضعیت', render: (r: any) => r.active
              ? <Badge kind="ok">فعال</Badge> : <Badge>غیرفعال</Badge> },
            { key: 'ops', title: 'عملیات', render: (r: any) => (
              <span className="row" style={{ gap: 6 }}>
                <button className="btn ghost" disabled={!canEdit} onClick={() => setEditRole(r)}>
                  <Icon name="edit" size={15} />ویرایش</button>
                <button className="btn ghost" disabled={!canCreate} title="کپی نقش"
                  onClick={async () => {
                    await s.act(() => api().copyRole(r.id), 'نقش کپی شد');
                    await reload();
                  }}>کپی</button>
                {!r.is_system && <button className="btn ghost danger" disabled={!canEdit}
                  onClick={() => setConfirm({ kind: 'role', id: r.id, name: r.name })}>
                  <Icon name="trash" size={15} /></button>}
              </span>) },
          ]} />
        )}

        {tab === 'security' && <SecurityTab s={s} users={users} canEdit={canEdit} />}
      </Card>

      {editUser && <UserEditModal s={s} user={editUser} roles={roles}
        onClose={() => setEditUser(null)}
        onDone={async () => { setEditUser(null); await reload(); await s.refreshAuth?.(); await s.refresh(); }} />}
      {editRole && <RoleEditModal s={s} role={editRole}
        onClose={() => setEditRole(null)}
        onDone={async () => { setEditRole(null); await reload(); await s.refreshAuth?.(); }} />}
      {activityFor && <ActivityModal user={activityFor} onClose={() => setActivityFor(null)} />}
      {confirm && <Confirm
        text={confirm.kind === 'user'
          ? `کاربر «${confirm.name}» حذف شود؟ اگر سابقه داشته باشد حذف نمی‌شود و باید غیرفعال شود.`
          : `نقش «${confirm.name}» حذف شود؟`}
        onClose={() => setConfirm(null)}
        onYes={async () => {
          await s.act(() => confirm.kind === 'user'
            ? api().deleteUser(confirm.id) : api().deleteRole(confirm.id), 'حذف شد');
          await reload(); await s.refreshAuth?.();
        }} />}
    </div>
  );
}

function SecurityTab({ s, users, canEdit }: any) {
  const [history, setHistory] = useState<any[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [fUser, setFUser] = useState(''); const [fAction, setFAction] = useState('');
  const [fEntity, setFEntity] = useState(''); const [fFrom, setFFrom] = useState(''); const [fTo, setFTo] = useState('');
  const loadAudit = useCallback(async () => {
    const filters: any = {};
    if (fUser) filters.userId = +fUser;
    if (fAction) filters.action = fAction;
    if (fEntity) filters.entityId = +fEntity;
    if (fFrom) filters.fromIso = fFrom;
    if (fTo) filters.toIso = fTo;
    const [h, a] = await Promise.allSettled([api().loginHistory(50), api().listAuditLog(200, filters)]);
    if (h.status === 'fulfilled') setHistory(asArray(h.value));
    if (a.status === 'fulfilled') setAudit(asArray(a.value));
  }, [fUser, fAction, fEntity, fFrom, fTo]);
  useEffect(() => { void loadAudit(); }, [loadAudit]);

  return (
    <div>
      <div className="settings-row">
        <strong>الزام ورود با رمز</strong>
        <label className="switch">
          <input type="checkbox" checked={!!s.auth?.loginRequiredSetting} disabled={!canEdit}
            onChange={async e => {
              await s.act(() => api().setLoginRequired(e.target.checked), 'ذخیره شد');
              await s.refreshAuth?.();
            }} /><span />
        </label>
      </div>
      <div className="settings-row">
        <strong>قفل خودکار</strong>
        <select className="input" style={{ width: 'auto' }} disabled={!canEdit}
          value={String(s.auth?.autoLockMinutes ?? 0)}
          onChange={async e => {
            await s.act(() => api().setAutoLock(+e.target.value), 'ذخیره شد');
            await s.refreshAuth?.();
          }}>
          <option value="0">غیرفعال</option><option value="5">۵ دقیقه</option>
          <option value="15">۱۵ دقیقه</option><option value="30">۳۰ دقیقه</option>
          <option value="60">۶۰ دقیقه</option>
        </select>
      </div>
      {s.auth?.loginRequired && s.currentUser && (
        <div className="settings-row"><strong>نشست جاری</strong>
          <button className="btn ghost" onClick={() => void s.logout?.()}>خروج</button></div>)}

      <h4 style={{ margin: '18px 0 8px' }}>تاریخچه ورود</h4>
      <DataTable rows={history} emptyText="ورودی ثبت نشده است" cols={[
        { key: 'user', title: 'کاربر', render: (r: any) => r.user_name ?? '—' },
        { key: 'action', title: 'رویداد', render: (r: any) =>
          r.action === 'login' ? 'ورود' : r.action === 'logout' ? 'خروج' : 'تعویض کاربر' },
        { key: 'when', title: 'زمان', render: (r: any) => fmtWhen(r.created_at) },
      ]} />

      <h4 style={{ margin: '18px 0 8px' }}>تاریخچه فعالیت‌ها</h4>
      <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <select className="input" style={{ width: 'auto' }} value={fUser} onChange={e => setFUser(e.target.value)}>
          <option value="">همهٔ کاربران</option>
          {users.map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <input className="input" style={{ width: 150 }} placeholder="نوع عملیات" value={fAction}
          onChange={e => setFAction(e.target.value)} />
        <input className="input" style={{ width: 130 }} placeholder="شماره سند/رکورد" inputMode="numeric"
          value={fEntity} onChange={e => setFEntity(e.target.value.replace(/[^0-9]/g, ''))} />
        <input className="input" style={{ width: 150 }} placeholder="از تاریخ (میلادی)" dir="ltr"
          value={fFrom} onChange={e => setFFrom(e.target.value)} />
        <input className="input" style={{ width: 150 }} placeholder="تا تاریخ (میلادی)" dir="ltr"
          value={fTo} onChange={e => setFTo(e.target.value)} />
      </div>
      <AuditTable rows={audit} />
    </div>
  );
}

function AuditTable({ rows }: { rows: any[] }) {
  return <DataTable rows={rows} emptyText="فعالیتی نیست" cols={[
    { key: 'user', title: 'کاربر', render: (r: any) => r.user_name ?? '—' },
    { key: 'action', title: 'عملیات', render: (r: any) => r.action },
    { key: 'entity', title: 'بخش / رکورد', render: (r: any) => `${r.entity_type}${r.entity_id ? ' #' + r.entity_id : ''}` },
    { key: 'field', title: 'تغییر', render: (r: any) => r.field
      ? `${r.field}: ${r.old_value ?? '—'} ← ${r.new_value ?? '—'}` : '—' },
    { key: 'when', title: 'زمان', render: (r: any) => fmtWhen(r.created_at) },
  ]} />;
}

function ActivityModal({ user, onClose }: any) {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => { api().userActivity(user.id, 100).then((v: any) => setRows(asArray(v))).catch(() => setRows([])); }, [user.id]);
  return (
    <Modal wide title={`فعالیت‌های ${user.name}`} onClose={onClose}>
      <AuditTable rows={rows} />
    </Modal>);
}

function UserEditModal({ s, user, roles, onClose, onDone }: any) {
  const isNew = !user.id;
  const [tab, setTab] = useState<'info' | 'role' | 'security'>(user._tab ?? 'info');
  const [name, setName] = useState(user.name ?? '');
  const [username, setUsername] = useState(user.username ?? '');
  const [roleId, setRoleId] = useState<number>(user.role_id ?? roles[0]?.id ?? 0);
  const [active, setActive] = useState(user.active === undefined ? true : !!user.active);
  const [pw, setPw] = useState(''); const [pw2, setPw2] = useState(''); const [currentPw, setCurrentPw] = useState('');
  const [showPerms, setShowPerms] = useState(false);
  const [maxDiscountPct, setMaxDiscountPct] = useState(String((user.max_discount_bp ?? 0) / 100 || ''));
  const [maxPayment, setMaxPayment] = useState<number>(user.max_payment_rials ?? 0);
  const [maxInvoice, setMaxInvoice] = useState<number>(user.max_invoice_rials ?? 0);
  const role = roles.find((r: any) => r.id === roleId);
  const limits = {
    maxDiscountBp: Math.round((Number(maxDiscountPct) || 0) * 100),
    maxPaymentRials: maxPayment, maxInvoiceRials: maxInvoice,
  };
  const save = async () => {
    if (isNew) {
      await s.act(() => api().createUser({ username, name, roleId, active, password: pw || undefined, ...limits }), 'کاربر ساخته شد');
    } else {
      await s.act(() => api().updateUser(user.id, { name, username, roleId, active, ...limits }), 'ذخیره شد');
    }
    await onDone();
  };
  return (
    <Modal wide title={isNew ? 'افزودن کاربر' : 'ویرایش کاربر'} onClose={onClose}>
      <span className="tabs" role="tablist" style={{ marginBottom: 14 }}>
        <button className={tab === 'info' ? 'active' : ''} onClick={() => setTab('info')}>اطلاعات کاربر</button>
        <button className={tab === 'role' ? 'active' : ''} onClick={() => setTab('role')}>نقش و دسترسی‌ها</button>
        <button className={tab === 'security' ? 'active' : ''} onClick={() => setTab('security')}>امنیت و رمز عبور</button>
      </span>
      {tab === 'info' && <>
        <div className="row">
          <Field label="نام و نام خانوادگی"><input className="input" value={name} autoFocus onChange={e => setName(e.target.value)} /></Field>
          <Field label="نام کاربری"><input className="input" dir="ltr" value={username}
            placeholder="username" onChange={e => setUsername(e.target.value)} /></Field>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <Field label="نقش کاربری"><select className="input" value={roleId} onChange={e => setRoleId(+e.target.value)}>
            {roles.filter((r: any) => r.active).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></Field>
          <div className="field" style={{ flex: '0 0 auto' }}><span>وضعیت</span>
            <label className="switch"><input type="checkbox" checked={active}
              onChange={e => setActive(e.target.checked)} /><span /></label></div>
        </div>
        {isNew && <div className="row" style={{ marginTop: 10 }}>
          <Field label="رمز عبور"><input className="input" type="password" autoComplete="new-password"
            value={pw} onChange={e => setPw(e.target.value)} /></Field>
          <Field label="تکرار رمز عبور"><input className="input" type="password" autoComplete="new-password"
            value={pw2} onChange={e => setPw2(e.target.value)} /></Field>
        </div>}
        <button type="button" className="link-btn" style={{ marginTop: 12 }}
          onClick={() => setShowPerms(v => !v)}>
          مشاهده و تنظیم دسترسی‌ها {showPerms ? '▴' : '▾'}</button>
        {showPerms && <PermissionEditor value={asArray(role?.permissions)} onChange={() => {}} disabled />}
      </>}
      {tab === 'role' && <>
        <Field label="نقش کاربر"><select className="input" value={roleId} onChange={e => setRoleId(+e.target.value)}>
          {roles.filter((r: any) => r.active).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select></Field>
        <details style={{ marginTop: 12 }}>
          <summary className="link-btn">دسترسی پیشرفته</summary>
          <div className="row" style={{ marginTop: 10 }}>
            <Field label="حداکثر تخفیف (٪)"><input className="input num" inputMode="decimal"
              placeholder="بدون سقف" value={maxDiscountPct}
              onChange={e => setMaxDiscountPct(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
            <Field label="سقف مبلغ پرداخت (تومان)"><MoneyInput value={maxPayment} onChange={setMaxPayment} placeholder="بدون سقف" /></Field>
            <Field label="سقف مبلغ فاکتور (تومان)"><MoneyInput value={maxInvoice} onChange={setMaxInvoice} placeholder="بدون سقف" /></Field>
          </div>
        </details>
        <div style={{ marginTop: 12 }}>
          <PermissionEditor value={asArray(role?.permissions)} onChange={() => {}} disabled />
        </div>
      </>}
      {tab === 'security' && <>
        {!isNew && user.has_password && s.currentUser?.id === user.id && (
          <Field label="رمز فعلی"><input className="input" type="password" autoComplete="current-password"
            value={currentPw} onChange={e => setCurrentPw(e.target.value)} /></Field>)}
        <div className="row" style={{ marginTop: 10 }}>
          <Field label="رمز عبور تازه"><input className="input" type="password" autoComplete="new-password"
            value={pw} onChange={e => setPw(e.target.value)} /></Field>
          <Field label="تکرار رمز عبور"><input className="input" type="password" autoComplete="new-password"
            value={pw2} onChange={e => setPw2(e.target.value)} /></Field>
        </div>
        {!isNew && <div className="row" style={{ marginTop: 12, gap: 8 }}>
          <button className="btn primary" disabled={pw.length < 4 || pw !== pw2}
            onClick={async () => {
              await s.act(() => api().changePassword(user.id, currentPw, pw), 'رمز ذخیره شد');
              setPw(''); setPw2(''); setCurrentPw(''); await onDone();
            }}>تغییر رمز</button>
          {user.has_password && <button className="btn danger"
            onClick={async () => {
              await s.act(() => api().removePassword(user.id, currentPw), 'رمز حذف شد');
              await onDone();
            }}>حذف رمز</button>}
        </div>}
      </>}
      <div className="row end" style={{ marginTop: 16 }}>
        <button className="btn ghost" onClick={onClose}>انصراف</button>
        <button className="btn primary" disabled={!name.trim() || !username.trim() || !!(isNew && pw && (pw.length < 4 || pw !== pw2))}
          onClick={() => void save()}>ذخیره</button>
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
    else await s.act(() => api().updateRole(role.id, { name, description, permissions, active }), 'ذخیره شد');
    await onDone();
  };
  return (
    <Modal wide title={isNew ? 'افزودن نقش' : 'ویرایش نقش'} onClose={onClose}>
      <div className="row">
        <Field label="نام نقش"><input className="input" value={name} autoFocus onChange={e => setName(e.target.value)} /></Field>
        <Field label="توضیح کوتاه"><input className="input" value={description} onChange={e => setDescription(e.target.value)} /></Field>
        {!isNew && <div className="field" style={{ flex: '0 0 auto' }}><span>وضعیت</span>
          <label className="switch"><input type="checkbox" checked={active}
            disabled={role.key === 'system_admin'}
            onChange={e => setActive(e.target.checked)} /><span /></label></div>}
      </div>
      <div style={{ marginTop: 14 }}>
        <PermissionEditor value={permissions} onChange={setPermissions} />
      </div>
      <div className="row end" style={{ marginTop: 16 }}>
        <button className="btn ghost" onClick={onClose}>انصراف</button>
        <button className="btn primary" disabled={!name.trim()} onClick={() => void save()}>ذخیره</button>
      </div>
    </Modal>
  );
}
