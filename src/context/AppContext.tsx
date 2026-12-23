import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { translations } from '../i18n/translations';
import {
  apiRequest,
  configureApiAuthHandlers,
  ensureValidSessionToken,
  getApiToken,
  revokeCurrentRefreshToken,
  setApiLanguage,
  setSessionTokens,
  type RefreshedSessionPayload,
} from '../services/api';
import type {
  ApplicationSettings,
  CashSession,
  DatabaseEngine,
  Language,
  LicenseStatusResponse,
  NetworkConfig,
  PermissionKey,
  RealtimeMessage,
  UpdateCheckResult,
  User,
} from '../types/omnipos';
import {
  DEFAULT_NETWORK_CONFIG,
  getWebSocketUrl,
  loadInitialNetworkConfig,
  persistNetworkConfig,
} from '../utils/networkConfig';

interface ToastItem {
  id: number;
  type: 'success' | 'error' | 'info';
  message: string;
}

interface ConfirmOptions {
  title?: string;
  message: string;
  onConfirm: () => Promise<void> | void;
}

export type ThemeMode = 'light' | 'dark';

interface AppContextValue {
  lang: Language;
  setLang: (lang: Language) => void;
  theme: ThemeMode;
  toggleTheme: () => void;
  isFullscreen: boolean;
  toggleFullscreen: () => void;
  t: (typeof translations)['fr'];
  user: User | null;
  permissions: PermissionKey[];
  settings: ApplicationSettings | null;
  activeCashSession: CashSession | null;
  availableUpdate: UpdateCheckResult | null;
  setAvailableUpdate: React.Dispatch<React.SetStateAction<UpdateCheckResult | null>>;
  checkForUpdates: (opts?: { repo?: string; branch?: string; silent?: boolean }) => Promise<UpdateCheckResult | null>;
  loginUpdatePromptDismissed: boolean;
  dismissLoginUpdatePrompt: () => void;
  needsSetup: boolean | null;
  authLoading: boolean;
  networkConfig: NetworkConfig;
  updateNetworkConfig: (next: Partial<NetworkConfig>) => Promise<NetworkConfig>;
  dbEngine: DatabaseEngine;
  dbStartupError: string | null;
  licenseStatus: LicenseStatusResponse | null;
  activateLicense: (activationKey: string) => Promise<LicenseStatusResponse>;
  wsConnected: boolean;
  onlineTerminals: string[];
  refreshSystemStatus: () => Promise<void>;
  subscribeRealtime: (listener: (msg: RealtimeMessage) => void) => () => void;
  setSessionData: (data: {
    user: User;
    token: string;
    refreshToken?: string;
    permissions: PermissionKey[];
    settings: ApplicationSettings;
  }) => void;
  logout: () => void;
  hasPerm: (perm: PermissionKey) => boolean;
  refreshActiveSession: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshCurrentUser: () => Promise<void>;
  notify: (type: 'success' | 'error' | 'info', message: string) => void;
  confirmAction: (opts: ConfirmOptions) => void;
  markSetupComplete: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Language>('ar');
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return localStorage.getItem('omnipos_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => Boolean(document.fullscreenElement));
  const [user, setUser] = useState<User | null>(null);
  const [permissions, setPermissions] = useState<PermissionKey[]>([]);
  const [settings, setSettings] = useState<ApplicationSettings | null>(null);
  const [activeCashSession, setActiveCashSession] = useState<CashSession | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateCheckResult | null>(null);
  const [loginUpdatePromptDismissed, setLoginUpdatePromptDismissed] = useState(false);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [networkConfig, setNetworkConfig] = useState<NetworkConfig>(DEFAULT_NETWORK_CONFIG);
  const [dbEngine, setDbEngine] = useState<DatabaseEngine>('sqlite');
  const [dbStartupError, setDbStartupError] = useState<string | null>(null);
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatusResponse | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [onlineTerminals, setOnlineTerminals] = useState<string[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmOptions | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [authTokenVersion, setAuthTokenVersion] = useState(0);

  const realtimeListenersRef = useRef(new Set<(msg: RealtimeMessage) => void>());

  const subscribeRealtime = useCallback((listener: (msg: RealtimeMessage) => void) => {
    realtimeListenersRef.current.add(listener);
    return () => {
      realtimeListenersRef.current.delete(listener);
    };
  }, []);

  const setLang = useCallback((nextLang: Language) => {
    setLangState(nextLang);
    setApiLanguage(nextLang);
    document.documentElement.lang = nextLang;
    document.documentElement.dir = nextLang === 'ar' ? 'rtl' : 'ltr';
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('omnipos_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    const syncFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', syncFs);
    return () => document.removeEventListener('fullscreenchange', syncFs);
  }, []);

  useEffect(() => {
    setApiLanguage(lang);
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  const refreshSystemStatus = useCallback(async () => {
    try {
      const [setupRes, healthRes, licenseRes] = await Promise.all([
        apiRequest<{ needsSetup: boolean; storeName: string }>('/setup/status'),
        apiRequest<{
          dbEngine?: DatabaseEngine;
          dbStartupError?: string | null;
          onlineTerminals?: string[];
        }>('/health').catch(() => null),
        apiRequest<LicenseStatusResponse>('/license/status').catch(() => null),
      ]);
      setNeedsSetup(setupRes.needsSetup);
      if (healthRes?.dbEngine === 'postgres' || healthRes?.dbEngine === 'sqlite') {
        setDbEngine(healthRes.dbEngine);
      }
      setDbStartupError(healthRes?.dbStartupError || null);
      if (Array.isArray(healthRes?.onlineTerminals)) {
        setOnlineTerminals(healthRes.onlineTerminals);
      }
      if (licenseRes) {
        setLicenseStatus(licenseRes);
      }
    } catch {
      setNeedsSetup(false);
    }
  }, []);

  const activateLicense = useCallback(
    async (activationKey: string): Promise<LicenseStatusResponse> => {
      const res = await apiRequest<LicenseStatusResponse>('/license/activate', {
        method: 'POST',
        body: JSON.stringify({ activationKey }),
      });
      setLicenseStatus(res);
      await refreshSystemStatus();
      return res;
    },
    [refreshSystemStatus]
  );

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const cfg = await loadInitialNetworkConfig();
        if (mounted) {
          setNetworkConfig(cfg);
        }
        await refreshSystemStatus();
      } finally {
        if (mounted) setAuthLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [refreshSystemStatus]);

  const mountedRef = useRef(true);
  const toastTimersRef = useRef(new Map<number, number>());

  useEffect(() => {
    mountedRef.current = true;
    const timers = toastTimersRef.current;
    return () => {
      mountedRef.current = false;
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const notify = useCallback((type: 'success' | 'error' | 'info', message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-4), { id, type, message }]);
    const timerId = window.setTimeout(() => {
      toastTimersRef.current.delete(id);
      if (mountedRef.current) {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }
    }, 4200);
    toastTimersRef.current.set(id, timerId);
  }, []);

  const refreshActiveSession = useCallback(async () => {
    try {
      const res = await apiRequest<{ session: CashSession | null }>('/cash-sessions/active');
      setActiveCashSession(res.session);
    } catch {
      // ignore if unauthenticated
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const s = await apiRequest<ApplicationSettings>('/settings');
      setSettings(s);
    } catch {
      // ignore
    }
  }, []);

  const refreshCurrentUser = useCallback(async () => {
    try {
      const me = await apiRequest<{
        user: User;
        permissions: PermissionKey[];
        settings: ApplicationSettings;
      }>('/auth/me');
      setUser(me.user);
      setPermissions(me.permissions);
      setSettings(me.settings);
    } catch {
      // ignore
    }
  }, []);

  const updateNetworkConfig = useCallback(
    async (next: Partial<NetworkConfig>) => {
      const saved = await persistNetworkConfig(next);
      setNetworkConfig(saved);
      return saved;
    },
    []
  );

  // Real-time LAN WebSocket sync when authenticated (always reads latest refreshed token)
  useEffect(() => {
    const currentToken = getApiToken();
    if (!user || !currentToken || typeof WebSocket === 'undefined') {
      setWsConnected(false);
      return;
    }

    let closedIntentionally = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempts = 0;

    const scheduleReconnect = (baseMs?: number) => {
      if (closedIntentionally) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      const delay =
        baseMs ?? Math.min(15_000, 2000 * Math.pow(2, Math.min(reconnectAttempts, 3)));
      reconnectAttempts = Math.min(reconnectAttempts + 1, 6);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (closedIntentionally) return;
      const latestToken = getApiToken();
      if (!latestToken) {
        setWsConnected(false);
        return;
      }

      let openedThisAttempt = false;
      try {
        const wsUrl = getWebSocketUrl(latestToken, networkConfig);
        socket = new WebSocket(wsUrl);

        socket.onopen = () => {
          openedThisAttempt = true;
          reconnectAttempts = 0;
          if (!closedIntentionally) {
            setWsConnected(true);
          }
        };

        socket.onmessage = (event) => {
          try {
            const msg = JSON.parse(String(event.data)) as RealtimeMessage;
            if (!msg || !msg.event) return;

            if (
              msg.event === 'cash:changed' ||
              msg.event === 'sale:created' ||
              msg.event === 'return:created' ||
              msg.event === 'database:restored' ||
              msg.event === 'database:reconfigured'
            ) {
              void refreshActiveSession();
            }
            if (
              msg.event === 'settings:changed' ||
              msg.event === 'database:restored' ||
              msg.event === 'database:reconfigured'
            ) {
              void refreshSettings();
            }
            if (
              msg.event === 'terminals:updated' ||
              msg.event === 'database:reconfigured' ||
              msg.event === 'database:restored'
            ) {
              void refreshSystemStatus();
            }

            for (const listener of realtimeListenersRef.current) {
              try {
                listener(msg);
              } catch {
                // ignore listener error
              }
            }
          } catch {
            // ignore invalid message
          }
        };

        socket.onerror = () => {
          if (!closedIntentionally) {
            setWsConnected(false);
          }
        };

        socket.onclose = () => {
          if (closedIntentionally) return;
          setWsConnected(false);
          if (!openedThisAttempt) {
            // Handshake may have failed with 401 due to an expired access token: refresh before retry
            void ensureValidSessionToken().then((refreshed) => {
              if (closedIntentionally) return;
              if (refreshed) {
                scheduleReconnect(1000);
              } else if (getApiToken()) {
                scheduleReconnect();
              }
            });
            return;
          }
          scheduleReconnect();
        };
      } catch {
        setWsConnected(false);
        scheduleReconnect();
      }
    };

    connect();

    return () => {
      closedIntentionally = true;
      setWsConnected(false);
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (socket) {
        try {
          socket.close();
        } catch {
          // ignore
        }
      }
    };
  }, [user, authTokenVersion, networkConfig, refreshActiveSession, refreshSettings, refreshSystemStatus]);

  const setSessionData = useCallback(
    (data: {
      user: User;
      token: string;
      refreshToken?: string;
      permissions: PermissionKey[];
      settings: ApplicationSettings;
    }) => {
      setSessionTokens(data.token, data.refreshToken ?? null);
      setAuthTokenVersion((v) => v + 1);
      setUser(data.user);
      setPermissions(data.permissions);
      setSettings(data.settings);
      setNeedsSetup(false);
      setLoginUpdatePromptDismissed(false);
      if (data.settings?.default_language === 'ar' || data.settings?.default_language === 'fr') {
        setLang(data.settings.default_language);
      }
      void refreshActiveSession();
      void refreshSystemStatus();
    },
    [refreshActiveSession, refreshSystemStatus, setLang]
  );

  const clearSessionState = useCallback(() => {
    setUser(null);
    setPermissions([]);
    setActiveCashSession(null);
    setAvailableUpdate(null);
    setLoginUpdatePromptDismissed(false);
    setWsConnected(false);
  }, []);

  const logout = useCallback(() => {
    void revokeCurrentRefreshToken();
    clearSessionState();
  }, [clearSessionState]);

  const sessionExpiredMessage = translations[lang].sessionExpired;

  useEffect(() => {
    configureApiAuthHandlers({
      onSessionRefreshed: (session: RefreshedSessionPayload) => {
        setUser(session.user);
        setPermissions(session.permissions);
        if (session.settings) {
          setSettings(session.settings);
        }
        setAuthTokenVersion((v) => v + 1);
      },
      onAuthExpired: () => {
        // Clear session state (without clearing POS cart in localStorage) and notify user
        clearSessionState();
        notify('error', sessionExpiredMessage);
      },
    });
  }, [clearSessionState, notify, sessionExpiredMessage]);

  const hasPerm = useCallback(
    (perm: PermissionKey) => permissions.includes(perm),
    [permissions]
  );

  const checkForUpdates = useCallback(
    async (opts: { repo?: string; branch?: string; silent?: boolean } = {}): Promise<UpdateCheckResult | null> => {
      if (!hasPerm('settings.manage')) return null;
      const targetRepo = (opts.repo ?? settings?.github_repo ?? '').trim();
      if (!targetRepo) return null;
      try {
        const res = await apiRequest<UpdateCheckResult>('/updates/check', {
          method: 'POST',
          body: JSON.stringify({
            repo: targetRepo,
            branch: (opts.branch ?? settings?.github_branch ?? 'main').trim() || 'main',
          }),
        });
        setAvailableUpdate(res);
        return res;
      } catch (err) {
        if (!opts.silent) {
          throw err;
        }
        return null;
      }
    },
    [hasPerm, settings?.github_branch, settings?.github_repo]
  );

  useEffect(() => {
    if (!user || !hasPerm('settings.manage') || !settings?.github_repo) return;
    void checkForUpdates({ silent: true });
    const timer = window.setInterval(() => {
      void checkForUpdates({ silent: true });
    }, 30 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [user, hasPerm, settings?.github_repo, checkForUpdates]);

  const confirmAction = useCallback((opts: ConfirmOptions) => {
    setConfirmState(opts);
  }, []);

  const markSetupComplete = useCallback(() => {
    setNeedsSetup(false);
  }, []);

  const dismissLoginUpdatePrompt = useCallback(() => {
    setLoginUpdatePromptDismissed(true);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      notify('info', lang === 'ar' ? 'المتصفح منع وضع ملء الشاشة في هذا الإطار' : 'Fullscreen blocked by browser');
    }
  }, [lang, notify]);

  const t = translations[lang] as (typeof translations)['fr'];

  return (
    <AppContext.Provider
      value={{
        lang,
        setLang,
        theme,
        toggleTheme,
        isFullscreen,
        toggleFullscreen,
        t,
        user,
        permissions,
        settings,
        activeCashSession,
        availableUpdate,
        setAvailableUpdate,
        checkForUpdates,
        loginUpdatePromptDismissed,
        dismissLoginUpdatePrompt,
        needsSetup,
        authLoading,
        networkConfig,
        updateNetworkConfig,
        dbEngine,
        dbStartupError,
        licenseStatus,
        activateLicense,
        wsConnected,
        onlineTerminals,
        refreshSystemStatus,
        subscribeRealtime,
        setSessionData,
        logout,
        hasPerm,
        refreshActiveSession,
        refreshSettings,
        refreshCurrentUser,
        notify,
        confirmAction,
        markSetupComplete,
      }}
    >
      {children}

      {/* Notification Toast Stack */}
      <div className="no-print fixed bottom-20 end-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
        {toasts.map((item) => (
          <div
            key={item.id}
            className={`pointer-events-auto rounded-lg border px-4 py-3 text-sm font-medium shadow-md transition-all ${
              item.type === 'success'
                ? 'bg-emerald-950 text-emerald-50 border-emerald-800'
                : item.type === 'error'
                  ? 'bg-red-950 text-red-50 border-red-800'
                  : 'bg-slate-900 text-slate-50 border-slate-700'
            }`}
          >
            {item.message}
          </div>
        ))}
      </div>

      {/* Confirmation Modal */}
      {confirmState && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <h3 className="text-base font-semibold text-slate-900">
              {confirmState.title || t.confirmTitle}
            </h3>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">{confirmState.message}</p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmState(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                {t.cancelBtn}
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={async () => {
                  setConfirmBusy(true);
                  try {
                    await confirmState.onConfirm();
                    setConfirmState(null);
                  } finally {
                    setConfirmBusy(false);
                  }
                }}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {confirmBusy ? t.loading : t.confirmBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppContext.Provider>
  );
};

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
