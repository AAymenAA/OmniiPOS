import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, Search } from 'lucide-react';
import { ThermalReceiptModal } from '../components/ThermalReceiptModal';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type { SaleInvoice } from '../types/omnipos';
import { formatDateTime, formatDZD } from '../utils/format';

export const InvoicesPage: React.FC = () => {
  const { lang, t, settings, notify } = useApp();
  const currency = settings?.currency || 'DZD';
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
    ['sale:created', 'database:restored'],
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

  const filtered = sales.filter((s) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      s.invoice_number.toLowerCase().includes(q) ||
      s.cashier_name_snapshot.toLowerCase().includes(q)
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
                <th className="px-4 py-3 text-end font-medium">{t.total}</th>
                <th className="px-4 py-3 text-end font-medium">{t.receipt.received}</th>
                <th className="px-4 py-3 text-end font-medium">{t.receipt.change}</th>
                <th data-tour="invoices-actions-col" className="px-4 py-3 text-end font-medium">{t.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                    {s.invoice_number}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 tabular-nums">
                    {formatDateTime(s.created_at, lang)}
                  </td>
                  <td className="px-4 py-3 text-slate-700">{s.cashier_name_snapshot}</td>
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
                    <button
                      type="button"
                      onClick={() => openReceipt(s.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>{t.pos.viewInvoice}</span>
                    </button>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-xs text-slate-400">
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
