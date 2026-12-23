import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  LogIn,
  Maximize2,
  Minimize2,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  User,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { ApplicationSettings, PermissionKey, User as UserType } from '../types/omnipos';
import { validateRequiredText } from '../utils/formValidation';

interface AuthScreenProps {
  onOpenCompanyAdmin?: () => void;
}

interface AuthResponse {
  user: UserType;
  token: string;
  refreshToken?: string;
  permissions: PermissionKey[];
  settings: ApplicationSettings;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onOpenCompanyAdmin }) => {
  const {
    lang,
    setLang,
    theme,
    toggleTheme,
    isFullscreen,
    toggleFullscreen,
    t,
    needsSetup,
    setSessionData,
    notify,
    networkConfig,
    dbStartupError,
    licenseStatus,
    activateLicense,
    refreshSystemStatus,
  } = useApp();

  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [storeName, setStoreName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [seedCatalog, setSeedCatalog] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [showEarlyActivation, setShowEarlyActivation] = useState(false);
  const [activationKeyInput, setActivationKeyInput] = useState('');
  const [activatingLicense, setActivatingLicense] = useState(false);
  const [copiedFingerprint, setCopiedFingerprint] = useState(false);
  const [recheckingLicense, setRecheckingLicense] = useState(false);

  const ca = t.companyAdmin;
  const isDeviceLimitBlocked = Boolean(
    licenseStatus &&
      (!licenseStatus.currentTerminalAllowed ||
        licenseStatus.blockReason === 'DEVICE_LIMIT_REACHED')
  );
  const isLicenseHardBlocked = Boolean(
    licenseStatus && (licenseStatus.isBlocked || isDeviceLimitBlocked)
  );

  const handleCopyFingerprint = async (fp: string) => {
    try {
      await navigator.clipboard.writeText(fp);
      setCopiedFingerprint(true);
      window.setTimeout(() => setCopiedFingerprint(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleActivateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = activationKeyInput.trim();
    if (!cleaned) {
      notify('error', `${t.validation.requiredField}: ${ca.license.activationKeyLabel}`);
      return;
    }
    setActivatingLicense(true);
    try {
      await activateLicense(cleaned);
      setActivationKeyInput('');
      setShowEarlyActivation(false);
      notify('success', ca.license.activateSuccess);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Activation failed');
    } finally {
      setActivatingLicense(false);
    }
  };

  const handleRecheckLicense = async () => {
    setRecheckingLicense(true);
    try {
      await refreshSystemStatus();
    } finally {
      setRecheckingLicense(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLicenseHardBlocked) {
      notify(
        'error',
        isDeviceLimitBlocked
          ? ca.license.storeGateDeviceLimitTitle
          : ca.license.storeGateTitle
      );
      return;
    }
    if (needsSetup) {
      const storeErr = validateRequiredText(storeName, t.storeName, t);
      if (storeErr) {
        notify('error', storeErr);
        return;
      }
      const fullErr = validateRequiredText(fullName, t.fullName, t);
      if (fullErr) {
        notify('error', fullErr);
        return;
      }
    }
    const userErr = validateRequiredText(username, t.username, t);
    if (userErr) {
      notify('error', userErr);
      return;
    }
    if (!password) {
      notify('error', `${t.validation.requiredField}: ${t.password}`);
      return;
    }
    if (needsSetup && password.length < 6) {
      notify('error', `${t.password}: ${t.validation.minLength} (6)`);
      return;
    }
    setSubmitting(true);
    try {
      if (needsSetup) {
        const res = await apiRequest<AuthResponse>('/setup/bootstrap', {
          method: 'POST',
          body: JSON.stringify({
            username: username.trim(),
            full_name: fullName.trim(),
            password,
            store_name: storeName.trim(),
            default_language: lang,
            seed_catalog: seedCatalog,
          }),
        });
        setSessionData(res);
      } else {
        const res = await apiRequest<AuthResponse>('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username: username.trim(), password }),
        });
        setSessionData(res);
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Authentication failed');
      void refreshSystemStatus();
    } finally {
      setSubmitting(false);
    }
  };

  const isRtl = lang === 'ar';

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="min-h-screen bg-[#f4f7fb] dark:bg-[#0b1120] flex flex-col justify-between relative overflow-hidden font-sans select-text"
    >
      {/* Soft decorative background circles */}
      <div className="absolute -top-32 -left-32 w-96 h-96 rounded-full bg-blue-200/45 dark:bg-blue-900/20 blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -right-32 w-96 h-96 rounded-full bg-sky-200/40 dark:bg-indigo-900/20 blur-3xl pointer-events-none" />

      {/* Top Header - Left: OmniPOS Brand Logo, Right: Language & Utility Controls */}
      <header
        dir="ltr"
        className="w-full max-w-7xl mx-auto px-4 sm:px-8 pt-4 pb-2 flex items-center justify-between z-20 shrink-0"
      >
        {/* Left Side: Official OmniPOS Transparent Logo */}
        <div className="flex items-center select-none">
          <img
            src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
            alt="OmniPOS"
            className="h-14 sm:h-16 w-auto object-contain shrink-0 dark:drop-shadow-[0_0_8px_rgba(255,255,255,0.4)]"
          />
        </div>

        {/* Right Side: Theme, Language & Fullscreen Controls (Server/Network/DB hidden from store login) */}
        <div className="flex flex-wrap items-center gap-2 select-none">
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? t.lightMode : t.darkMode}
            aria-label={theme === 'dark' ? t.lightMode : t.darkMode}
            className="inline-flex items-center gap-1.5 h-9 rounded-lg bg-white dark:bg-[#162032] border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-2xs transition-colors cursor-pointer"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 text-amber-400" />
            ) : (
              <Moon className="h-4 w-4 text-[#174A83]" />
            )}
            <span className="hidden sm:inline">
              {theme === 'dark' ? t.lightMode : t.darkMode}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setLang(isRtl ? 'fr' : 'ar')}
            className="inline-flex items-center gap-1.5 h-9 rounded-lg bg-white dark:bg-[#162032] border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-2xs transition-colors cursor-pointer"
            title={isRtl ? 'Changer en Français' : 'التحويل إلى العربية'}
          >
            <Globe className="h-4 w-4 text-[#174A83] dark:text-sky-400" />
            <span>{isRtl ? 'Français' : 'العربية'}</span>
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? t.exitFullscreen : t.enterFullscreen}
            className="inline-flex items-center justify-center h-9 w-9 rounded-lg bg-white dark:bg-[#162032] border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-2xs transition-colors cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4 text-[#174A83] dark:text-sky-400" />
            ) : (
              <Maximize2 className="h-4 w-4 text-[#174A83] dark:text-sky-400" />
            )}
          </button>
        </div>
      </header>

      {/* Main Centered Login Section */}
      <main className="flex-1 flex items-center justify-center px-4 py-6 z-10 w-full">
        <div
          dir={isRtl ? 'rtl' : 'ltr'}
          className="login-form-card w-full max-w-md rounded-2xl overflow-hidden p-6 sm:p-8 transition-all"
        >
          {/* Card Header: Title & Lock Badge */}
          <div className="login-form-divider flex items-center justify-between border-b pb-5 mb-6">
            <div className={isRtl ? 'text-right' : 'text-left'}>
              <h1 className="text-2xl font-black tracking-tight">
                {isDeviceLimitBlocked
                  ? ca.license.storeGateDeviceLimitTitle
                  : licenseStatus?.isBlocked
                    ? ca.license.storeGateTitle
                    : needsSetup
                      ? t.setupTitle
                      : isRtl
                        ? 'تسجيل الدخول'
                        : t.welcomeBack}
              </h1>
              {!needsSetup && !isLicenseHardBlocked && (
                <p className="login-form-subtitle mt-1 text-xs font-medium">
                  {isRtl ? 'مرحباً بك في نظام OmniPOS' : t.welcomeSub}
                </p>
              )}
            </div>
            <div className="login-form-badge h-12 w-12 rounded-2xl border flex items-center justify-center shadow-2xs shrink-0">
              {isDeviceLimitBlocked ? (
                <AlertTriangle className="h-6 w-6 text-red-500" />
              ) : licenseStatus?.isBlocked ? (
                <KeyRound className="h-6 w-6 text-amber-500" />
              ) : (
                <Lock className="h-6 w-6" />
              )}
            </div>
          </div>

          {dbStartupError && (
            <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-bold">{t.database.fallbackWarning}</div>
                <div className="text-[11px] text-amber-800">{t.companyAdmin.dbRestrictedHint}</div>
              </div>
            </div>
          )}

          {/* Device Limit Reached Block (5th+ device prevented from activating/signing in) */}
          {isDeviceLimitBlocked && licenseStatus ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-900 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
                  <div className="space-y-1.5 text-xs">
                    <div className="font-bold text-sm">{ca.license.storeGateDeviceLimitTitle}</div>
                    <p className="leading-relaxed text-red-800">
                      {ca.license.storeGateDeviceLimitDesc
                        .replace('{used}', String(licenseStatus.usedDevices))
                        .replace('{max}', String(licenseStatus.maxDevices))}
                    </p>
                  </div>
                </div>
                <div className="rounded-lg border border-red-200 bg-white px-3 py-2 flex items-center justify-between text-xs text-slate-800">
                  <span className="font-semibold">{ca.license.deviceQuotaLabel}</span>
                  <span dir="ltr" className="font-mono font-bold text-red-700">
                    {licenseStatus.usedDevices} / {licenseStatus.maxDevices}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={recheckingLicense}
                  onClick={() => void handleRecheckLicense()}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${recheckingLicense ? 'animate-spin' : ''}`} />
                  <span>{ca.refreshBtn}</span>
                </button>
                {onOpenCompanyAdmin && (
                  <button
                    type="button"
                    onClick={onOpenCompanyAdmin}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#102D55] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#174A83] cursor-pointer"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Company Admin</span>
                  </button>
                )}
              </div>
            </div>
          ) : licenseStatus?.isBlocked ? (
            /* Post-Trial Expired or Clock-Tampering Activation Gate */
            <form noValidate onSubmit={handleActivateSubmit} className="space-y-4">
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="leading-relaxed font-medium">
                  {licenseStatus.blockReason === 'DEVICE_IDENTITY_MISMATCH'
                    ? ca.license.storeGateDeviceIdentityDesc
                    : licenseStatus.mode === 'tampered'
                      ? ca.license.storeGateClockTamperDesc
                      : ca.license.storeGateExpiredDesc}
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-slate-900">
                <div className="text-[11px] font-bold text-slate-600">
                  {ca.license.serverRegistrationCodeLabel}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <code dir="ltr" className="font-mono text-[11px] font-bold text-slate-900 break-all">
                    {licenseStatus.serverRegistrationCode || licenseStatus.serverFingerprint}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyFingerprint(
                        licenseStatus.serverRegistrationCode || licenseStatus.serverFingerprint
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 shrink-0 cursor-pointer"
                  >
                    {copiedFingerprint ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>
                      {copiedFingerprint
                        ? ca.license.registrationCodeCopied
                        : ca.license.copyRegistrationCodeBtn}
                    </span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-500">
                  <span dir="ltr" className="font-mono">
                    {licenseStatus.serverFingerprint}
                  </span>
                  {licenseStatus.deviceKeyId && (
                    <span dir="ltr" className="font-mono">
                      {licenseStatus.deviceKeyId}
                    </span>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold mb-1.5">
                  {ca.license.activationKeyLabel}
                </label>
                <textarea
                  rows={3}
                  dir="ltr"
                  value={activationKeyInput}
                  onChange={(e) => setActivationKeyInput(e.target.value)}
                  placeholder={ca.license.activationKeyPlaceholder}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                />
              </div>

              <p className="text-[11px] text-slate-500 leading-relaxed">
                {ca.license.offlineReadyNote}
              </p>

              <button
                type="submit"
                disabled={activatingLicense}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50 transition-all shadow-md cursor-pointer"
              >
                <KeyRound className="h-4 w-4" />
                <span>{activatingLicense ? t.loading : ca.license.activateBtn}</span>
              </button>
            </form>
          ) : (
            <>
              {/* Active 10-Day Trial Banner + Optional Early Offline Activation */}
              {licenseStatus?.isTrial && (
                <div className="mb-4 rounded-xl border border-sky-200 dark:border-sky-500/40 bg-sky-50/95 dark:bg-sky-950/50 p-3 text-xs text-slate-900 dark:text-slate-100 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-bold text-sky-900 dark:text-sky-200">
                      <Clock className="h-4 w-4 text-sky-600 shrink-0" />
                      <span>
                        {ca.license.storeTrialBanner.replace(
                          '{days}',
                          String(licenseStatus.trialDaysRemaining)
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowEarlyActivation((prev) => !prev)}
                      className="inline-flex items-center gap-1 rounded-lg border border-sky-300 bg-white px-2.5 py-1 text-[11px] font-bold text-sky-800 hover:bg-sky-100 cursor-pointer"
                    >
                      <KeyRound className="h-3 w-3" />
                      <span>{ca.license.storeActivatePrompt}</span>
                    </button>
                  </div>

                  {showEarlyActivation && (
                    <form
                      noValidate
                      onSubmit={handleActivateSubmit}
                      className="pt-2 border-t border-sky-200 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-700">
                        <span className="truncate font-mono" dir="ltr">
                          {licenseStatus.serverRegistrationCode || licenseStatus.serverFingerprint}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyFingerprint(
                              licenseStatus.serverRegistrationCode || licenseStatus.serverFingerprint
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 shrink-0 cursor-pointer"
                        >
                          {copiedFingerprint ? (
                            <Check className="h-2.5 w-2.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-2.5 w-2.5" />
                          )}
                          <span>
                            {copiedFingerprint
                              ? ca.license.registrationCodeCopied
                              : ca.license.copyRegistrationCodeBtn}
                          </span>
                        </button>
                      </div>
                      <input
                        type="text"
                        dir="ltr"
                        value={activationKeyInput}
                        onChange={(e) => setActivationKeyInput(e.target.value)}
                        placeholder={ca.license.activationKeyPlaceholder}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                      />
                      <button
                        type="submit"
                        disabled={activatingLicense}
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        <span>{activatingLicense ? t.loading : ca.license.activateBtn}</span>
                      </button>
                    </form>
                  )}
                </div>
              )}

              <form noValidate onSubmit={handleSubmit} className="space-y-4">
                {needsSetup && (
                  <>
                    <div>
                      <label className="block text-xs font-bold mb-1.5">
                        {t.storeName}
                      </label>
                      <input
                        type="text"
                        required
                        value={storeName}
                        onChange={(e) => setStoreName(e.target.value)}
                        placeholder={t.placeholders.storeName}
                        className="w-full rounded-xl border px-3.5 py-2.5 text-xs font-semibold focus:outline-none transition-colors"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold mb-1.5">
                        {t.fullName}
                      </label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder={t.placeholders.fullName}
                        className="w-full rounded-xl border px-3.5 py-2.5 text-xs font-semibold focus:outline-none transition-colors"
                      />
                    </div>
                  </>
                )}

                {/* Username Field */}
                <div>
                  <label className="block text-xs font-bold mb-1.5 flex items-center gap-1.5">
                    <User className="login-form-label-icon h-3.5 w-3.5" />
                    <span>{t.username}</span>
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      required
                      autoFocus
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder={t.placeholders.username}
                      className="w-full rounded-xl border ps-10 pe-4 py-3 text-xs font-semibold focus:ring-2 focus:ring-white/30 focus:outline-none transition-all shadow-2xs"
                    />
                    <User className="login-form-input-icon h-4 w-4 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* Password Field */}
                <div>
                  <label className="block text-xs font-bold mb-1.5 flex items-center gap-1.5">
                    <Lock className="login-form-label-icon h-3.5 w-3.5" />
                    <span>{t.password}</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={t.placeholders.password}
                      className="w-full rounded-xl border ps-10 pe-10 py-3 text-xs font-semibold focus:ring-2 focus:ring-white/30 focus:outline-none transition-all shadow-2xs"
                    />
                    <Lock className="login-form-input-icon h-4 w-4 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="login-form-input-icon absolute end-3.5 top-1/2 -translate-y-1/2 transition-colors p-1 cursor-pointer"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* Remember Me & Forgot Password Options */}
                {!needsSetup && (
                  <div className="flex items-center justify-between text-xs pt-1">
                    <label className="flex items-center gap-2 cursor-pointer font-bold text-xs select-none">
                      <input
                        type="checkbox"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                        className="rounded border-white/70 h-4 w-4 cursor-pointer accent-[#0C2340]"
                      />
                      <span>{t.rememberMe}</span>
                    </label>

                    <button
                      type="button"
                      onClick={() =>
                        notify(
                          'info',
                          isRtl
                            ? 'يرجى مراجعة مدير النظام لإعادة تعيين كلمة المرور.'
                            : "Veuillez contacter l'administrateur pour réinitialiser le mot de passe."
                        )
                      }
                      className="login-form-link font-bold hover:underline inline-flex items-center gap-1 text-xs cursor-pointer"
                    >
                      <span>{t.forgotPassword}</span>
                      <span className={isRtl ? 'rotate-180' : ''}>›</span>
                    </button>
                  </div>
                )}

                {needsSetup && (
                  <label className="login-form-setup-box flex items-start gap-2.5 rounded-xl border p-3 text-xs font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={seedCatalog}
                      onChange={(e) => setSeedCatalog(e.target.checked)}
                      className="mt-0.5 rounded border-white/70 h-4 w-4 accent-[#0C2340]"
                    />
                    <span>{t.seedCatalogLabel}</span>
                  </label>
                )}

                {/* Login Button with Arrow / Login Icon */}
                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="login-form-submit w-full inline-flex items-center justify-center gap-2.5 rounded-xl active:scale-[0.99] px-4 py-3 text-sm font-bold disabled:opacity-50 transition-all shadow-md cursor-pointer"
                  >
                    <span>
                      {submitting
                        ? t.loading
                        : needsSetup
                        ? t.createAdminBtn
                        : (isRtl ? 'تسجيل الدخول' : t.signInBtn)}
                    </span>
                    <LogIn className={`h-4 w-4 ${isRtl ? 'rotate-180' : ''}`} />
                  </button>
                </div>
              </form>
            </>
          )}

          {/* Footer note inside card */}
          <div className="login-form-divider login-form-footer mt-6 text-center text-xs font-medium pt-4 border-t">
            OmniPOS © 2026 {isRtl ? 'جميع الحقوق محفوظة' : 'Tous droits réservés'}
          </div>
        </div>
      </main>

      {/* Subtle Bottom Bar & Standalone Company Admin Entry */}
      <div className="py-2.5 px-4 flex flex-wrap items-center justify-center gap-3 text-[11px] text-slate-500 font-medium z-10 shrink-0">
        <span>OmniPOS Market System · {networkConfig.terminalName}</span>
        {onOpenCompanyAdmin && (
          <>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={onOpenCompanyAdmin}
              className="inline-flex items-center gap-1 font-semibold text-[#174A83] hover:text-[#102D55] hover:underline cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{t.companyAdmin.entryLink}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
};
