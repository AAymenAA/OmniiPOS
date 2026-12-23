import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Calculator,
  Calendar,
  Clock,
  Layers,
  Monitor,
  UserCheck,
} from 'lucide-react';
import { SalesBarChart } from '../components/Charts';
import type { NavPage } from '../components/Layout';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type { CashSession, DashboardTerminalStat, SaleInvoice } from '../types/omnipos';
import { formatDateTime, formatDZD, formatQty } from '../utils/format';

interface DashboardData {
  mode?: 'today' | 'session' | 'range';
  terminalId?: string;
  selectedSessionId?: number | null;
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
  openSessions?: CashSession[];
  openSessionsCount?: number;
  expectedCashTotalCents?: number;
  terminalStats?: DashboardTerminalStat[];
}

export const DashboardPage: React.FC<{ onNavigate: (page: NavPage) => void }> = ({ onNavigate }) => {
  const { lang, t, settings, activeCashSession, networkConfig, notify } = useApp();
  const currency = settings?.currency || 'DZD';
  const [mode, setMode] = useState<'today' | 'session'>('today');
  // 'ALL' aggregates all open sessions across devices; numeric ID scopes to a specific open session (including other devices)
  const [selectedSessionId, setSelectedSessionId] = useState<'ALL' | number>('ALL');
  const [chartMode, setChartMode] = useState<'daily' | 'monthly'>('daily');
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  const mountedRef = useRef(true);
  const dashReqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadDashboard = useCallback(
    async (selectedMode: 'today' | 'session', sessionScope: 'ALL' | number) => {
      const reqId = ++dashReqSeqRef.current;
      setLoading(true);
      try {
        const query =
          selectedMode === 'today'
            ? '/dashboard?mode=today&terminalId=ALL'
            : sessionScope === 'ALL'
              ? '/dashboard?mode=session&terminalId=ALL'
              : `/dashboard?mode=session&sessionId=${sessionScope}`;
        const res = await apiRequest<DashboardData>(query);
        if (!mountedRef.current || reqId !== dashReqSeqRef.current) return;
        setData(res);
        if (
          selectedMode === 'session' &&
          sessionScope !== 'ALL' &&
          res.openSessions &&
          !res.openSessions.some((s) => s.id === sessionScope)
        ) {
          setSelectedSessionId('ALL');
        }
      } catch (err) {
        if (!mountedRef.current || reqId !== dashReqSeqRef.current) return;
        notify('error', err instanceof Error ? err.message : 'Failed to load dashboard');
      } finally {
        if (mountedRef.current && reqId === dashReqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [notify]
  );

  useEffect(() => {
    void loadDashboard(mode, selectedSessionId);
  }, [loadDashboard, mode, selectedSessionId, activeCashSession?.id, activeCashSession?.status]);

  useRealtimeEvent(
    [
      'sale:created',
      'return:created',
      'cash:changed',
      'terminals:updated',
      'expense:changed',
      'purchase:changed',
      'product:changed',
      'database:restored',
    ],
    () => {
      void loadDashboard(mode, selectedSessionId);
    },
    { debounceMs: 400 }
  );

  if (loading && !data) {
    return (
      <div className="space-y-5">
        <div className="h-14 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div
              key={i}
              className="h-24 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] animate-pulse"
            />
          ))}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3.5">
          {[1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className={`h-20 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] animate-pulse ${
                i === 5 ? 'col-span-2 sm:col-span-4 lg:col-span-1' : ''
              }`}
            />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 h-64 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] animate-pulse" />
          <div className="h-64 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] animate-pulse" />
        </div>
      </div>
    );
  }

  const kpis = data?.kpis;
  const terminalStats = data?.terminalStats || [];
  const openSessions = data?.openSessions || [];
  const openSessionsCount = data?.openSessionsCount ?? openSessions.length;
  const expectedCashTotalCents =
    data?.expectedCashTotalCents ??
    openSessions.reduce((sum, s) => sum + Number(s.expected_cash_cents || 0), 0);

  const focusedSession: CashSession | null =
    selectedSessionId !== 'ALL'
      ? (openSessions.find((s) => s.id === selectedSessionId) ?? data?.activeCashSession ?? null)
      : openSessions.length === 1
        ? openSessions[0]
        : null;

  const isAllSessionScope = mode === 'session' && selectedSessionId === 'ALL' && openSessions.length !== 1;

  const handleInspectTerminalSession = (ts: DashboardTerminalStat) => {
    if (ts.activeSession) {
      setMode('session');
      setSelectedSessionId(ts.activeSession.id);
    }
  };

  return (
    <div className="space-y-5">
      {/* Statistics Mode & Cross-Device Open Session Controls */}
      <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] px-4 sm:px-5 py-3.5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-900/70 p-1 text-xs">
            <button
              type="button"
              onClick={() => setMode('today')}
              aria-pressed={mode === 'today'}
              className={`inline-flex items-center gap-2 rounded-md h-8 px-3.5 font-semibold transition-all cursor-pointer ${
                mode === 'today'
                  ? 'bg-[#102D55] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'
              }`}
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>{t.dash.todayStats}</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('session')}
              aria-pressed={mode === 'session'}
              className={`inline-flex items-center gap-2 rounded-md h-8 px-3.5 font-semibold transition-all cursor-pointer ${
                mode === 'session'
                  ? 'bg-[#102D55] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>{t.dash.sessionStats}</span>
              {openSessionsCount > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                    mode === 'session'
                      ? 'bg-[#00875A] text-white'
                      : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                  }`}
                >
                  {openSessionsCount}
                </span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-600 dark:text-slate-300">
            {mode === 'today' ? (
              <>
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                  <Layers className="h-3.5 w-3.5" />
                  <span>{t.dash.allRegistersSummary}</span>
                </span>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                <span className="inline-flex items-center gap-1.5 font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                  <Calendar className="h-3.5 w-3.5 text-slate-400" />
                  <span>{data?.range?.start || new Date().toISOString().slice(0, 10)}</span>
                </span>
              </>
            ) : openSessionsCount === 0 ? (
              <span className="inline-flex items-center gap-2 font-medium text-amber-700 dark:text-amber-300">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                <span>{t.dash.noOpenSessionsAnywhere}</span>
              </span>
            ) : focusedSession ? (
              <span className="inline-flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span>
                  {focusedSession.terminal_name_snapshot || focusedSession.terminal_id} ·{' '}
                  {focusedSession.user_name_snapshot} · {t.dash.sinceOpening}{' '}
                  {formatDateTime(focusedSession.opened_at, lang)}
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span>
                  {openSessionsCount} {t.dash.openRegistersCount}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Cross-Device Open Session Selector (shown in "Since Session Opened" mode) */}
        {mode === 'session' && (
          <div className="space-y-3 border-t border-slate-100 dark:border-slate-800 pt-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <span className="font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Monitor className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{t.dash.selectOpenSession}</span>
              </span>

              {openSessions.length > 0 && (
                <select
                  aria-label={t.dash.selectOpenSession}
                  value={selectedSessionId === 'ALL' ? 'ALL' : String(selectedSessionId)}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedSessionId(val === 'ALL' ? 'ALL' : Number(val));
                  }}
                  className="h-9 max-w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0f172a] px-3 text-xs font-medium text-slate-800 dark:text-slate-100"
                >
                  {openSessions.length > 1 && (
                    <option value="ALL">
                      {t.dash.allOpenSessions} ({openSessions.length})
                    </option>
                  )}
                  {openSessions.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.terminal_name_snapshot || s.terminal_id} ({s.terminal_id}) —{' '}
                      {s.user_name_snapshot} — {formatDZD(s.expected_cash_cents, lang, currency)}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {openSessions.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {openSessions.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSelectedSessionId('ALL')}
                    aria-pressed={selectedSessionId === 'ALL'}
                    className={`inline-flex min-h-[36px] items-center gap-2 rounded-lg border px-3 py-1.5 font-semibold transition-colors cursor-pointer ${
                      selectedSessionId === 'ALL'
                        ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-600 dark:bg-slate-700'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0f172a] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    <span>{t.dash.allOpenSessions}</span>
                    <span
                      className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${
                        selectedSessionId === 'ALL'
                          ? 'bg-white/20 text-white'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {openSessions.length}
                    </span>
                  </button>
                )}

                {openSessions.map((s) => {
                  const isActive =
                    selectedSessionId === s.id || (selectedSessionId === 'ALL' && openSessions.length === 1);
                  const isCurrentDevice = s.terminal_id === networkConfig.terminalId;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedSessionId(s.id)}
                      aria-pressed={isActive}
                      className={`inline-flex min-h-[36px] flex-wrap items-center gap-2 rounded-lg border px-3 py-1.5 text-start transition-colors cursor-pointer ${
                        isActive
                          ? 'border-emerald-700 bg-emerald-700 text-white dark:border-emerald-600 dark:bg-emerald-700'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0f172a] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" />
                      <Monitor className="h-3.5 w-3.5 shrink-0" />
                      <span className="font-semibold">
                        {s.terminal_name_snapshot || s.terminal_id}
                      </span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded ${
                          isActive
                            ? 'bg-white/20 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {s.user_name_snapshot}
                      </span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                          isActive
                            ? 'bg-white/15 text-white'
                            : isCurrentDevice
                              ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                              : 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        {isCurrentDevice ? t.dash.currentDeviceBadge : t.dash.otherDeviceBadge}
                      </span>
                      <span
                        className={`font-mono text-[11px] font-bold tabular-nums ${
                          isActive ? 'text-white' : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {formatDZD(s.expected_cash_cents, lang, currency)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/35 px-3.5 py-2.5 text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                <span>{t.dash.noOpenSessionsAnywhere}</span>
                <button
                  type="button"
                  onClick={() => onNavigate('cashRegister')}
                  className="inline-flex items-center gap-1 font-semibold underline cursor-pointer"
                >
                  <span>{t.dash.openSessionNow}</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Selected Session Cash Drawer Breakdown (in "Since Session Opened" mode) */}
      {mode === 'session' && focusedSession && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 sm:p-5 space-y-3.5 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
              <UserCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <span>{t.dash.sessionBreakdownTitle}:</span>
              <span className="font-bold text-emerald-700 dark:text-emerald-400">
                {focusedSession.terminal_name_snapshot || focusedSession.terminal_id}
              </span>
              <span className="rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 font-mono text-xs border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300">
                {focusedSession.terminal_id}
              </span>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {t.dash.openedByLabel}: <strong className="text-slate-800 dark:text-slate-200">{focusedSession.user_name_snapshot}</strong> ·{' '}
              {formatDateTime(focusedSession.opened_at, lang)}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div className="flex flex-col justify-between h-full rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-[#0f172a] p-3">
              <div className="text-slate-500 dark:text-slate-400">{t.cash.openingCash}</div>
              <div className="mt-1.5 font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                {formatDZD(
                  (focusedSession.opening_cash_cents || 0) + (focusedSession.opening_float_cents || 0),
                  lang,
                  currency
                )}
              </div>
            </div>
            <div className="flex flex-col justify-between h-full rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-[#0f172a] p-3">
              <div className="text-slate-500 dark:text-slate-400">{t.cash.cashSales}</div>
              <div className="mt-1.5 font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {formatDZD(focusedSession.cash_sales_cents, lang, currency)}
              </div>
            </div>
            <div className="flex flex-col justify-between h-full rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-[#0f172a] p-3">
              <div className="text-slate-500 dark:text-slate-400">{t.cash.cashReturns}</div>
              <div className="mt-1.5 font-mono font-bold text-red-600 dark:text-red-400 tabular-nums">
                {formatDZD(focusedSession.cash_returns_cents, lang, currency)}
              </div>
            </div>
            <div className="flex flex-col justify-between h-full rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-[#0f172a] p-3">
              <div className="text-slate-500 dark:text-slate-400">{t.cash.cashExpenses}</div>
              <div className="mt-1.5 font-mono font-bold text-red-600 dark:text-red-400 tabular-nums">
                {formatDZD(focusedSession.cash_expenses_cents, lang, currency)}
              </div>
            </div>
            <div className="flex flex-col justify-between h-full rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-[#0f172a] p-3">
              <div className="text-slate-500 dark:text-slate-400">{t.cash.supplierPayments}</div>
              <div className="mt-1.5 font-mono font-bold text-red-600 dark:text-red-400 tabular-nums">
                {formatDZD(focusedSession.supplier_payments_cents, lang, currency)}
              </div>
            </div>
            <div className="flex flex-col justify-between h-full rounded-lg border border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/35 p-3">
              <div className="text-emerald-800 dark:text-emerald-300 font-medium">{t.cash.expectedCash}</div>
              <div className="mt-1.5 font-mono font-bold text-emerald-900 dark:text-emerald-200 tabular-nums">
                {formatDZD(focusedSession.expected_cash_cents, lang, currency)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Primary Financial KPIs */}
      <div
        data-tour="dashboard-kpis"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
      >
        <div className="flex flex-col justify-between h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 sm:p-5 shadow-2xs transition-shadow hover:shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.dash.totalSales}</div>
          <div className="mt-2 font-mono text-xl font-bold text-slate-900 dark:text-white tabular-nums tracking-tight whitespace-nowrap">
            {formatDZD(kpis?.total_sales_cents, lang, currency)}
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {kpis?.sales_count || 0} {t.dash.salesInvoices}
          </div>
        </div>

        <div className="flex flex-col justify-between h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 sm:p-5 shadow-2xs transition-shadow hover:shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.dash.totalReturns}</div>
          <div className="mt-2 font-mono text-xl font-bold text-red-600 dark:text-red-400 tabular-nums tracking-tight whitespace-nowrap">
            {formatDZD(kpis?.total_returns_cents, lang, currency)}
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {kpis?.returns_count || 0} {t.dash.returnInvoices}
          </div>
        </div>

        <div className="flex flex-col justify-between h-full rounded-xl border border-emerald-200/80 dark:border-emerald-500/30 bg-white dark:bg-[#162032] p-4 sm:p-5 shadow-2xs transition-shadow hover:shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.dash.netSales}</div>
          <div
            className={`mt-2 font-mono text-xl font-bold tabular-nums tracking-tight whitespace-nowrap ${
              (kpis?.net_sales_cents || 0) >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {formatDZD(kpis?.net_sales_cents, lang, currency)}
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            {t.dash.totalSales} - {t.dash.totalReturns}
          </div>
        </div>

        <div className="flex flex-col justify-between h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 sm:p-5 shadow-2xs transition-shadow hover:shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.dash.paidPurchaseCost}</div>
          <div className="mt-2 font-mono text-xl font-bold text-slate-900 dark:text-white tabular-nums tracking-tight whitespace-nowrap">
            {formatDZD(kpis?.paid_purchase_cost_cents, lang, currency)}
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {t.dash.totalInvoiceCost}: {formatDZD(kpis?.total_purchase_cost_cents, lang, currency)}
          </div>
        </div>

        <div className="flex flex-col justify-between h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 sm:p-5 shadow-2xs transition-shadow hover:shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.dash.totalExpenses}</div>
          <div className="mt-2 font-mono text-xl font-bold text-red-600 dark:text-red-400 tabular-nums tracking-tight whitespace-nowrap">
            {formatDZD(kpis?.total_expenses_cents, lang, currency)}
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">{t.nav.expenses}</div>
        </div>

        <div className="flex flex-col justify-between h-full rounded-xl border border-blue-200/80 dark:border-sky-500/30 bg-white dark:bg-[#162032] p-4 sm:p-5 shadow-2xs transition-shadow hover:shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.dash.grossProfit}</div>
          <div
            className={`mt-2 font-mono text-xl font-bold tabular-nums tracking-tight whitespace-nowrap ${
              (kpis?.gross_profit_cents || 0) >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {formatDZD(kpis?.gross_profit_cents, lang, currency)}
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            ({t.dash.totalSales} - {t.dash.totalReturns}) - {t.rep.cogs}
          </div>
        </div>
      </div>

      {/* Inventory & Cash Status Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3.5">
        <button
          type="button"
          onClick={() => onNavigate('products')}
          className="flex flex-col justify-between h-full min-h-[84px] text-start rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 shadow-2xs hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.dash.productsCount}</div>
          <div className="mt-1.5 font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {kpis?.total_products || 0}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="flex flex-col justify-between h-full min-h-[84px] text-start rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 shadow-2xs hover:border-amber-300 dark:hover:border-amber-500/50 transition-colors"
        >
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.dash.lowStock}</div>
          <div className="mt-1.5 font-mono text-lg font-bold text-amber-600 dark:text-amber-400 tabular-nums">
            {kpis?.low_stock_count || 0}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="flex flex-col justify-between h-full min-h-[84px] text-start rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 shadow-2xs hover:border-red-300 dark:hover:border-red-500/50 transition-colors"
        >
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.dash.outOfStock}</div>
          <div className="mt-1.5 font-mono text-lg font-bold text-red-600 dark:text-red-400 tabular-nums">
            {kpis?.out_of_stock_count || 0}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="flex flex-col justify-between h-full min-h-[84px] text-start rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 shadow-2xs hover:border-amber-300 dark:hover:border-amber-500/50 transition-colors"
        >
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.dash.expiringSoon}</div>
          <div className="mt-1.5 font-mono text-lg font-bold text-amber-600 dark:text-amber-400 tabular-nums">
            {kpis?.expiring_count || 0}
          </div>
        </button>

        <div className="col-span-2 sm:col-span-4 lg:col-span-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 shadow-2xs flex flex-col justify-between h-full min-h-[84px]">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="truncate">
              {mode === 'today' || isAllSessionScope ? t.dash.totalExpectedCashAll : t.dash.cashStatus}
            </span>
            <Calculator className="h-3.5 w-3.5 text-slate-400 shrink-0" />
          </div>
          {mode === 'today' || isAllSessionScope ? (
            openSessionsCount > 0 ? (
              <button
                type="button"
                onClick={() => onNavigate('cashRegister')}
                className="mt-1 text-start group"
              >
                <div className="font-mono text-base font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {formatDZD(expectedCashTotalCents, lang, currency)}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate group-hover:underline">
                  {openSessionsCount} {t.dash.openRegistersCount}
                </div>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('cashRegister')}
                className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline"
              >
                <span>{t.dash.openSessionNow}</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            )
          ) : focusedSession ? (
            <button
              type="button"
              onClick={() => onNavigate('cashRegister')}
              className="mt-1 text-start group"
            >
              <div className="font-mono text-base font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {formatDZD(focusedSession.expected_cash_cents, lang, currency)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate group-hover:underline">
                {focusedSession.terminal_name_snapshot || focusedSession.terminal_id} ·{' '}
                {focusedSession.user_name_snapshot}
              </div>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('cashRegister')}
              className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline"
            >
              <span>{t.dash.openSessionNow}</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Per-Register Individual Statistics Breakdown (Each Box Today + Active Session Quick Jump) */}
      {terminalStats.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-5 space-y-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Monitor className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <span>{t.dash.perRegisterTitle}</span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {t.dash.perRegisterSessionSubtitle}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {terminalStats.map((ts) => {
              const isOpen = Boolean(ts.activeSession);
              const isInspectingThisSession =
                mode === 'session' &&
                ts.activeSession &&
                (selectedSessionId === ts.activeSession.id ||
                  (selectedSessionId === 'ALL' && openSessions.length === 1));
              return (
                <div
                  key={ts.terminal_id}
                  className={`flex flex-col h-full rounded-xl border p-4 transition-all space-y-3 shadow-2xs ${
                    isInspectingThisSession
                      ? 'border-emerald-500 dark:border-emerald-500/60 bg-white dark:bg-[#1b2840] ring-1 ring-emerald-500/30'
                      : 'border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#0f172a]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-baseline gap-2 flex-wrap">
                        <span className="font-bold text-sm text-slate-900 dark:text-white truncate">
                          {ts.terminal_name || ts.terminal_id}
                        </span>
                        <span className="font-mono text-[10px] font-medium text-slate-500 dark:text-slate-400">
                          {ts.terminal_id}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        {ts.activeSession
                          ? `${ts.activeSession.user_name_snapshot} · ${formatDateTime(ts.activeSession.opened_at, lang)}`
                          : `${ts.today.sessions_count} ${t.dash.sessionsToday}`}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 inline-flex items-center gap-1.5 text-[11px] font-semibold ${
                        isOpen
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isOpen ? 'bg-emerald-500' : 'bg-slate-400'
                        }`}
                      />
                      {isOpen ? t.dash.sessionOpen : t.dash.sessionClosed}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3 border-t border-slate-200/80 dark:border-slate-700/80 pt-3 text-xs">
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{t.dash.totalSales}</div>
                      <div className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatDZD(ts.today.total_sales_cents, lang, currency)}
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {ts.today.sales_count} {t.dash.salesInvoices}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{t.dash.netSales}</div>
                      <div
                        className={`font-mono font-bold tabular-nums ${
                          ts.today.net_sales_cents >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {formatDZD(ts.today.net_sales_cents, lang, currency)}
                      </div>
                      <div className="text-[10px] text-red-600 dark:text-red-400 tabular-nums">
                        -{formatDZD(ts.today.total_returns_cents, lang, currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{t.dash.grossProfit}</div>
                      <div
                        className={`font-mono font-bold tabular-nums ${
                          ts.today.gross_profit_cents >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {formatDZD(ts.today.gross_profit_cents, lang, currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{t.cash.expectedCash}</div>
                      <div className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                        {ts.activeSession
                          ? formatDZD(ts.activeSession.expected_cash_cents, lang, currency)
                          : '—'}
                      </div>
                    </div>
                  </div>

                  {ts.activeSession && (
                    <div className="mt-auto border-t border-slate-200/70 dark:border-slate-700/70 pt-3">
                      <button
                        type="button"
                        onClick={() => handleInspectTerminalSession(ts)}
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-200 dark:border-emerald-500/35 bg-white dark:bg-slate-800/80 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors cursor-pointer"
                      >
                        <Clock className="h-3.5 w-3.5" />
                        <span>{t.dash.viewSessionStats}</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Charts + Best Selling */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-stretch">
        <div className="lg:col-span-2 flex flex-col h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-5 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3 min-h-[32px] mb-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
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

        <div className="flex flex-col h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-5 shadow-2xs">
          <div className="flex items-center min-h-[32px] mb-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">{t.dash.bestSelling}</h2>
          </div>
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
            <div className="flex-1 flex items-center justify-center py-12 text-center text-xs text-slate-400">{t.noData}</div>
          )}
        </div>
      </div>

      {/* Recent Transactions & Stock Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
        <div className="flex flex-col h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-5 shadow-2xs">
          <div className="flex items-center min-h-[28px] mb-3.5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">{t.dash.recentTransactions}</h2>
          </div>
          {data?.recentSales && data.recentSales.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 text-start font-medium">{t.receipt.invoiceNo}</th>
                    <th className="py-2 text-start font-medium">{t.dash.registerCol}</th>
                    <th className="py-2 text-start font-medium">{t.receipt.cashier}</th>
                    <th className="py-2 text-start font-medium">{t.date}</th>
                    <th className="py-2 text-end font-medium">{t.total}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.recentSales.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="py-2 font-mono font-medium text-slate-900 dark:text-slate-100">{s.invoice_number}</td>
                      <td className="py-2 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        {s.terminal_name_snapshot || s.terminal_id || 'POS-MAIN'}
                      </td>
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
            <div className="flex-1 flex items-center justify-center py-8 text-center text-xs text-slate-400">{t.noData}</div>
          )}
        </div>

        <div className="flex flex-col h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-5 shadow-2xs">
          <div className="flex items-center justify-between min-h-[28px] mb-3.5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">{t.dash.stockAlerts}</h2>
            <AlertTriangle className="h-4 w-4 text-amber-600" />
          </div>
          {(data?.lowStockProducts?.length || 0) === 0 && (data?.expiringProducts?.length || 0) === 0 ? (
            <div className="flex-1 flex items-center justify-center py-8 text-center text-xs text-slate-400">{t.noData}</div>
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
