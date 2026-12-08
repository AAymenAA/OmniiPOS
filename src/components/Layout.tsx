import React, { useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Boxes,
  Calculator,
  ChevronDown,
  ClipboardList,
  Database,
  Download,
  Eye,
  EyeOff,
  Globe,
  Info,
  LayoutDashboard,
  LogOut,
  Maximize2,
  Menu,
  Minimize2,
  Monitor,
  Moon,
  Package,
  Receipt,
  RotateCcw,
  Server,
  Settings,
  ShoppingCart,
  Sun,
  Truck,
  UserCheck,
  Users,
  Wallet,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { PermissionKey } from '../types/omnipos';
import { formatDZD } from '../utils/format';
import { MissingProductsFloatingWidget } from './MissingProductsFloatingWidget';
import { NetworkConfigModal } from './NetworkConfigModal';

export type NavPage =
  | 'dashboard'
  | 'pos'
  | 'invoices'
  | 'products'
  | 'inventory'
  | 'returns'
  | 'suppliers'
  | 'purchases'
  | 'expenses'
  | 'cashRegister'
  | 'reports'
  | 'users'
  | 'settings'
  | 'about';

interface LayoutProps {
  currentPage: NavPage;
  onNavigate: (page: NavPage) => void;
  children: React.ReactNode;
}

export const Layout: React.FC<LayoutProps> = ({ currentPage, onNavigate, children }) => {
  const {
    lang,
    setLang,
    theme,
    toggleTheme,
    isFullscreen,
    toggleFullscreen,
    t,
    user,
    hasPerm,
    logout,
    activeCashSession,
    availableUpdate,
    settings,
    networkConfig,
    wsConnected,
    dbEngine,
    dbStartupError,
  } = useApp();
  const { isInstallable, isInstalled, install } = usePWAInstall();
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [showSessionAmount, setShowSessionAmount] = useState(false);
  const [networkModalOpen, setNetworkModalOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [profileMenuOpen]);

  const navItems: Array<{
    key: NavPage;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    perm?: PermissionKey;
  }> = [
    { key: 'dashboard', label: t.nav.dashboard, icon: LayoutDashboard, perm: 'dashboard.view' },
    { key: 'pos', label: t.nav.pos, icon: ShoppingCart, perm: 'pos.sell' },
    { key: 'invoices', label: t.nav.invoices, icon: Receipt, perm: 'invoices.view' },
    { key: 'products', label: t.nav.products, icon: Package, perm: 'products.view' },
    { key: 'inventory', label: t.nav.inventory, icon: Boxes, perm: 'inventory.view' },
    { key: 'returns', label: t.nav.returns, icon: RotateCcw, perm: 'returns.view' },
    { key: 'suppliers', label: t.nav.suppliers, icon: Truck, perm: 'suppliers.view' },
    { key: 'purchases', label: t.nav.purchases, icon: ClipboardList, perm: 'purchases.view' },
    { key: 'expenses', label: t.nav.expenses, icon: Wallet, perm: 'expenses.view' },
    { key: 'cashRegister', label: t.nav.cashRegister, icon: Calculator, perm: 'cash.manage' },
    { key: 'reports', label: t.nav.reports, icon: BarChart3, perm: 'reports.view' },
    { key: 'users', label: t.nav.users, icon: Users, perm: 'users.manage' },
    { key: 'settings', label: t.nav.settings, icon: Settings, perm: 'settings.manage' },
    { key: 'about', label: t.nav.about, icon: Info },
  ];

  const visibleNav = navItems.filter((item) => !item.perm || hasPerm(item.perm));
  const currentTitle = navItems.find((i) => i.key === currentPage)?.label || t.appName;
  const currency = settings?.currency || 'DZD';
  const isPosPage = currentPage === 'pos';
  return (
    <div
      className={`h-screen overflow-hidden flex ${
        isPosPage ? 'bg-[#EAF2FC]/55 text-[#102D55]' : 'bg-slate-50 text-slate-900'
      }`}
    >
      <aside
        className={`no-print h-full shrink-0 overflow-hidden bg-slate-900 text-slate-100 flex flex-col border-e border-slate-800 transition-[width] duration-300 ease-in-out ${
          isSidebarExpanded ? 'w-60' : 'w-16'
        }`}
      >
        <div
          className={`min-h-[65px] flex items-center border-b border-slate-800 ${
            isSidebarExpanded ? 'gap-3 px-4 py-3' : 'justify-center px-2 py-3'
          }`}
        >
          <button
            type="button"
            onClick={() => setIsSidebarExpanded((expanded) => !expanded)}
            title={isSidebarExpanded ? 'Collapse navigation' : 'Expand navigation'}
            aria-label={isSidebarExpanded ? 'Collapse navigation' : 'Expand navigation'}
            aria-expanded={isSidebarExpanded}
            className="h-10 w-10 shrink-0 inline-flex items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
          >
            <Menu className="h-5 w-5" />
          </button>
          {isSidebarExpanded && (
            <div className="min-w-0 flex items-center gap-2.5">
              <img
                src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
                alt="OmniPOS"
                className="h-12 w-auto object-contain shrink-0 drop-shadow-[0_0_6px_rgba(255,255,255,0.55)]"
              />
              {settings?.store_name && settings.store_name.trim() && settings.store_name.trim() !== 'OmniPOS' && (
                <div className="min-w-0">
                  <div className="text-xs font-bold tracking-tight text-white truncate">
                    {settings.store_name}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <nav
          data-tour="sidebar-nav"
          className={`flex-1 overflow-y-auto no-scrollbar py-3 space-y-1 ${
            isSidebarExpanded ? 'px-3' : 'px-2'
          }`}
        >
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = currentPage === item.key;
            return (
              <button
                key={item.key}
                type="button"
                data-tour={`nav-${item.key}`}
                onClick={() => onNavigate(item.key)}
                title={!isSidebarExpanded ? item.label : undefined}
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                className={`relative w-full flex items-center rounded-lg py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  isSidebarExpanded ? 'gap-3 px-3' : 'justify-center px-2'
                } ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {isSidebarExpanded && <span className="truncate">{item.label}</span>}
                {item.key === 'settings' && hasPerm('settings.manage') && availableUpdate?.updateAvailable && (
                  <span
                    className={`h-2 w-2 rounded-full bg-amber-400 shrink-0 ${
                      isSidebarExpanded ? 'ms-auto' : 'absolute top-2 end-2'
                    }`}
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Cash Drawer Quick Status */}
        <div
          className={`border-t border-slate-800 space-y-2.5 ${
            isSidebarExpanded ? 'p-3' : 'p-2'
          }`}
        >
          {isInstallable && !isInstalled && (
            <button
              type="button"
              onClick={install}
              title={!isSidebarExpanded ? t.installDesktop : undefined}
              aria-label={t.installDesktop}
              className={`w-full flex items-center justify-center rounded-lg bg-slate-800 border border-slate-700 py-2 text-xs font-medium text-emerald-400 hover:bg-slate-700 transition-colors ${
                isSidebarExpanded ? 'gap-2 px-3' : 'px-2'
              }`}
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              {isSidebarExpanded && <span className="truncate">{t.installDesktop}</span>}
            </button>
          )}

          {isSidebarExpanded ? (
            <div data-tour="sidebar-cash-status" className="rounded-lg bg-slate-800/70 px-3 py-2.5 text-xs">
              <div className="flex items-center justify-between text-slate-400">
                <span>{t.dash.cashStatus}</span>
                <span className={activeCashSession ? 'text-emerald-400 font-medium' : 'text-amber-400 font-medium'}>
                  {activeCashSession ? t.dash.sessionOpen : t.dash.sessionClosed}
                </span>
              </div>
              {activeCashSession && (
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span dir="ltr" className="font-mono text-sm font-semibold text-white tabular-nums">
                    {showSessionAmount
                      ? formatDZD(activeCashSession.expected_cash_cents, lang, currency)
                      : '••••'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowSessionAmount((visible) => !visible)}
                    title={
                      showSessionAmount
                        ? lang === 'ar'
                          ? 'إخفاء مبلغ الجلسة'
                          : 'Masquer le montant'
                        : lang === 'ar'
                          ? 'إظهار مبلغ الجلسة'
                          : 'Afficher le montant'
                    }
                    aria-label={
                      showSessionAmount
                        ? lang === 'ar'
                          ? 'إخفاء مبلغ الجلسة'
                          : 'Masquer le montant'
                        : lang === 'ar'
                          ? 'إظهار مبلغ الجلسة'
                          : 'Afficher le montant'
                    }
                    aria-pressed={showSessionAmount}
                    className="inline-flex items-center justify-center rounded p-0.5 text-slate-300 hover:bg-slate-700 hover:text-white transition-colors cursor-pointer"
                  >
                    {showSessionAmount ? (
                      <EyeOff className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Eye className="h-3.5 w-3.5 shrink-0" />
                    )}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div
              data-tour="sidebar-cash-status"
              title={`${t.dash.cashStatus}: ${
                activeCashSession ? t.dash.sessionOpen : t.dash.sessionClosed
              }`}
              aria-label={`${t.dash.cashStatus}: ${
                activeCashSession ? t.dash.sessionOpen : t.dash.sessionClosed
              }`}
              role="img"
              className="flex justify-center"
            >
              <Wallet
                className={activeCashSession ? 'h-5 w-5 text-emerald-400' : 'h-5 w-5 text-amber-400'}
              />
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 h-full relative">
        {/* Clean Top Bar */}
        {isPosPage ? (
          <header className="no-print min-h-14 py-1 shrink-0 bg-white border-b border-[#D8E3F1] px-3 sm:px-4 flex items-center justify-between gap-3">
            {/* Start Zone: Prominent Side-Menu Return + Cash Status + Live Connection */}
            <div className="flex items-center gap-2 min-w-0">
              <span className="hidden sm:block h-5 w-px bg-[#D8E3F1] shrink-0" />

              <div
                className={`hidden sm:inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  activeCashSession
                    ? 'border-[#00875A]/30 bg-emerald-50 text-[#00875A] hover:bg-emerald-100/70'
                    : 'border-red-200 bg-red-50 text-[#DC2626] hover:bg-red-100/70'
                }`}
              >
                <button
                  type="button"
                  disabled={!hasPerm('cash.manage')}
                  onClick={() => hasPerm('cash.manage') && onNavigate('cashRegister')}
                  className="inline-flex items-center gap-2 disabled:cursor-default cursor-pointer"
                >
                  <span>{activeCashSession ? t.dash.sessionOpen : t.dash.sessionClosed}</span>
                  {activeCashSession && (
                    <span dir="ltr" className="font-mono font-bold tabular-nums">
                      {showSessionAmount
                        ? formatDZD(activeCashSession.expected_cash_cents, lang, currency)
                        : '••••'}
                    </span>
                  )}
                </button>
                {activeCashSession && (
                  <button
                    type="button"
                    onClick={() => setShowSessionAmount((visible) => !visible)}
                    title={
                      showSessionAmount
                        ? lang === 'ar'
                          ? 'إخفاء مبلغ الجلسة'
                          : 'Masquer le montant'
                        : lang === 'ar'
                          ? 'إظهار مبلغ الجلسة'
                          : 'Afficher le montant'
                    }
                    aria-label={
                      showSessionAmount
                        ? lang === 'ar'
                          ? 'إخفاء مبلغ الجلسة'
                          : 'Masquer le montant'
                        : lang === 'ar'
                          ? 'إظهار مبلغ الجلسة'
                          : 'Afficher le montant'
                    }
                    aria-pressed={showSessionAmount}
                    className="inline-flex items-center justify-center rounded p-0.5 text-current opacity-85 hover:opacity-100 hover:bg-emerald-200/50 dark:hover:bg-emerald-900/50 transition-colors cursor-pointer"
                  >
                    {showSessionAmount ? (
                      <EyeOff className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Eye className="h-3.5 w-3.5 shrink-0" />
                    )}
                  </button>
                )}
              </div>

              <div
                className={`hidden md:inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                  isOnline
                    ? 'border-[#D8E3F1] bg-[#EAF2FC]/70 text-[#174A83]'
                    : 'border-red-200 bg-red-50 text-[#DC2626]'
                }`}
              >
                {isOnline ? (
                  <>
                    <Wifi className="h-3.5 w-3.5" />
                    <span>{t.pos.onlineStatus}</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3.5 w-3.5" />
                    <span>{t.pos.offlineStatus}</span>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => setNetworkModalOpen(true)}
                title={`${t.network.title} (${networkConfig.terminalName})`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8E3F1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#102D55] hover:bg-[#EAF2FC] whitespace-nowrap transition-colors cursor-pointer"
              >
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    wsConnected ? 'bg-emerald-500' : 'bg-amber-400'
                  }`}
                />
                {networkConfig.mode === 'client' ? (
                  <Monitor className="h-3.5 w-3.5 text-[#174A83]" />
                ) : (
                  <Server className="h-3.5 w-3.5 text-[#174A83]" />
                )}
                <span className="max-w-[110px] truncate">{networkConfig.terminalName}</span>
                <span className="hidden xl:inline rounded bg-[#EAF2FC] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#174A83] uppercase">
                  {dbEngine === 'postgres' ? 'PG' : 'SQLite'}
                </span>
              </button>
            </div>

            {/* End Zone (Visually Left in Arabic RTL): Fullscreen + Profile Dropdown + OmniPOS Logo */}
            <div data-tour="topbar-controls" className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={toggleFullscreen}
                title={isFullscreen ? t.exitFullscreen : t.enterFullscreen}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8E3F1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#102D55] hover:bg-[#EAF2FC] whitespace-nowrap transition-colors"
              >
                {isFullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5 text-[#174A83]" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5 text-[#174A83]" />
                )}
                <span className="hidden lg:inline">
                  {isFullscreen ? t.exitFullscreen : t.enterFullscreen}
                </span>
              </button>

              {/* Profile & Quick Settings Dropdown */}
              <div ref={profileMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setProfileMenuOpen((prev) => !prev)}
                  className="inline-flex items-center gap-2 rounded-lg border border-[#D8E3F1] bg-[#EAF2FC]/70 px-2.5 py-1.5 text-xs font-semibold text-[#102D55] hover:bg-[#EAF2FC] transition-colors whitespace-nowrap"
                >
                  <UserCheck className="h-3.5 w-3.5 text-[#174A83]" />
                  <span className="max-w-[110px] truncate">{user?.full_name}</span>
                  <span className="hidden xl:inline text-[11px] font-medium text-[#174A83]">
                    ({user ? t.roles[user.role] : ''})
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-[#174A83]" />
                </button>

                {profileMenuOpen && (
                  <div className="absolute end-0 mt-1.5 w-52 rounded-xl border border-[#D8E3F1] bg-white shadow-xl p-1.5 z-50 space-y-1 text-xs">
                    <div className="px-2.5 py-1.5 border-b border-[#D8E3F1]">
                      <div className="font-bold text-[#102D55] truncate">{user?.full_name}</div>
                      <div className="text-[11px] text-[#174A83]">
                        {user ? t.roles[user.role] : ''}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setLang(lang === 'ar' ? 'fr' : 'ar');
                        setProfileMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-[#102D55] hover:bg-[#EAF2FC] font-medium"
                    >
                      <Globe className="h-3.5 w-3.5 text-[#174A83]" />
                      <span>{lang === 'ar' ? t.french : t.arabic}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        toggleTheme();
                        setProfileMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-[#102D55] hover:bg-[#EAF2FC] font-medium"
                    >
                      {theme === 'dark' ? (
                        <Sun className="h-3.5 w-3.5 text-[#174A83]" />
                      ) : (
                        <Moon className="h-3.5 w-3.5 text-[#174A83]" />
                      )}
                      <span>{theme === 'dark' ? t.lightMode : t.darkMode}</span>
                    </button>

                    {hasPerm('invoices.view') && (
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          onNavigate('invoices');
                        }}
                        className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-[#102D55] hover:bg-[#EAF2FC] font-medium"
                      >
                        <Receipt className="h-3.5 w-3.5 text-[#174A83]" />
                        <span>{t.nav.invoices}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        logout();
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-[#DC2626] hover:bg-red-50 font-semibold"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>{t.logout}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* OmniPOS Logo Badge */}
              <div className="flex items-center gap-2 shrink-0">
                <img
                  src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
                  alt="OmniPOS"
                  className="h-11 sm:h-12 w-auto object-contain dark:drop-shadow-[0_0_6px_rgba(255,255,255,0.45)]"
                />
                {settings?.store_name && settings.store_name.trim() && settings.store_name.trim() !== 'OmniPOS' && (
                  <>
                    <span className="h-5 w-px bg-[#D8E3F1] shrink-0" />
                    <span className="text-xs font-extrabold tracking-tight text-[#102D55] whitespace-nowrap">
                      {settings.store_name}
                    </span>
                  </>
                )}
              </div>
            </div>
          </header>
        ) : (
          <header className="no-print min-h-15 py-1 shrink-0 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8">
            <div className="flex items-center gap-3 min-w-0">
              <img
                src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
                alt="OmniPOS"
                className="hidden sm:block h-11 w-auto object-contain shrink-0 dark:drop-shadow-[0_0_6px_rgba(255,255,255,0.45)]"
              />
              <h1 className="text-base font-semibold text-slate-900 truncate">{currentTitle}</h1>
            </div>

            <div data-tour="topbar-controls" className="flex items-center gap-2.5 text-xs text-slate-600 shrink-0">
              {hasPerm('settings.manage') && availableUpdate?.updateAvailable && (
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5 text-amber-700" />
                  <span>{t.set.updateBadge}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setNetworkModalOpen(true)}
                title={`${t.network.title} (${networkConfig.terminalId})`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
              >
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    wsConnected ? 'bg-emerald-500' : 'bg-amber-400'
                  }`}
                />
                {networkConfig.mode === 'client' ? (
                  <Monitor className="h-3.5 w-3.5 text-slate-500" />
                ) : (
                  <Server className="h-3.5 w-3.5 text-slate-500" />
                )}
                <span className="max-w-[110px] truncate">{networkConfig.terminalName}</span>
                <span className="hidden lg:inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600 uppercase">
                  <Database className="h-2.5 w-2.5" />
                  {dbEngine === 'postgres' ? 'PG' : 'SQLite'}
                </span>
              </button>
              <button
                type="button"
                onClick={toggleFullscreen}
                title={isFullscreen ? t.exitFullscreen : t.enterFullscreen}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                {isFullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5 text-slate-500" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5 text-slate-500" />
                )}
                <span className="hidden md:inline">
                  {isFullscreen ? t.exitFullscreen : t.enterFullscreen}
                </span>
              </button>

              <button
                type="button"
                onClick={toggleTheme}
                title={theme === 'dark' ? t.lightMode : t.darkMode}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                {theme === 'dark' ? (
                  <Sun className="h-3.5 w-3.5 text-amber-500" />
                ) : (
                  <Moon className="h-3.5 w-3.5 text-slate-500" />
                )}
                <span className="hidden md:inline">
                  {theme === 'dark' ? t.lightMode : t.darkMode}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setLang(lang === 'ar' ? 'fr' : 'ar')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Globe className="h-3.5 w-3.5 text-slate-500" />
                <span>{lang === 'ar' ? t.french : t.arabic}</span>
              </button>

              <div className="hidden sm:flex items-center gap-2 text-xs text-slate-600 whitespace-nowrap">
                <span className="font-medium text-slate-900">{user?.full_name}</span>
                <span aria-hidden="true">·</span>
                <span>{user ? t.roles[user.role] : ''}</span>
              </div>

              <button
                type="button"
                onClick={logout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-600 bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 hover:border-red-700 transition-colors whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>{t.logout}</span>
              </button>
            </div>
          </header>
        )}

        {dbStartupError && (
          <div className="no-print bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-900 flex items-center justify-between gap-3">
            <span>
              <strong>{t.database.fallbackWarning}</strong> {dbStartupError}
            </span>
            {hasPerm('settings.manage') && (
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="shrink-0 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
              >
                {t.nav.settings}
              </button>
            )}
          </div>
        )}

        <main
          className={
            currentPage === 'pos'
              ? 'flex-1 min-h-0 h-full overflow-y-auto lg:overflow-hidden p-2 sm:p-2.5'
              : 'flex-1 min-h-0 overflow-y-auto p-6'
          }
        >
          <div
            className={
              currentPage === 'pos'
                ? 'h-full min-h-0 w-full flex flex-col'
                : 'mx-auto max-w-[1360px]'
            }
          >
            {children}
          </div>
        </main>
        <MissingProductsFloatingWidget />
      </div>

      <NetworkConfigModal
        open={networkModalOpen}
        onClose={() => setNetworkModalOpen(false)}
      />
    </div>
  );
};
