import React, { useCallback, useEffect, useState } from 'react';
import { Eye, FileSpreadsheet, X } from 'lucide-react';
import * as XLSX from 'xlsx';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { CashSessionReport, Category, ExpenseCategory, Supplier } from '../types/omnipos';
import { formatDateTime, formatDZD, formatQty, todayDateInput } from '../utils/format';

interface ReportsPayload {
  summary: {
    total_sales_cents: number;
    total_returns_cents: number;
    net_sales_cents: number;
    cogs_cents: number;
    gross_profit_cents: number;
    total_purchase_cost_cents: number;
    paid_purchase_cost_cents: number;
    total_expenses_cents: number;
  };
  salesByProduct: Array<{
    product_id: number;
    name_fr: string;
    name_ar: string;
    category_fr: string | null;
    category_ar: string | null;
    barcode: string | null;
    units_sold: number;
    sale_price_cents: number;
    purchase_price_cents: number;
    revenue_cents: number;
    cogs_cents: number;
    profit_cents: number;
  }>;
  salesByCategory: Array<{
    category_id: number;
    category_fr: string;
    category_ar: string;
    units_sold: number;
    revenue_cents: number;
  }>;
  salesByCashier: Array<{
    user_id: number;
    cashier_name: string;
    invoice_count: number;
    revenue_cents: number;
  }>;
  inventoryValuation: Array<{
    id: number;
    name_fr: string;
    name_ar: string;
    stock_qty: number;
    damaged_qty: number;
    min_stock_qty: number;
    cost_value_cents: number;
    retail_value_cents: number;
    expiration_date: string | null;
  }>;
  purchasesReport: Array<{
    id: number;
    invoice_number: string;
    invoice_date: string;
    supplier_name: string;
    total_cents: number;
    paid_cents: number;
    remaining_cents: number;
    status: string;
  }>;
  supplierPaymentsReport: Array<{
    id: number;
    payment_date: string;
    amount_cents: number;
    notes: string | null;
    purchase_invoice_id: number | null;
    supplier_name: string;
    user_name: string;
    invoice_number: string | null;
  }>;
  supplierBalances: Array<{
    id: number;
    name: string;
    phone: string | null;
    current_balance_cents: number;
  }>;
  cashSessions: CashSessionReport[];
  expensesReport: Array<{
    id: number;
    category: ExpenseCategory;
    amount_cents: number;
    description: string;
    expense_date: string;
    user_name: string;
  }>;
  expensesByCategory: Array<{
    category: ExpenseCategory;
    expense_count: number;
    total_cents: number;
  }>;
}

