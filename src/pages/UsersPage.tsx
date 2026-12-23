import React, { useCallback, useEffect, useState } from 'react';
import { CheckSquare, Edit2, Plus, RotateCcw, Shield, ShieldCheck, Square, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { AuditLog, PermissionKey, User, UserRole } from '../types/omnipos';
import { formatDateTime } from '../utils/format';
import { validateRequiredText } from '../utils/formValidation';

const PERMISSION_GROUPS: Array<{
  key: 'sales' | 'catalog' | 'purchasing' | 'finance' | 'system';
  perms: PermissionKey[];
}> = [
  {
    key: 'sales',
    perms: ['dashboard.view', 'pos.sell', 'invoices.view', 'invoices.reprint', 'returns.create', 'returns.view'],
  },
  {
    key: 'catalog',
    perms: ['products.view', 'products.manage', 'products.edit_price', 'inventory.view', 'inventory.adjust'],
  },
  {
    key: 'purchasing',
    perms: ['suppliers.view', 'suppliers.manage', 'purchases.view', 'purchases.create'],
  },
  {
    key: 'finance',
    perms: ['expenses.view', 'expenses.manage', 'cash.manage', 'cash.close', 'cash.history'],
  },
  {
    key: 'system',
    perms: ['reports.view', 'reports.export', 'users.manage', 'settings.manage', 'backup.manage', 'audit.view'],
  },
];

const ALL_PERMS: PermissionKey[] = PERMISSION_GROUPS.flatMap((g) => g.perms);

export const UsersPage: React.FC = () => {
  const { user: currentUser, lang, t, notify, refreshCurrentUser } = useApp();
  const [tab, setTab] = useState<'users' | 'permissions' | 'audit'>('users');
  const [users, setUsers] = useState<User[]>([]);
  const [rolePermissions, setRolePermissions] = useState<Record<string, PermissionKey[]>>({});
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);

  const [form, setForm] = useState({
    username: '',
    full_name: '',
    password: '',
    role: 'cashier' as UserRole,
    is_active: true,
    useCustomPermissions: false,
    selectedPermissions: [] as PermissionKey[],
  });

  const loadData = useCallback(async () => {
    try {
      const [usersRes, logs] = await Promise.all([
        apiRequest<{ users: User[]; rolePermissions: Record<string, PermissionKey[]> }>('/users'),
        apiRequest<AuditLog[]>('/audit-logs').catch(() => [] as AuditLog[]),
      ]);
      setUsers(usersRes.users);
      setRolePermissions(usersRes.rolePermissions);
      setAuditLogs(logs);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load users');
    }
  }, [notify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const getRoleDefaults = (role: UserRole): PermissionKey[] => {
    return [...(rolePermissions[role] || [])];
  };

  const openCreate = () => {
    setEditing(null);
    setForm({
      username: '',
      full_name: '',
      password: '',
      role: 'cashier',
      is_active: true,
      useCustomPermissions: false,
      selectedPermissions: getRoleDefaults('cashier'),
    });
    setShowModal(true);
  };

  const openEdit = (u: User) => {
    const hasCustom = Array.isArray(u.custom_permissions);
    setEditing(u);
    setForm({
      username: u.username,
      full_name: u.full_name,
      password: '',
      role: u.role,
      is_active: Boolean(u.is_active),
      useCustomPermissions: hasCustom,
      selectedPermissions: hasCustom ? [...u.custom_permissions!] : getRoleDefaults(u.role),
    });
    setShowModal(true);
  };

  const handleRoleChange = (nextRole: UserRole) => {
    setForm((prev) => ({
      ...prev,
      role: nextRole,
      selectedPermissions: prev.useCustomPermissions
        ? prev.selectedPermissions
        : getRoleDefaults(nextRole),
    }));
  };

  const togglePermission = (perm: PermissionKey) => {
    setForm((prev) => {
      const exists = prev.selectedPermissions.includes(perm);
      const next = exists
        ? prev.selectedPermissions.filter((p) => p !== perm)
        : [...prev.selectedPermissions, perm];
      return {
        ...prev,
        useCustomPermissions: true,
        selectedPermissions: next,
      };
    });
  };

  const toggleGroup = (perms: PermissionKey[]) => {
    setForm((prev) => {
      const allSelected = perms.every((p) => prev.selectedPermissions.includes(p));
      const nextSet = new Set(prev.selectedPermissions);
      if (allSelected) {
        perms.forEach((p) => nextSet.delete(p));
      } else {
        perms.forEach((p) => nextSet.add(p));
      }
      return {
        ...prev,
        useCustomPermissions: true,
        selectedPermissions: Array.from(nextSet),
      };
    });
  };

  const resetToRoleDefaults = () => {
    setForm((prev) => ({
      ...prev,
      useCustomPermissions: false,
      selectedPermissions: getRoleDefaults(prev.role),
    }));
  };

  const submitUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) {
      const usernameErr = validateRequiredText(form.username, t.username, t);
      if (usernameErr) {
        notify('error', usernameErr);
        return;
      }
      if (form.username.trim().length < 3) {
        notify('error', `${t.username}: ${t.validation.minLength} (3)`);
        return;
      }
    }
    const fullNameErr = validateRequiredText(form.full_name, t.fullName, t);
    if (fullNameErr) {
      notify('error', fullNameErr);
      return;
    }
    if (!editing && !form.password) {
      notify('error', `${t.validation.requiredField}: ${t.password}`);
      return;
    }
    if (form.password && form.password.length < 6) {
      notify('error', `${t.password}: ${t.validation.minLength} (6)`);
      return;
    }

    const customPermissionsPayload = form.useCustomPermissions
      ? form.selectedPermissions
      : null;

    try {
      if (editing) {
        await apiRequest(`/users/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            full_name: form.full_name.trim(),
            role: form.role,
            is_active: form.is_active ? 1 : 0,
            password: form.password || undefined,
            custom_permissions: customPermissionsPayload,
          }),
        });
        if (currentUser && editing.id === currentUser.id) {
          await refreshCurrentUser();
        }
      } else {
        await apiRequest('/users', {
          method: 'POST',
          body: JSON.stringify({
            username: form.username.trim(),
            full_name: form.full_name.trim(),
            password: form.password,
            role: form.role,
            custom_permissions: customPermissionsPayload,
          }),
        });
      }
      setShowModal(false);
      notify('success', t.saveBtn);
      loadData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save user');
    }
  };

  const getPermLabel = (perm: PermissionKey): string => {
    const labels = t.usr.permLabels as Record<string, string>;
    return labels[perm] || perm;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] p-1 text-xs">
          <button
            type="button"
            onClick={() => setTab('users')}
            className={`rounded-lg px-3.5 py-2 font-medium transition-colors ${
              tab === 'users'
                ? 'bg-slate-900 dark:bg-[#174A83] text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {t.nav.users}
          </button>
          <button
            type="button"
            onClick={() => setTab('permissions')}
            className={`rounded-lg px-3.5 py-2 font-medium transition-colors ${
              tab === 'permissions'
                ? 'bg-slate-900 dark:bg-[#174A83] text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {t.usr.permissionsMatrix}
          </button>
          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`rounded-lg px-3.5 py-2 font-medium transition-colors ${
              tab === 'audit'
                ? 'bg-slate-900 dark:bg-[#174A83] text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {t.usr.auditLogs}
          </button>
        </div>

        {tab === 'users' && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
          >
            <Plus className="h-4 w-4" />
            <span>{t.usr.newUser}</span>
          </button>
        )}
      </div>

      {tab === 'users' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 text-start">{t.username}</th>
                  <th className="px-4 py-3 text-start">{t.fullName}</th>
                  <th className="px-4 py-3 text-start">{t.usr.role}</th>
                  <th className="px-4 py-3 text-start">{t.usr.permissionsTitle}</th>
                  <th className="px-4 py-3 text-start">{t.status}</th>
                  <th className="px-4 py-3 text-end">{t.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {users.map((u) => {
                  const isCustom = Array.isArray(u.custom_permissions);
                  const permCount = isCustom
                    ? u.custom_permissions!.length
                    : (rolePermissions[u.role] || []).length;
                  return (
                    <tr key={u.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900 dark:text-slate-100">
                        {u.username}
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-200">{u.full_name}</td>
                      <td className="px-4 py-3 text-xs font-medium text-slate-700 dark:text-slate-300">
                        {t.roles[u.role]}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {isCustom ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 dark:border-sky-500/40 bg-sky-50 dark:bg-sky-950/40 px-2 py-0.5 font-medium text-sky-700 dark:text-sky-300">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            <span>
                              {t.usr.customPermsActive} ({permCount})
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-500 dark:text-slate-400">
                            {t.usr.defaultRolePerms} ({permCount})
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span
                          className={
                            u.is_active
                              ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                              : 'text-red-600 dark:text-red-400 font-medium'
                          }
                        >
                          {u.is_active ? t.active : t.inactive}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-end">
                        <button
                          type="button"
                          onClick={() => openEdit(u)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-600 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                          <span>{t.editBtn}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'permissions' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {Object.entries(rolePermissions).map(([role, perms]) => (
            <div
              key={role}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] p-5"
            >
              <div className="flex items-center justify-between gap-2 font-semibold text-sm text-slate-900 dark:text-slate-100 mb-3">
                <div className="flex items-center gap-2">
                  <Shield className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <span>{t.roles[role as UserRole] || role}</span>
                </div>
                <span className="text-xs font-normal text-slate-500 dark:text-slate-400 tabular-nums">
                  {perms.length} / {ALL_PERMS.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {perms.map((p) => (
                  <span
                    key={p}
                    className="rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-2 py-1 text-[11px] text-slate-700 dark:text-slate-300"
                  >
                    {getPermLabel(p)}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'audit' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 text-start">{t.date}</th>
                  <th className="px-4 py-3 text-start">{t.username}</th>
                  <th className="px-4 py-3 text-start">{t.usr.action}</th>
                  <th className="px-4 py-3 text-start">{t.usr.entity}</th>
                  <th className="px-4 py-3 text-start">{t.notes}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 tabular-nums text-slate-500 dark:text-slate-400">
                      {formatDateTime(log.created_at, lang)}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-medium text-slate-800 dark:text-slate-200">
                      {log.username_snapshot}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-900 dark:text-slate-100">
                      {log.action}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-slate-300">
                      {log.entity_type} {log.entity_id ? `#${log.entity_id}` : ''}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 max-w-md truncate">
                      {log.details_json || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            noValidate
            onSubmit={submitUser}
            className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 px-5 py-3.5 shrink-0">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {editing ? t.usr.editUser : t.usr.newUser}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {!editing && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t.username}
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      value={form.username}
                      onChange={(e) => setForm({ ...form, username: e.target.value })}
                      placeholder={t.placeholders.username}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                    />
                  </div>
                )}
                <div className={editing ? 'sm:col-span-2' : ''}>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t.fullName}
                  </label>
                  <input
                    type="text"
                    required
                    value={form.full_name}
                    onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                    placeholder={t.placeholders.fullName}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t.usr.role}
                  </label>
                  <select
                    value={form.role}
                    onChange={(e) => handleRoleChange(e.target.value as UserRole)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-600 px-3 py-2 text-sm bg-white dark:bg-slate-900"
                  >
                    <option value="admin">{t.roles.admin}</option>
                    <option value="manager">{t.roles.manager}</option>
                    <option value="cashier">{t.roles.cashier}</option>
                    <option value="inventory_manager">{t.roles.inventory_manager}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {editing ? t.usr.resetPassword : t.password}
                  </label>
                  <input
                    type="password"
                    required={!editing}
                    minLength={editing ? undefined : 6}
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    placeholder={editing ? t.placeholders.newPassword : t.placeholders.password}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {editing && (
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.is_active}
                    onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>{t.active}</span>
                </label>
              )}

              {/* Custom Permissions Editor */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-[#174A83] dark:text-sky-400" />
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {t.usr.permissionsTitle}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                        form.useCustomPermissions
                          ? 'bg-sky-100 dark:bg-sky-900/50 text-sky-800 dark:text-sky-300'
                          : 'bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {form.useCustomPermissions
                        ? t.usr.customPermsActive
                        : t.usr.defaultRolePerms}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {form.selectedPermissions.length} / {ALL_PERMS.length} {t.usr.selectedPermsHint}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer me-auto">
                    <input
                      type="checkbox"
                      checked={form.useCustomPermissions}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setForm((prev) => ({
                          ...prev,
                          useCustomPermissions: checked,
                          selectedPermissions: checked
                            ? prev.selectedPermissions
                            : getRoleDefaults(prev.role),
                        }));
                      }}
                      className="rounded border-slate-300 text-[#174A83]"
                    />
                    <span>{t.usr.customizePerms}</span>
                  </label>

                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        useCustomPermissions: true,
                        selectedPermissions: [...ALL_PERMS],
                      }))
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                  >
                    <CheckSquare className="h-3 w-3" />
                    <span>{t.usr.selectAll}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        useCustomPermissions: true,
                        selectedPermissions: [],
                      }))
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                  >
                    <Square className="h-3 w-3" />
                    <span>{t.usr.clearAll}</span>
                  </button>
                  <button
                    type="button"
                    onClick={resetToRoleDefaults}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{t.usr.resetRoleDefaults}</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                  {PERMISSION_GROUPS.map((group) => {
                    const allChecked = group.perms.every((p) =>
                      form.selectedPermissions.includes(p)
                    );
                    return (
                      <div
                        key={group.key}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] p-3 space-y-2"
                      >
                        <button
                          type="button"
                          onClick={() => toggleGroup(group.perms)}
                          className="w-full flex items-center justify-between text-start text-xs font-semibold text-slate-800 dark:text-slate-100 hover:text-[#174A83] dark:hover:text-sky-300"
                        >
                          <span>{t.usr.permGroups[group.key]}</span>
                          <span className="text-[10px] font-normal text-slate-400">
                            {allChecked ? t.usr.clearAll : t.usr.selectAll}
                          </span>
                        </button>
                        <div className="space-y-1.5">
                          {group.perms.map((perm) => {
                            const checked = form.selectedPermissions.includes(perm);
                            return (
                              <label
                                key={perm}
                                className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => togglePermission(perm)}
                                  className="rounded border-slate-300 text-[#174A83]"
                                />
                                <span>{getPermLabel(perm)}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200 dark:border-slate-700 px-5 py-3.5 flex justify-end gap-2 shrink-0 bg-white dark:bg-[#162032]">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-600 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white"
              >
                {t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
