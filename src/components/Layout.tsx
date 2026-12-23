import React, { useEffect, useRef, useState } from 'react';
import {
  Banknote,
  BarChart3,
  Boxes,
  Calculator,
  ChevronDown,
  ClipboardList,
  CreditCard,
  Database,
  Download,
  Eye,
  EyeOff,
  Globe,
  Info,
  Landmark,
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
  Tag,
  Truck,
  UserCheck,
  Users,
  Wallet,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { PermissionKey } from '../types/omnipos';
import { formatDZD } from '../utils/format';
import { MissingProductsFloatingWidget } from './MissingProductsFloatingWidget';

export type NavPage =
  | 'dashboard'
  | 'pos'
  | 'invoices'
  | 'products'
  | 'discounts'
  | 'inventory'
  | 'returns'
  | 'suppliers'
  | 'purchases'
  | 'expenses'
  | 'cashRegister'
  | 'cashBoxes'
  | 'loyalty'
  | 'payroll'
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
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [showSessionAmount, setShowSessionAmount] = useState(false);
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

  type NavGroupKey = 'sales' | 'catalog' | 'finance' | 'system';

  const navItems: Array<{
    key: NavPage;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    group: NavGroupKey;
    perm?: PermissionKey;
    adminOnly?: boolean;
  }> = [
    { key: 'dashboard', label: t.nav.dashboard, icon: LayoutDashboard, group: 'sales', perm: 'dashboard.view' },
    { key: 'pos', label: t.nav.pos, icon: ShoppingCart, group: 'sales', perm: 'pos.sell' },
    { key: 'invoices', label: t.nav.invoices, icon: Receipt, group: 'sales', perm: 'invoices.view' },
    { key: 'returns', label: t.nav.returns, icon: RotateCcw, group: 'sales', perm: 'returns.view' },
    { key: 'loyalty', label: t.nav.loyalty, icon: CreditCard, group: 'sales', perm: 'pos.sell' },
    { key: 'products', label: t.nav.products, icon: Package, group: 'catalog', perm: 'products.view' },
    { key: 'discounts', label: t.nav.discounts, icon: Tag, group: 'catalog', perm: 'products.view' },
    { key: 'inventory', label: t.nav.inventory, icon: Boxes, group: 'catalog', perm: 'inventory.view' },
    { key: 'suppliers', label: t.nav.suppliers, icon: Truck, group: 'catalog', perm: 'suppliers.view' },
    { key: 'purchases', label: t.nav.purchases, icon: ClipboardList, group: 'catalog', perm: 'purchases.view' },
    { key: 'cashRegister', label: t.nav.cashRegister, icon: Calculator, group: 'finance', perm: 'cash.manage' },
    { key: 'cashBoxes', label: t.nav.cashBoxes, icon: Landmark, group: 'finance', adminOnly: true },
    { key: 'expenses', label: t.nav.expenses, icon: Wallet, group: 'finance', perm: 'expenses.view' },
    { key: 'payroll', label: t.nav.payroll, icon: Banknote, group: 'finance', adminOnly: true },
    { key: 'reports', label: t.nav.reports, icon: BarChart3, group: 'system', perm: 'reports.view' },
    { key: 'users', label: t.nav.users, icon: Users, group: 'system', perm: 'users.manage' },
    { key: 'settings', label: t.nav.settings, icon: Settings, group: 'system', perm: 'settings.manage' },
    { key: 'about', label: t.nav.about, icon: Info, group: 'system' },
  ];

  const groupLabels: Record<NavGroupKey, string> =
    lang === 'ar'
      ? {
          sales: 'المبيعات والعملاء',
          catalog: 'المنتجات والمخزون',
          finance: 'المالية والأجور',
          system: 'الإدارة والنظام',
        }
      : {
          sales: 'Ventes & Clients',
          catalog: 'Catalogue & Stock',
          finance: 'Finances & Paie',
          system: 'Administration',
        };

  const groupOrder: NavGroupKey[] = ['sales', 'catalog', 'finance', 'system'];
  const visibleNav = navItems.filter(
    (item) => (!item.adminOnly || user?.role === 'admin') && (!item.perm || hasPerm(item.perm))
  );
  const groupedNav = groupOrder
    .map((group) => ({
      key: group,
      label: groupLabels[group],
      items: visibleNav.filter((item) => item.group === group),
    }))
    .filter((group) => group.items.length > 0);

  const currentTitle = navItems.find((i) => i.key === currentPage)?.label || t.appName;
  const currency = settings?.currency || 'DZD';
  const isPosPage = currentPage === 'pos';

  const handleNavClick = (key: NavPage) => {
    onNavigate(key);
    setMobileMenuOpen(false);
  };

  return (
    <div
      className={`h-screen overflow-hidden flex ${
        isPosPage
          ? 'bg-[#EEF3F9] dark:bg-[#0b1120] text-[#102D55] dark:text-slate-100'
          : 'bg-[#f4f7fb] dark:bg-[#0b1120] text-slate-900 dark:text-slate-100'
      }`}
    >
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="no-print fixed inset-0 z-40 bg-slate-950/55 backdrop-blur-[1px] md:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        className={`no-print fixed md:static inset-y-0 start-0 z-50 h-full shrink-0 overflow-hidden bg-[#0f172a] text-slate-100 flex flex-col border-e border-slate-800/80 transition-[width,transform] duration-200 ease-out ${
          mobileMenuOpen
            ? 'translate-x-0 w-64 shadow-2xl'
            : lang === 'ar'
              ? 'translate-x-full md:translate-x-0'
              : '-translate-x-full md:translate-x-0'
        } ${isSidebarExpanded ? 'md:w-60' : 'md:w-16'}`}
      >
        <div
          className={`h-14 shrink-0 flex items-center border-b border-slate-800/80 ${
            isSidebarExpanded || mobileMenuOpen ? 'justify-between gap-2 px-3' : 'justify-center px-2'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => {
                if (mobileMenuOpen) {
                  setMobileMenuOpen(false);
                } else {
                  setIsSidebarExpanded((expanded) => !expanded);
                }
              }}
              title={isSidebarExpanded ? 'Collapse navigation' : 'Expand navigation'}
              aria-label={isSidebarExpanded ? 'Collapse navigation' : 'Expand navigation'}
              aria-expanded={isSidebarExpanded || mobileMenuOpen}
              className={
                isSidebarExpanded || mobileMenuOpen
                  ? 'h-9 w-9 shrink-0 inline-flex items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white transition-colors'
                  : 'h-10 w-10 shrink-0 inline-flex items-center justify-center rounded-xl text-slate-300 hover:bg-slate-800/90 hover:text-white hover:ring-1 hover:ring-inset hover:ring-slate-700/70 transition-all duration-150'
              }
            >
              {mobileMenuOpen ? (
                <X className="h-4.5 w-4.5" />
              ) : (
                <Menu className={isSidebarExpanded ? 'h-4.5 w-4.5' : 'h-[22px] w-[22px]'} />
              )}
            </button>
            {(isSidebarExpanded || mobileMenuOpen) && (
              <div className="min-w-0 flex items-center gap-2">
                <img
                  src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
                  alt="OmniPOS"
                  className="h-9 w-auto object-contain shrink-0 drop-shadow-[0_0_6px_rgba(255,255,255,0.45)]"
                />
                {settings?.store_name &&
                  settings.store_name.trim() &&
                  settings.store_name.trim() !== 'OmniPOS' && (
                    <span className="text-xs font-bold tracking-tight text-white truncate">
                      {settings.store_name}
                    </span>
                  )}
              </div>
            )}
          </div>
        </div>

        <nav
          data-tour="sidebar-nav"
          className={`flex-1 overflow-y-auto no-scrollbar py-3 ${
            isSidebarExpanded || mobileMenuOpen ? 'px-2.5 space-y-4' : 'px-2 space-y-1.5'
          }`}
        >
          {groupedNav.map((group, groupIndex) => {
            const expanded = isSidebarExpanded || mobileMenuOpen;
            return (
              <div
                key={group.key}
                className={expanded ? 'space-y-0.5' : 'flex flex-col items-center gap-1.5'}
              >
                {expanded ? (
                  <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400/90">
                    {group.label}
                  </div>
                ) : (
                  groupIndex > 0 && <div className="my-1 h-px w-7 rounded-full bg-slate-700/70" />
                )}
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = currentPage === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      data-tour={`nav-${item.key}`}
                      onClick={() => handleNavClick(item.key)}
                      title={!expanded ? item.label : undefined}
                      aria-label={item.label}
                      aria-current={active ? 'page' : undefined}
                      className={
                        expanded
                          ? `relative w-full flex items-center gap-2.5 px-2.5 rounded-lg h-9 text-[13px] font-medium transition-colors whitespace-nowrap ${
                              active
                                ? 'bg-[#00875A] text-white shadow-sm'
                                : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                            }`
                          : `group relative h-10 w-10 shrink-0 flex items-center justify-center rounded-xl transition-all duration-150 ${
                              active
                                ? 'bg-blue-500/20 text-sky-300 ring-1 ring-inset ring-sky-400/40 shadow-[0_2px_10px_rgba(14,165,233,0.18)] dark:bg-blue-500/25 dark:text-sky-200 dark:ring-blue-400/45 dark:shadow-[0_2px_12px_rgba(59,130,246,0.22)]'
                                : 'text-slate-300 hover:bg-slate-800/90 hover:text-white hover:ring-1 hover:ring-inset hover:ring-slate-700/70 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white dark:hover:ring-slate-600/60'
                            }`
                      }
                    >
                      <Icon
                        className={
                          expanded
                            ? 'h-4 w-4 shrink-0'
                            : `h-[22px] w-[22px] shrink-0 transition-transform duration-150 ${
                                active ? '' : 'group-hover:scale-105'
                              }`
                        }
                      />
                      {expanded && <span className="truncate">{item.label}</span>}
                      {item.key === 'settings' &&
                        hasPerm('settings.manage') &&
                        availableUpdate?.updateAvailable && (
                          <span
                            className={`h-2 w-2 rounded-full bg-amber-400 shrink-0 ${
                              expanded ? 'ms-auto' : 'absolute top-1.5 end-1.5 ring-2 ring-[#0f172a]'
                            }`}
                          />
                        )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* Cash Drawer Quick Status */}
        <div
          className={`border-t border-slate-800/80 space-y-2 ${
            isSidebarExpanded || mobileMenuOpen ? 'p-3' : 'p-2'
          }`}
        >
          {isInstallable && !isInstalled && (
            <button
              type="button"
              onClick={install}
              title={!(isSidebarExpanded || mobileMenuOpen) ? t.installDesktop : undefined}
              aria-label={t.installDesktop}
              className={
                isSidebarExpanded || mobileMenuOpen
                  ? 'w-full flex items-center justify-center rounded-lg bg-slate-800/90 border border-slate-700/80 h-9 text-xs font-medium text-emerald-400 hover:bg-slate-700 transition-colors gap-2 px-3'
                  : 'mx-auto h-10 w-10 flex items-center justify-center rounded-xl bg-slate-800/90 border border-slate-700/80 text-emerald-400 hover:bg-slate-700/90 hover:text-emerald-300 transition-all duration-150'
              }
            >
              <Download
                className={
                  isSidebarExpanded || mobileMenuOpen ? 'h-3.5 w-3.5 shrink-0' : 'h-5 w-5 shrink-0'
                }
              />
              {(isSidebarExpanded || mobileMenuOpen) && (
                <span className="truncate">{t.installDesktop}</span>
              )}
            </button>
          )}

          {isSidebarExpanded || mobileMenuOpen ? (
            <div data-tour="sidebar-cash-status" className="rounded-lg bg-slate-800/70 border border-slate-700/60 px-3 py-2.5 text-xs">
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
              className="mx-auto h-10 w-10 flex items-center justify-center rounded-xl bg-slate-800/60 border border-slate-700/50 transition-colors hover:bg-slate-800/90"
            >
              <Wallet
                className={
                  activeCashSession
                    ? 'h-[22px] w-[22px] text-emerald-400'
                    : 'h-[22px] w-[22px] text-amber-400'
                }
              />
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 h-full relative">
        {/* Clean Top Bar */}
        {isPosPage ? (
          <header className="no-print h-14 shrink-0 bg-white dark:bg-[#111b2e] border-b border-slate-200 dark:border-slate-800 px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-3">
            {/* Start Zone: Mobile menu + Cash Status + Live Connection */}
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open menu"
                className="md:hidden h-9 w-9 shrink-0 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Menu className="h-4 w-4" />
              </button>

              <div
                className={`hidden sm:inline-flex items-center gap-2 h-9 rounded-lg border px-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  activeCashSession
                    ? 'border-emerald-200 dark:border-emerald-500/35 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100/70'
                    : 'border-red-200 dark:border-red-500/35 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 hover:bg-red-100/70'
                }`}
              >
                <button
                  type="button"
                  disabled={!hasPerm('cash.manage')}
                  onClick={() => hasPerm('cash.manage') && onNavigate('cashRegister')}
                  className="inline-flex items-center gap-2 disabled:cursor-default cursor-pointer"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                      activeCashSession ? 'bg-emerald-500' : 'bg-red-500'
                    }`}
                  />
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
                    className="inline-flex items-center justify-center rounded p-0.5 text-current opacity-80 hover:opacity-100 hover:bg-emerald-200/50 dark:hover:bg-emerald-900/50 transition-colors cursor-pointer"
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
                className={`hidden md:inline-flex items-center gap-1.5 h-9 px-2 text-xs font-medium whitespace-nowrap ${
                  isOnline ? 'text-slate-600 dark:text-slate-300' : 'text-red-600 dark:text-red-400'
                }`}
              >
                {isOnline ? (
                  <>
                    <Wifi className="h-3.5 w-3.5 text-[#174A83] dark:text-sky-400" />
                    <span>{t.pos.onlineStatus}</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3.5 w-3.5" />
                    <span>{t.pos.offlineStatus}</span>
                  </>
                )}
              </div>

              <span className="hidden md:block h-4 w-px bg-slate-200 dark:bg-slate-700 shrink-0" />

              <div
                title={`${networkConfig.terminalName} (${networkConfig.terminalId})`}
                className="inline-flex items-center gap-1.5 h-9 px-2 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap"
              >
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    wsConnected ? 'bg-emerald-500' : 'bg-amber-400'
                  }`}
                />
                {networkConfig.mode === 'client' ? (
                  <Monitor className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                ) : (
                  <Server className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                )}
                <span className="max-w-[110px] truncate">{networkConfig.terminalName}</span>
                <span className="hidden xl:inline font-mono text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase">
                  · {dbEngine === 'postgres' ? 'PG' : 'SQLite'}
                </span>
              </div>
            </div>

            {/* End Zone: Fullscreen + Profile Dropdown + OmniPOS Logo */}
            <div data-tour="topbar-controls" className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={toggleFullscreen}
                title={isFullscreen ? t.exitFullscreen : t.enterFullscreen}
                className="inline-flex items-center gap-1.5 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap transition-colors"
              >
                {isFullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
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
                  className="inline-flex items-center gap-2 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 px-2.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap"
                >
                  <UserCheck className="h-3.5 w-3.5 text-[#174A83] dark:text-sky-400" />
                  <span className="max-w-[110px] truncate">{user?.full_name}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                </button>

                {profileMenuOpen && (
                  <div className="absolute end-0 mt-1.5 w-52 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-xl p-1.5 z-50 space-y-0.5 text-xs">
                    <div className="px-2.5 py-2 border-b border-slate-100 dark:border-slate-700 mb-1">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        {user?.full_name}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {user ? t.roles[user.role] : ''}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setLang(lang === 'ar' ? 'fr' : 'ar');
                        setProfileMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 font-medium transition-colors"
                    >
                      <Globe className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                      <span>{lang === 'ar' ? t.french : t.arabic}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        toggleTheme();
                        setProfileMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 font-medium transition-colors"
                    >
                      {theme === 'dark' ? (
                        <Sun className="h-3.5 w-3.5 text-amber-400" />
                      ) : (
                        <Moon className="h-3.5 w-3.5 text-slate-500" />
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
                        className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 font-medium transition-colors"
                      >
                        <Receipt className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                        <span>{t.nav.invoices}</span>
                      </button>
                    )}

                    <div className="my-1 border-t border-slate-100 dark:border-slate-700" />

                    <button
                      type="button"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        logout();
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-semibold transition-colors"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>{t.logout}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* OmniPOS Logo */}
              <div className="hidden sm:flex items-center gap-2 shrink-0 ps-1">
                <img
                  src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
                  alt="OmniPOS"
                  className="h-9 w-auto object-contain dark:drop-shadow-[0_0_6px_rgba(255,255,255,0.4)]"
                />
                {settings?.store_name &&
                  settings.store_name.trim() &&
                  settings.store_name.trim() !== 'OmniPOS' && (
                    <>
                      <span className="h-4 w-px bg-slate-200 dark:bg-slate-700 shrink-0" />
                      <span className="text-xs font-bold tracking-tight text-slate-800 dark:text-slate-100 whitespace-nowrap max-w-[140px] truncate">
                        {settings.store_name}
                      </span>
                    </>
                  )}
              </div>
            </div>
          </header>
        ) : (
          <header className="no-print h-14 shrink-0 bg-white dark:bg-[#111b2e] border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open menu"
                className="md:hidden h-9 w-9 shrink-0 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Menu className="h-4 w-4" />
              </button>
              <img
                src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
                alt="OmniPOS"
                className="hidden sm:block h-9 w-auto object-contain shrink-0 dark:drop-shadow-[0_0_6px_rgba(255,255,255,0.4)]"
              />
              <h1 className="text-base font-bold tracking-tight text-slate-900 dark:text-white truncate">
                {currentTitle}
              </h1>
            </div>

            <div data-tour="topbar-controls" className="flex items-center gap-2 text-xs shrink-0">
              {hasPerm('settings.manage') && availableUpdate?.updateAvailable && (
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="inline-flex items-center gap-1.5 h-9 rounded-lg border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/40 px-2.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 whitespace-nowrap transition-colors"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t.set.updateBadge}</span>
                </button>
              )}

              <div
                title={`${networkConfig.terminalName} (${networkConfig.terminalId})`}
                className="hidden sm:inline-flex items-center gap-1.5 h-9 px-2 text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap"
              >
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    wsConnected ? 'bg-emerald-500' : 'bg-amber-400'
                  }`}
                />
                {networkConfig.mode === 'client' ? (
                  <Monitor className="h-3.5 w-3.5 text-slate-400" />
                ) : (
                  <Server className="h-3.5 w-3.5 text-slate-400" />
                )}
                <span className="max-w-[110px] truncate">{networkConfig.terminalName}</span>
                <span className="hidden xl:inline-flex items-center gap-1 font-mono text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase">
                  · <Database className="h-2.5 w-2.5" />
                  {dbEngine === 'postgres' ? 'PG' : 'SQLite'}
                </span>
              </div>

              <span className="hidden sm:block h-4 w-px bg-slate-200 dark:bg-slate-700 shrink-0" />

              <button
                type="button"
                onClick={toggleFullscreen}
                title={isFullscreen ? t.exitFullscreen : t.enterFullscreen}
                className="inline-flex items-center justify-center h-9 w-9 sm:w-auto sm:px-2.5 gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap transition-colors"
              >
                {isFullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
                )}
                <span className="hidden lg:inline">
                  {isFullscreen ? t.exitFullscreen : t.enterFullscreen}
                </span>
              </button>

              <button
                type="button"
                onClick={toggleTheme}
                title={theme === 'dark' ? t.lightMode : t.darkMode}
                className="inline-flex items-center justify-center h-9 w-9 sm:w-auto sm:px-2.5 gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap transition-colors"
              >
                {theme === 'dark' ? (
                  <Sun className="h-3.5 w-3.5 text-amber-400" />
                ) : (
                  <Moon className="h-3.5 w-3.5 text-slate-500" />
                )}
                <span className="hidden lg:inline">
                  {theme === 'dark' ? t.lightMode : t.darkMode}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setLang(lang === 'ar' ? 'fr' : 'ar')}
                className="inline-flex items-center gap-1.5 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap transition-colors"
              >
                <Globe className="h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
                <span>{lang === 'ar' ? t.french : t.arabic}</span>
              </button>

              <span className="hidden md:block h-4 w-px bg-slate-200 dark:bg-slate-700 shrink-0" />

              <div className="hidden md:flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                <span className="font-semibold text-slate-800 dark:text-slate-100 max-w-[120px] truncate">
                  {user?.full_name}
                </span>
                <span aria-hidden="true">·</span>
                <span>{user ? t.roles[user.role] : ''}</span>
              </div>

              <button
                type="button"
                onClick={logout}
                className="inline-flex items-center justify-center gap-1.5 h-9 rounded-lg bg-red-600 px-3 text-xs font-semibold text-white hover:bg-red-700 transition-colors whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t.logout}</span>
              </button>
            </div>
          </header>
        )}

        {dbStartupError && (
          <div className="no-print bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-500/30 px-4 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
            <span>
              <strong>{t.database.fallbackWarning}</strong> {t.companyAdmin.dbRestrictedHint}
            </span>
          </div>
        )}

        <main
          className={
            currentPage === 'pos'
              ? 'flex-1 min-h-0 h-full overflow-y-auto lg:overflow-hidden p-2 sm:p-2.5'
              : 'flex-1 min-h-0 overflow-y-auto p-4 sm:p-6'
          }
        >
          <div
            className={
              currentPage === 'pos'
                ? 'h-full min-h-0 w-full flex flex-col'
                : 'mx-auto max-w-[1440px]'
            }
          >
            {children}
          </div>
        </main>
        <MissingProductsFloatingWidget />
      </div>
    </div>
  );
};
