import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowUpRight, Calculator, Calendar, Clock } from 'lucide-react';
import { SalesBarChart } from '../components/Charts';
import type { NavPage } from '../components/Layout';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type { CashSession, SaleInvoice } from '../types/omnipos';
import { formatDateTime, formatDZD, formatQty } from '../utils/format';

interface DashboardData {
  mode?: 'today' | 'session' | 'range';
  range: { start: string; end: string };
  kpis: {
    total_sales_cents: number;
    total_returns_cents: number;
    net_sales_cents: number;
    total_purchase_cost_cents: number;
    paid_purchase_cost_cents: number;
    cogs_cents: number;
    gross_profit_cents: number;
    total_expenses_cents: number;
    sales_count: number;
    returns_count: number;
    total_products: number;
    low_stock_count: number;
    out_of_stock_count: number;
    expiring_count: number;
  };
  lowStockProducts: Array<{
    id: number;
    name_fr: string;
    name_ar: string;
    stock_qty: number;
    min_stock_qty: number;
  }>;
  expiringProducts: Array<{
    id: number;
    name_fr: string;
    name_ar: string;
    expiration_date: string;
    stock_qty: number;
  }>;
  bestSelling: Array<{
    product_id: number;
    product_name: string;
    name_fr: string | null;
    name_ar: string | null;
    total_units: number;
    total_revenue_cents: number;
  }>;
  recentSales: SaleInvoice[];
  dailyChart: Array<{ day: string; sales_cents: number; invoice_count: number }>;
  monthlyChart: Array<{ month: string; sales_cents: number }>;
  activeCashSession: CashSession | null;
}

