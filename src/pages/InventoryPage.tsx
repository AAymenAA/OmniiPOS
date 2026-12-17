import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, ChevronLeft, ChevronRight, Plus, Search, X } from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type {
  InventoryStockItem,
  InventoryStockSummary,
  PaginatedInventoryStock,
  PaginatedStockMovements,
  StockMovement,
  StockMovementType,
} from '../types/omnipos';
import { formatDateTime, formatDZD, formatQty } from '../utils/format';
import { validateNumericInput } from '../utils/formValidation';

const PAGE_SIZE = 50;

const EMPTY_SUMMARY: InventoryStockSummary = {
  total_cost_valuation_cents: 0,
  total_retail_valuation_cents: 0,
  low_stock_count: 0,
  total_products: 0,
};

export const InventoryPage: React.FC = () => {
  const { lang, t, settings, hasPerm, notify } = useApp();
  const currency = settings?.currency || 'DZD';
  const canAdjust = hasPerm('inventory.adjust');

  const [summary, setSummary] = useState<InventoryStockSummary>(EMPTY_SUMMARY);
  const [stockItems, setStockItems] = useState<InventoryStockItem[]>([]);
  const [stockTotal, setStockTotal] = useState(0);
  const [stockTotalPages, setStockTotalPages] = useState(1);
  const [stockPage, setStockPage] = useState(1);
  const [stockLoading, setStockLoading] = useState(true);

  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerTotalPages, setLedgerTotalPages] = useState(1);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  const [tab, setTab] = useState<'stock' | 'ledger'>('stock');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [alertsOnly, setAlertsOnly] = useState(false);

  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [modalProductSearch, setModalProductSearch] = useState('');
  const [modalProducts, setModalProducts] = useState<InventoryStockItem[]>([]);
  const [pinnedModalProduct, setPinnedModalProduct] = useState<InventoryStockItem | null>(null);
  const [adjustForm, setAdjustForm] = useState({
    product_id: '',
    movement_type: 'addition' as Extract<
      StockMovementType,
      'initial' | 'addition' | 'reduction' | 'adjustment' | 'damaged' | 'lost' | 'transfer'
    >,
    quantity: '',
    notes: '',
  });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
      setStockPage(1);
      setLedgerPage(1);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [search]);

  const loadStock = useCallback(
    async (pageToLoad: number, queryText: string, onlyAlerts: boolean) => {
      setStockLoading(true);
      try {
        const params = new URLSearchParams({
          page: String(pageToLoad),
          pageSize: String(PAGE_SIZE),
          alertsOnly: String(onlyAlerts),
        });
        if (queryText.trim()) params.set('search', queryText.trim());
        const res = await apiRequest<PaginatedInventoryStock>(`/inventory/stock?${params.toString()}`);
        setSummary(res.summary);
        setStockItems(res.items);
        setStockTotal(res.total);
        setStockTotalPages(res.totalPages);
        if (res.page !== pageToLoad) setStockPage(res.page);
      } catch (err) {
        notify('error', err instanceof Error ? err.message : 'Failed to load inventory');
      } finally {
        setStockLoading(false);
      }
    },
    [notify]
  );

  const loadLedger = useCallback(
    async (pageToLoad: number, queryText: string) => {
      setLedgerLoading(true);
      try {
        const params = new URLSearchParams({
          paginated: 'true',
          page: String(pageToLoad),
          pageSize: String(PAGE_SIZE),
        });
        if (queryText.trim()) params.set('search', queryText.trim());
        const res = await apiRequest<PaginatedStockMovements>(`/inventory/movements?${params.toString()}`);
        setMovements(res.items);
        setLedgerTotal(res.total);
        setLedgerTotalPages(res.totalPages);
        if (res.page !== pageToLoad) setLedgerPage(res.page);
      } catch (err) {
        notify('error', err instanceof Error ? err.message : 'Failed to load stock movements');
      } finally {
        setLedgerLoading(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    if (tab === 'stock') {
      void loadStock(stockPage, debouncedSearch, alertsOnly);
    }
  }, [alertsOnly, debouncedSearch, loadStock, stockPage, tab]);

  useEffect(() => {
    if (tab === 'ledger') {
      void loadLedger(ledgerPage, debouncedSearch);
    }
  }, [debouncedSearch, ledgerPage, loadLedger, tab]);

  useRealtimeEvent(
    ['product:changed', 'sale:created', 'return:created', 'purchase:changed', 'database:restored'],
    () => {
      if (tab === 'stock') {
        void loadStock(stockPage, debouncedSearch, alertsOnly);
      } else {
        void loadLedger(ledgerPage, debouncedSearch);
      }
    },
    { debounceMs: 350 }
  );

  useEffect(() => {
    if (!showAdjustModal) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ page: '1', pageSize: '40' });
        if (modalProductSearch.trim()) params.set('search', modalProductSearch.trim());
        const res = await apiRequest<PaginatedInventoryStock>(`/inventory/stock?${params.toString()}`);
        if (cancelled) return;
        setModalProducts(res.items);
      } catch {
        // ignore search errors in modal
      }
    }, modalProductSearch ? 180 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [modalProductSearch, showAdjustModal]);

  const modalSelectOptions = useMemo(() => {
    if (!pinnedModalProduct) return modalProducts;
    if (modalProducts.some((p) => p.id === pinnedModalProduct.id)) return modalProducts;
    return [pinnedModalProduct, ...modalProducts];
  }, [modalProducts, pinnedModalProduct]);

  const selectedAdjustProduct = useMemo(
    () =>
      modalSelectOptions.find((p) => String(p.id) === adjustForm.product_id) ||
      stockItems.find((p) => String(p.id) === adjustForm.product_id) ||
      pinnedModalProduct ||
      undefined,
    [adjustForm.product_id, modalSelectOptions, pinnedModalProduct, stockItems]
  );

  const openAdjustForProduct = (product?: InventoryStockItem) => {
    setModalProductSearch('');
    if (product) {
      setPinnedModalProduct(product);
      setModalProducts([product]);
      setAdjustForm({
        product_id: String(product.id),
        movement_type: 'addition',
        quantity: '',
        notes: '',
      });
    } else {
      setPinnedModalProduct(null);
      setModalProducts(stockItems.slice(0, 40));
      setAdjustForm({
        product_id: '',
        movement_type: 'addition',
        quantity: '',
        notes: '',
      });
    }
    setShowAdjustModal(true);
  };

  const submitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustForm.product_id) {
      notify('error', t.validation.selectProduct);
      return;
    }
    const qtyLabel =
      adjustForm.movement_type === 'adjustment' ? t.inv.targetStock : t.inv.quantity;
    const allowZero =
      adjustForm.movement_type === 'adjustment' || adjustForm.movement_type === 'initial';
    const qtyErr = validateNumericInput(adjustForm.quantity, qtyLabel, t, {
      required: true,
      min: 0,
      strictPositive: !allowZero,
    });
    if (qtyErr) {
      notify('error', qtyErr);
      return;
    }
    const qty = Number.parseFloat(adjustForm.quantity);
    try {
      await apiRequest('/inventory/adjust', {
        method: 'POST',
        body: JSON.stringify({
          product_id: Number(adjustForm.product_id),
          movement_type: adjustForm.movement_type,
          quantity: qty,
          notes: adjustForm.notes,
        }),
      });
      setShowAdjustModal(false);
      notify('success', t.saveBtn);
      if (tab === 'stock') {
        void loadStock(stockPage, debouncedSearch, alertsOnly);
      } else {
        void loadStock(stockPage, debouncedSearch, alertsOnly);
        void loadLedger(ledgerPage, debouncedSearch);
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Adjustment failed');
    }
  };

  return (
    <div className="space-y-5">
      {/* Valuation Summary */}
      <div data-tour="inventory-valuation" className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">{t.inv.valuationCost}</div>
          <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {formatDZD(summary.total_cost_valuation_cents, lang, currency)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">{t.inv.valuationRetail}</div>
          <div className="mt-1 font-mono text-xl font-bold text-emerald-700 tabular-nums">
            {formatDZD(summary.total_retail_valuation_cents, lang, currency)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-500">{t.dash.lowStock}</div>
            <div className="mt-1 font-mono text-xl font-bold text-amber-600 tabular-nums">
              {summary.low_stock_count}
            </div>
          </div>
          {canAdjust && (
            <button
              type="button"
              data-tour="inventory-adjust-btn"
              onClick={() => openAdjustForProduct()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-4 w-4" />
              <span>{t.inv.adjustStock}</span>
            </button>
          )}
        </div>
      </div>

      {/* Filter & View Switch */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div data-tour="inventory-tabs" className="flex items-center rounded-lg bg-slate-100 p-1 text-xs">
          <button
            type="button"
            onClick={() => setTab('stock')}
            className={`rounded-md px-3 py-1.5 font-medium ${
              tab === 'stock' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {t.prod.currentStock}
          </button>
          <button
            type="button"
            onClick={() => setTab('ledger')}
            className={`rounded-md px-3 py-1.5 font-medium ${
              tab === 'ledger' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {t.inv.ledger}
          </button>
        </div>

        <div data-tour="inventory-filter-controls" className="flex flex-wrap items-center gap-3">
          {tab === 'stock' && (
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={alertsOnly}
                onChange={(e) => {
                  setAlertsOnly(e.target.checked);
                  setStockPage(1);
                }}
                className="rounded border-slate-300 text-amber-600"
              />
              <span>{t.inv.alertsOnly}</span>
            </label>
          )}
          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="rounded-lg border border-slate-200 ps-9 pe-3 py-1.5 text-sm focus:outline-none"
            />
          </div>
        </div>
      </div>

      {tab === 'stock' ? (
        <div data-tour="inventory-table" className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">{t.nav.products}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.prod.currentStock}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.prod.damagedStock}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.prod.minStock}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.prod.expirationDate}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.inv.valuationCost}</th>
                  {canAdjust && <th className="px-4 py-3 text-end font-medium">{t.actions}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stockItems.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {lang === 'ar' ? p.name_ar : p.name_fr}
                    </td>
                    <td className="px-4 py-3 text-end font-mono font-bold tabular-nums">
                      <span
                        className={
                          p.stock_qty <= 0
                            ? 'text-red-600'
                            : p.stock_qty <= p.min_stock_qty
                              ? 'text-amber-600'
                              : 'text-slate-900'
                        }
                      >
                        {formatQty(p.stock_qty)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-end font-mono text-xs text-red-600 tabular-nums">
                      {formatQty(p.damaged_qty)}
                    </td>
                    <td className="px-4 py-3 text-end font-mono text-xs text-slate-500 tabular-nums">
                      {formatQty(p.min_stock_qty)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">
                      {p.expiration_date || '—'}
                    </td>
                    <td className="px-4 py-3 text-end font-mono text-xs font-medium tabular-nums">
                      {formatDZD(Math.round(Math.max(0, p.stock_qty) * p.purchase_price_cents), lang, currency)}
                    </td>
                    {canAdjust && (
                      <td className="px-4 py-3 text-end">
                        <button
                          type="button"
                          onClick={() => openAdjustForProduct(p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <ArrowLeftRight className="h-3.5 w-3.5" />
                          <span>{t.inv.adjustStock}</span>
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {!stockLoading && stockItems.length === 0 && (
                  <tr>
                    <td colSpan={canAdjust ? 7 : 6} className="py-10 text-center text-xs text-slate-400">
                      {t.noData}
                    </td>
                  </tr>
                )}
                {stockLoading && stockItems.length === 0 && (
                  <tr>
                    <td colSpan={canAdjust ? 7 : 6} className="py-10 text-center text-xs text-slate-400">
                      {t.loading}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {stockTotal > PAGE_SIZE && (
            <div className="border-t border-slate-200 bg-slate-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <span className="tabular-nums">
                {t.prod.pageOf} {stockPage} / {stockTotalPages} · {stockTotal.toLocaleString()} {t.prod.totalItems}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={stockPage <= 1 || stockLoading}
                  onClick={() => setStockPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5 rtl:rotate-180" />
                  <span>{t.prod.prevPage}</span>
                </button>
                <button
                  type="button"
                  disabled={stockPage >= stockTotalPages || stockLoading}
                  onClick={() => setStockPage((p) => Math.min(stockTotalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <span>{t.prod.nextPage}</span>
                  <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div data-tour="inventory-table" className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">{t.date}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.nav.products}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.inv.movementType}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.inv.quantity}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.inv.prevStock}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.inv.newStock}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.inv.operator}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.notes}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {movements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 text-slate-600 tabular-nums">
                      {formatDateTime(m.created_at, lang)}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900">
                      {lang === 'ar' ? m.product_name_ar : m.product_name_fr}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      {t.inv.types[m.movement_type] || m.movement_type}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-end font-mono font-semibold tabular-nums ${
                        m.quantity_delta >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {m.quantity_delta > 0 ? `+${formatQty(m.quantity_delta)}` : formatQty(m.quantity_delta)}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums text-slate-500">
                      {formatQty(m.previous_stock)}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono font-semibold tabular-nums">
                      {formatQty(m.new_stock)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{m.user_name_snapshot}</td>
                    <td className="px-4 py-2.5 text-slate-500">{m.notes || '—'}</td>
                  </tr>
                ))}
                {!ledgerLoading && movements.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-xs text-slate-400">
                      {t.noData}
                    </td>
                  </tr>
                )}
                {ledgerLoading && movements.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-xs text-slate-400">
                      {t.loading}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {ledgerTotal > PAGE_SIZE && (
            <div className="border-t border-slate-200 bg-slate-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <span className="tabular-nums">
                {t.prod.pageOf} {ledgerPage} / {ledgerTotalPages} · {ledgerTotal.toLocaleString()}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={ledgerPage <= 1 || ledgerLoading}
                  onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5 rtl:rotate-180" />
                  <span>{t.prod.prevPage}</span>
                </button>
                <button
                  type="button"
                  disabled={ledgerPage >= ledgerTotalPages || ledgerLoading}
                  onClick={() => setLedgerPage((p) => Math.min(ledgerTotalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <span>{t.prod.nextPage}</span>
                  <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Stock Adjustment Modal */}
      {showAdjustModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            noValidate
            onSubmit={submitAdjustment}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">{t.inv.adjustStock}</h3>
              <button
                type="button"
                onClick={() => setShowAdjustModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700">{t.nav.products}</label>
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={modalProductSearch}
                    onChange={(e) => setModalProductSearch(e.target.value)}
                    placeholder={t.searchPlaceholder}
                    className="w-full rounded-lg border border-slate-200 ps-8 pe-3 py-1.5 text-xs focus:outline-none"
                  />
                </div>
                <select
                  required
                  value={adjustForm.product_id}
                  onChange={(e) => setAdjustForm({ ...adjustForm, product_id: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                >
                  <option value="">{t.validation.selectProduct}</option>
                  {modalSelectOptions.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {lang === 'ar' ? p.name_ar : p.name_fr} ({formatQty(p.stock_qty)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.inv.movementType}
                </label>
                <select
                  value={adjustForm.movement_type}
                  onChange={(e) =>
                    setAdjustForm({
                      ...adjustForm,
                      movement_type: e.target.value as typeof adjustForm.movement_type,
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                >
                  <option value="initial">{t.inv.types.initial}</option>
                  <option value="addition">{t.inv.types.addition}</option>
                  <option value="reduction">{t.inv.types.reduction}</option>
                  <option value="adjustment">{t.inv.types.adjustment}</option>
                  <option value="damaged">{t.inv.types.damaged}</option>
                  <option value="lost">{t.inv.types.lost}</option>
                  <option value="transfer">{t.inv.types.transfer}</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {adjustForm.movement_type === 'adjustment' ? t.inv.targetStock : t.inv.quantity}
                </label>
                <NumericKeypadInput
                  allowDecimal={selectedAdjustProduct ? Boolean(selectedAdjustProduct.allow_decimal) : true}
                  required
                  value={adjustForm.quantity}
                  onChangeValue={(val) => setAdjustForm({ ...adjustForm, quantity: val })}
                  placeholder={
                    adjustForm.movement_type === 'adjustment'
                      ? t.placeholders.targetStock
                      : t.placeholders.quantity
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.notes}</label>
                <input
                  type="text"
                  value={adjustForm.notes}
                  onChange={(e) => setAdjustForm({ ...adjustForm, notes: e.target.value })}
                  placeholder={t.placeholders.notes}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="border-t border-slate-200 px-5 py-3.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAdjustModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                {t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
