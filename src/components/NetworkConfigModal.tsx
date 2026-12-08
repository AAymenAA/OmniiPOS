import React, { useEffect, useState } from 'react';
import { CheckCircle2, Monitor, Network, Server, WifiOff, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { DatabaseEngine, NetworkConnectionMode } from '../types/omnipos';
import { normalizeServerUrl, sanitizeTerminalId, sanitizeTerminalName } from '../utils/networkConfig';

interface NetworkConfigModalProps {
  open: boolean;
  onClose: () => void;
}

export const NetworkConfigModal: React.FC<NetworkConfigModalProps> = ({ open, onClose }) => {
  const { t, lang, networkConfig, updateNetworkConfig, refreshSystemStatus, notify } = useApp();
  const [mode, setMode] = useState<NetworkConnectionMode>(networkConfig.mode);
  const [serverUrl, setServerUrl] = useState(networkConfig.serverUrl);
  const [terminalId, setTerminalId] = useState(networkConfig.terminalId);
  const [terminalName, setTerminalName] = useState(networkConfig.terminalName);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    dbEngine?: DatabaseEngine;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(networkConfig.mode);
    setServerUrl(networkConfig.serverUrl || 'http://192.168.1.50:3000');
    setTerminalId(networkConfig.terminalId);
    setTerminalName(networkConfig.terminalName);
    setTestResult(null);
  }, [open, networkConfig]);

  if (!open) return null;

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const base = mode === 'client' ? normalizeServerUrl(serverUrl) : '';
      if (mode === 'client' && !base) {
        setTestResult({ ok: false, message: t.network.connectionFailed });
        return;
      }
      const res = await fetch(`${base}/api/health`, {
        headers: {
          'X-Terminal-Id': sanitizeTerminalId(terminalId),
          'X-Terminal-Name': encodeURIComponent(sanitizeTerminalName(terminalName)),
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        ok?: boolean;
        dbEngine?: DatabaseEngine;
        onlineTerminals?: string[];
      };
      if (!json?.ok) {
        throw new Error('Invalid health response');
      }
      setTestResult({
        ok: true,
        dbEngine: json.dbEngine,
        message: `${t.network.connectionOk}${json.dbEngine ? ` (${json.dbEngine.toUpperCase()})` : ''}`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: `${t.network.connectionFailed}: ${err instanceof Error ? err.message : ''}`,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'client' && !normalizeServerUrl(serverUrl)) {
      notify('error', `${t.validation.requiredField}: ${t.network.serverUrlLabel}`);
      return;
    }
    setSaving(true);
    try {
      const modeChanged = mode !== networkConfig.mode;
      await updateNetworkConfig({
        mode,
        serverUrl: mode === 'client' ? normalizeServerUrl(serverUrl) : '',
        terminalId: sanitizeTerminalId(terminalId),
        terminalName: sanitizeTerminalName(terminalName),
      });
      notify('success', t.network.savedSuccess);
      await refreshSystemStatus();
      if (modeChanged && window.omniposDesktop?.relaunchApp) {
        await window.omniposDesktop.relaunchApp();
        return;
      }
      onClose();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.network.connectionFailed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        noValidate
        onSubmit={handleSave}
        dir={lang === 'ar' ? 'rtl' : 'ltr'}
        className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
          <div className="flex items-center gap-2.5">
            <Network className="h-5 w-5 text-[#174A83]" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">{t.network.title}</h2>
              <p className="text-xs text-slate-500">{t.network.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeBtn}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-2">
              {t.network.modeLabel}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setMode('server')}
                className={`text-start rounded-xl border p-3.5 transition-all cursor-pointer ${
                  mode === 'server'
                    ? 'border-[#174A83] bg-[#EAF2FC]/70 ring-2 ring-[#174A83]/20'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  <Server className="h-4 w-4 text-[#174A83]" />
                  <span>{t.network.serverMode}</span>
                </div>
                <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                  {t.network.serverModeDesc}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setMode('client')}
                className={`text-start rounded-xl border p-3.5 transition-all cursor-pointer ${
                  mode === 'client'
                    ? 'border-[#174A83] bg-[#EAF2FC]/70 ring-2 ring-[#174A83]/20'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  <Monitor className="h-4 w-4 text-emerald-600" />
                  <span>{t.network.clientMode}</span>
                </div>
                <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                  {t.network.clientModeDesc}
                </p>
              </button>
            </div>
          </div>

          {mode === 'client' && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {t.network.serverUrlLabel}
              </label>
              <input
                type="url"
                dir="ltr"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder={t.network.serverUrlPlaceholder}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {t.network.terminalIdLabel}
              </label>
              <input
                type="text"
                dir="ltr"
                value={terminalId}
                onChange={(e) => setTerminalId(e.target.value)}
                placeholder={t.network.terminalIdPlaceholder}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {t.network.terminalNameLabel}
              </label>
              <input
                type="text"
                value={terminalName}
                onChange={(e) => setTerminalName(e.target.value)}
                placeholder={t.network.terminalNamePlaceholder}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {testResult && (
            <div
              className={`rounded-lg border px-3 py-2.5 text-xs font-medium flex items-center gap-2 ${
                testResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <WifiOff className="h-4 w-4 shrink-0" />
              )}
              <span>{testResult.message}</span>
            </div>
          )}

          {window.omniposDesktop?.isElectron && mode !== networkConfig.mode && (
            <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              {t.network.relaunchHint}
            </p>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={testing || saving}
            onClick={handleTest}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
          >
            {testing ? t.database.testing : t.network.testConnectionBtn}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              {t.cancelBtn}
            </button>
            <button
              type="submit"
              disabled={saving || testing}
              className="rounded-lg bg-[#102D55] px-4 py-2 text-xs font-semibold text-white hover:bg-[#174A83] disabled:opacity-50 cursor-pointer"
            >
              {saving ? t.loading : t.network.saveAndReload}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
