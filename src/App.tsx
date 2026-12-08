import React, { useEffect, useState } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Layout, type NavPage } from './components/Layout';
import { AuthScreen } from './pages/AuthScreen';
import { CashRegisterPage } from './pages/CashRegisterPage';
import { DashboardPage } from './pages/DashboardPage';
import { ExpensesPage } from './pages/ExpensesPage';
import { InventoryPage } from './pages/InventoryPage';
import { InvoicesPage } from './pages/InvoicesPage';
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

const OmniPOSRouter: React.FC = () => {
  const { user, authLoading, hasPerm, t } = useApp();
  const [page, setPage] = useState<NavPage>('dashboard');

  const resolveLandingPage = React.useCallback((): NavPage => {
    if (hasPerm('dashboard.view')) return 'dashboard';
    if (hasPerm('pos.sell')) return 'pos';
    if (hasPerm('inventory.view')) return 'inventory';
    if (hasPerm('products.view')) return 'products';
    if (hasPerm('reports.view')) return 'reports';
    return 'about';
  }, [hasPerm]);

  useEffect(() => {
    if (user) {
      setPage(resolveLandingPage());
    }
  }, [user, resolveLandingPage]);

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        {t.loading}
      </div>
    );
  }

  if (!user) {
    return <AuthScreen />;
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
