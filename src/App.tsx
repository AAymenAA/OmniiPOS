import React, { useEffect, useState } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Layout, type NavPage } from './components/Layout';
import { AuthScreen } from './pages/AuthScreen';
import { CashBoxesPage } from './pages/CashBoxesPage';
import { CashRegisterPage } from './pages/CashRegisterPage';
import { DashboardPage } from './pages/DashboardPage';
import { DiscountsPage } from './pages/DiscountsPage';
import { ExpensesPage } from './pages/ExpensesPage';
import { InventoryPage } from './pages/InventoryPage';
import { InvoicesPage } from './pages/InvoicesPage';
import { LoyaltyPage } from './pages/LoyaltyPage';
import { PayrollPage } from './pages/PayrollPage';
import { PosPage } from './pages/PosPage';
import { ProductsPage } from './pages/ProductsPage';
import { PurchasesPage } from './pages/PurchasesPage';
import { ReportsPage } from './pages/ReportsPage';
import { ReturnsPage } from './pages/ReturnsPage';
import { SettingsPage } from './pages/SettingsPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { UsersPage } from './pages/UsersPage';
import { TourProvider } from './tours/TourProvider';
import { GuidedTourOverlay } from './components/GuidedTourOverlay';
import { LoginUpdateModal } from './components/LoginUpdateModal';
import { AboutPage } from './pages/AboutPage';
import { CompanyAdminPortal } from './pages/CompanyAdminPortal';

function isCompanyAdminUrl(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.hash === '#/company-admin' ||
    window.location.pathname.replace(/\/+$/, '') === '/company-admin'
  );
}

const OmniPOSRouter: React.FC = () => {
  const { user, authLoading, hasPerm, t } = useApp();
  const [page, setPage] = useState<NavPage>('dashboard');
  const [companyAdminMode, setCompanyAdminMode] = useState<boolean>(() => isCompanyAdminUrl());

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

  const resolveLandingPage = React.useCallback((): NavPage => {
    if (hasPerm('dashboard.view')) return 'dashboard';
    if (hasPerm('pos.sell')) return 'pos';
    if (hasPerm('inventory.view')) return 'inventory';
    if (hasPerm('products.view')) return 'products';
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
    }
  }, [user, resolveLandingPage]);

  if (companyAdminMode) {
    return <CompanyAdminPortal onExit={exitCompanyAdmin} />;
  }

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        {t.loading}
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onOpenCompanyAdmin={openCompanyAdmin} />;
  }

  const renderPage = () => {
    const effectivePage = page === 'dashboard' && !hasPerm('dashboard.view') ? resolveLandingPage() : page;
    switch (effectivePage) {
      case 'dashboard':
        return <DashboardPage onNavigate={setPage} />;
      case 'pos':
        return <PosPage onNavigate={setPage} />;
      case 'invoices':
        return <InvoicesPage />;
      case 'products':
        return <ProductsPage />;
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
        return <PosPage onNavigate={setPage} />;
    }
  };

  return (
    <TourProvider currentPage={page} onNavigate={setPage}>
      <Layout currentPage={page} onNavigate={setPage}>
        {renderPage()}
      </Layout>
      <GuidedTourOverlay />
      <LoginUpdateModal />
    </TourProvider>
  );
};

export default function App() {
  return (
    <AppProvider>
      <OmniPOSRouter />
    </AppProvider>
  );
}
