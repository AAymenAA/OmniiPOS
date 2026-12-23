import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Award,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Edit3,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Network,
  Plus,
  Power,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unplug,
  UserCog,
  WifiOff,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  companyAdminRequest,
  getCompanyAdminToken,
  setCompanyAdminAuthExpiredHandler,
  setCompanyAdminToken,
} from '../services/api';
import type {
  CompanyAdminOverview,
  CompanyAdminStatusResponse,
  CompanyAdminUser,
  DatabaseConfigureResponse,
  DatabaseEngine,
  LicenseStatusResponse,
  NetworkConnectionMode,
  PostgresTestResponse,
  ServerNodeConfig,
  TerminalInfo,
  User,
} from '../types/omnipos';
import { formatDateTime } from '../utils/format';
import {
  normalizeServerUrl,
  sanitizeTerminalId,
  sanitizeTerminalName,
} from '../utils/networkConfig';

type ConsoleTab = 'server' | 'devices' | 'license' | 'database' | 'security';

interface CompanyAdminPortalProps {
  onExit: () => void;
}

export const CompanyAdminPortal: React.FC<CompanyAdminPortalProps> = ({ onExit }) => {
  const {
    lang,
    setLang,
    t,
    networkConfig,
    updateNetworkConfig,
    refreshSystemStatus,
    notify,
    confirmAction,
  } = useApp();

  const isRtl = lang === 'ar';
  const ca = t.companyAdmin;

  const [checkingStatus, setCheckingStatus] = useState(true);
  const [status, setStatus] = useState<CompanyAdminStatusResponse | null>(null);
  const [adminUser, setAdminUser] = useState<CompanyAdminUser | null>(null);
  const [activeTab, setActiveTab] = useState<ConsoleTab>('server');

  // Auth / Claim form states
  const [authUsername, setAuthUsername] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showAuthPassword, setShowAuthPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Overview state
  const [overview, setOverview] = useState<CompanyAdminOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  // Global Server PC config form
  const [serverForm, setServerForm] = useState<ServerNodeConfig>({
    nodeRole: 'server',
    publicServerIp: '',
    bindHost: '0.0.0.0',
    port: 3000,
    targetServerUrl: '',
    notes: '',
    updatedAt: '',
  });
  const [savingServerForm, setSavingServerForm] = useState(false);

  // Local Workstation Connection config form
  const [localMode, setLocalMode] = useState<NetworkConnectionMode>(networkConfig.mode);
  const [localServerUrl, setLocalServerUrl] = useState(networkConfig.serverUrl);
  const [localTerminalId, setLocalTerminalId] = useState(networkConfig.terminalId);
  const [localTerminalName, setLocalTerminalName] = useState(networkConfig.terminalName);
  const [testingConnection, setTestingConnection] = useState(false);
  const [savingLocalNetwork, setSavingLocalNetwork] = useState(false);
  const [connectionTestResult, setConnectionTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Device modal state (Add / Edit)
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<TerminalInfo | null>(null);
  const [deviceCode, setDeviceCode] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [deviceIp, setDeviceIp] = useState('');
  const [deviceRole, setDeviceRole] = useState<'server' | 'client'>('client');
  const [deviceActive, setDeviceActive] = useState(true);
  const [savingDevice, setSavingDevice] = useState(false);
  const [deviceBusyId, setDeviceBusyId] = useState<number | null>(null);

  // Database Engine form state
  const [dbEngine, setDbEngine] = useState<DatabaseEngine>('sqlite');
  const [pgHost, setPgHost] = useState('127.0.0.1');
  const [pgPort, setPgPort] = useState('5432');
  const [pgDatabase, setPgDatabase] = useState('omnipos');
  const [pgUser, setPgUser] = useState('postgres');
  const [pgPassword, setPgPassword] = useState('');
  const [pgSsl, setPgSsl] = useState(false);
  const [createDbIfMissing, setCreateDbIfMissing] = useState(true);
  const [migrateData, setMigrateData] = useState(true);
  const [testingDb, setTestingDb] = useState(false);
  const [savingDb, setSavingDb] = useState(false);
  const [dbTestResult, setDbTestResult] = useState<PostgresTestResponse | null>(null);
  const [dbError, setDbError] = useState<string | null>(null);

  // Change password form state
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmNewPwd, setConfirmNewPwd] = useState('');
  const [changingPwd, setChangingPwd] = useState(false);

  // Store Admin password access / reset state
  const [resetTargetAdmin, setResetTargetAdmin] = useState<User | null>(null);
  const [storeAdminNewPwd, setStoreAdminNewPwd] = useState('');
  const [showStoreAdminPwd, setShowStoreAdminPwd] = useState(true);
  const [reactivateStoreAdmin, setReactivateStoreAdmin] = useState(true);
  const [resettingStoreAdmin, setResettingStoreAdmin] = useState(false);
  const [lastResetCreds, setLastResetCreds] = useState<{
    username: string;
    fullName: string;
    password: string;
  } | null>(null);
  const [copiedStorePwd, setCopiedStorePwd] = useState(false);

  // License management state
  const [activateKeyInput, setActivateKeyInput] = useState('');
  const [activatingKey, setActivatingKey] = useState(false);
  const [copiedLicenseText, setCopiedLicenseText] = useState<string | null>(null);

  const loadStatusAndSession = useCallback(async () => {
    setCheckingStatus(true);
    try {
      const st = await companyAdminRequest<CompanyAdminStatusResponse>('/status');
      setStatus(st);
      if (!st.needsClaim && getCompanyAdminToken()) {
        try {
          const me = await companyAdminRequest<{ admin: CompanyAdminUser }>('/me');
          setAdminUser(me.admin);
        } catch {
          setCompanyAdminToken(null);
          setAdminUser(null);
        }
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Unable to reach OmniPOS server');
    } finally {
      setCheckingStatus(false);
    }
  }, [notify]);

  const loadOverview = useCallback(async () => {
    if (!getCompanyAdminToken()) return;
    setLoadingOverview(true);
    try {
      const data = await companyAdminRequest<CompanyAdminOverview>('/overview');
      setOverview(data);
      setServerForm(data.serverConfig);

      setDbEngine(data.database.config.engine);
      setPgHost(data.database.config.postgres.host || '127.0.0.1');
      setPgPort(String(data.database.config.postgres.port || 5432));
      setPgDatabase(data.database.config.postgres.database || 'omnipos');
      setPgUser(data.database.config.postgres.user || 'postgres');
      setPgSsl(Boolean(data.database.config.postgres.ssl));
      setMigrateData(data.database.activeEngine === 'sqlite');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load admin overview');
    } finally {
      setLoadingOverview(false);
    }
  }, [notify]);

  useEffect(() => {
    setCompanyAdminAuthExpiredHandler(() => {
      setAdminUser(null);
      setOverview(null);
      setAuthPassword('');
    });
    return () => setCompanyAdminAuthExpiredHandler(null);
  }, []);

  useEffect(() => {
    void loadStatusAndSession();
  }, [loadStatusAndSession]);

  useEffect(() => {
    if (adminUser) {
      void loadOverview();
    }
  }, [adminUser, loadOverview]);

  useEffect(() => {
    setLocalMode(networkConfig.mode);
    setLocalServerUrl(networkConfig.serverUrl || overview?.serverConfig.targetServerUrl || 'http://192.168.1.50:3000');
    setLocalTerminalId(networkConfig.terminalId);
    setLocalTerminalName(networkConfig.terminalName);
  }, [networkConfig, overview?.serverConfig.targetServerUrl]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUser = authUsername.trim();
    if (cleanUser.length < 3) {
      notify('error', `${ca.usernameLabel}: ${t.validation.minLength} (3)`);
      return;
    }
    if (status?.needsClaim) {
      if (authPassword.length < 8) {
        notify('error', ca.minPasswordErr);
        return;
      }
      if (authPassword !== confirmPassword) {
        notify('error', ca.passwordMismatch);
        return;
      }
    } else if (!authPassword) {
      notify('error', `${t.validation.requiredField}: ${ca.passwordLabel}`);
      return;
    }

    setAuthSubmitting(true);
    try {
      const endpoint = status?.needsClaim ? '/claim' : '/login';
      const res = await companyAdminRequest<{ token: string; admin: CompanyAdminUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ username: cleanUser, password: authPassword }),
      });
      setCompanyAdminToken(res.token);
      setAdminUser(res.admin);
      setAuthPassword('');
      setConfirmPassword('');
      setStatus((prev) => (prev ? { ...prev, needsClaim: false } : prev));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = () => {
    setCompanyAdminToken(null);
    setAdminUser(null);
    setOverview(null);
    setAuthPassword('');
    setLastResetCreds(null);
    setResetTargetAdmin(null);
  };

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      window.setTimeout(() => setCopiedUrl((c) => (c === url ? null : c)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSaveServerConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingServerForm(true);
    try {
      const updated = await companyAdminRequest<ServerNodeConfig>('/server-config', {
        method: 'PUT',
        body: JSON.stringify(serverForm),
      });
      setServerForm(updated);
      notify('success', ca.serverConfigSaved);
      await loadOverview();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save server config');
    } finally {
      setSavingServerForm(false);
    }
  };

  const handleTestLocalConnection = async () => {
    setTestingConnection(true);
    setConnectionTestResult(null);
    try {
      const base = localMode === 'client' ? normalizeServerUrl(localServerUrl) : '';
      if (localMode === 'client' && !base) {
        setConnectionTestResult({ ok: false, message: t.network.connectionFailed });
        return;
      }
      const res = await fetch(`${base}/api/health`, {
        headers: {
          'X-Terminal-Id': sanitizeTerminalId(localTerminalId),
          'X-Terminal-Name': encodeURIComponent(sanitizeTerminalName(localTerminalName)),
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { ok?: boolean; dbEngine?: string; nodeRole?: string };
      if (!json?.ok) throw new Error('Invalid health payload');
      setConnectionTestResult({
        ok: true,
        message: `${t.network.connectionOk}${json.dbEngine ? ` (${json.dbEngine.toUpperCase()})` : ''}`,
      });
    } catch (err) {
      setConnectionTestResult({
        ok: false,
        message: `${t.network.connectionFailed}: ${err instanceof Error ? err.message : ''}`,
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const handleSaveLocalWorkstation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (localMode === 'client' && !normalizeServerUrl(localServerUrl)) {
      notify('error', `${t.validation.requiredField}: ${t.network.serverUrlLabel}`);
      return;
    }
    setSavingLocalNetwork(true);
    try {
      const modeChanged = localMode !== networkConfig.mode;
      await updateNetworkConfig({
        mode: localMode,
        serverUrl: localMode === 'client' ? normalizeServerUrl(localServerUrl) : '',
        terminalId: sanitizeTerminalId(localTerminalId),
        terminalName: sanitizeTerminalName(localTerminalName),
      });
      notify('success', t.network.savedSuccess);
      await refreshSystemStatus();
      if (modeChanged && window.omniposDesktop?.relaunchApp) {
        await window.omniposDesktop.relaunchApp();
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.network.connectionFailed);
    } finally {
      setSavingLocalNetwork(false);
    }
  };

  const openAddDeviceModal = () => {
    setEditingDevice(null);
    setDeviceCode('');
    setDeviceName('');
    setDeviceIp('');
    setDeviceRole('client');
    setDeviceActive(true);
    setDeviceModalOpen(true);
  };

  const openEditDeviceModal = (term: TerminalInfo) => {
    setEditingDevice(term);
    setDeviceCode(term.terminal_code);
    setDeviceName(term.name);
    setDeviceIp(term.ip_address || '');
    setDeviceRole(term.device_role === 'server' ? 'server' : 'client');
    setDeviceActive(term.is_active === 1);
    setDeviceModalOpen(true);
  };

  const handleSaveDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDevice && deviceCode.trim().length < 2) {
      notify('error', `${t.network.terminalIdLabel}: ${t.validation.minLength} (2)`);
      return;
    }
    if (!deviceName.trim()) {
      notify('error', `${t.validation.requiredField}: ${t.network.terminalNameLabel}`);
      return;
    }
    setSavingDevice(true);
    try {
      if (editingDevice) {
        await companyAdminRequest<TerminalInfo>(`/terminals/${editingDevice.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: deviceName.trim(),
            ip_address: deviceIp.trim() || null,
            device_role: deviceRole,
            is_active: deviceActive ? 1 : 0,
          }),
        });
      } else {
        await companyAdminRequest<TerminalInfo>('/terminals', {
          method: 'POST',
          body: JSON.stringify({
            terminal_code: deviceCode.trim(),
            name: deviceName.trim(),
            ip_address: deviceIp.trim() || null,
            device_role: deviceRole,
            is_active: deviceActive ? 1 : 0,
          }),
        });
      }
      notify('success', ca.deviceSaved);
      setDeviceModalOpen(false);
      await Promise.all([loadOverview(), refreshSystemStatus()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save device');
    } finally {
      setSavingDevice(false);
    }
  };

  const handleToggleDevice = async (term: TerminalInfo) => {
    setDeviceBusyId(term.id);
    try {
      await companyAdminRequest<TerminalInfo>(`/terminals/${term.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: term.is_active === 1 ? 0 : 1 }),
      });
      await Promise.all([loadOverview(), refreshSystemStatus()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update device');
    } finally {
      setDeviceBusyId(null);
    }
  };

  const handleDisconnectDevice = async (term: TerminalInfo) => {
    setDeviceBusyId(term.id);
    try {
      await companyAdminRequest(`/terminals/${term.id}/disconnect`, { method: 'POST' });
      notify('success', ca.disconnectedSuccess);
      await loadOverview();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to disconnect device');
    } finally {
      setDeviceBusyId(null);
    }
  };

  const handleDeleteDevice = (term: TerminalInfo) => {
    confirmAction({
      title: ca.deleteDeviceBtn,
      message: `${ca.deleteDeviceConfirm} (${term.terminal_code} — ${term.name})`,
      onConfirm: async () => {
        setDeviceBusyId(term.id);
        try {
          await companyAdminRequest(`/terminals/${term.id}`, { method: 'DELETE' });
          notify('success', ca.deviceDeleted);
          await Promise.all([loadOverview(), refreshSystemStatus()]);
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Failed to delete device');
        } finally {
          setDeviceBusyId(null);
        }
      },
    });
  };

  const handleTestPostgres = async () => {
    setTestingDb(true);
    setDbError(null);
    setDbTestResult(null);
    try {
      const res = await companyAdminRequest<PostgresTestResponse>('/database/test', {
        method: 'POST',
        body: JSON.stringify({
          host: pgHost.trim(),
          port: Number.parseInt(pgPort, 10) || 5432,
          database: pgDatabase.trim(),
          user: pgUser.trim(),
          password: pgPassword,
          ssl: pgSsl,
          createDatabaseIfMissing: createDbIfMissing,
        }),
      });
      setDbTestResult(res);
    } catch (err) {
      setDbError(err instanceof Error ? err.message : 'PostgreSQL test failed');
    } finally {
      setTestingDb(false);
    }
  };

  const handleSaveDatabase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (overview?.database.isPostgresEnvForced) return;
    setSavingDb(true);
    setDbError(null);
    try {
      const res = await companyAdminRequest<DatabaseConfigureResponse>('/database/configure', {
        method: 'POST',
        body: JSON.stringify({
          engine: dbEngine,
          migrateData:
            dbEngine === 'postgres' && overview?.database.activeEngine === 'sqlite' ? migrateData : false,
          postgres:
            dbEngine === 'postgres'
              ? {
                  host: pgHost.trim(),
                  port: Number.parseInt(pgPort, 10) || 5432,
                  database: pgDatabase.trim(),
                  user: pgUser.trim(),
                  password: pgPassword,
                  ssl: pgSsl,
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
      setPgPassword('');
      await Promise.all([loadOverview(), refreshSystemStatus()]);
    } catch (err) {
      setDbError(err instanceof Error ? err.message : 'Failed to configure database');
    } finally {
      setSavingDb(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPwd) {
      notify('error', `${t.validation.requiredField}: ${ca.currentPasswordLabel}`);
      return;
    }
    if (newPwd.length < 8) {
      notify('error', ca.minPasswordErr);
      return;
    }
    if (newPwd !== confirmNewPwd) {
      notify('error', ca.passwordMismatch);
      return;
    }
    setChangingPwd(true);
    try {
      await companyAdminRequest('/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: currentPwd, newPassword: newPwd }),
      });
      setCurrentPwd('');
      setNewPwd('');
      setConfirmNewPwd('');
      notify('success', ca.passwordUpdated);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setChangingPwd(false);
    }
  };

  const generateSecureStorePassword = () => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#';
    const bytes = new Uint32Array(12);
    window.crypto.getRandomValues(bytes);
    let generated = '';
    for (let i = 0; i < bytes.length; i += 1) {
      generated += alphabet[bytes[i] % alphabet.length];
    }
    setStoreAdminNewPwd(generated);
    setShowStoreAdminPwd(true);
  };

  const openResetStoreAdminModal = (storeAdmin: User) => {
    setResetTargetAdmin(storeAdmin);
    setStoreAdminNewPwd('');
    setShowStoreAdminPwd(true);
    setReactivateStoreAdmin(storeAdmin.is_active === 0);
  };

  const handleResetStoreAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTargetAdmin) return;
    if (storeAdminNewPwd.length < 6) {
      notify('error', ca.storeAdminMinPwdErr);
      return;
    }
    setResettingStoreAdmin(true);
    try {
      const targetUsername = resetTargetAdmin.username;
      const targetFullName = resetTargetAdmin.full_name;
      const nextPwd = storeAdminNewPwd;
      await companyAdminRequest<{ user: User }>(`/store-admins/${resetTargetAdmin.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({
          newPassword: nextPwd,
          reactivate: reactivateStoreAdmin,
        }),
      });
      setLastResetCreds({
        username: targetUsername,
        fullName: targetFullName,
        password: nextPwd,
      });
      setCopiedStorePwd(false);
      setResetTargetAdmin(null);
      setStoreAdminNewPwd('');
      notify('success', ca.storeAdminPasswordSaved);
      await loadOverview();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to reset store admin password');
    } finally {
      setResettingStoreAdmin(false);
    }
  };

  const handleCopyStoreAdminPassword = async (pwd: string) => {
    try {
      await navigator.clipboard.writeText(pwd);
      setCopiedStorePwd(true);
      window.setTimeout(() => setCopiedStorePwd(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyLicenseText = async (tag: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedLicenseText(tag);
      window.setTimeout(() => setCopiedLicenseText((prev) => (prev === tag ? null : prev)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleActivateLicenseKey = async (keyOverride?: string) => {
    const key = (keyOverride ?? activateKeyInput).trim();
    if (!key) {
      notify('error', `${t.validation.requiredField}: ${ca.license.activationKeyLabel}`);
      return;
    }
    setActivatingKey(true);
    try {
      await companyAdminRequest<LicenseStatusResponse>('/license/activate', {
        method: 'POST',
        body: JSON.stringify({ activationKey: key }),
      });
      if (!keyOverride) {
        setActivateKeyInput('');
      }
      notify('success', ca.license.activateSuccess);
      await Promise.all([loadOverview(), refreshSystemStatus()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to activate license');
    } finally {
      setActivatingKey(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Unauthenticated View: Company Admin Claim or Sign-In
  // ---------------------------------------------------------------------------
  if (!adminUser) {
    return (
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between select-text"
      >
        <header
          dir="ltr"
          className="w-full max-w-6xl mx-auto px-4 sm:px-8 pt-5 pb-3 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3">
            <img
              src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
              alt="OmniPOS"
              className="h-12 w-auto object-contain drop-shadow-[0_0_8px_rgba(255,255,255,0.28)]"
            />
            <div>
              <div className="text-sm font-extrabold tracking-tight text-white">OmniPOS</div>
              <div className="text-[11px] font-medium text-emerald-400">Company Admin Console</div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLang(isRtl ? 'fr' : 'ar')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <Globe className="h-3.5 w-3.5 text-emerald-400" />
              <span>{isRtl ? 'Français' : 'العربية'}</span>
            </button>
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{ca.returnToPos}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 py-8">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 shadow-2xl p-6 sm:p-8 space-y-6">
            {checkingStatus ? (
              <div className="py-10 text-center text-sm text-slate-400">{t.loading}</div>
            ) : (
              <>
                <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-5">
                  <div>
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300 mb-2">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>{status?.envManaged ? ca.envManagedBadge : 'OmniPOS System'}</span>
                    </span>
                    <h1 className="text-xl font-bold text-white">
                      {status?.needsClaim ? ca.claimTitle : ca.signInTitle}
                    </h1>
                    <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                      {status?.needsClaim ? ca.claimSubtitle : ca.signInSubtitle}
                    </p>
                  </div>
                  <div className="h-11 w-11 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0">
                    <KeyRound className="h-5 w-5 text-emerald-400" />
                  </div>
                </div>

                <form noValidate onSubmit={handleAuthSubmit} className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      {ca.usernameLabel}
                    </label>
                    <input
                      type="text"
                      required
                      autoFocus
                      dir="ltr"
                      value={authUsername}
                      onChange={(e) => setAuthUsername(e.target.value)}
                      placeholder="companyadmin"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm font-mono text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      {ca.passwordLabel}
                    </label>
                    <div className="relative">
                      <input
                        type={showAuthPassword ? 'text' : 'password'}
                        required
                        dir="ltr"
                        value={authPassword}
                        onChange={(e) => setAuthPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full rounded-xl border border-slate-700 bg-slate-950 ps-3.5 pe-10 py-2.5 text-sm font-mono text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowAuthPassword((v) => !v)}
                        className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        {showAuthPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  {status?.needsClaim && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        {ca.confirmPasswordLabel}
                      </label>
                      <input
                        type={showAuthPassword ? 'text' : 'password'}
                        required
                        dir="ltr"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm font-mono text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-3 text-sm font-bold text-white disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <Lock className="h-4 w-4" />
                    <span>
                      {authSubmitting
                        ? t.loading
                        : status?.needsClaim
                          ? ca.claimBtn
                          : ca.loginBtn}
                    </span>
                  </button>
                </form>
              </>
            )}
          </div>
        </main>

        <footer className="py-3 text-center text-[11px] text-slate-500">
          OmniPOS Company Admin Control Plane · {networkConfig.terminalId}
        </footer>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Authenticated Standalone Company Admin Console
  // ---------------------------------------------------------------------------
  const isDbEnvLocked = Boolean(overview?.database.isPostgresEnvForced);

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="min-h-screen bg-slate-100 text-slate-900 flex flex-col select-text"
    >
      {/* Top Admin Header */}
      <header className="bg-slate-950 text-white border-b border-slate-800 px-4 sm:px-6 py-3 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
              alt="OmniPOS"
              className="h-10 w-auto object-contain shrink-0 drop-shadow-[0_0_6px_rgba(255,255,255,0.35)]"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-sm sm:text-base font-bold truncate">{ca.portalTitle}</h1>
                <span className="hidden sm:inline-flex items-center gap-1 rounded bg-emerald-500/20 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  <span>{adminUser.username}</span>
                </span>
              </div>
              <p className="text-[11px] text-slate-400 truncate">{ca.portalSubtitle}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loadingOverview}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{ca.refreshBtn}</span>
            </button>

            <button
              type="button"
              onClick={() => setLang(isRtl ? 'fr' : 'ar')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <Globe className="h-3.5 w-3.5 text-emerald-400" />
              <span>{isRtl ? 'Français' : 'العربية'}</span>
            </button>

            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <ArrowLeft className={`h-3.5 w-3.5 ${isRtl ? 'rotate-180' : ''}`} />
              <span>{ca.returnToPos}</span>
            </button>

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{ca.logoutBtn}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Overview KPI Row */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">{ca.summary.serverRole}</div>
            <div className="mt-1.5 flex items-center gap-2 text-base font-bold text-slate-900">
              {localMode === 'server' ? (
                <Server className="h-4 w-4 text-emerald-600" />
              ) : (
                <Monitor className="h-4 w-4 text-sky-600" />
              )}
              <span>{localMode === 'server' ? 'Server PC' : 'Client PC'}</span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">{ca.summary.activeDb}</div>
            <div className="mt-1.5 flex items-center gap-2 text-base font-bold text-slate-900">
              <Database className="h-4 w-4 text-indigo-600" />
              <span className="font-mono uppercase">
                {overview?.database.activeEngine === 'postgres' ? 'PostgreSQL' : 'SQLite'}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">{ca.summary.wsConnections}</div>
            <div className="mt-1.5 flex items-center gap-2 text-base font-bold text-slate-900 font-mono tabular-nums">
              <Activity className="h-4 w-4 text-emerald-600" />
              <span>{overview?.wsClients ?? 0}</span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">{ca.summary.deviceQuota}</div>
            <div
              dir="ltr"
              className={`mt-1.5 flex items-center gap-2 text-base font-bold font-mono tabular-nums ${
                overview?.license && overview.license.usedDevices >= overview.license.maxDevices
                  ? 'text-red-700'
                  : 'text-slate-900'
              }`}
            >
              <Network className="h-4 w-4 text-sky-600" />
              <span>
                {overview?.license
                  ? `${overview.license.usedDevices} / ${overview.license.maxDevices}`
                  : `${overview?.terminals.length ?? 0}`}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('license')}
            className="text-start rounded-xl border border-slate-200 bg-white p-4 hover:border-slate-300 hover:bg-slate-50/70 transition-colors cursor-pointer"
          >
            <div className="text-xs font-medium text-slate-500">{ca.summary.licenseStatus}</div>
            <div className="mt-1.5 flex items-center gap-2 text-sm font-bold text-slate-900 truncate">
              <Award
                className={`h-4 w-4 shrink-0 ${
                  overview?.license.isLicensed
                    ? 'text-emerald-600'
                    : overview?.license.isBlocked
                      ? 'text-red-600'
                      : 'text-sky-600'
                }`}
              />
              <span className="truncate">
                {!overview?.license
                  ? '—'
                  : overview.license.isLicensed
                    ? ca.license.permanentBadge
                    : overview.license.mode === 'trial'
                      ? ca.license.storeTrialBanner.replace(
                          '{days}',
                          String(overview.license.trialDaysRemaining)
                        )
                      : overview.license.mode === 'tampered'
                        ? ca.license.tamperedBadge
                        : ca.license.expiredBadge}
              </span>
            </div>
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
          {(
            [
              { key: 'server', label: ca.tabs.server, icon: Server },
              { key: 'devices', label: ca.tabs.devices, icon: Monitor },
              { key: 'license', label: ca.tabs.license, icon: Award },
              { key: 'database', label: ca.tabs.database, icon: Database },
              { key: 'security', label: ca.tabs.security, icon: ShieldCheck },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* TAB 1: SERVER & LAN CONFIGURATION */}
        {activeTab === 'server' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Local Workstation Role (This PC: Server PC vs Client PC) */}
            <form
              noValidate
              onSubmit={handleSaveLocalWorkstation}
              className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
            >
              <div className="border-b border-slate-100 pb-3">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Network className="h-4 w-4 text-sky-600" />
                  <span>{ca.workstationTitle}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">{ca.workstationDesc}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setLocalMode('server');
                    setServerForm((prev) => ({ ...prev, nodeRole: 'server' }));
                  }}
                  className={`text-start rounded-xl border p-3.5 transition-all cursor-pointer ${
                    localMode === 'server'
                      ? 'border-emerald-600 dark:border-emerald-500/60 bg-emerald-50/70 dark:bg-emerald-950/35 ring-2 ring-emerald-500/20'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                    <Server className="h-4 w-4 text-emerald-600" />
                    <span>{ca.serverPcLabel}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-600">{ca.serverPcDesc}</p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setLocalMode('client');
                    setServerForm((prev) => ({ ...prev, nodeRole: 'client' }));
                  }}
                  className={`text-start rounded-xl border p-3.5 transition-all cursor-pointer ${
                    localMode === 'client'
                      ? 'border-sky-600 dark:border-sky-500/60 bg-sky-50/70 dark:bg-sky-950/35 ring-2 ring-sky-500/20'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                    <Monitor className="h-4 w-4 text-sky-600" />
                    <span>{ca.clientPcLabel}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-600">{ca.clientPcDesc}</p>
                </button>
              </div>

              {localMode === 'client' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.network.serverUrlLabel}
                  </label>
                  <input
                    type="url"
                    dir="ltr"
                    value={localServerUrl}
                    onChange={(e) => setLocalServerUrl(e.target.value)}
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
                    value={localTerminalId}
                    onChange={(e) => setLocalTerminalId(e.target.value)}
                    placeholder="POS-02"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.network.terminalNameLabel}
                  </label>
                  <input
                    type="text"
                    value={localTerminalName}
                    onChange={(e) => setLocalTerminalName(e.target.value)}
                    placeholder="Caisse 2"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {connectionTestResult && (
                <div
                  className={`rounded-lg border px-3 py-2.5 text-xs font-medium flex items-center gap-2 ${
                    connectionTestResult.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-red-200 bg-red-50 text-red-700'
                  }`}
                >
                  {connectionTestResult.ok ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <WifiOff className="h-4 w-4 shrink-0" />
                  )}
                  <span>{connectionTestResult.message}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  disabled={testingConnection || savingLocalNetwork}
                  onClick={handleTestLocalConnection}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                >
                  {testingConnection ? t.database.testing : t.network.testConnectionBtn}
                </button>
                <button
                  type="submit"
                  disabled={savingLocalNetwork || testingConnection}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{savingLocalNetwork ? t.loading : t.network.saveAndReload}</span>
                </button>
              </div>
            </form>

            {/* Server PC Network Publishing Configuration */}
            <form
              noValidate
              onSubmit={handleSaveServerConfig}
              className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
            >
              <div className="border-b border-slate-100 pb-3">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Server className="h-4 w-4 text-emerald-600" />
                  <span>{ca.serverSectionTitle}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">{ca.serverSectionDesc}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {ca.publicServerIpLabel}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={serverForm.publicServerIp}
                    onChange={(e) => setServerForm({ ...serverForm, publicServerIp: e.target.value })}
                    placeholder={ca.publicServerIpPlaceholder}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {ca.portLabel}
                  </label>
                  <input
                    type="number"
                    dir="ltr"
                    min={1}
                    max={65535}
                    value={serverForm.port}
                    onChange={(e) =>
                      setServerForm({
                        ...serverForm,
                        port: Number.parseInt(e.target.value || '3000', 10) || 3000,
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {ca.bindHostLabel}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={serverForm.bindHost}
                    onChange={(e) => setServerForm({ ...serverForm, bindHost: e.target.value })}
                    placeholder="0.0.0.0"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {ca.targetServerUrlLabel}
                  </label>
                  <input
                    type="url"
                    dir="ltr"
                    value={serverForm.targetServerUrl}
                    onChange={(e) => setServerForm({ ...serverForm, targetServerUrl: e.target.value })}
                    placeholder="http://192.168.1.50:3000"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {ca.notesLabel}
                </label>
                <input
                  type="text"
                  value={serverForm.notes}
                  onChange={(e) => setServerForm({ ...serverForm, notes: e.target.value })}
                  placeholder={ca.notesPlaceholder}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>

              {overview && overview.networkInfo.urls.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="text-xs font-semibold text-slate-700">{ca.detectedLanTitle}</div>
                  <div className="space-y-1.5">
                    {overview.networkInfo.urls.map((entry) => (
                      <div
                        key={entry.url}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                            {entry.interfaceName}
                          </span>
                          <span dir="ltr" className="font-mono font-semibold text-slate-800 truncate">
                            {entry.url}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setServerForm((prev) => ({
                                ...prev,
                                publicServerIp: entry.address,
                                targetServerUrl: `http://${entry.address}:${prev.port || 3000}`,
                              }))
                            }
                            className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                          >
                            {ca.useIpBtn}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyUrl(entry.url)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            {copiedUrl === entry.url ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={savingServerForm}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{savingServerForm ? t.loading : ca.saveServerConfigBtn}</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* TAB 2: CONNECTED DEVICES & TERMINALS */}
        {activeTab === 'devices' && (
          <div className="space-y-6">
            {/* Live WS Sessions Strip */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Activity className="h-4 w-4 text-emerald-600" />
                  <span>{ca.liveClientsTitle}</span>
                </h2>
                <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-700">
                  {overview?.onlineClients.length ?? 0}
                </span>
              </div>

              {overview && overview.onlineClients.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {overview.onlineClients.map((client, idx) => (
                    <div
                      key={`${client.terminalId}-${client.userId}-${idx}`}
                      className="rounded-lg border border-emerald-200 dark:border-emerald-500/40 bg-emerald-50/40 dark:bg-emerald-950/30 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">{client.terminalName}</div>
                        <div className="font-mono text-[11px] text-slate-600">
                          {client.terminalId} · {client.username}
                        </div>
                      </div>
                      <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 shrink-0" />
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">{ca.noLiveClients}</p>
              )}
            </div>

            {/* Registered Devices Table */}
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Monitor className="h-4 w-4 text-slate-700" />
                  <h2 className="text-sm font-bold text-slate-900">{t.network.terminalsTitle}</h2>
                  {overview?.license && (
                    <span
                      dir="ltr"
                      className={`rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold ${
                        overview.license.usedDevices >= overview.license.maxDevices
                          ? 'border-red-200 bg-red-50 text-red-700'
                          : 'border-sky-200 bg-sky-50 text-sky-800'
                      }`}
                    >
                      {overview.license.usedDevices} / {overview.license.maxDevices}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={openAddDeviceModal}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{ca.addDeviceBtn}</span>
                </button>
              </div>

              {overview?.license && overview.license.usedDevices >= overview.license.maxDevices && (
                <div className="mx-5 mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <span className="font-medium leading-relaxed">
                    {ca.license.deviceLimitReachedWarning}
                  </span>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalCodeCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalNameCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{ca.deviceRoleCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalIpCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalUserCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalStatusCol}</th>
                      <th className="px-4 py-3 text-start font-medium">{t.network.terminalLastSeenCol}</th>
                      <th className="px-4 py-3 text-end font-medium">{ca.deviceActionsCol}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(overview?.terminals || []).map((term) => {
                      const isServerRole = term.device_role === 'server';
                      const busy = deviceBusyId === term.id;
                      return (
                        <tr key={term.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-mono font-bold text-slate-900">
                            {term.terminal_code}
                          </td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{term.name}</td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                                isServerRole
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-sky-50 text-sky-700 border border-sky-200'
                              }`}
                            >
                              {isServerRole ? (
                                <Server className="h-3 w-3" />
                              ) : (
                                <Monitor className="h-3 w-3" />
                              )}
                              <span>{isServerRole ? 'Server PC' : 'Client PC'}</span>
                            </span>
                          </td>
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
                              {term.is_active === 0 && (
                                <span className="rounded bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700">
                                  {t.inactive}
                                </span>
                              )}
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
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => openEditDeviceModal(term)}
                                title={t.editBtn}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                              >
                                <Edit3 className="h-3 w-3" />
                              </button>
                              {term.online && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleDisconnectDevice(term)}
                                  title={ca.disconnectBtn}
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                                >
                                  <Unplug className="h-3 w-3" />
                                  <span>{ca.disconnectBtn}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleDevice(term)}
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
                              <button
                                type="button"
                                disabled={busy || Boolean(term.has_open_session)}
                                onClick={() => handleDeleteDevice(term)}
                                title={ca.deleteDeviceBtn}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 cursor-pointer disabled:opacity-40"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {(!overview || overview.terminals.length === 0) && (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-xs text-slate-400">
                          {t.noData}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: LICENSE & OFFLINE ACTIVATION */}
        {activeTab === 'license' && (
          <div className="space-y-6">
            {/* Top Status & Server Fingerprint Card */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <Award className="h-4 w-4 text-emerald-600" />
                    <span>{ca.license.title}</span>
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">{ca.license.subtitle}</p>
                </div>

                {overview?.license && (
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold ${
                      overview.license.isLicensed
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : overview.license.isBlocked
                          ? 'border-red-200 bg-red-50 text-red-700'
                          : 'border-sky-200 bg-sky-50 text-sky-800'
                    }`}
                  >
                    {overview.license.isLicensed ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : overview.license.isBlocked ? (
                      <AlertTriangle className="h-4 w-4" />
                    ) : (
                      <Clock className="h-4 w-4" />
                    )}
                    <span>
                      {overview.license.isLicensed
                        ? ca.license.permanentBadge
                        : overview.license.mode === 'trial'
                          ? ca.license.trialBadge
                          : overview.license.mode === 'tampered'
                            ? ca.license.tamperedBadge
                            : ca.license.expiredBadge}
                    </span>
                  </span>
                )}
              </div>

              {overview?.license && (
                <>
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    {/* Server Cryptographic Identity Code (Hardware Fingerprint + TPM/CNG Public Key) */}
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5 lg:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-semibold text-slate-600">
                          {ca.license.serverRegistrationCodeLabel}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                            <ShieldCheck className="h-3 w-3" />
                            <span>
                              {overview.license.tpmHardwareBacked
                                ? ca.license.tpmHardwareBadge
                                : overview.license.deviceKeyBackend === 'windows-cng-software'
                                  ? ca.license.cngSoftwareBadge
                                  : ca.license.localSealedBadge}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-800">
                            <Lock className="h-3 w-3" />
                            <span>{ca.license.dpapiProtectedBadge}</span>
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <code dir="ltr" className="font-mono text-xs font-bold text-slate-900 break-all">
                          {overview.license.serverRegistrationCode || overview.license.serverFingerprint}
                        </code>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyLicenseText(
                              'reg',
                              overview.license.serverRegistrationCode || overview.license.serverFingerprint
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 shrink-0 cursor-pointer"
                        >
                          {copiedLicenseText === 'reg' ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {copiedLicenseText === 'reg'
                              ? ca.license.registrationCodeCopied
                              : ca.license.copyRegistrationCodeBtn}
                          </span>
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 border-t border-slate-200/70 text-[11px] text-slate-600">
                        <span>
                          {ca.license.serverFingerprintLabel}:{' '}
                          <code dir="ltr" className="font-mono font-semibold text-slate-800">
                            {overview.license.serverFingerprint}
                          </code>
                        </span>
                        {overview.license.deviceKeyId && (
                          <span>
                            {ca.license.deviceKeyIdLabel}:{' '}
                            <code dir="ltr" className="font-mono font-semibold text-slate-800">
                              {overview.license.deviceKeyId}
                            </code>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Device Quota Counter */}
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-600">
                          {ca.license.deviceQuotaLabel}
                        </span>
                        <span
                          dir="ltr"
                          className={`font-mono text-sm font-extrabold ${
                            overview.license.usedDevices >= overview.license.maxDevices
                              ? 'text-red-700'
                              : 'text-slate-900'
                          }`}
                        >
                          {overview.license.usedDevices} / {overview.license.maxDevices}
                        </span>
                      </div>
                      <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className={`h-full transition-all ${
                            overview.license.usedDevices >= overview.license.maxDevices
                              ? 'bg-red-600'
                              : 'bg-emerald-600'
                          }`}
                          style={{
                            width: `${Math.min(
                              100,
                              Math.round(
                                (overview.license.usedDevices /
                                  Math.max(1, overview.license.maxDevices)) *
                                  100
                              )
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {overview.license.usedDevices >= overview.license.maxDevices && (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 flex items-start gap-2.5">
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                      <span className="font-medium leading-relaxed">
                        {ca.license.deviceLimitReachedWarning}
                      </span>
                    </div>
                  )}

                  {overview.license.isLicensed && overview.license.license ? (
                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/30 p-4 space-y-3">
                      <div className="text-xs font-bold text-emerald-900">
                        {ca.license.activeLicenseDetailsTitle}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                        <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2">
                          <div className="text-[11px] text-slate-500">{ca.license.licenseIdLabel}</div>
                          <div dir="ltr" className="font-mono font-bold text-slate-900 mt-0.5">
                            {overview.license.license.licenseId}
                          </div>
                        </div>
                        <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2">
                          <div className="text-[11px] text-slate-500">{ca.license.customerNameLabel}</div>
                          <div className="font-bold text-slate-900 mt-0.5 truncate">
                            {overview.license.license.customerName || 'OmniPOS Store'}
                          </div>
                        </div>
                        <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2">
                          <div className="text-[11px] text-slate-500">{ca.license.issuedAtLabel}</div>
                          <div className="font-medium text-slate-900 mt-0.5 tabular-nums">
                            {formatDateTime(overview.license.license.issuedAt, lang)}
                          </div>
                        </div>
                        <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2">
                          <div className="text-[11px] text-slate-500">{ca.license.activatedAtLabel}</div>
                          <div className="font-medium text-slate-900 mt-0.5 tabular-nums">
                            {formatDateTime(overview.license.license.activatedAt, lang)}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                        <div className="text-[11px] text-slate-500">{ca.license.trialDaysRemaining}</div>
                        <div className="font-mono text-base font-extrabold text-slate-900 mt-0.5">
                          {overview.license.trialDaysRemaining} / {overview.license.trialDaysTotal}
                        </div>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                        <div className="text-[11px] text-slate-500">{ca.license.trialStartedAt}</div>
                        <div className="font-medium text-slate-900 mt-0.5 tabular-nums">
                          {formatDateTime(overview.license.trialStartedAt, lang)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                        <div className="text-[11px] text-slate-500">{ca.license.trialExpiresAt}</div>
                        <div className="font-medium text-slate-900 mt-0.5 tabular-nums">
                          {formatDateTime(overview.license.trialExpiresAt, lang)}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600 flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
                    <span>{ca.license.offlineReadyNote}</span>
                  </div>
                </>
              )}
            </div>

            {/* Activate License & Licensed Devices */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              {/* Activate / Update License on This Server */}
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleActivateLicenseKey();
                }}
                className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <div className="border-b border-slate-100 pb-3">
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-sky-600" />
                    <span>{ca.license.activateSectionTitle}</span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">{ca.license.activateSectionDesc}</p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {ca.license.activationKeyLabel}
                  </label>
                  <textarea
                    rows={4}
                    dir="ltr"
                    value={activateKeyInput}
                    onChange={(e) => setActivateKeyInput(e.target.value)}
                    placeholder={ca.license.activationKeyPlaceholder}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </div>

                <button
                  type="submit"
                  disabled={activatingKey}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 hover:bg-slate-800 px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{activatingKey ? t.loading : ca.license.activateBtn}</span>
                </button>
              </form>

              {/* Licensed Devices / Seat Removal Card */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <Monitor className="h-4 w-4 text-slate-700" />
                      <span>{ca.license.seatsTitle}</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">{ca.license.seatsDesc}</p>
                  </div>
                  {overview?.license && (
                    <span
                      dir="ltr"
                      className={`rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold ${
                        overview.license.usedDevices >= overview.license.maxDevices
                          ? 'border-red-200 bg-red-50 text-red-700'
                          : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      }`}
                    >
                      {overview.license.usedDevices} / {overview.license.maxDevices}
                    </span>
                  )}
                </div>

                <div className="divide-y divide-slate-100">
                  {(overview?.terminals || []).map((term) => {
                    const busy = deviceBusyId === term.id;
                    const isServerRole = term.device_role === 'server';
                    return (
                      <div
                        key={term.id}
                        className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-slate-900">
                              {term.terminal_code}
                            </span>
                            <span className="font-medium text-slate-700">{term.name}</span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                isServerRole
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-sky-50 text-sky-700 border border-sky-200'
                              }`}
                            >
                              {isServerRole ? 'Server PC' : 'Client PC'}
                            </span>
                            {term.is_active === 0 ? (
                              <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                                {t.inactive}
                              </span>
                            ) : (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                                {t.active}
                              </span>
                            )}
                          </div>
                          <div dir="ltr" className="text-[11px] font-mono text-slate-500 mt-0.5">
                            {term.ip_address || 'LAN'}
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={busy || Boolean(term.has_open_session)}
                          onClick={() => handleDeleteDevice(term)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{ca.license.removeSeatBtn}</span>
                        </button>
                      </div>
                    );
                  })}
                  {(!overview || overview.terminals.length === 0) && (
                    <div className="py-6 text-center text-xs text-slate-400">{t.noData}</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: DATABASE ENGINE */}
        {activeTab === 'database' && (
          <form
            noValidate
            onSubmit={handleSaveDatabase}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-5 max-w-3xl"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Database className="h-4 w-4 text-emerald-600" />
                  <span>{t.database.title}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">{t.database.subtitle}</p>
              </div>
              <span className="rounded-md bg-slate-100 border border-slate-200 px-2.5 py-1 font-mono text-xs font-bold uppercase text-slate-800">
                {overview?.database.activeEngine === 'postgres' ? 'PostgreSQL' : 'SQLite'}
              </span>
            </div>

            {isDbEnvLocked && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs font-medium text-amber-900 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{t.database.envLockedWarning}</span>
              </div>
            )}

            {overview?.database.dbStartupError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  {t.database.fallbackWarning} {overview.database.dbStartupError}
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={isDbEnvLocked}
                onClick={() => setDbEngine('postgres')}
                className={`text-start rounded-xl border p-3.5 transition-all cursor-pointer disabled:opacity-60 ${
                  dbEngine === 'postgres'
                    ? 'border-slate-900 bg-slate-50 ring-2 ring-slate-900/15'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-bold text-slate-900">{t.database.postgresName}</div>
                <p className="mt-1 text-[11px] text-slate-600">{t.database.postgresDesc}</p>
              </button>

              <button
                type="button"
                disabled={isDbEnvLocked}
                onClick={() => setDbEngine('sqlite')}
                className={`text-start rounded-xl border p-3.5 transition-all cursor-pointer disabled:opacity-60 ${
                  dbEngine === 'sqlite'
                    ? 'border-slate-900 bg-slate-50 ring-2 ring-slate-900/15'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-bold text-slate-900">{t.database.sqliteName}</div>
                <p className="mt-1 text-[11px] text-slate-600">{t.database.sqliteDesc}</p>
              </button>
            </div>

            {dbEngine === 'postgres' && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      {t.database.hostLabel}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      disabled={isDbEnvLocked}
                      value={pgHost}
                      onChange={(e) => setPgHost(e.target.value)}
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
                      disabled={isDbEnvLocked}
                      value={pgPort}
                      onChange={(e) => setPgPort(e.target.value)}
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
                      disabled={isDbEnvLocked}
                      value={pgDatabase}
                      onChange={(e) => setPgDatabase(e.target.value)}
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
                      disabled={isDbEnvLocked}
                      value={pgUser}
                      onChange={(e) => setPgUser(e.target.value)}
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
                    disabled={isDbEnvLocked}
                    value={pgPassword}
                    onChange={(e) => setPgPassword(e.target.value)}
                    placeholder={
                      overview?.database.config.postgres.hasPassword
                        ? t.database.passwordKeepPlaceholder
                        : '••••••••'
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm"
                  />
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isDbEnvLocked}
                      checked={createDbIfMissing}
                      onChange={(e) => setCreateDbIfMissing(e.target.checked)}
                    />
                    <span>{t.database.autoCreateDbLabel}</span>
                  </label>
                  {overview?.database.activeEngine === 'sqlite' && (
                    <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={isDbEnvLocked}
                        checked={migrateData}
                        onChange={(e) => setMigrateData(e.target.checked)}
                      />
                      <span>{t.database.migrateSqliteLabel}</span>
                    </label>
                  )}
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isDbEnvLocked}
                      checked={pgSsl}
                      onChange={(e) => setPgSsl(e.target.checked)}
                    />
                    <span>{t.database.sslLabel}</span>
                  </label>
                </div>
              </div>
            )}

            {dbTestResult && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 space-y-1">
                <div className="flex items-center gap-2 font-bold">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
                  <span>{t.database.testOk}</span>
                </div>
                <div className="font-mono text-[11px]">{dbTestResult.serverVersion}</div>
              </div>
            )}

            {dbError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{dbError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              {dbEngine === 'postgres' ? (
                <button
                  type="button"
                  disabled={testingDb || savingDb}
                  onClick={handleTestPostgres}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                >
                  {testingDb ? t.database.testing : t.database.testBtn}
                </button>
              ) : (
                <span />
              )}

              <button
                type="submit"
                disabled={savingDb || testingDb || isDbEnvLocked}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                {savingDb ? t.database.applying : t.database.applyBtn}
              </button>
            </div>
          </form>
        )}

        {/* TAB 4: STORE ADMIN ACCESS & COMPANY ADMIN SECURITY */}
        {activeTab === 'security' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            {/* Store Admin Accounts & Password Reset */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="border-b border-slate-100 pb-3">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <UserCog className="h-4 w-4 text-sky-600" />
                  <span>{ca.storeAdminsTitle}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">{ca.storeAdminsDesc}</p>
              </div>

              <div className="rounded-lg border border-sky-200 dark:border-sky-500/40 bg-sky-50/70 dark:bg-sky-950/35 px-3.5 py-2.5 text-xs text-sky-900 dark:text-sky-200">
                {ca.storeAdminsEncryptionNote}
              </div>

              {lastResetCreds && (
                <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                      <span>{ca.lastResetCredentialsTitle}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setLastResetCreds(null)}
                      className="rounded p-0.5 text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2">
                      <div className="text-[11px] text-slate-500">{t.username}</div>
                      <div dir="ltr" className="font-mono font-bold text-slate-900 mt-0.5">
                        {lastResetCreds.username}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] text-slate-500">{t.password}</div>
                        <div dir="ltr" className="font-mono font-bold text-emerald-800 truncate mt-0.5">
                          {lastResetCreds.password}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyStoreAdminPassword(lastResetCreds.password)}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 shrink-0 cursor-pointer"
                      >
                        {copiedStorePwd ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        <span>{copiedStorePwd ? ca.passwordCopied : ca.copyPasswordBtn}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {!overview?.storeAdmins || overview.storeAdmins.length === 0 ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
                  {ca.noStoreAdmins}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {overview.storeAdmins.map((storeAdmin) => (
                    <div
                      key={storeAdmin.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-xs text-slate-900">
                            {storeAdmin.full_name}
                          </span>
                          <span dir="ltr" className="rounded bg-white border border-slate-200 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                            @{storeAdmin.username}
                          </span>
                          {storeAdmin.is_active === 1 ? (
                            <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                              {t.active}
                            </span>
                          ) : (
                            <span className="rounded bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-700">
                              {t.inactive}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-1">
                          {formatDateTime(storeAdmin.updated_at, lang)}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => openResetStoreAdminModal(storeAdmin)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        <span>{ca.resetStoreAdminBtn}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Company Admin Security */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
              <div className="border-b border-slate-100 pb-3">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  <span>{ca.securityTitle}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">{ca.securityDesc}</p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="text-slate-500">{ca.usernameLabel}</div>
                  <div className="font-mono font-bold text-slate-900 mt-0.5">{adminUser.username}</div>
                </div>
                <span className="rounded-md bg-emerald-100 px-2.5 py-1 font-semibold text-emerald-800">
                  {adminUser.envManaged ? ca.envManagedBadge : ca.claimedBadge}
                </span>
              </div>

              {adminUser.envManaged ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-900">
                  {ca.envManagedInfo}
                </div>
              ) : (
                <form noValidate onSubmit={handleChangePassword} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      {ca.currentPasswordLabel}
                    </label>
                    <input
                      type="password"
                      dir="ltr"
                      value={currentPwd}
                      onChange={(e) => setCurrentPwd(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      {ca.newPasswordLabel}
                    </label>
                    <input
                      type="password"
                      dir="ltr"
                      value={newPwd}
                      onChange={(e) => setNewPwd(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      {ca.confirmPasswordLabel}
                    </label>
                    <input
                      type="password"
                      dir="ltr"
                      value={confirmNewPwd}
                      onChange={(e) => setConfirmNewPwd(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div className="flex justify-end pt-1">
                    <button
                      type="submit"
                      disabled={changingPwd}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>{changingPwd ? t.loading : ca.changePasswordBtn}</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Reset Store Admin Password Modal */}
      {resetTargetAdmin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setResetTargetAdmin(null);
          }}
        >
          <form
            noValidate
            onSubmit={handleResetStoreAdminPassword}
            dir={isRtl ? 'rtl' : 'ltr'}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">{ca.resetStoreAdminTitle}</h3>
              <button
                type="button"
                onClick={() => setResetTargetAdmin(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                <div className="font-bold text-slate-900">{resetTargetAdmin.full_name}</div>
                <div dir="ltr" className="font-mono text-slate-600 mt-0.5">
                  @{resetTargetAdmin.username}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="text-xs font-semibold text-slate-700">
                    {ca.storeAdminNewPasswordLabel}
                  </label>
                  <button
                    type="button"
                    onClick={generateSecureStorePassword}
                    className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700 hover:bg-sky-100 cursor-pointer"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>{ca.generatePasswordBtn}</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showStoreAdminPwd ? 'text' : 'password'}
                    dir="ltr"
                    value={storeAdminNewPwd}
                    onChange={(e) => setStoreAdminNewPwd(e.target.value)}
                    placeholder="••••••"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 pe-9 font-mono text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStoreAdminPwd((prev) => !prev)}
                    className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
                  >
                    {showStoreAdminPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {resetTargetAdmin.is_active === 0 && (
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reactivateStoreAdmin}
                    onChange={(e) => setReactivateStoreAdmin(e.target.checked)}
                  />
                  <span>{ca.reactivateAccountLabel}</span>
                </label>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetTargetAdmin(null)}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={resettingStoreAdmin}
                className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-bold text-white hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
              >
                {resettingStoreAdmin ? t.loading : t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Device Modal */}
      {deviceModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeviceModalOpen(false);
          }}
        >
          <form
            noValidate
            onSubmit={handleSaveDevice}
            dir={isRtl ? 'rtl' : 'ltr'}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                {editingDevice ? ca.editDeviceTitle : ca.addDeviceTitle}
              </h3>
              <button
                type="button"
                onClick={() => setDeviceModalOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {t.network.terminalIdLabel}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  disabled={Boolean(editingDevice)}
                  value={deviceCode}
                  onChange={(e) => setDeviceCode(e.target.value)}
                  placeholder="POS-02"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm disabled:bg-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {t.network.terminalNameLabel}
                </label>
                <input
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="Caisse 2"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {t.network.terminalIpCol}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={deviceIp}
                  onChange={(e) => setDeviceIp(e.target.value)}
                  placeholder="192.168.1.52"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {ca.deviceRoleCol}
                </label>
                <select
                  value={deviceRole}
                  onChange={(e) => setDeviceRole(e.target.value === 'server' ? 'server' : 'client')}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                >
                  <option value="client">{ca.clientPcLabel}</option>
                  <option value="server">{ca.serverPcLabel}</option>
                </select>
              </div>

              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deviceActive}
                  onChange={(e) => setDeviceActive(e.target.checked)}
                />
                <span>{t.active}</span>
              </label>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeviceModalOpen(false)}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={savingDevice}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                {savingDevice ? t.loading : t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