export const DashboardPage: React.FC<{ onNavigate: (page: NavPage) => void }> = ({ onNavigate }) => {
  const { lang, t, settings, activeCashSession, notify } = useApp();
  const currency = settings?.currency || 'DZD';
  const [mode, setMode] = useState<'today' | 'session'>('today');
  const [chartMode, setChartMode] = useState<'daily' | 'monthly'>('daily');
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  const loadDashboard = useCallback(
    async (selectedMode: 'today' | 'session') => {
      setLoading(true);
      try {
        const res = await apiRequest<DashboardData>(
          `/dashboard?mode=${encodeURIComponent(selectedMode)}`
        );
        setData(res);
      } catch (err) {
        notify('error', err instanceof Error ? err.message : 'Failed to load dashboard');
      } finally {
        setLoading(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    loadDashboard(mode);
  }, [loadDashboard, mode, activeCashSession?.id, activeCashSession?.status]);

  useRealtimeEvent(
    [
      'sale:created',
      'return:created',
      'cash:changed',
      'expense:changed',
      'purchase:changed',
      'product:changed',
      'database:restored',
    ],
    () => {
      void loadDashboard(mode);
    }
  );

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-xl border border-slate-200 bg-white animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const kpis = data?.kpis;
  const displayedSession = data?.activeCashSession ?? activeCashSession;

  return (
    <div className="space-y-6">
      {/* Statistics Mode Controls (Today vs Current Session) */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 p-1 text-xs">
          <button
            type="button"
            onClick={() => setMode('today')}
            aria-pressed={mode === 'today'}
            className={`inline-flex items-center gap-2 rounded-md px-4 py-2 font-semibold transition-colors ${
              mode === 'today'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-700 hover:bg-white'
            }`}
          >
            <Calendar className="h-3.5 w-3.5" />
            <span>{t.dash.todayStats}</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('session')}
            aria-pressed={mode === 'session'}
            className={`inline-flex items-center gap-2 rounded-md px-4 py-2 font-semibold transition-colors ${
              mode === 'session'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-700 hover:bg-white'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>{t.dash.sessionStats}</span>
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {mode === 'today' ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-slate-700">
              <Calendar className="h-3.5 w-3.5 text-slate-500" />
              <span>{data?.range?.start || new Date().toISOString().slice(0, 10)}</span>
            </span>
          ) : displayedSession ? (
            <span className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 font-medium text-emerald-800">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              <span>
                {t.dash.sessionOpen} · {t.dash.sinceOpening} {formatDateTime(displayedSession.opened_at, lang)}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 font-medium text-amber-800">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              <span>{t.dash.sessionResetNotice}</span>
            </span>
          )}
        </div>
      </div>

      {/* Primary Financial KPIs */}
      <div data-tour="dashboard-kpis" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">{t.dash.totalSales}</div>
          <div className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {formatDZD(kpis?.total_sales_cents, lang, currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {kpis?.sales_count || 0} {t.dash.salesInvoices}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">{t.dash.totalReturns}</div>
          <div className="mt-1.5 font-mono text-xl font-bold text-red-600 tabular-nums">
            {formatDZD(kpis?.total_returns_cents, lang, currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {kpis?.returns_count || 0} {t.dash.returnInvoices}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">{t.dash.netSales}</div>
          <div className="mt-1.5 font-mono text-xl font-bold text-emerald-700 tabular-nums">
            {formatDZD(kpis?.net_sales_cents, lang, currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500">{t.dash.totalSales} - {t.dash.totalReturns}</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">{t.dash.paidPurchaseCost}</div>
          <div className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {formatDZD(kpis?.paid_purchase_cost_cents, lang, currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {t.dash.totalInvoiceCost}: {formatDZD(kpis?.total_purchase_cost_cents, lang, currency)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">{t.dash.totalExpenses}</div>
          <div className="mt-1.5 font-mono text-xl font-bold text-red-600 tabular-nums">
            {formatDZD(kpis?.total_expenses_cents, lang, currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500">{t.nav.expenses}</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">{t.dash.grossProfit}</div>
          <div
            className={`mt-1.5 font-mono text-xl font-bold tabular-nums ${
              (kpis?.gross_profit_cents || 0) >= 0 ? 'text-emerald-700' : 'text-red-600'
            }`}
          >
            {formatDZD(kpis?.gross_profit_cents, lang, currency)}
          </div>
          <div className="mt-1 text-xs text-slate-500">{t.dash.netSales} - {t.rep.cogs}</div>
        </div>
      </div>

      {/* Inventory & Cash Status Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('products')}
          className="text-start rounded-xl border border-slate-200 bg-white p-4 hover:border-slate-300 transition-colors"
        >
          <div className="text-xs text-slate-500">{t.dash.productsCount}</div>
          <div className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
            {kpis?.total_products || 0}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="text-start rounded-xl border border-slate-200 bg-white p-4 hover:border-amber-300 transition-colors"
        >
          <div className="text-xs text-slate-500">{t.dash.lowStock}</div>
          <div className="mt-1 font-mono text-lg font-bold text-amber-600 tabular-nums">
            {kpis?.low_stock_count || 0}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="text-start rounded-xl border border-slate-200 bg-white p-4 hover:border-red-300 transition-colors"
        >
          <div className="text-xs text-slate-500">{t.dash.outOfStock}</div>
          <div className="mt-1 font-mono text-lg font-bold text-red-600 tabular-nums">
            {kpis?.out_of_stock_count || 0}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="text-start rounded-xl border border-slate-200 bg-white p-4 hover:border-amber-300 transition-colors"
        >
          <div className="text-xs text-slate-500">{t.dash.expiringSoon}</div>
          <div className="mt-1 font-mono text-lg font-bold text-amber-600 tabular-nums">
            {kpis?.expiring_count || 0}
          </div>
        </button>

        <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>{t.dash.cashStatus}</span>
            <Calculator className="h-3.5 w-3.5 text-slate-400" />
          </div>
          {data?.activeCashSession ? (
            <div className="mt-1">
              <div className="font-mono text-base font-bold text-emerald-700 tabular-nums">
                {formatDZD(data.activeCashSession.expected_cash_cents, lang, currency)}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {data.activeCashSession.user_name_snapshot}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('cashRegister')}
              className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-amber-700 hover:underline"
            >
              <span>{t.dash.openSessionNow}</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Charts + Best Selling */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-4 mb-4">
            <h2 className="text-sm font-semibold text-slate-900">
              {chartMode === 'daily' ? t.dash.dailySalesChart : t.dash.monthlySalesChart}
            </h2>
            <div className="flex items-center rounded-lg bg-slate-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setChartMode('daily')}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  chartMode === 'daily' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {t.dash.today} / 14j
              </button>
              <button
                type="button"
                onClick={() => setChartMode('monthly')}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  chartMode === 'monthly' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {t.dash.thisMonth}
              </button>
            </div>
          </div>

          <SalesBarChart
            emptyText={t.noData}
            data={
              chartMode === 'daily'
                ? (data?.dailyChart || []).map((d) => ({
                    label: d.day,
                    valueCents: d.sales_cents,
                    count: d.invoice_count,
                  }))
                : (data?.monthlyChart || []).map((m) => ({
                    label: m.month,
                    valueCents: m.sales_cents,
                  }))
            }
          />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-3">{t.dash.bestSelling}</h2>
          {data?.bestSelling && data.bestSelling.length > 0 ? (
            <div className="divide-y divide-slate-100">
              {data.bestSelling.map((item) => (
                <div key={item.product_id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 truncate">
                      {lang === 'ar'
                        ? item.name_ar || item.product_name
                        : item.name_fr || item.product_name}
                    </div>
                    <div className="text-xs text-slate-500 tabular-nums">
                      {formatQty(item.total_units)} {t.dash.unitsSold}
                    </div>
                  </div>
                  <div className="font-mono text-xs font-semibold text-slate-900 tabular-nums shrink-0">
                    {formatDZD(item.total_revenue_cents, lang, currency)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-12 text-center text-xs text-slate-400">{t.noData}</div>
          )}
        </div>
      </div>

      {/* Recent Transactions & Stock Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-3">{t.dash.recentTransactions}</h2>
          {data?.recentSales && data.recentSales.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 text-start font-medium">{t.receipt.invoiceNo}</th>
                    <th className="py-2 text-start font-medium">{t.receipt.cashier}</th>
                    <th className="py-2 text-start font-medium">{t.date}</th>
                    <th className="py-2 text-end font-medium">{t.total}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.recentSales.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="py-2 font-mono font-medium text-slate-900">{s.invoice_number}</td>
                      <td className="py-2 text-slate-600">{s.cashier_name_snapshot}</td>
                      <td className="py-2 text-slate-500 tabular-nums">
                        {formatDateTime(s.created_at, lang)}
                      </td>
                      <td className="py-2 text-end font-mono font-semibold text-slate-900 tabular-nums">
                        {formatDZD(s.total_cents, lang, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-slate-400">{t.noData}</div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-900">{t.dash.stockAlerts}</h2>
            <AlertTriangle className="h-4 w-4 text-amber-600" />
          </div>
          {(data?.lowStockProducts?.length || 0) === 0 && (data?.expiringProducts?.length || 0) === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">{t.noData}</div>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {data?.lowStockProducts.map((p) => (
                <div key={`low-${p.id}`} className="py-2 flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-900 truncate">
                    {lang === 'ar' ? p.name_ar : p.name_fr}
                  </span>
                  <span
                    className={`font-mono font-semibold tabular-nums shrink-0 ${
                      p.stock_qty <= 0 ? 'text-red-600' : 'text-amber-600'
                    }`}
                  >
                    {formatQty(p.stock_qty)} / min {formatQty(p.min_stock_qty)}
                  </span>
                </div>
              ))}
              {data?.expiringProducts.map((p) => (
                <div key={`exp-${p.id}`} className="py-2 flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-900 truncate">
                    {lang === 'ar' ? p.name_ar : p.name_fr}
                  </span>
                  <span className="font-mono text-amber-700 tabular-nums shrink-0">
                    {p.expiration_date}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
