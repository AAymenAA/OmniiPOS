import React, { Suspense, useEffect, useState } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Layout, type NavPage } from './components/Layout';
import { AuthScreen } from './pages/AuthScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TourProvider } from './tours/TourProvider';
import { GuidedTourOverlay } from './components/GuidedTourOverlay';
import { LoginUpdateModal } from './components/LoginUpdateModal';
import type { PermissionKey } from './types/omnipos';

const AboutPage = React.lazy(() => import('./pages/AboutPage').then((m) => ({ default: m.AboutPage })));
const CashBoxesPage = React.lazy(() => import('./pages/CashBoxesPage').then((m) => ({ default: m.CashBoxesPage })));
const CashRegisterPage = React.lazy(() => import('./pages/CashRegisterPage').then((m) => ({ default: m.CashRegisterPage })));
const CompanyAdminPortal = React.lazy(() => import('./pages/CompanyAdminPortal').then((m) => ({ default: m.CompanyAdminPortal })));
const DashboardPage = React.lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const DiscountsPage = React.lazy(() => import('./pages/DiscountsPage').then((m) => ({ default: m.DiscountsPage })));
const ExpensesPage = React.lazy(() => import('./pages/ExpensesPage').then((m) => ({ default: m.ExpensesPage })));
const InventoryPage = React.lazy(() => import('./pages/InventoryPage').then((m) => ({ default: m.InventoryPage })));
const InvoicesPage = React.lazy(() => import('./pages/InvoicesPage').then((m) => ({ default: m.InvoicesPage })));
const LoyaltyPage = React.lazy(() => import('./pages/LoyaltyPage').then((m) => ({ default: m.LoyaltyPage })));
const PayrollPage = React.lazy(() => import('./pages/PayrollPage').then((m) => ({ default: m.PayrollPage })));
const PosPage = React.lazy(() => import('./pages/PosPage').then((m) => ({ default: m.PosPage })));
const ProductsPage = React.lazy(() => import('./pages/ProductsPage').then((m) => ({ default: m.ProductsPage })));
const PurchasesPage = React.lazy(() => import('./pages/PurchasesPage').then((m) => ({ default: m.PurchasesPage })));
const ReportsPage = React.lazy(() => import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const ReturnsPage = React.lazy(() => import('./pages/ReturnsPage').then((m) => ({ default: m.ReturnsPage })));
const SettingsPage = React.lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const SuppliersPage = React.lazy(() => import('./pages/SuppliersPage').then((m) => ({ default: m.SuppliersPage })));
const UsersPage = React.lazy(() => import('./pages/UsersPage').then((m) => ({ default: m.UsersPage })));

const PAGE_ACCESS_RULES: Record<NavPage, { perm?: PermissionKey; adminOnly?: boolean }> = {
  dashboard: { perm: 'dashboard.view' },
  pos: { perm: 'pos.sell' },
  invoices: { perm: 'invoices.view' },
  returns: { perm: 'returns.view' },
  loyalty: { perm: 'pos.sell' },
  products: { perm: 'products.view' },
  discounts: { perm: 'products.view' },
  inventory: { perm: 'inventory.view' },
  suppliers: { perm: 'suppliers.view' },
  purchases: { perm: 'purchases.view' },
  cashRegister: { perm: 'cash.manage' },
  cashBoxes: { adminOnly: true },
  expenses: { perm: 'expenses.view' },
  payroll: { adminOnly: true },
  reports: { perm: 'reports.view' },
  users: { perm: 'users.manage' },
  settings: { perm: 'settings.manage' },
  about: {},
};

function isCompanyAdminUrl(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.hash === '#/company-admin' ||
    window.location.pathname.replace(/\/+$/, '') === '/company-admin'
  );
}

const PageLoader: React.FC<{ label: string }> = ({ label }) => (
  <div className="min-h-[240px] flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
    {label}
  </div>
);

