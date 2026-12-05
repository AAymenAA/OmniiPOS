import React, { useState } from 'react';
import { ArrowDownToLine, RefreshCw, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiRequest, downloadProtectedFile } from '../services/api';
import { getUpdateVersionLabel, shouldShowLoginUpdateModal } from '../utils/updatePrompt';

export const LoginUpdateModal: React.FC = () => {
  const {
    user,
    hasPerm,
    t,
    availableUpdate,
    loginUpdatePromptDismissed,
    dismissLoginUpdatePrompt,
    notify,
  } = useApp();

  const [busy, setBusy] = useState(false);

  const visible = shouldShowLoginUpdateModal({
    hasUser: Boolean(user),
    canManageUpdates: hasPerm('settings.manage'),
    availableUpdate,
    dismissed: loginUpdatePromptDismissed,
  });

  if (!visible || !availableUpdate) return null;

  const canApplyDirectly = Boolean(
    availableUpdate.canApplyInApp && window.omniposDesktop?.relaunchApp
  );
  const newVersionLabel = getUpdateVersionLabel(availableUpdate);

  const handleUpdateNow = async () => {
    setBusy(true);
    try {
      if (canApplyDirectly) {
        const applied = await apiRequest<{
          applied: boolean;
          version: string;
          relaunchRequired: boolean;
        }>('/updates/apply', {
          method: 'POST',
          body: JSON.stringify({
            repo: availableUpdate.repo,
            branch: availableUpdate.branch,
          }),
        });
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
        } else {
          dismissLoginUpdatePrompt();
        }
      } else {
        const qs = new URLSearchParams({
          repo: availableUpdate.repo,
          branch: availableUpdate.branch,
        });
        await downloadProtectedFile(
          `/updates/download?${qs.toString()}`,
          availableUpdate.downloadFilename
        );
        notify('success', t.set.downloadSuccess);
        dismissLoginUpdatePrompt();
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-update-modal-title"
    >
      <div className="w-full max-w-sm rounded-2xl border border-[#D8E3F1] bg-white p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-11 w-11 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
              {busy ? (
                <RefreshCw className="h-5 w-5 animate-spin" />
              ) : (
                <ArrowDownToLine className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <h3
                id="login-update-modal-title"
                className="text-sm font-bold text-[#102D55] leading-snug"
              >
                {t.set.loginUpdateTitle}
              </h3>
              <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                <span
                  dir="ltr"
                  className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-xs font-bold text-emerald-700 tabular-nums"
                >
                  {newVersionLabel}
                </span>
                <span dir="ltr" className="font-mono text-[11px] text-slate-500 tabular-nums">
                  (v{availableUpdate.currentVersion})
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={dismissLoginUpdatePrompt}
            aria-label={t.closeBtn}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-3 text-xs text-slate-600 leading-relaxed">
          {t.set.loginUpdateDesc}
        </p>

        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={dismissLoginUpdatePrompt}
            className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {t.set.laterBtn}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleUpdateNow}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 shadow-xs disabled:opacity-60 transition-colors cursor-pointer"
          >
            {busy ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ArrowDownToLine className="h-3.5 w-3.5" />
            )}
            <span>
              {busy
                ? canApplyDirectly
                  ? t.set.applyingUpdate
                  : t.set.downloadingUpdate
                : t.set.updateNowBtn}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
