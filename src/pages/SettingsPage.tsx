import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  GitBranch,
  Monitor,
  Network,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { DatabaseConfigModal } from '../components/DatabaseConfigModal';
import { NetworkConfigModal } from '../components/NetworkConfigModal';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest, downloadProtectedFile, uploadBackupFile } from '../services/api';
import type {
  ApplicationSettings,
  BackupEntry,
  NetworkInfoResponse,
  TerminalInfo,
  UpdateCheckResult,
} from '../types/omnipos';
import { formatDateTime } from '../utils/format';
import { validateNumericInput, validateRequiredText } from '../utils/formValidation';

export const SettingsPage: React.FC = () => {
  const {
    lang,
    t,
    user,
    settings,
    availableUpdate,
    setAvailableUpdate,
    checkForUpdates,
    refreshSettings,
    refreshActiveSession,
    hasPerm,
    notify,
    confirmAction,
    dbEngine,
    dbStartupError,
    networkConfig,
    wsConnected,
    refreshSystemStatus,
  } = useApp();
  const canManageBackup = hasPerm('backup.manage');
  const canManageSettings = hasPerm('settings.manage');
  const isAdmin = user?.role === 'admin';

  const [form, setForm] = useState<ApplicationSettings | null>(settings);
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [networkInfo, setNetworkInfo] = useState<NetworkInfoResponse | null>(null);
  const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
  const [dbModalOpen, setDbModalOpen] = useState(false);
  const [networkModalOpen, setNetworkModalOpen] = useState(false);
  const [togglingTerminalId, setTogglingTerminalId] = useState<number | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [importingBackup, setImportingBackup] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [downloadingUpdate, setDownloadingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(availableUpdate);
  const [dataBusy, setDataBusy] = useState<'delete' | 'resetAll' | 'resetNegative' | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (availableUpdate) {
      setUpdateResult(availableUpdate);
    }
  }, [availableUpdate]);

  const loadAll = useCallback(async () => {
    try {
      const s = await apiRequest<ApplicationSettings>('/settings');
      setForm(s);
      if (canManageBackup) {
        const b = await apiRequest<BackupEntry[]>('/backups');
        setBackups(b);
      }
      if (canManageSettings) {
        const [netRes, termRes] = await Promise.all([
          apiRequest<NetworkInfoResponse>('/network/info').catch(() => null),
          apiRequest<TerminalInfo[]>('/terminals').catch(() => []),
        ]);
        if (netRes) setNetworkInfo(netRes);
        setTerminals(termRes);
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load settings');
    }
  }, [canManageBackup, canManageSettings, notify]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useRealtimeEvent(
    ['terminals:updated', 'settings:changed', 'database:reconfigured', 'database:restored', 'cash:changed'],
    () => {
      void loadAll();
    }
  );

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
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.db') && !lowerName.endsWith('.json')) {
      notify('error', t.set.importBackupInvalidExt);
      return;
    }
    confirmAction({
      title: t.database.importBackupAll,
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

  const handleToggleTerminal = async (term: TerminalInfo) => {
    setTogglingTerminalId(term.id);
    try {
      await apiRequest<TerminalInfo>(`/terminals/${term.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: term.is_active === 1 ? 0 : 1 }),
      });
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update terminal');
    } finally {
      setTogglingTerminalId(null);
    }
  };

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      window.setTimeout(() => setCopiedUrl((curr) => (curr === url ? null : curr)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCheckUpdates = async () => {
    if (!form) return;
    const repoErr = validateRequiredText(form.github_repo || '', t.set.githubRepo, t);
    if (repoErr) {
      notify('error', repoErr);
      return;
    }
    setCheckingUpdates(true);
    try {
      const res = await checkForUpdates({
        repo: form.github_repo,
        branch: form.github_branch || 'main',
        silent: false,
      });
      if (!res) return;
      setUpdateResult(res);
      setAvailableUpdate(res);
      setForm((prev) =>
        prev
          ? {
              ...prev,
              github_repo: res.repo,
              github_branch: res.branch,
              github_installed_sha: res.installedSha || prev.github_installed_sha || '',
              github_last_checked_at: res.checkedAt,
            }
          : prev
      );
      if (res.updateAvailable) {
        notify('info', t.set.updateAvailableTitle);
      } else {
        notify('success', t.set.upToDateTitle);
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Update check failed');
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleDownloadUpdate = async () => {
    if (!updateResult) return;
    setDownloadingUpdate(true);
    try {
      const qs = new URLSearchParams({
        repo: updateResult.repo,
        branch: updateResult.branch,
      });
      await downloadProtectedFile(`/updates/download?${qs.toString()}`, updateResult.downloadFilename);
      notify('success', t.set.downloadSuccess);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloadingUpdate(false);
    }
  };

  const handleApplyUpdate = async () => {
    if (!updateResult) return;
    setApplyingUpdate(true);
    try {
      const applied = await apiRequest<{ applied: boolean; version: string; relaunchRequired: boolean }>(
        '/updates/apply',
        {
          method: 'POST',
          body: JSON.stringify({
            repo: updateResult.repo,
            branch: updateResult.branch,
          }),
        }
      );
      notify('success', `${t.set.applyUpdateSuccess} (v${applied.version})`);
      try {
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((reg) => reg.unregister()));
        }
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((key) => caches.delete(key)));
        }
      } catch {
        // Ignore cache cleanup errors and continue relaunch
      }
      if (applied.relaunchRequired && window.omniposDesktop?.relaunchApp) {
        await window.omniposDesktop.relaunchApp();
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to apply update');
    } finally {
      setApplyingUpdate(false);
    }
  };

  const handleMarkSynced = async () => {
    if (!updateResult?.latestCommit?.sha) return;
    try {
      await apiRequest('/settings', {
        method: 'PUT',
        body: JSON.stringify({
          github_repo: updateResult.repo,
          github_branch: updateResult.branch,
          github_installed_sha: updateResult.latestCommit.sha,
        }),
      });
      setForm((prev) =>
        prev
          ? {
              ...prev,
              github_installed_sha: updateResult.latestCommit!.sha,
            }
          : prev
      );
      const syncedPayload = updateResult
        ? {
            ...updateResult,
            installedSha: updateResult.latestCommit?.sha || updateResult.installedSha,
            updateAvailable: updateResult.reason === 'new_release',
            reason: (updateResult.reason === 'new_release' ? 'new_release' : 'up_to_date') as UpdateCheckResult['reason'],
          }
        : null;
      setUpdateResult(syncedPayload);
      setAvailableUpdate(syncedPayload);
      notify('success', t.set.syncedSuccess);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to sync');
    }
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

      {/* Local PostgreSQL Database Engine & Offline LAN Network Sections */}
      {canManageSettings && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Database Engine Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-emerald-600" />
                <h2 className="text-sm font-semibold text-slate-900">{t.database.title}</h2>
              </div>
              <span
                className={`rounded-md px-2.5 py-0.5 font-mono text-xs font-bold uppercase ${
                  dbEngine === 'postgres'
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-slate-100 text-slate-700 border border-slate-200'
                }`}
              >
                {dbEngine === 'postgres' ? 'PostgreSQL' : 'SQLite'}
              </span>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              {dbEngine === 'postgres' ? t.database.postgresDesc : t.database.sqliteDesc}
            </p>

            {dbStartupError && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="font-semibold">{t.database.fallbackWarning}</div>
                  <div className="font-mono text-[11px] break-all mt-0.5">{dbStartupError}</div>
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setDbModalOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
              >
                <Database className="h-3.5 w-3.5" />
                <span>{t.database.btnLabel}</span>
              </button>
            </div>
          </div>

          {/* Local Network & Multi-POS Config Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Network className="h-4 w-4 text-sky-600" />
                <h2 className="text-sm font-semibold text-slate-900">{t.network.title}</h2>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-0.5 text-xs font-semibold ${
                  wsConnected
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border border-amber-200'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-emerald-500' : 'bg-amber-400'}`}
                />
                <span>{wsConnected ? t.network.liveSyncOn : t.network.liveSyncOff}</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                {networkConfig.mode === 'client' ? (
                  <Monitor className="h-4 w-4 text-slate-600 shrink-0" />
                ) : (
                  <Server className="h-4 w-4 text-slate-600 shrink-0" />
                )}
                <span className="font-bold text-slate-900 truncate">{networkConfig.terminalName}</span>
                <span className="font-mono text-[11px] text-slate-500">{networkConfig.terminalId}</span>
              </div>
              <span className="text-[11px] font-semibold text-slate-700">
                {networkConfig.mode === 'client' ? t.network.clientMode : t.network.serverMode}
              </span>
            </div>

            {networkInfo && networkInfo.urls.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-700">{t.network.serverUrlsTitle}</div>
                <div className="space-y-1.5">
                  {networkInfo.urls.map((entry) => (
                    <div
                      key={entry.url}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
                    >
                      <span dir="ltr" className="font-mono font-semibold text-slate-800 truncate">
                        {entry.url}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyUrl(entry.url)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 cursor-pointer shrink-0"
                      >
                        {copiedUrl === entry.url ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setNetworkModalOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
              >
                <Network className="h-3.5 w-3.5" />
                <span>{t.network.btnLabel}</span>
              </button>
            </div>
          </div>

          {/* Registered Terminals Table */}
          {terminals.length > 0 && (
            <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">{t.network.terminalsTitle}</h3>
                <span className="font-mono text-xs text-slate-500">{terminals.length}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalCodeCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalNameCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalIpCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalUserCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalStatusCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalLastSeenCol}</th>
                      <th className="px-4 py-3 text-end font-medium">{t.actions}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {terminals.map((term) => (
                      <tr key={term.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-900">
                          {term.terminal_code}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{term.name}</td>
                        <td dir="ltr" className="px-4 py-2.5 font-mono text-slate-600">
                          {term.ip_address || '—'}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{term.last_user_name || '—'}</td>
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                                term.online
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  term.online ? 'bg-emerald-500' : 'bg-slate-400'
                                }`}
                              />
                              <span>{term.online ? t.network.onlineBadge : t.network.offlineBadge}</span>
                            </span>
                            {term.has_open_session && (
                              <span className="rounded bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700">
                                {t.network.drawerOpenBadge}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 tabular-nums text-slate-600">
                          {formatDateTime(term.last_seen_at, lang)}
                        </td>
                        <td className="px-4 py-2.5 text-end">
                          <button
                            type="button"
                            disabled={togglingTerminalId === term.id}
                            onClick={() => void handleToggleTerminal(term)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                              term.is_active === 1
                                ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                                : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                            }`}
                          >
                            <Power className="h-3 w-3" />
                            <span>
                              {term.is_active === 1
                                ? t.network.disableTerminalBtn
                                : t.network.enableTerminalBtn}
                            </span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Backup & Restore Section */}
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
                accept=".db,.json,application/json,application/x-sqlite3,application/vnd.sqlite3,application/octet-stream"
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
                <span>{t.database.importBackupAll}</span>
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

      {/* GitHub Updates Section */}
      {canManageSettings && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-slate-700" />
              <h2 className="text-sm font-semibold text-slate-900">{t.set.updatesSection}</h2>
            </div>
            <span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs font-semibold text-slate-700">
              {t.set.currentVersion}: v{updateResult?.currentVersion || '1.0.0'}
            </span>
          </div>

          <div className="p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div className="sm:col-span-6">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.set.githubRepo}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={form.github_repo || ''}
                  onChange={(e) => setForm({ ...form, github_repo: e.target.value })}
                  placeholder={t.set.githubRepoPlaceholder}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.set.githubBranch}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={form.github_branch || 'main'}
                  onChange={(e) => setForm({ ...form, github_branch: e.target.value })}
                  placeholder="main"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                />
              </div>
              <div className="sm:col-span-3">
                <button
                  type="button"
                  disabled={checkingUpdates}
                  onClick={handleCheckUpdates}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
                  <span>{checkingUpdates ? t.set.checkingUpdates : t.set.checkUpdatesBtn}</span>
                </button>
              </div>
            </div>

            {updateResult && (
              <div
                className={`rounded-xl border p-4 space-y-3 ${
                  updateResult.updateAvailable
                    ? 'border-amber-300 bg-amber-50/70'
                    : 'border-emerald-200 bg-emerald-50/60'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2
                      className={`h-4 w-4 shrink-0 ${
                        updateResult.updateAvailable ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    />
                    <span
                      className={`text-sm font-semibold ${
                        updateResult.updateAvailable ? 'text-amber-950' : 'text-emerald-900'
                      }`}
                    >
                      {updateResult.updateAvailable ? t.set.updateAvailableTitle : t.set.upToDateTitle}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500">
                    {t.set.lastChecked}: {formatDateTime(updateResult.checkedAt, lang)}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  {updateResult.release && (
                    <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-1">
                      <div className="text-slate-500 font-medium">{t.set.latestRelease}</div>
                      <div className="font-mono font-bold text-slate-900">
                        {updateResult.release.tagName}
                        {updateResult.release.assetName ? ` · ${updateResult.release.assetName}` : ''}
                      </div>
                      {updateResult.release.body && (
                        <p className="text-slate-600 line-clamp-3 whitespace-pre-line">
                          {updateResult.release.body}
                        </p>
                      )}
                    </div>
                  )}

                  {updateResult.latestCommit && (
                    <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-1">
                      <div className="text-slate-500 font-medium">{t.set.latestCommit}</div>
                      <div className="font-mono font-semibold text-slate-900">
                        #{updateResult.latestCommit.shortSha} · {updateResult.latestCommit.authorName}
                      </div>
                      <p className="text-slate-700 truncate">{updateResult.latestCommit.message}</p>
                    </div>
                  )}
                </div>

                {updateResult.updateAvailable && (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <p className="text-xs text-slate-700">
                      {updateResult.canApplyInApp && window.omniposDesktop?.relaunchApp
                        ? t.set.inAppUpdateHint
                        : t.set.updateInstallHint}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {updateResult.reason === 'new_commit' && updateResult.latestCommit && (
                        <button
                          type="button"
                          onClick={handleMarkSynced}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <span>{t.set.markSyncedBtn}</span>
                        </button>
                      )}
                      {updateResult.canApplyInApp && window.omniposDesktop?.relaunchApp && (
                        <button
                          type="button"
                          disabled={applyingUpdate || downloadingUpdate}
                          onClick={handleApplyUpdate}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${applyingUpdate ? 'animate-spin' : ''}`} />
                          <span>
                            {applyingUpdate
                              ? t.set.applyingUpdate
                              : `${t.set.applyUpdateBtn} (${updateResult.release?.tagName || ''})`}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={downloadingUpdate || applyingUpdate}
                        onClick={handleDownloadUpdate}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50 cursor-pointer ${
                          updateResult.canApplyInApp && window.omniposDesktop?.relaunchApp
                            ? 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                            : 'bg-emerald-600 text-white hover:bg-emerald-700'
                        }`}
                      >
                        <ArrowDownToLine className="h-3.5 w-3.5" />
                        <span>
                          {downloadingUpdate
                            ? t.set.downloadingUpdate
                            : `${t.set.downloadUpdateBtn} (${updateResult.downloadFilename})`}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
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

      <DatabaseConfigModal
        open={dbModalOpen}
        onClose={() => setDbModalOpen(false)}
        onConfigured={async () => {
          await refreshSystemStatus();
          await loadAll();
        }}
      />

      <NetworkConfigModal
        open={networkModalOpen}
        onClose={() => setNetworkModalOpen(false)}
      />
    </div>
  );
};