const formatSessionDuration = (openedAt: string, closedAt: string | null): string => {
  const startMs = Date.parse(openedAt.includes('T') ? openedAt : `${openedAt.replace(' ', 'T')}Z`);
  const endMs = closedAt
    ? Date.parse(closedAt.includes('T') ? closedAt : `${closedAt.replace(' ', 'T')}Z`)
    : Date.now();
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return '—';
  const totalMinutes = Math.floor((endMs - startMs) / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
};

export const ReportsPage: React.FC = () => {
  const { lang, t, settings, hasPerm, notify } = useApp();
  const currency = settings?.currency || 'DZD';
  const canExport = hasPerm('reports.export');

  const [tab, setTab] = useState<
    'sales' | 'profit' | 'inventory' | 'purchases' | 'expenses' | 'cash' | 'sessions'
  >('sales');
  const [startDate, setStartDate] = useState(`${todayDateInput().slice(0, 7)}-01`);
  const [endDate, setEndDate] = useState(todayDateInput());
  const [categoryId, setCategoryId] = useState('');
  const [supplierId, setSupplierId] = useState('');

  const [categories, setCategories] = useState<Category[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [data, setData] = useState<ReportsPayload | null>(null);
  const [selectedSession, setSelectedSession] = useState<CashSessionReport | null>(null);

  const loadReports = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ startDate, endDate });
      if (categoryId) qs.set('categoryId', categoryId);
      if (supplierId) qs.set('supplierId', supplierId);

      const [rep, cats, sups] = await Promise.all([
        apiRequest<ReportsPayload>(`/reports?${qs.toString()}`),
        apiRequest<Category[]>('/categories').catch(() => [] as Category[]),
        apiRequest<Supplier[]>('/suppliers').catch(() => [] as Supplier[]),
      ]);
      setData(rep);
      setCategories(cats);
      setSuppliers(sups);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load reports');
    }
  }, [categoryId, endDate, notify, startDate, supplierId]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const exportExcel = () => {
    if (!data) return;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        data.salesByProduct.map((r) => ({
          Barcode: r.barcode || '',
          Product_FR: r.name_fr,
          Product_AR: r.name_ar,
          Units: r.units_sold,
          Sale_Price_DZD: r.sale_price_cents / 100,
          Purchase_Price_DZD: r.purchase_price_cents / 100,
          Revenue_DZD: r.revenue_cents / 100,
          COGS_DZD: r.cogs_cents / 100,
          Profit_DZD: r.profit_cents / 100,
        }))
      ),
      'Sales_And_Profit'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        data.inventoryValuation.map((r) => ({
          Product_FR: r.name_fr,
          Product_AR: r.name_ar,
          Stock: r.stock_qty,
          Damaged: r.damaged_qty,
          CostValue_DZD: r.cost_value_cents / 100,
          RetailValue_DZD: r.retail_value_cents / 100,
          Expiration: r.expiration_date || '',
        }))
      ),
      'Inventory'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        data.purchasesReport.map((p) => ({
          Invoice: p.invoice_number,
          Date: p.invoice_date,
          Supplier: p.supplier_name,
          Total_DZD: p.total_cents / 100,
          Paid_DZD: p.paid_cents / 100,
          Remaining_DZD: p.remaining_cents / 100,
        }))
      ),
      'Purchases'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        (data.supplierPaymentsReport || []).map((sp) => ({
          Date: sp.payment_date,
          Supplier: sp.supplier_name,
          Invoice: sp.invoice_number || '',
          Operator: sp.user_name,
          Notes: sp.notes || '',
          Amount_DZD: sp.amount_cents / 100,
        }))
      ),
      'Supplier_Payments'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        (data.expensesReport || []).map((ex) => ({
          Date: ex.expense_date,
          Category: t.exp.categories[ex.category] || ex.category,
          Description: ex.description,
          Operator: ex.user_name,
          Amount_DZD: ex.amount_cents / 100,
        }))
      ),
      'Expenses'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        data.cashSessions.map((c) => ({
          Session_ID: c.id,
          Status: c.status,
          Cashier: c.user_name_snapshot,
          Opened: c.opened_at,
          Closed: c.closed_at || 'OPEN',
          Sales_Count: c.sales_count,
          Returns_Count: c.returns_count,
          Expenses_Count: c.expenses_count,
          Total_Sales_DZD: c.cash_sales_cents / 100,
          Returns_DZD: c.cash_returns_cents / 100,
          Net_Sales_DZD: c.net_sales_cents / 100,
          COGS_DZD: c.cogs_cents / 100,
          Gross_Profit_DZD: c.gross_profit_cents / 100,
          Expenses_DZD: c.cash_expenses_cents / 100,
          Supplier_Payments_DZD: c.supplier_payments_cents / 100,
          Opening_DZD: (c.opening_cash_cents + c.opening_float_cents) / 100,
          Expected_DZD: c.expected_cash_cents / 100,
          Actual_DZD: c.actual_cash_cents !== null ? c.actual_cash_cents / 100 : '',
          Diff_DZD: c.difference_cents !== null ? c.difference_cents / 100 : '',
        }))
      ),
      'Cash_Sessions'
    );
    XLSX.writeFile(wb, `OmniPOS_Report_${startDate}_to_${endDate}.xlsx`);
    notify('success', t.excelExported);
  };

  return (
    <div className="space-y-5">
      {/* Filters & Export Bar */}
      <div className="no-print rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div data-tour="reports-filters" className="flex flex-wrap items-center gap-2 text-xs">
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
          />
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
          />
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 bg-white"
          >
            <option value="">{t.prod.category}: {t.all}</option>
            {categories.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {lang === 'ar' ? c.name_ar : c.name_fr}
              </option>
            ))}
          </select>
          <select
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 bg-white"
          >
            <option value="">{t.pur.supplier}: {t.all}</option>
            {suppliers.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        {canExport && (
          <div data-tour="reports-export" className="flex items-center gap-2">
            <button
              type="button"
              onClick={exportExcel}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <FileSpreadsheet className="h-4 w-4" />
              <span>{t.exportExcel}</span>
            </button>
          </div>
        )}
      </div>

      {/* Report Tabs */}
      <div data-tour="reports-tabs" className="no-print flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1.5 w-fit text-xs">
        {(
          [
            ['sales', t.rep.salesReport],
            ['profit', t.rep.profitReport],
            ['inventory', t.rep.inventoryReport],
            ['purchases', t.rep.purchaseReport],
            ['expenses', t.rep.expensesReport],
            ['cash', t.rep.cashReport],
            ['sessions', t.rep.sessionsReport],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-lg px-3.5 py-2 font-medium transition-colors ${
              tab === key ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div data-tour="reports-content" className="space-y-6">
      {data && tab === 'sales' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 text-sm font-semibold">
              {t.rep.byProduct}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-start whitespace-nowrap">{t.rep.barcode}</th>
                    <th className="px-4 py-2.5 text-start whitespace-nowrap">{t.rep.productName}</th>
                    <th className="px-4 py-2.5 text-end whitespace-nowrap">{t.rep.qtySold}</th>
                    <th className="px-4 py-2.5 text-end whitespace-nowrap">{t.rep.salePrice}</th>
                    <th className="px-4 py-2.5 text-end whitespace-nowrap">{t.rep.purchasePrice}</th>
                    <th className="px-4 py-2.5 text-end whitespace-nowrap">{t.rep.totalSalePrice}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.salesByProduct.map((r) => (
                    <tr key={r.product_id}>
                      <td className="px-4 py-2.5 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                        <span dir="ltr">{r.barcode || '—'}</span>
                      </td>
                      <td className="px-4 py-2.5 font-medium">
                        {lang === 'ar' ? r.name_ar : r.name_fr}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono tabular-nums whitespace-nowrap">
                        {formatQty(r.units_sold)}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono tabular-nums whitespace-nowrap">
                        {formatDZD(r.sale_price_cents, lang, currency)}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono tabular-nums whitespace-nowrap">
                        {formatDZD(r.purchase_price_cents, lang, currency)}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatDZD(r.revenue_cents, lang, currency)}
                      </td>
                    </tr>
                  ))}
                  {data.salesByProduct.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        {t.noData}
                      </td>
                    </tr>
                  )}
                </tbody>
                {data.salesByProduct.length > 0 && (
                  <tfoot className="bg-slate-50 border-t border-slate-200 font-semibold">
                    <tr>
                      <td colSpan={2} className="px-4 py-2.5 text-start">
                        {t.total}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono tabular-nums whitespace-nowrap">
                        {formatQty(data.salesByProduct.reduce((sum, r) => sum + r.units_sold, 0))}
                      </td>
                      <td className="px-4 py-2.5 text-end text-slate-400">—</td>
                      <td className="px-4 py-2.5 text-end text-slate-400">—</td>
                      <td className="px-4 py-2.5 text-end font-mono font-bold tabular-nums whitespace-nowrap">
                        {formatDZD(
                          data.salesByProduct.reduce((sum, r) => sum + r.revenue_cents, 0),
                          lang,
                          currency
                        )}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 text-sm font-semibold">
                {t.rep.byCategory}
              </div>
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-start">{t.prod.category}</th>
                    <th className="px-4 py-2.5 text-end">{t.qty}</th>
                    <th className="px-4 py-2.5 text-end">{t.total}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.salesByCategory.map((c) => (
                    <tr key={c.category_id}>
                      <td className="px-4 py-2.5 font-medium">
                        {lang === 'ar' ? c.category_ar : c.category_fr}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                        {formatQty(c.units_sold)}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono font-semibold tabular-nums">
                        {formatDZD(c.revenue_cents, lang, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 text-sm font-semibold">
                {t.rep.byCashier}
              </div>
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-start">{t.receipt.cashier}</th>
                    <th className="px-4 py-2.5 text-end">{t.dash.salesInvoices}</th>
                    <th className="px-4 py-2.5 text-end">{t.total}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.salesByCashier.map((c) => (
                    <tr key={c.user_id}>
                      <td className="px-4 py-2.5 font-medium">{c.cashier_name}</td>
                      <td className="px-4 py-2.5 text-end font-mono tabular-nums">{c.invoice_count}</td>
                      <td className="px-4 py-2.5 text-end font-mono font-semibold tabular-nums">
                        {formatDZD(c.revenue_cents, lang, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {data && tab === 'profit' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.dash.netSales}</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums">
                {formatDZD(data.summary.net_sales_cents, lang, currency)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.rep.cogs}</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums">
                {formatDZD(data.summary.cogs_cents, lang, currency)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.dash.paidPurchaseCost}</div>
              <div className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {formatDZD(data.summary.paid_purchase_cost_cents, lang, currency)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                {t.dash.totalInvoiceCost}: {formatDZD(data.summary.total_purchase_cost_cents, lang, currency)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.dash.totalExpenses}</div>
              <div className="mt-1 font-mono text-lg font-bold text-red-600 tabular-nums">
                {formatDZD(data.summary.total_expenses_cents, lang, currency)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.dash.grossProfit}</div>
              <div className="mt-1 font-mono text-lg font-bold text-emerald-700 tabular-nums">
                {formatDZD(data.summary.gross_profit_cents, lang, currency)}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start">{t.nav.products}</th>
                  <th className="px-4 py-3 text-end">{t.qty}</th>
                  <th className="px-4 py-3 text-end">{t.dash.totalSales}</th>
                  <th className="px-4 py-3 text-end">{t.rep.cogs}</th>
                  <th className="px-4 py-3 text-end">{t.rep.margin}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.salesByProduct.map((r) => (
                  <tr key={r.product_id}>
                    <td className="px-4 py-2.5 font-medium">
                      {lang === 'ar' ? r.name_ar : r.name_fr}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatQty(r.units_sold)}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                      {formatDZD(r.revenue_cents, lang, currency)}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                      {formatDZD(r.cogs_cents, lang, currency)}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono font-bold text-emerald-700 tabular-nums">
                      {formatDZD(r.profit_cents, lang, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data && tab === 'inventory' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start">{t.nav.products}</th>
                <th className="px-4 py-3 text-end">{t.prod.currentStock}</th>
                <th className="px-4 py-3 text-end">{t.prod.damagedStock}</th>
                <th className="px-4 py-3 text-end">{t.inv.valuationCost}</th>
                <th className="px-4 py-3 text-end">{t.inv.valuationRetail}</th>
                <th className="px-4 py-3 text-start">{t.prod.expirationDate}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.inventoryValuation.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2.5 font-medium">{lang === 'ar' ? r.name_ar : r.name_fr}</td>
                  <td className="px-4 py-2.5 text-end font-mono font-semibold tabular-nums">
                    {formatQty(r.stock_qty)}
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono text-red-600 tabular-nums">
                    {formatQty(r.damaged_qty)}
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                    {formatDZD(r.cost_value_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                    {formatDZD(r.retail_value_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-2.5 font-mono">{r.expiration_date || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && tab === 'purchases' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.dash.paidPurchaseCost}</div>
              <div className="mt-1 font-mono text-xl font-bold text-emerald-700 tabular-nums">
                {formatDZD(
                  supplierId
                    ? (data.supplierPaymentsReport || []).reduce((s, p) => s + p.amount_cents, 0)
                    : data.summary.paid_purchase_cost_cents,
                  lang,
                  currency
                )}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.dash.totalInvoiceCost}</div>
              <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
                {formatDZD(
                  supplierId
                    ? data.purchasesReport.reduce((s, p) => s + p.total_cents, 0)
                    : data.summary.total_purchase_cost_cents,
                  lang,
                  currency
                )}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.sup.outstandingDebt}</div>
              <div className="mt-1 font-mono text-xl font-bold text-red-600 tabular-nums">
                {formatDZD(
                  data.supplierBalances
                    .filter((s) => !supplierId || String(s.id) === supplierId)
                    .reduce((sum, s) => sum + s.current_balance_cents, 0),
                  lang,
                  currency
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            <div className="lg:col-span-2 space-y-6">
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-4 py-3 text-start">{t.receipt.invoiceNo}</th>
                      <th className="px-4 py-3 text-start">{t.pur.supplier}</th>
                      <th className="px-4 py-3 text-start">{t.date}</th>
                      <th className="px-4 py-3 text-end">{t.total}</th>
                      <th className="px-4 py-3 text-end">{t.pur.paidAmount}</th>
                      <th className="px-4 py-3 text-end">{t.pur.remainingDebt}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.purchasesReport.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-2.5 font-mono font-semibold">{p.invoice_number}</td>
                        <td className="px-4 py-2.5">{p.supplier_name}</td>
                        <td className="px-4 py-2.5 font-mono">{p.invoice_date}</td>
                        <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                          {formatDZD(p.total_cents, lang, currency)}
                        </td>
                        <td className="px-4 py-2.5 text-end font-mono text-emerald-700 tabular-nums">
                          {formatDZD(p.paid_cents, lang, currency)}
                        </td>
                        <td className="px-4 py-2.5 text-end font-mono text-red-600 tabular-nums">
                          {formatDZD(p.remaining_cents, lang, currency)}
                        </td>
                      </tr>
                    ))}
                    {data.purchasesReport.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-400">
                          {t.noData}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 text-xs font-semibold">
                  {t.rep.supplierPayments}
                </div>
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-4 py-3 text-start">{t.date}</th>
                      <th className="px-4 py-3 text-start">{t.pur.supplier}</th>
                      <th className="px-4 py-3 text-start">{t.notes}</th>
                      <th className="px-4 py-3 text-start">{t.inv.operator}</th>
                      <th className="px-4 py-3 text-end">{t.sup.paymentAmount}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(data.supplierPaymentsReport || []).map((sp) => (
                      <tr key={sp.id}>
                        <td className="px-4 py-2.5 font-mono text-slate-600">{sp.payment_date}</td>
                        <td className="px-4 py-2.5 font-medium">{sp.supplier_name}</td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {sp.invoice_number ? `${sp.invoice_number} — ` : ''}
                          {sp.notes || '—'}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">{sp.user_name}</td>
                        <td className="px-4 py-2.5 text-end font-mono font-semibold text-emerald-700 tabular-nums">
                          {formatDZD(sp.amount_cents, lang, currency)}
                        </td>
                      </tr>
                    ))}
                    {(data.supplierPaymentsReport || []).length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-400">
                          {t.noData}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 text-xs font-semibold">
                {t.sup.outstandingDebt}
              </div>
              <div className="divide-y divide-slate-100 text-xs">
                {data.supplierBalances.map((s) => (
                  <div key={s.id} className="px-4 py-2.5 flex justify-between">
                    <span className="font-medium">{s.name}</span>
                    <span className="font-mono font-bold tabular-nums">
                      {formatDZD(s.current_balance_cents, lang, currency)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {data && tab === 'expenses' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.dash.totalExpenses}</div>
              <div className="mt-1 font-mono text-xl font-bold text-red-600 tabular-nums">
                {formatDZD(data.summary.total_expenses_cents, lang, currency)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{t.rep.expenseCount}</div>
              <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
                {data.expensesReport.length}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-start">{t.date}</th>
                    <th className="px-4 py-3 text-start">{t.exp.category}</th>
                    <th className="px-4 py-3 text-start">{t.exp.description}</th>
                    <th className="px-4 py-3 text-start">{t.inv.operator}</th>
                    <th className="px-4 py-3 text-end">{t.exp.amount}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.expensesReport.map((ex) => (
                    <tr key={ex.id}>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{ex.expense_date}</td>
                      <td className="px-4 py-2.5 font-medium">
                        {t.exp.categories[ex.category] || ex.category}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{ex.description}</td>
                      <td className="px-4 py-2.5 text-slate-600">{ex.user_name}</td>
                      <td className="px-4 py-2.5 text-end font-mono font-semibold text-red-600 tabular-nums">
                        {formatDZD(ex.amount_cents, lang, currency)}
                      </td>
                    </tr>
                  ))}
                  {data.expensesReport.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-400">
                        {t.noData}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 text-xs font-semibold">
                {t.rep.byCategory}
              </div>
              <div className="divide-y divide-slate-100 text-xs">
                {data.expensesByCategory.map((c) => (
                  <div key={c.category} className="px-4 py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-slate-900">
                        {t.exp.categories[c.category] || c.category}
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {c.expense_count} {t.rep.expenseCount}
                      </div>
                    </div>
                    <span className="font-mono font-bold text-red-600 tabular-nums">
                      {formatDZD(c.total_cents, lang, currency)}
                    </span>
                  </div>
                ))}
                {data.expensesByCategory.length === 0 && (
                  <div className="p-6 text-center text-slate-400">{t.noData}</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {data && tab === 'cash' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start">{t.cash.openedAt}</th>
                <th className="px-4 py-3 text-start">{t.receipt.cashier}</th>
                <th className="px-4 py-3 text-end">{t.cash.openingCash}</th>
                <th className="px-4 py-3 text-end">{t.cash.cashSales}</th>
                <th className="px-4 py-3 text-end">{t.cash.cashReturns}</th>
                <th className="px-4 py-3 text-end">{t.cash.cashExpenses}</th>
                <th className="px-4 py-3 text-end">{t.cash.supplierPayments}</th>
                <th className="px-4 py-3 text-end">{t.cash.expectedCash}</th>
                <th className="px-4 py-3 text-end">{t.cash.difference}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.cashSessions.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-2.5 tabular-nums">{formatDateTime(c.opened_at, lang)}</td>
                  <td className="px-4 py-2.5 font-medium">{c.user_name_snapshot}</td>
                  <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                    {formatDZD(c.opening_cash_cents + c.opening_float_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono text-emerald-700 tabular-nums">
                    {formatDZD(c.cash_sales_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono text-red-600 tabular-nums">
                    {formatDZD(c.cash_returns_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono text-red-600 tabular-nums">
                    {formatDZD(c.cash_expenses_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono text-red-600 tabular-nums">
                    {formatDZD(c.supplier_payments_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono font-bold tabular-nums">
                    {formatDZD(c.expected_cash_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono font-bold tabular-nums">
                    {c.difference_cents !== null
                      ? formatDZD(c.difference_cents, lang, currency)
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && tab === 'sessions' && (() => {
        const sessions = data.cashSessions || [];
        const openCount = sessions.filter((s) => s.status === 'open').length;
        const closedCount = sessions.length - openCount;
        const totalSalesCents = sessions.reduce((sum, s) => sum + s.cash_sales_cents, 0);
        const totalInvoices = sessions.reduce((sum, s) => sum + s.sales_count, 0);
        const totalReturnsCount = sessions.reduce((sum, s) => sum + s.returns_count, 0);
        const totalNetSalesCents = sessions.reduce((sum, s) => sum + s.net_sales_cents, 0);
        const totalProfitCents = sessions.reduce((sum, s) => sum + s.gross_profit_cents, 0);

        return (
          <div className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">{t.rep.sessionsCount}</div>
                <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
                  {sessions.length}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                  {openCount} {t.dash.sessionOpen} · {closedCount} {t.rep.closedStatus}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">{t.dash.totalSales}</div>
                <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
                  {formatDZD(totalSalesCents, lang, currency)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                  {totalInvoices} {t.rep.invoicesCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">{t.dash.netSales}</div>
                <div className="mt-1 font-mono text-xl font-bold text-emerald-700 tabular-nums">
                  {formatDZD(totalNetSalesCents, lang, currency)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                  {totalReturnsCount} {t.rep.returnsCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">{t.dash.grossProfit}</div>
                <div
                  className={`mt-1 font-mono text-xl font-bold tabular-nums ${
                    totalProfitCents >= 0 ? 'text-emerald-700' : 'text-red-600'
                  }`}
                >
                  {formatDZD(totalProfitCents, lang, currency)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  {t.dash.netSales} - {t.rep.cogs}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-3 py-3 text-start">{t.rep.sessionNumber}</th>
                    <th className="px-3 py-3 text-start">{t.rep.sessionStatus}</th>
                    <th className="px-3 py-3 text-start">{t.receipt.cashier}</th>
                    <th className="px-3 py-3 text-start">{t.cash.openedAt}</th>
                    <th className="px-3 py-3 text-start">{t.cash.closedAt}</th>
                    <th className="px-3 py-3 text-end">{t.rep.invoicesCount}</th>
                    <th className="px-3 py-3 text-end">{t.dash.totalSales}</th>
                    <th className="px-3 py-3 text-end">{t.dash.netSales}</th>
                    <th className="px-3 py-3 text-end">{t.dash.grossProfit}</th>
                    <th className="px-3 py-3 text-end">{t.cash.expectedCash}</th>
                    <th className="px-3 py-3 text-end">{t.cash.actualCash}</th>
                    <th className="px-3 py-3 text-end">{t.cash.difference}</th>
                    <th className="px-3 py-3 text-center" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sessions.map((s) => (
                    <tr
                      key={s.id}
                      onClick={() => setSelectedSession(s)}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="px-3 py-2.5 font-mono font-semibold text-slate-900">#{s.id}</td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium ${
                            s.status === 'open'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}
                        >
                          {s.status === 'open' ? t.dash.sessionOpen : t.rep.closedStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-800">{s.user_name_snapshot}</td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-slate-600">
                        {formatDateTime(s.opened_at, lang)}
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-slate-600">
                        {s.closed_at ? (
                          formatDateTime(s.closed_at, lang)
                        ) : (
                          <span className="font-sans text-emerald-700 font-medium">{t.rep.stillOpen}</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-end font-mono tabular-nums">
                        {s.sales_count}
                        {s.returns_count > 0 && (
                          <span className="ms-1 text-[11px] text-red-600">(-{s.returns_count})</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-end font-mono font-semibold text-slate-900 tabular-nums">
                        {formatDZD(s.cash_sales_cents, lang, currency)}
                      </td>
                      <td className="px-3 py-2.5 text-end font-mono font-semibold text-emerald-700 tabular-nums">
                        {formatDZD(s.net_sales_cents, lang, currency)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-end font-mono font-semibold tabular-nums ${
                          s.gross_profit_cents >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {formatDZD(s.gross_profit_cents, lang, currency)}
                      </td>
                      <td className="px-3 py-2.5 text-end font-mono font-semibold tabular-nums">
                        {formatDZD(s.expected_cash_cents, lang, currency)}
                      </td>
                      <td className="px-3 py-2.5 text-end font-mono tabular-nums">
                        {s.actual_cash_cents !== null
                          ? formatDZD(s.actual_cash_cents, lang, currency)
                          : '—'}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-end font-mono font-bold tabular-nums ${
                          s.difference_cents === null
                            ? 'text-slate-400'
                            : s.difference_cents === 0
                              ? 'text-emerald-700'
                              : s.difference_cents > 0
                                ? 'text-blue-700'
                                : 'text-red-600'
                        }`}
                      >
                        {s.difference_cents !== null
                          ? formatDZD(s.difference_cents, lang, currency)
                          : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedSession(s);
                          }}
                          title={t.rep.sessionDetails}
                          className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {sessions.length === 0 && (
                    <tr>
                      <td colSpan={13} className="py-10 text-center text-slate-400">
                        {t.noData}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
      </div>

      {/* Session Details Modal */}
      {selectedSession && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setSelectedSession(null)}
        >
          <div
            className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2.5">
                <h3 className="text-base font-bold text-slate-900">
                  {t.rep.sessionDetails} #{selectedSession.id}
                </h3>
                <span
                  className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${
                    selectedSession.status === 'open'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-slate-100 text-slate-700 border border-slate-200'
                  }`}
                >
                  {selectedSession.status === 'open' ? t.dash.sessionOpen : t.rep.closedStatus}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSession(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-5 max-h-[80vh] overflow-y-auto text-xs">
              {/* Session Timing & Operator */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl bg-slate-50 border border-slate-200 p-3.5">
                <div>
                  <div className="text-slate-500">{t.receipt.cashier}</div>
                  <div className="mt-0.5 font-semibold text-slate-900">{selectedSession.user_name_snapshot}</div>
                </div>
                <div>
                  <div className="text-slate-500">{t.cash.openedAt}</div>
                  <div className="mt-0.5 font-mono text-slate-800 tabular-nums">
                    {formatDateTime(selectedSession.opened_at, lang)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">{t.cash.closedAt}</div>
                  <div className="mt-0.5 font-mono text-slate-800 tabular-nums">
                    {selectedSession.closed_at
                      ? formatDateTime(selectedSession.closed_at, lang)
                      : t.rep.stillOpen}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">{t.rep.duration}</div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                    {formatSessionDuration(selectedSession.opened_at, selectedSession.closed_at)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Performance */}
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="bg-slate-50 border-b border-slate-200 px-4 py-2.5 font-semibold text-slate-900">
                    {t.rep.sessionPerformance}
                  </div>
                  <div className="divide-y divide-slate-100 px-4">
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.rep.invoicesCount}</span>
                      <span className="font-mono font-semibold tabular-nums">{selectedSession.sales_count}</span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.rep.returnsCount}</span>
                      <span className="font-mono font-semibold tabular-nums">{selectedSession.returns_count}</span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.rep.expensesCountLabel}</span>
                      <span className="font-mono font-semibold tabular-nums">{selectedSession.expenses_count}</span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.dash.totalSales}</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {formatDZD(selectedSession.cash_sales_cents, lang, currency)}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.dash.totalReturns}</span>
                      <span className="font-mono font-semibold text-red-600 tabular-nums">
                        {formatDZD(selectedSession.cash_returns_cents, lang, currency)}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.dash.netSales}</span>
                      <span className="font-mono font-bold text-emerald-700 tabular-nums">
                        {formatDZD(selectedSession.net_sales_cents, lang, currency)}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.rep.cogs}</span>
                      <span className="font-mono tabular-nums">
                        {formatDZD(selectedSession.cogs_cents, lang, currency)}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="font-semibold text-slate-900">{t.dash.grossProfit}</span>
                      <span
                        className={`font-mono font-bold tabular-nums ${
                          selectedSession.gross_profit_cents >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {formatDZD(selectedSession.gross_profit_cents, lang, currency)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Cash Reconciliation */}
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="bg-slate-50 border-b border-slate-200 px-4 py-2.5 font-semibold text-slate-900">
                    {t.rep.cashReconciliation}
                  </div>
                  <div className="divide-y divide-slate-100 px-4">
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.cash.openingCash}</span>
                      <span className="font-mono tabular-nums">
                        {formatDZD(
                          selectedSession.opening_cash_cents + selectedSession.opening_float_cents,
                          lang,
                          currency
                        )}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.cash.cashSales}</span>
                      <span className="font-mono text-emerald-700 tabular-nums">
                        {formatDZD(selectedSession.cash_sales_cents, lang, currency)}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.cash.cashReturns}</span>
                      <span className="font-mono text-red-600 tabular-nums">
                        {formatDZD(selectedSession.cash_returns_cents, lang, currency)}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.cash.cashExpenses}</span>
                      <span className="font-mono text-red-600 tabular-nums">
                        {formatDZD(selectedSession.cash_expenses_cents, lang, currency)}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.cash.supplierPayments}</span>
                      <span className="font-mono text-red-600 tabular-nums">
                        {formatDZD(selectedSession.supplier_payments_cents, lang, currency)}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="font-semibold text-slate-900">{t.cash.expectedCash}</span>
                      <span className="font-mono font-bold tabular-nums">
                        {formatDZD(selectedSession.expected_cash_cents, lang, currency)}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="text-slate-600">{t.cash.actualCash}</span>
                      <span className="font-mono font-semibold tabular-nums">
                        {selectedSession.actual_cash_cents !== null
                          ? formatDZD(selectedSession.actual_cash_cents, lang, currency)
                          : '—'}
                      </span>
                    </div>
                    <div className="py-2 flex justify-between">
                      <span className="font-semibold text-slate-900">{t.cash.difference}</span>
                      <span
                        className={`font-mono font-bold tabular-nums ${
                          selectedSession.difference_cents === null
                            ? 'text-slate-400'
                            : selectedSession.difference_cents === 0
                              ? 'text-emerald-700'
                              : selectedSession.difference_cents > 0
                                ? 'text-blue-700'
                                : 'text-red-600'
                        }`}
                      >
                        {selectedSession.difference_cents !== null
                          ? formatDZD(selectedSession.difference_cents, lang, currency)
                          : '—'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {selectedSession.notes && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                  <div className="text-slate-500 font-medium">{t.notes}</div>
                  <div className="mt-1 text-slate-800">{selectedSession.notes}</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
