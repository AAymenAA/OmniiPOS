import React, { useEffect, useState } from 'react';
import {
  Eye,
  EyeOff,
  Globe,
  Lock,
  LogIn,
  Maximize2,
  Minimize2,
  Store,
  User,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { ApplicationSettings, PermissionKey, User as UserType } from '../types/omnipos';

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
    isFullscreen,
    toggleFullscreen,
    t,
    needsSetup,
    setSessionData,
    notify,
  } = useApp();

  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [storeName, setStoreName] = useState('OmniPOS Market');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [seedCatalog, setSeedCatalog] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    const previousDark = root.classList.contains('dark');
    const previousStoredTheme = localStorage.getItem('omnipos_theme');

    root.classList.remove('dark');

    return () => {
      root.classList.toggle('dark', previousDark);
      if (previousStoredTheme === null) {
        localStorage.removeItem('omnipos_theme');
      } else {
        localStorage.setItem('omnipos_theme', previousStoredTheme);
      }
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      if (needsSetup) {
        const res = await apiRequest<AuthResponse>('/setup/bootstrap', {
          method: 'POST',
          body: JSON.stringify({
            username,
            full_name: fullName,
            password,
            store_name: storeName,
            default_language: lang,
            seed_catalog: seedCatalog,
          }),
        });
        setSessionData(res);
      } else {
        const res = await apiRequest<AuthResponse>('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username, password }),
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

      {/* Top Header - Left: OmniPOS Brand & Store Icon, Right: Language & Utility Controls */}
      <header
        dir="ltr"
        className="w-full max-w-7xl mx-auto px-4 sm:px-8 pt-4 pb-2 flex items-center justify-between z-20 shrink-0"
      >
        {/* Left Side: OmniPOS Unified Brand Logo with Green Store Icon */}
        <div className="flex items-center gap-3 select-none">
          <div className="h-10 w-10 sm:h-11 sm:w-11 rounded-xl bg-[#102D55] flex items-center justify-center text-white shadow-md ring-1 ring-emerald-500/30 shrink-0 transition-transform hover:scale-105">
            <Store className="h-5 w-5 sm:h-6 sm:w-6 text-emerald-400" />
          </div>
          <div className="flex flex-col">
            <div className="flex items-center gap-1.5">
              <span className="text-xl sm:text-2xl font-black tracking-tight text-[#102D55] leading-none">
                OmniPOS
              </span>
            </div>
            <span className="hidden xs:block text-[10px] sm:text-xs font-semibold text-slate-500 tracking-wide leading-none mt-1">
              {isRtl ? 'نظام نقاط البيع وإدارة المخزون' : 'Point de Vente & Gestion'}
            </span>
          </div>
        </div>

        {/* Right Side: Language Selector & Controls */}
        <div className="flex items-center gap-2 select-none">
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
          className="w-full max-w-md rounded-2xl border border-[#D8E3F1] bg-white shadow-xl overflow-hidden p-6 sm:p-8 transition-all"
        >
          {/* Card Header: Title & Lock Badge */}
          <div className="flex items-center justify-between border-b border-slate-100 pb-5 mb-6">
            <div className={isRtl ? 'text-right' : 'text-left'}>
              <h1 className="text-2xl font-black text-[#102D55] tracking-tight">
                {needsSetup ? t.setupTitle : (isRtl ? 'تسجيل الدخول' : t.welcomeBack)}
              </h1>
              <p className="mt-1 text-xs text-slate-500 font-medium">
                {needsSetup ? t.setupSubtitle : (isRtl ? 'مرحباً بك في نظام OmniPOS' : t.welcomeSub)}
              </p>
            </div>
            <div className="h-12 w-12 rounded-2xl bg-[#EAF2FC] border border-blue-100 flex items-center justify-center text-[#102D55] shadow-2xs shrink-0">
              <Lock className="h-6 w-6 text-[#174A83]" />
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {needsSetup && (
              <>
                <div>
                  <label className="block text-xs font-bold text-[#102D55] mb-1.5">
                    {t.storeName}
                  </label>
                  <input
                    type="text"
                    required
                    value={storeName}
                    onChange={(e) => setStoreName(e.target.value)}
                    className="w-full rounded-xl border border-[#D8E3F1] bg-[#EAF2FC]/40 px-3.5 py-2.5 text-xs font-semibold text-[#102D55] focus:border-[#174A83] focus:bg-white focus:outline-none transition-colors"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-[#102D55] mb-1.5">
                    {t.fullName}
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ahmed Benali"
                    className="w-full rounded-xl border border-[#D8E3F1] bg-[#EAF2FC]/40 px-3.5 py-2.5 text-xs font-semibold text-[#102D55] focus:border-[#174A83] focus:bg-white focus:outline-none transition-colors"
                  />
                </div>
              </>
            )}

            {/* Username Field */}
            <div>
              <label className="block text-xs font-bold text-[#102D55] mb-1.5 flex items-center gap-1.5">
                <User className="h-3.5 w-3.5 text-[#174A83]" />
                <span>{t.username}</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  autoFocus
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={isRtl ? 'أدخل اسم المستخدم' : "Entrez votre nom d'utilisateur"}
                  className="w-full rounded-xl border border-[#D8E3F1] bg-white ps-10 pe-4 py-3 text-xs font-semibold text-[#102D55] placeholder:text-slate-400 focus:border-[#174A83] focus:ring-2 focus:ring-[#174A83]/15 focus:outline-none transition-all shadow-2xs"
                />
                <User className="h-4 w-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            {/* Password Field */}
            <div>
              <label className="block text-xs font-bold text-[#102D55] mb-1.5 flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-[#174A83]" />
                <span>{t.password}</span>
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isRtl ? 'أدخل كلمة المرور' : 'Entrez votre mot de passe'}
                  className="w-full rounded-xl border border-[#D8E3F1] bg-white ps-10 pe-10 py-3 text-xs font-semibold text-[#102D55] placeholder:text-slate-400 focus:border-[#174A83] focus:ring-2 focus:ring-[#174A83]/15 focus:outline-none transition-all shadow-2xs"
                />
                <Lock className="h-4 w-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute end-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#102D55] transition-colors p-1"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {/* Remember Me & Forgot Password Options */}
            {!needsSetup && (
              <div className="flex items-center justify-between text-xs pt-1">
                <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-700 text-xs select-none">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="rounded border-[#D8E3F1] text-[#102D55] focus:ring-[#174A83] h-4 w-4 cursor-pointer"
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
                  className="font-bold text-[#174A83] hover:underline inline-flex items-center gap-1 text-xs cursor-pointer"
                >
                  <span>{t.forgotPassword}</span>
                  <span className={isRtl ? 'rotate-180' : ''}>›</span>
                </button>
              </div>
            )}

            {needsSetup && (
              <label className="flex items-start gap-2.5 rounded-xl border border-[#D8E3F1] bg-[#EAF2FC]/50 p-3 text-xs font-medium text-[#102D55] cursor-pointer">
                <input
                  type="checkbox"
                  checked={seedCatalog}
                  onChange={(e) => setSeedCatalog(e.target.checked)}
                  className="mt-0.5 rounded border-[#D8E3F1] text-[#102D55] focus:ring-[#174A83] h-4 w-4"
                />
                <span>{t.seedCatalogLabel}</span>
              </label>
            )}

            {/* Login Button with Arrow / Login Icon */}
            <div className="pt-2">
              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#0c2340] hover:bg-[#133b6d] active:scale-[0.99] px-4 py-3 text-sm font-bold text-white disabled:opacity-50 transition-all shadow-md cursor-pointer"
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
          <div className="mt-6 text-center text-xs text-slate-400 font-medium pt-4 border-t border-slate-100">
            OmniPOS © 2026 {isRtl ? 'جميع الحقوق محفوظة' : 'Tous droits réservés'}
          </div>
        </div>
      </main>

      {/* Subtle Bottom Bar / Spacing */}
      <div className="py-2 text-center text-[11px] text-slate-400 font-medium z-10 shrink-0">
        OmniPOS Market System
      </div>
    </div>
  );
};