const OmniPOSRouter: React.FC = () => {
  const { user, authLoading, hasPerm, t } = useApp();
  const [page, setPage] = useState<NavPage>('dashboard');
  const [companyAdminMode, setCompanyAdminMode] = useState<boolean>(() => isCompanyAdminUrl());
  const [pendingProductBarcode, setPendingProductBarcode] = useState<string | null>(null);

  const handleAddProductForBarcode = React.useCallback((barcode: string) => {
    setPendingProductBarcode(barcode);
    setPage('products');
  }, []);

  const consumePendingProductBarcode = React.useCallback(() => {
    setPendingProductBarcode(null);
  }, []);

  useEffect(() => {
    const syncRoute = () => {
      setCompanyAdminMode(isCompanyAdminUrl());
    };
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', syncRoute);
    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', syncRoute);
    };
  }, []);

  const openCompanyAdmin = React.useCallback(() => {
    try {
      window.history.pushState(null, '', '#/company-admin');
    } catch {
      window.location.hash = '#/company-admin';
    }
    setCompanyAdminMode(true);
  }, []);

  const exitCompanyAdmin = React.useCallback(() => {
    try {
      const cleanPath =
        window.location.pathname.replace(/\/+$/, '') === '/company-admin'
          ? '/'
          : window.location.pathname;
      window.history.pushState(null, '', cleanPath || '/');
    } catch {
      window.location.hash = '';
    }
    setCompanyAdminMode(false);
  }, []);

  const canAccessPage = React.useCallback(
    (target: NavPage): boolean => {
      const rule = PAGE_ACCESS_RULES[target];
      if (!rule) return true;
      if (rule.adminOnly && user?.role !== 'admin') return false;
      if (rule.perm && !hasPerm(rule.perm)) return false;
      return true;
    },
    [hasPerm, user?.role]
  );

  const resolveLandingPage = React.useCallback((): NavPage => {
    if (hasPerm('dashboard.view')) return 'dashboard';
    if (hasPerm('pos.sell')) return 'pos';
    if (hasPerm('inventory.view')) return 'inventory';
    if (hasPerm('products.view')) return 'products';
    if (hasPerm('invoices.view')) return 'invoices';
    if (hasPerm('reports.view')) return 'reports';
    return 'about';
  }, [hasPerm]);

  const lastUserIdRef = React.useRef<number | null>(null);
  useEffect(() => {
    if (!user) {
      lastUserIdRef.current = null;
      return;
    }
    if (lastUserIdRef.current !== user.id) {
      lastUserIdRef.current = user.id;
      setPage(resolveLandingPage());
    } else if (!canAccessPage(page)) {
      setPage(resolveLandingPage());
    }
  }, [user, resolveLandingPage, canAccessPage, page]);

  if (companyAdminMode) {
    return (
      <Suspense fallback={<PageLoader label={t.loading} />}>
        <CompanyAdminPortal onExit={exitCompanyAdmin} />
      </Suspense>
    );
  }

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0b1120] text-sm text-slate-500 dark:text-slate-400">
        {t.loading}
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onOpenCompanyAdmin={openCompanyAdmin} />;
  }

  const effectivePage = canAccessPage(page) ? page : resolveLandingPage();

  const renderPage = () => {
    switch (effectivePage) {
      case 'dashboard':
        return <DashboardPage onNavigate={setPage} />;
      case 'pos':
        return (
          <PosPage
            onNavigate={setPage}
            onAddProductForBarcode={handleAddProductForBarcode}
          />
        );
      case 'invoices':
        return <InvoicesPage />;
      case 'products':
        return (
          <ProductsPage
            initialNewProductBarcode={pendingProductBarcode}
            onConsumeInitialBarcode={consumePendingProductBarcode}
          />
        );
      case 'discounts':
        return <DiscountsPage />;
      case 'inventory':
        return <InventoryPage />;
      case 'returns':
        return <ReturnsPage />;
      case 'suppliers':
        return <SuppliersPage />;
      case 'purchases':
        return <PurchasesPage />;
      case 'expenses':
        return <ExpensesPage />;
      case 'cashRegister':
        return <CashRegisterPage />;
      case 'cashBoxes':
        return <CashBoxesPage />;
      case 'loyalty':
        return <LoyaltyPage />;
      case 'payroll':
        return <PayrollPage />;
      case 'reports':
        return <ReportsPage />;
      case 'users':
        return <UsersPage />;
      case 'settings':
        return <SettingsPage />;
      case 'about':
        return <AboutPage />;
      default:
        return <AboutPage />;
    }
  };

  return (
    <TourProvider currentPage={effectivePage} onNavigate={setPage}>
      <Layout currentPage={effectivePage} onNavigate={setPage}>
        <Suspense fallback={<PageLoader label={t.loading} />}>
          {renderPage()}
        </Suspense>
      </Layout>
      <GuidedTourOverlay />
      <LoginUpdateModal />
    </TourProvider>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <OmniPOSRouter />
      </AppProvider>
    </ErrorBoundary>
  );
}
