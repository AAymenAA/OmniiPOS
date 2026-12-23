import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Eye, Search } from 'lucide-react';
import { ThermalReceiptModal } from '../components/ThermalReceiptModal';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type { SaleInvoice } from '../types/omnipos';
import { formatDateTime, formatDZD } from '../utils/format';

export const InvoicesPage: React.FC = () => {
  const { lang, t, user, settings, notify, confirmAction } = useApp();
  const currency = settings?.currency || 'DZD';
  const canVoid = user?.role === 'admin' || user?.role === 'manager';
  const [sales, setSales] = useState<SaleInvoice[]>([]);
  const [query, setQuery] = useState('');
  const [selectedSale, setSelectedSale] = useState<SaleInvoice | null>(null);
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSales = useCallback(async () => {
    const reqId = ++reqSeqRef.current;
    try {
      const list = await apiRequest<SaleInvoice[]>('/sales');
      if (!mountedRef.current || reqId !== reqSeqRef.current) return;
      setSales(list);
    } catch (err) {
      if (!mountedRef.current || reqId !== reqSeqRef.current) return;
      notify('error', err instanceof Error ? err.message : 'Failed to load invoices');
    }
  }, [notify]);

  useEffect(() => {
    void loadSales();
  }, [loadSales]);

  useRealtimeEvent(
    ['sale:created', 'sale:voided', 'database:restored'],
    () => {
      void loadSales();
    },
    { debounceMs: 350 }
  );

  const openReceipt = async (id: number) => {
    try {
      const detail = await apiRequest<SaleInvoice>(`/sales/${id}`);
      setSelectedSale(detail);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load invoice details');
    }
  };

  const handleVoidSale = (sale: SaleInvoice) => {
    confirmAction({
      title: t.loyalty.voidConfirmTitle,
      message: `${sale.invoice_number} — ${t.loyalty.voidConfirmDesc}`,
      onConfirm: async () => {
        try {
          await apiRequest(`/sales/${sale.id}/void`, {
            method: 'POST',
            body: JSON.stringify({}),
          });
          notify('success', t.saveBtn);
          await loadSales();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Failed to void sale');
        }
      },
    });
  };

  const filtered = sales.filter((s) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      s.invoice_number.toLowerCase().includes(q) ||
      s.cashier_name_snapshot.toLowerCase().includes(q) ||
      (s.customer_name_snapshot || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-4">
      <div data-tour="invoices-search" className="rounded-xl border border-slate-200 bg-white p-4 flex items-center gap-3">
        <Search className="h-4 w-4 text-slate-400" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t.searchPlaceholder}
          className="flex-1 rounded-lg px-3 py-1.5 text-sm focus:outline-none"
        />
      </div>

      <div data-tour="invoices-table" className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">{t.receipt.invoiceNo}</th>
                <th className="px-4 py-3 text-start font-medium">{t.date}</th>
                <th className="px-4 py-3 text-start font-medium">{t.receipt.cashier}</th>
                <th className="px-4 py-3 text-start font-medium">{t.loyalty.receiptCustomer}</th>
                <th className="px-4 py-3 text-end font-medium">{t.total}</th>
                <th className="px-4 py-3 text-end font-medium">{t.receipt.received}</th>
                <th className="px-4 py-3 text-end font-medium">{t.receipt.change}</th>
                <th data-tour="invoices-actions-col" className="px-4 py-3 text-end font-medium">{t.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((s) => (
                <tr key={s.id} className={s.status === 'voided' ? 'bg-rose-50/40 dark:bg-rose-950/25 text-slate-500 dark:text-slate-400' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}>
                  <td className="px-4 py-3 font-mono font-semibold text-slate-900 dark:text-slate-100">
                    <div className="flex items-center gap-2">
                      <span className={s.status === 'voided' ? 'line-through text-slate-500 dark:text-slate-400' : ''}>
                        {s.invoice_number}
                      </span>
                      {s.status === 'voided' && (
                        <span className="rounded bg-rose-100 dark:bg-rose-950/60 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 dark:text-rose-300">
                          {t.loyalty.voidedBadge}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 tabular-nums">
                    {formatDateTime(s.created_at, lang)}
                  </td>
                  <td className="px-4 py-3 text-slate-700">{s.cashier_name_snapshot}</td>
                  <td className="px-4 py-3 text-xs text-slate-700">
                    {s.customer_name_snapshot ? (
                      <div>
                        <div className="font-semibold">{s.customer_name_snapshot}</div>
                        <div className="text-[11px] text-emerald-700" dir="ltr">
                          {Number(s.loyalty_points_earned || 0) > 0 ? `+${s.loyalty_points_earned} ${t.loyalty.points}` : ''}
                          {Number(s.loyalty_points_redeemed || 0) > 0 ? ` -${s.loyalty_points_redeemed} ${t.loyalty.points}` : ''}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-end font-mono font-semibold tabular-nums">
                    {formatDZD(s.total_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-3 text-end font-mono text-slate-600 tabular-nums">
                    {formatDZD(s.amount_received_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-3 text-end font-mono text-slate-600 tabular-nums">
                    {formatDZD(s.change_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-3 text-end">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openReceipt(s.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>{t.pos.viewInvoice}</span>
                      </button>
                      {canVoid && s.status !== 'voided' && (
                        <button
                          type="button"
                          onClick={() => handleVoidSale(s)}
                          title={t.loyalty.voidSale}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
                        >
                          <Ban className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-xs text-slate-400">
                    {t.noData}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedSale && (
        <ThermalReceiptModal
          sale={selectedSale}
          onClose={() => setSelectedSale(null)}
        />
      )}
    </div>
  );
};
