import React, { useState } from 'react';
import {
  AlertTriangle,
  Database,
  Eye,
  EyeOff,
  Globe,
  Lock,
  LogIn,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  Server,
  Sun,
  User,
} from 'lucide-react';
import { DatabaseConfigModal } from '../components/DatabaseConfigModal';
import { NetworkConfigModal } from '../components/NetworkConfigModal';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { ApplicationSettings, PermissionKey, User as UserType } from '../types/omnipos';
import { validateRequiredText } from '../utils/formValidation';

interface AuthResponse {
  user: UserType;
  token: string;
  permissions: PermissionKey[];
  settings: ApplicationSettings;
}

export const AuthScreen: React.FC = () => {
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
    dbEngine,
    dbStartupError,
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
  const [networkModalOpen, setNetworkModalOpen] = useState(false);
  const [dbModalOpen, setDbModalOpen] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
    } finally {
      setSubmitting(false);
    }
  };

  const isRtl = lang === 'ar';

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="min-h-screen bg-[#EAF2FC] flex flex-col justify-between relative overflow-hidden font-sans select-text"
    >
      {/* Soft decorative background circles */}
      <div className="absolute -top-32 -left-32 w-96 h-96 rounded-full bg-blue-200/50 blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -right-32 w-96 h-96 rounded-full bg-indigo-200/50 blur-3xl pointer-events-none" />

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
            className="h-16 sm:h-20 w-auto object-contain shrink-0 dark:drop-shadow-[0_0_8px_rgba(255,255,255,0.45)]"
          />
        </div>

        {/* Right Side: Network, Database (setup/fallback), Theme, Language & Fullscreen Controls */}
        <div className="flex flex-wrap items-center gap-2 select-none">
          <button
            type="button"
            onClick={() => setNetworkModalOpen(true)}
            title={t.network.title}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-[#D8E3F1] px-3 py-2 text-xs font-bold text-[#102D55] hover:bg-[#EAF2FC] hover:border-[#174A83]/30 shadow-2xs transition-all cursor-pointer"
          >
            {networkConfig.mode === 'client' ? (
              <Monitor className="h-4 w-4 text-[#174A83]" />
            ) : (
              <Server className="h-4 w-4 text-[#174A83]" />
            )}
            <span className="hidden sm:inline">{networkConfig.terminalName}</span>
            <span className="sm:hidden">{t.network.btnLabel}</span>
          </button>
          {(needsSetup || dbStartupError) && (
            <button
              type="button"
              onClick={() => setDbModalOpen(true)}
              title={t.database.title}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-[#D8E3F1] px-3 py-2 text-xs font-bold text-[#102D55] hover:bg-[#EAF2FC] hover:border-[#174A83]/30 shadow-2xs transition-all cursor-pointer"
            >
              <Database className="h-4 w-4 text-emerald-600" />
              <span className="hidden md:inline">{t.database.btnLabel}</span>
              <span className="rounded bg-[#EAF2FC] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#174A83]">
                {dbEngine === 'postgres' ? 'PG' : 'SQLite'}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? t.lightMode : t.darkMode}
            aria-label={theme === 'dark' ? t.lightMode : t.darkMode}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-[#D8E3F1] px-3 py-2 text-xs font-bold text-[#102D55] hover:bg-[#EAF2FC] hover:border-[#174A83]/30 shadow-2xs transition-all cursor-pointer"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 text-amber-500" />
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
            className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-[#D8E3F1] px-3 py-2 text-xs font-bold text-[#102D55] hover:bg-[#EAF2FC] hover:border-[#174A83]/30 shadow-2xs transition-all cursor-pointer"
            title={isRtl ? 'Changer en Français' : 'التحويل إلى العربية'}
          >
            <Globe className="h-4 w-4 text-[#174A83]" />
            <span>{isRtl ? 'Français' : 'العربية'}</span>
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? t.exitFullscreen : t.enterFullscreen}
            className="inline-flex items-center justify-center rounded-xl bg-white border border-[#D8E3F1] p-2 text-[#102D55] hover:bg-[#EAF2FC] hover:border-[#174A83]/30 shadow-2xs transition-all cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4 text-[#174A83]" /> : <Maximize2 className="h-4 w-4 text-[#174A83]" />}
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
                {needsSetup ? t.setupTitle : (isRtl ? 'تسجيل الدخول' : t.welcomeBack)}
              </h1>
              {!needsSetup && (
                <p className="login-form-subtitle mt-1 text-xs font-medium">
                  {isRtl ? 'مرحباً بك في نظام OmniPOS' : t.welcomeSub}
                </p>
              )}
            </div>
            <div className="login-form-badge h-12 w-12 rounded-2xl border flex items-center justify-center shadow-2xs shrink-0">
              <Lock className="h-6 w-6" />
            </div>
          </div>

          {dbStartupError && (
            <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-bold">{t.database.fallbackWarning}</div>
                <div className="font-mono text-[11px] break-all">{dbStartupError}</div>
                <button
                  type="button"
                  onClick={() => setDbModalOpen(true)}
                  className="font-bold underline text-[#102D55] cursor-pointer"
                >
                  {t.database.btnLabel}
                </button>
              </div>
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

          {/* Footer note inside card */}
          <div className="login-form-divider login-form-footer mt-6 text-center text-xs font-medium pt-4 border-t">
            OmniPOS © 2026 {isRtl ? 'جميع الحقوق محفوظة' : 'Tous droits réservés'}
          </div>
        </div>
      </main>

      {/* Subtle Bottom Bar / Spacing */}
      <div className="py-2 text-center text-[11px] text-slate-400 font-medium z-10 shrink-0">
        OmniPOS Market System · {dbEngine === 'postgres' ? 'PostgreSQL' : 'SQLite'} · {networkConfig.terminalId}
      </div>

      <NetworkConfigModal
        open={networkModalOpen}
        onClose={() => setNetworkModalOpen(false)}
      />
      <DatabaseConfigModal
        open={dbModalOpen}
        onClose={() => setDbModalOpen(false)}
        onConfigured={refreshSystemStatus}
      />
    </div>
  );
};
