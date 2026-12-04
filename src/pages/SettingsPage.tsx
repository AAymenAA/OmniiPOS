import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Database, Download, RefreshCw, RotateCcw, Save, ShieldAlert, Trash2, Upload } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiRequest, downloadProtectedFile, uploadBackupFile } from '../services/api';
import type { ApplicationSettings, BackupEntry } from '../types/omnipos';
import { formatDateTime } from '../utils/format';
import { validateNumericInput, validateRequiredText } from '../utils/formValidation';

export const SettingsPage: React.FC = () => {
  const { lang, t, user, settings, refreshSettings, refreshActiveSession, hasPerm, notify, confirmAction } =
    useApp();
  const canManageBackup = hasPerm('backup.manage');
  const isAdmin = user?.role === 'admin';

  const [form, setForm] = useState<ApplicationSettings | null>(settings);
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [importingBackup, setImportingBackup] = useState(false);
  const [dataBusy, setDataBusy] = useState<'delete' | 'resetAll' | 'resetNegative' | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const s = await apiRequest<ApplicationSettings>('/settings');
      setForm(s);
      if (canManageBackup) {
        const b = await apiRequest<BackupEntry[]>('/backups');
        setBackups(b);
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load settings');
    }
  }, [canManageBackup, notify]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const storeErr = validateRequiredText(form.store_name, t.storeName, t);
    if (storeErr) {
      notify('error', storeErr);
      return;
    }
    const prefixErr = validateRequiredText(form.invoice_prefix, 'Prefix', t);
    if (prefixErr) {
      notify('error', prefixErr);
      return;
    }
    const daysErr = validateNumericInput(form.expiry_alert_days, t.set.expiryDays, t, {
      required: true,
      min: 1,
    });
    if (daysErr) {
      notify('error', daysErr);
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/settings', {
        method: 'PUT',
        body: JSON.stringify(form),
      });
      await refreshSettings();
      notify('success', t.saveBtn);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateBackup = async () => {
    try {
      await apiRequest('/backups', { method: 'POST' });
      notify('success', t.set.createBackup);
      loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Backup failed');
    }
  };

  const handleRestoreBackup = (filename: string) => {
    confirmAction({
      message: `${t.set.restoreConfirm} (${filename})`,
      onConfirm: async () => {
        try {
          await apiRequest('/backups/restore', {
            method: 'POST',
            body: JSON.stringify({ filename }),
          });
          notify('success', t.set.restoreBtn);
          await refreshSettings();
          await refreshActiveSession();
          await loadAll();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Restore failed');
        }
      },
    });
  };

  const handleImportBackupChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.db')) {
      notify('error', t.set.importBackupInvalidExt);
      return;
    }
    confirmAction({
      title: t.set.importBackup,
      message: `${t.set.importBackupConfirm} (${file.name})`,
      onConfirm: async () => {
        setImportingBackup(true);
        try {
          await uploadBackupFile(file);
          notify('success', t.set.importBackupSuccess);
          await refreshSettings();
          await refreshActiveSession();
          await loadAll();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Import failed');
        } finally {
          setImportingBackup(false);
        }
      },
    });
  };

  const handleDeleteAllProducts = () => {
    if (!isAdmin) return;
    confirmAction({
      title: t.set.deleteAllProducts,
      message: t.set.deleteAllProductsConfirm,
      onConfirm: async () => {
        setDataBusy('delete');
        try {
          const res = await apiRequest<{ deletedCount: number }>(
            '/data-management/delete-all-products',
            { method: 'POST' }
          );
          notify('success', `${t.set.deleteAllProductsSuccess} (${res.deletedCount})`);
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Operation failed');
        } finally {
          setDataBusy(null);
        }
      },
    });
  };

  const handleResetAllStock = () => {
    if (!isAdmin) return;
    confirmAction({
      title: t.set.resetAllStock,
      message: t.set.resetAllStockConfirm,
      onConfirm: async () => {
        setDataBusy('resetAll');
        try {
          const res = await apiRequest<{ affectedCount: number }>(
            '/data-management/reset-all-stock',
            { method: 'POST' }
          );
          notify('success', `${t.set.resetAllStockSuccess} (${res.affectedCount})`);
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Operation failed');
        } finally {
          setDataBusy(null);
        }
      },
    });
  };

  const handleResetNegativeStock = () => {
    if (!isAdmin) return;
    confirmAction({
      title: t.set.resetNegativeStock,
      message: t.set.resetNegativeStockConfirm,
      onConfirm: async () => {
        setDataBusy('resetNegative');
        try {
          const res = await apiRequest<{ affectedCount: number }>(
            '/data-management/reset-negative-stock',
            { method: 'POST' }
          );
          notify('success', `${t.set.resetNegativeStockSuccess} (${res.affectedCount})`);
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Operation failed');
        } finally {
          setDataBusy(null);
        }
      },
    });
  };

  if (!form) return <div className="text-sm text-slate-400">{t.loading}</div>;

  return (
    <div className="space-y-6">
      <form noValidate onSubmit={handleSave} className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Store Identity */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2.5">
              {t.set.storeSection}
            </h2>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{t.storeName}</label>
              <input
                type="text"
                value={form.store_name}
                onChange={(e) => setForm({ ...form, store_name: e.target.value })}
                placeholder={t.placeholders.storeName}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t.set.storeAddress}
              </label>
              <input
                type="text"
                value={form.store_address}
                onChange={(e) => setForm({ ...form, store_address: e.target.value })}
                placeholder={t.placeholders.storeAddress}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.set.storePhone}
                </label>
                <input
                  type="text"
                  value={form.store_phone}
                  onChange={(e) => setForm({ ...form, store_phone: e.target.value })}
                  placeholder={t.placeholders.storePhone}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.language}
                </label>
                <select
                  value={form.default_language}
                  onChange={(e) =>
                    setForm({ ...form, default_language: e.target.value as 'fr' | 'ar' })
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                >
                  <option value="ar">{t.arabic}</option>
                  <option value="fr">{t.french}</option>
                </select>
              </div>
            </div>
          </div>

          {/* Receipt & Numbering */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2.5">
              {t.set.receiptSection}
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.set.paperWidth}
                </label>
                <select
                  value={form.receipt_paper_width}
                  onChange={(e) =>
                    setForm({ ...form, receipt_paper_width: e.target.value as '58mm' | '80mm' })
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                >
                  <option value="58mm">58mm</option>
                  <option value="80mm">80mm</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Prefix</label>
                <input
                  type="text"
                  value={form.invoice_prefix}
                  onChange={(e) => setForm({ ...form, invoice_prefix: e.target.value })}
                  placeholder={t.placeholders.invoicePrefix}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{t.set.footerFr}</label>
              <input
                type="text"
                value={form.receipt_footer_fr}
                onChange={(e) => setForm({ ...form, receipt_footer_fr: e.target.value })}
                placeholder={t.placeholders.footerFr}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{t.set.footerAr}</label>
              <input
                type="text"
                value={form.receipt_footer_ar}
                onChange={(e) => setForm({ ...form, receipt_footer_ar: e.target.value })}
                placeholder={t.placeholders.footerAr}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {/* Inventory & Costing */}
          <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2.5">
              {t.set.inventorySection}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.set.costingPolicy}
                </label>
                <select
                  value={form.costing_policy}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      costing_policy: e.target.value as ApplicationSettings['costing_policy'],
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                >
                  <option value="last_cost">{t.set.lastCost}</option>
                  <option value="weighted_average">{t.set.weightedAvg}</option>
                  <option value="keep_existing">{t.set.keepExisting}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.set.expiryDays}
                </label>
                <input
                  type="number"
                  min="1"
                  value={form.expiry_alert_days}
                  onChange={(e) => setForm({ ...form, expiry_alert_days: e.target.value })}
                  placeholder={t.placeholders.expiryDays}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div className="space-y-2 pt-4">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.allow_negative_stock === 'true'}
                    onChange={(e) =>
                      setForm({ ...form, allow_negative_stock: e.target.checked ? 'true' : 'false' })
                    }
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>{t.set.allowNegativeStock}</span>
                </label>
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.auto_backup_enabled === 'true'}
                    onChange={(e) =>
                      setForm({ ...form, auto_backup_enabled: e.target.checked ? 'true' : 'false' })
                    }
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>{t.set.autoBackup}</span>
                </label>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Save className="h-4 w-4" />
                <span>{t.saveBtn}</span>
              </button>
            </div>
          </div>
        </div>
      </form>

      {/* SQLite Backup & Restore Section */}
      {canManageBackup && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-slate-700" />
              <h2 className="text-sm font-semibold text-slate-900">{t.set.backupSection}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={backupFileRef}
                type="file"
                accept=".db,application/x-sqlite3,application/vnd.sqlite3,application/octet-stream"
                onChange={handleImportBackupChange}
                className="hidden"
              />
              <button
                type="button"
                disabled={importingBackup}
                onClick={() => backupFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t.set.importBackup}</span>
              </button>
              <button
                type="button"
                onClick={handleCreateBackup}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
              >
                <Database className="h-3.5 w-3.5" />
                <span>{t.set.createBackup}</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">Filename</th>
                  <th className="px-4 py-3 text-start font-medium">{t.date}</th>
                  <th className="px-4 py-3 text-end font-medium">Size</th>
                  <th className="px-4 py-3 text-start font-medium">{t.inv.operator}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {backups.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-medium text-slate-900">{b.filename}</td>
                    <td className="px-4 py-3 tabular-nums text-slate-600">
                      {formatDateTime(b.created_at, lang)}
                    </td>
                    <td className="px-4 py-3 text-end font-mono tabular-nums text-slate-600">
                      {(b.size_bytes / 1024).toFixed(1)} KB
                    </td>
                    <td className="px-4 py-3 text-slate-600">{b.created_by}</td>
                    <td className="px-4 py-3 text-end space-x-2">
                      <button
                        type="button"
                        onClick={() =>
                          downloadProtectedFile(
                            `/backups/download/${encodeURIComponent(b.filename)}`,
                            b.filename
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>{t.set.downloadBtn}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRestoreBackup(b.filename)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{t.set.restoreBtn}</span>
                      </button>
                    </td>
                  </tr>
                ))}
                {backups.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-xs text-slate-400">
                      {t.noData}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {/* Admin-Only Data Management Section */}
      {isAdmin && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-red-600" />
              <h2 className="text-sm font-semibold text-slate-900">
                {t.set.dataManagementSection}
              </h2>
            </div>
            <span className="text-xs text-slate-500">{t.set.dataManagementAdminOnly}</span>
          </div>

          <div className="divide-y divide-slate-100">
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-slate-900">{t.set.deleteAllProducts}</div>
                <p className="text-xs text-slate-500 mt-0.5">{t.set.deleteAllProductsDesc}</p>
              </div>
              <button
                type="button"
                disabled={dataBusy !== null}
                onClick={handleDeleteAllProducts}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 shrink-0 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t.set.deleteAllProducts}</span>
              </button>
            </div>

            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-slate-900">{t.set.resetAllStock}</div>
                <p className="text-xs text-slate-500 mt-0.5">{t.set.resetAllStockDesc}</p>
              </div>
              <button
                type="button"
                disabled={dataBusy !== null}
                onClick={handleResetAllStock}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50 shrink-0 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{t.set.resetAllStock}</span>
              </button>
            </div>

            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  {t.set.resetNegativeStock}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">{t.set.resetNegativeStockDesc}</p>
              </div>
              <button
                type="button"
                disabled={dataBusy !== null}
                onClick={handleResetNegativeStock}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 shrink-0 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{t.set.resetNegativeStock}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
