import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Database, Server, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type {
  DatabaseConfigureResponse,
  DatabaseEngine,
  DatabaseStatusResponse,
  PostgresTestResponse,
} from '../types/omnipos';

interface DatabaseConfigModalProps {
  open: boolean;
  onClose: () => void;
  onConfigured?: () => Promise<void> | void;
}

export const DatabaseConfigModal: React.FC<DatabaseConfigModalProps> = ({
  open,
  onClose,
  onConfigured,
}) => {
  const { t, lang, refreshSystemStatus, refreshActiveSession, refreshSettings, notify } = useApp();

  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const [status, setStatus] = useState<DatabaseStatusResponse | null>(null);
  const [engine, setEngine] = useState<DatabaseEngine>('sqlite');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5432');
  const [database, setDatabase] = useState('omnipos');
  const [user, setUser] = useState('postgres');
  const [password, setPassword] = useState('');
  const [hasSavedPassword, setHasSavedPassword] = useState(false);
  const [ssl, setSsl] = useState(false);
  const [createDbIfMissing, setCreateDbIfMissing] = useState(true);
  const [migrateData, setMigrateData] = useState(true);

  const [testResult, setTestResult] = useState<PostgresTestResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setErrorMessage(null);
    setTestResult(null);
    setPassword('');
    apiRequest<DatabaseStatusResponse>('/database/config')
      .then((res) => {
        if (!active) return;
        setStatus(res);
        setEngine(res.config.engine);
        setHost(res.config.postgres.host || '127.0.0.1');
        setPort(String(res.config.postgres.port || 5432));
        setDatabase(res.config.postgres.database || 'omnipos');
        setUser(res.config.postgres.user || 'postgres');
        setHasSavedPassword(Boolean(res.config.postgres.hasPassword));
        setSsl(Boolean(res.config.postgres.ssl));
        setMigrateData(res.activeEngine === 'sqlite');
      })
      .catch((err) => {
        if (active) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to load database config');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  if (!open) return null;

  const isLocked = Boolean(status?.isPostgresEnvForced);

  const handleTest = async () => {
    setTesting(true);
    setErrorMessage(null);
    setTestResult(null);
    try {
      const res = await apiRequest<PostgresTestResponse>('/database/test', {
        method: 'POST',
        body: JSON.stringify({
          host: host.trim(),
          port: Number.parseInt(port, 10) || 5432,
          database: database.trim(),
          user: user.trim(),
          password,
          ssl,
          createDatabaseIfMissing: createDbIfMissing,
        }),
      });
      setTestResult(res);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Connection test failed');
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLocked) return;
    setSaving(true);
    setErrorMessage(null);
    try {
      const res = await apiRequest<DatabaseConfigureResponse>('/database/configure', {
        method: 'POST',
        body: JSON.stringify({
          engine,
          migrateData: engine === 'postgres' && status?.activeEngine === 'sqlite' ? migrateData : false,
          postgres:
            engine === 'postgres'
              ? {
                  host: host.trim(),
                  port: Number.parseInt(port, 10) || 5432,
                  database: database.trim(),
                  user: user.trim(),
                  password,
                  ssl,
                  createDatabaseIfMissing: createDbIfMissing,
                }
              : undefined,
        }),
      });

      if (res.activeEngine === 'postgres') {
        const totalRows = res.migrationCounts
          ? Object.values(res.migrationCounts).reduce((a, b) => a + b, 0)
          : 0;
        notify(
          'success',
          res.migrated
            ? `${t.database.switchSuccessPg} (${t.database.migrationDone}: ${totalRows})`
            : t.database.switchSuccessPg
        );
      } else {
        notify('success', t.database.switchSuccessSqlite);
      }

      await refreshSystemStatus();
      await Promise.all([refreshSettings(), refreshActiveSession()]);
      if (onConfigured) {
        await onConfigured();
      }
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to configure database');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 overflow-y-auto"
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
        className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden my-6"
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
          <div className="flex items-center gap-2.5">
            <Database className="h-5 w-5 text-[#174A83]" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">{t.database.title}</h2>
              <p className="text-xs text-slate-500">{t.database.subtitle}</p>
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

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {loading && !status ? (
            <div className="py-8 text-center text-xs text-slate-500">{t.loading}</div>
          ) : (
            <>
              {isLocked && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs font-medium text-amber-900 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{t.database.envLockedWarning}</span>
                </div>
              )}

              {status?.dbStartupError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    {t.database.fallbackWarning} {status.dbStartupError}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() => setEngine('postgres')}
                  className={`text-start rounded-xl border p-3.5 transition-all cursor-pointer disabled:opacity-60 ${
                    engine === 'postgres'
                      ? 'border-[#174A83] bg-[#EAF2FC]/70 ring-2 ring-[#174A83]/20'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-900">
                    <span className="inline-flex items-center gap-2">
                      <Server className="h-4 w-4 text-[#174A83]" />
                      <span>{t.database.postgresName}</span>
                    </span>
                    {status?.activeEngine === 'postgres' && (
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                        {t.active}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                    {t.database.postgresDesc}
                  </p>
                </button>

                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() => setEngine('sqlite')}
                  className={`text-start rounded-xl border p-3.5 transition-all cursor-pointer disabled:opacity-60 ${
                    engine === 'sqlite'
                      ? 'border-[#174A83] bg-[#EAF2FC]/70 ring-2 ring-[#174A83]/20'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-900">
                    <span className="inline-flex items-center gap-2">
                      <Database className="h-4 w-4 text-slate-700" />
                      <span>{t.database.sqliteName}</span>
                    </span>
                    {status?.activeEngine === 'sqlite' && (
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                        {t.active}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                    {t.database.sqliteDesc}
                  </p>
                </button>
              </div>

              {engine === 'postgres' && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        {t.database.hostLabel}
                      </label>
                      <input
                        type="text"
                        dir="ltr"
                        disabled={isLocked}
                        value={host}
                        onChange={(e) => setHost(e.target.value)}
                        placeholder="127.0.0.1"
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        {t.database.portLabel}
                      </label>
                      <input
                        type="number"
                        dir="ltr"
                        disabled={isLocked}
                        value={port}
                        onChange={(e) => setPort(e.target.value)}
                        placeholder="5432"
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        {t.database.databaseLabel}
                      </label>
                      <input
                        type="text"
                        dir="ltr"
                        disabled={isLocked}
                        value={database}
                        onChange={(e) => setDatabase(e.target.value)}
                        placeholder="omnipos"
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        {t.database.userLabel}
                      </label>
                      <input
                        type="text"
                        dir="ltr"
                        disabled={isLocked}
                        value={user}
                        onChange={(e) => setUser(e.target.value)}
                        placeholder="postgres"
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      {t.database.passwordLabel}
                    </label>
                    <input
                      type="password"
                      dir="ltr"
                      disabled={isLocked}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={
                        hasSavedPassword ? t.database.passwordKeepPlaceholder : '••••••••'
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm"
                    />
                  </div>

                  <div className="space-y-2 pt-1">
                    <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={isLocked}
                        checked={createDbIfMissing}
                        onChange={(e) => setCreateDbIfMissing(e.target.checked)}
                        className="rounded border-slate-300 text-emerald-600"
                      />
                      <span>{t.database.autoCreateDbLabel}</span>
                    </label>

                    {status?.activeEngine === 'sqlite' && (
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={isLocked}
                          checked={migrateData}
                          onChange={(e) => setMigrateData(e.target.checked)}
                          className="rounded border-slate-300 text-emerald-600"
                        />
                        <span>{t.database.migrateSqliteLabel}</span>
                      </label>
                    )}

                    <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={isLocked}
                        checked={ssl}
                        onChange={(e) => setSsl(e.target.checked)}
                        className="rounded border-slate-300 text-emerald-600"
                      />
                      <span>{t.database.sslLabel}</span>
                    </label>
                  </div>
                </div>
              )}

              {testResult && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 space-y-1">
                  <div className="flex items-center gap-2 font-bold">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
                    <span>{t.database.testOk}</span>
                  </div>
                  <div className="font-mono text-[11px]">{testResult.serverVersion}</div>
                  {testResult.databaseCreated && (
                    <div className="text-[11px] font-semibold text-emerald-700">
                      • {t.database.dbCreatedBadge}
                    </div>
                  )}
                  <div className="text-[11px]">
                    {t.database.existingDataLabel}: {testResult.existingUsersCount}{' '}
                    {t.database.usersCountLabel} · {testResult.existingProductsCount}{' '}
                    {t.database.productsCountLabel}
                  </div>
                </div>
              )}

              {errorMessage && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          {engine === 'postgres' ? (
            <button
              type="button"
              disabled={testing || saving || loading}
              onClick={handleTest}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
            >
              {testing ? t.database.testing : t.database.testBtn}
            </button>
          ) : (
            <span />
          )}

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
              disabled={saving || testing || loading || isLocked}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
            >
              {saving ? t.database.applying : t.database.applyBtn}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
