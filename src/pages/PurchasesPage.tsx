import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, Eye, Plus, Search, Trash2, X } from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { Pagination } from '../components/Pagination';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { CashBox, Category, PaginatedPurchases, Product, PurchaseInvoice, Supplier } from '../types/omnipos';
import {
  centsToInput,
  formatDZD,
  formatQty,
  inputToCents,
  todayDateInput,
} from '../utils/format';
import { validateNumericInput } from '../utils/formValidation';

export const PurchasesPage: React.FC = () => {
  const { lang, t, settings, hasPerm, refreshActiveSession, notify } = useApp();
  const currency = settings?.currency || 'DZD';
  const canCreate = hasPerm('purchases.create');

  const [purchases, setPurchases] = useState<PurchaseInvoice[]>([]);
  const [purchaseSearch, setPurchaseSearch] = useState('');
  const [debouncedPurchaseSearch, setDebouncedPurchaseSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'paid' | 'partial' | 'unpaid'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loadingPurchases, setLoadingPurchases] = useState(true);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [activeCashBoxes, setActiveCashBoxes] = useState<CashBox[]>([]);
  const [detail, setDetail] = useState<PurchaseInvoice | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const [supplierId, setSupplierId] = useState('');
  const [supplierRef, setSupplierRef] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayDateInput());
  const [paidAmount, setPaidAmount] = useState('');
  const [paymentSource, setPaymentSource] = useState<'register' | 'cashBox' | 'none'>('register');
  const [cashBoxId, setCashBoxId] = useState('');
  const [notes, setNotes] = useState('');

  const [productSearch, setProductSearch] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [selectedProdId, setSelectedProdId] = useState('');
  const [lineQty, setLineQty] = useState('');
  const [lineCost, setLineCost] = useState('');
  const [items, setItems] = useState<
    Array<{ product: Product; qty: number; unitCostCents: number }>
  >([]);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const scanBufferRef = useRef<{ text: string; lastTs: number }>({ text: '', lastTs: 0 });
  const purchasesReqSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedPurchaseSearch((prev) => {
        if (prev !== purchaseSearch) setPage(1);
        return purchaseSearch;
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [purchaseSearch]);

  const loadPurchasesPage = useCallback(
    async (pageToLoad = page, sizeToLoad = pageSize, searchText = debouncedPurchaseSearch, statusVal = statusFilter) => {
      const reqId = ++purchasesReqSeqRef.current;
      setLoadingPurchases(true);
      try {
        const params = new URLSearchParams({
          paginated: 'true',
          page: String(pageToLoad),
          pageSize: String(sizeToLoad),
        });
        if (searchText.trim()) params.set('search', searchText.trim());
        if (statusVal !== 'all') params.set('status', statusVal);
        const data = await apiRequest<PaginatedPurchases>(`/purchases?${params.toString()}`);
        if (reqId !== purchasesReqSeqRef.current) return;
        setPurchases(data.items);
        setTotal(data.total);
        setTotalPages(data.totalPages);
        if (data.page !== pageToLoad) {
          setPage(data.page);
        }
      } catch (err) {
        if (reqId !== purchasesReqSeqRef.current) return;
        notify('error', err instanceof Error ? err.message : 'Failed to load purchases');
      } finally {
        if (reqId === purchasesReqSeqRef.current) {
          setLoadingPurchases(false);
        }
      }
    },
    [debouncedPurchaseSearch, notify, page, pageSize, statusFilter]
  );

  const loadReferenceData = useCallback(async () => {
    try {
      const [supList, prodList, catList, boxList] = await Promise.all([
        apiRequest<Supplier[]>('/suppliers'),
        apiRequest<Product[]>('/products?active=true'),
        apiRequest<Category[]>('/categories'),
        apiRequest<CashBox[]>('/cash-boxes/active').catch(() => [] as CashBox[]),
      ]);
      setSuppliers(supList);
      setProducts(prodList);
      setCategories(catList);
      setActiveCashBoxes(boxList);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load purchases');
    }
  }, [notify]);

  const loadData = useCallback(async () => {
    await Promise.all([
      loadReferenceData(),
      loadPurchasesPage(page, pageSize, debouncedPurchaseSearch, statusFilter),
    ]);
  }, [debouncedPurchaseSearch, loadPurchasesPage, loadReferenceData, page, pageSize, statusFilter]);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData]);

  useEffect(() => {
    void loadPurchasesPage(page, pageSize, debouncedPurchaseSearch, statusFilter);
  }, [debouncedPurchaseSearch, loadPurchasesPage, page, pageSize, statusFilter]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategoryId === 'favorites') {
        if (!p.is_favorite) return false;
      } else if (selectedCategoryId === 'uncategorized') {
        if (p.category_id !== null && p.category_id !== undefined) return false;
      } else if (selectedCategoryId) {
        if (String(p.category_id) !== selectedCategoryId) return false;
      }
      if (!q) return true;
      return (
        p.name_fr.toLowerCase().includes(q) ||
        p.name_ar.toLowerCase().includes(q) ||
        (p.unit_barcode?.toLowerCase().includes(q) ?? false) ||
        (p.pack_barcode?.toLowerCase().includes(q) ?? false) ||
        (p.extra_barcodes?.some((b) => b.toLowerCase().includes(q)) ?? false) ||
        (p.description?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [productSearch, products, selectedCategoryId]);

  useEffect(() => {
    if (!selectedProdId) return;
    const stillVisible = filteredProducts.some((p) => String(p.id) === selectedProdId);
    if (!stillVisible) {
      setSelectedProdId('');
      setLineCost('');
    }
  }, [filteredProducts, selectedProdId]);

  const selectMatchedProduct = useCallback((prod: Product, matchedAs: 'unit' | 'pack') => {
    setSelectedCategoryId('');
    setProductSearch('');
    setSelectedProdId(String(prod.id));
    setLineCost(prod.purchase_price_cents > 0 ? centsToInput(prod.purchase_price_cents) : '');
    if (matchedAs === 'pack' && prod.has_pack) {
      setLineQty(String(Math.max(1, prod.units_per_pack)));
    }
  }, []);

  const handleBarcodeLookup = useCallback(
    async (rawCode: string, strictBarcode = false) => {
      const code = rawCode.trim();
      if (!code) return;

      const localUnit = products.find(
        (p) => p.unit_barcode === code || (p.extra_barcodes?.includes(code) ?? false)
      );
      if (localUnit) {
        selectMatchedProduct(localUnit, 'unit');
        return;
      }
      const localPack = products.find((p) => p.has_pack && p.pack_barcode === code);
      if (localPack) {
        selectMatchedProduct(localPack, 'pack');
        return;
      }

      if (!strictBarcode && filteredProducts.length > 0 && !/^\d{4,}$/.test(code)) {
        const first = filteredProducts[0];
        setSelectedProdId(String(first.id));
        setLineCost(first.purchase_price_cents > 0 ? centsToInput(first.purchase_price_cents) : '');
        return;
      }

      try {
        const match = await apiRequest<{ product: Product; matchedAs: 'unit' | 'pack' }>(
          `/products/barcode/${encodeURIComponent(code)}`
        );
        selectMatchedProduct(match.product, match.matchedAs);
      } catch {
        notify('error', `${t.pos.barcodeNotFound} (${code})`);
      }
    },
    [filteredProducts, notify, products, selectMatchedProduct, t.pos.barcodeNotFound]
  );

  useEffect(() => {
    if (!showCreate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const now = Date.now();
      if (e.key === 'Enter' && scanBufferRef.current.text.length >= 4) {
        const scanned = scanBufferRef.current.text;
        scanBufferRef.current = { text: '', lastTs: 0 };
        void handleBarcodeLookup(scanned, true);
        return;
      }
      if (e.key.length === 1) {
        if (now - scanBufferRef.current.lastTs > 120) {
          scanBufferRef.current = { text: e.key, lastTs: now };
        } else {
          scanBufferRef.current = { text: scanBufferRef.current.text + e.key, lastTs: now };
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleBarcodeLookup, showCreate]);

  const addItemLine = () => {
    const prod = products.find((p) => String(p.id) === selectedProdId);
    if (!prod) {
      notify('error', t.validation.selectProduct);
      return;
    }
    const qtyErr = validateNumericInput(lineQty, t.qty, t, {
      required: true,
      min: 0,
      strictPositive: true,
    });
    if (qtyErr) {
      notify('error', qtyErr);
      return;
    }
    const costErr = validateNumericInput(lineCost, t.pur.unitCost, t, {
      required: true,
      min: 0,
    });
    if (costErr) {
      notify('error', costErr);
      return;
    }
    const q = Number.parseFloat(lineQty.replace(',', '.'));
    const costCents = inputToCents(lineCost);
    setItems((prev) => [...prev, { product: prod, qty: q, unitCostCents: costCents }]);
    setLineQty('');
  };

  const totalCents = items.reduce((s, it) => s + Math.round(it.qty * it.unitCostCents), 0);

  const submitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supplierId) {
      notify('error', t.validation.selectSupplier);
      return;
    }
    if (!invoiceDate) {
      notify('error', `${t.validation.requiredField}: ${t.pur.invoiceDate}`);
      return;
    }
    if (items.length === 0) {
      notify('error', t.validation.addAtLeastOneItem);
      return;
    }
    const paidErr = validateNumericInput(paidAmount, t.pur.paidAmount, t, {
      required: false,
      min: 0,
    });
    if (paidErr) {
      notify('error', paidErr);
      return;
    }
    const paidCents = inputToCents(paidAmount);
    if (paidCents > 0 && paymentSource === 'cashBox' && !cashBoxId) {
      notify('error', t.cash.selectCashBox);
      return;
    }
    try {
      await apiRequest('/purchases', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: Number(supplierId),
          supplier_ref: supplierRef.trim() || null,
          invoice_date: invoiceDate,
          paid_cents: paidCents,
          pay_from_cash_register: paymentSource === 'register',
          cash_box_id: paymentSource === 'cashBox' && cashBoxId ? Number(cashBoxId) : null,
          notes,
          items: items.map((it) => ({
            product_id: it.product.id,
            qty: it.qty,
            unit_cost_cents: it.unitCostCents,
          })),
        }),
      });
      setShowCreate(false);
      setItems([]);
      setSupplierId('');
      setSupplierRef('');
      setPaidAmount('');
      setPaymentSource('register');
      setCashBoxId('');
      setLineQty('');
      setLineCost('');
      setSelectedProdId('');
      setNotes('');
      notify('success', t.saveBtn);
      await Promise.all([loadData(), refreshActiveSession()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Purchase failed');
    }
  };

  const openDetail = async (id: number) => {
    try {
      const inv = await apiRequest<PurchaseInvoice>(`/purchases/${id}`);
      setDetail(inv);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load purchase');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-1 flex-wrap items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] px-3 py-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="h-4 w-4 text-slate-400 absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={purchaseSearch}
              onChange={(e) => setPurchaseSearch(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-lg bg-transparent ps-8 pe-3 py-1 text-sm focus:outline-none"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'all' | 'paid' | 'partial' | 'unpaid');
              setPage(1);
            }}
            aria-label={t.status}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200"
          >
            <option value="all">{t.status}: {lang === 'ar' ? 'الكل' : 'Tous'}</option>
            <option value="paid">{t.pur.paid}</option>
            <option value="partial">{t.pur.partial}</option>
            <option value="unpaid">{t.pur.unpaid}</option>
          </select>
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={() => {
              setProductSearch('');
              setSelectedCategoryId('');
              setSelectedProdId('');
              setLineQty('');
              setLineCost('');
              setPaidAmount('');
              setPaymentSource('register');
              setCashBoxId(activeCashBoxes[0] ? String(activeCashBoxes[0].id) : '');
              setSupplierId('');
              setSupplierRef('');
              setInvoiceDate(todayDateInput());
              setNotes('');
              setItems([]);
              setShowCreate(true);
            }}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            <Plus className="h-4 w-4" />
            <span>{t.pur.newPurchase}</span>
          </button>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">{t.receipt.invoiceNo}</th>
                <th className="px-4 py-3 text-start font-medium">{t.pur.supplier}</th>
                <th className="px-4 py-3 text-start font-medium">{t.pur.invoiceDate}</th>
                <th className="px-4 py-3 text-end font-medium">{t.total}</th>
                <th className="px-4 py-3 text-end font-medium">{t.pur.paidAmount}</th>
                <th className="px-4 py-3 text-end font-medium">{t.pur.remainingDebt}</th>
                <th className="px-4 py-3 text-start font-medium">{t.status}</th>
                <th className="px-4 py-3 text-end font-medium">{t.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {purchases.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                    {p.invoice_number}
                  </td>
                  <td className="px-4 py-3 text-slate-700">
                    {p.supplier_name}
                    {p.supplier_ref && (
                      <span className="ms-2 font-mono text-xs text-slate-400">({p.supplier_ref})</span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">{p.invoice_date}</td>
                  <td className="px-4 py-3 text-end font-mono font-semibold tabular-nums">
                    {formatDZD(p.total_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-3 text-end font-mono text-emerald-700 tabular-nums">
                    {formatDZD(p.paid_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-3 text-end font-mono text-red-600 tabular-nums">
                    {formatDZD(p.remaining_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-3 text-xs font-medium">
                    {t.pur[p.status]}
                  </td>
                  <td className="px-4 py-3 text-end">
                    <button
                      type="button"
                      onClick={() => openDetail(p.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>{t.nav.invoices}</span>
                    </button>
                  </td>
                </tr>
              ))}
              {loadingPurchases && purchases.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-xs text-slate-400">
                    {t.loading}
                  </td>
                </tr>
              )}
              {!loadingPurchases && purchases.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-xs text-slate-400">
                    {t.noData}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          page={page}
          totalPages={totalPages}
          total={total}
          pageSize={pageSize}
          loading={loadingPurchases}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      </div>

      {/* Create Purchase Invoice Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <form
            noValidate
            onSubmit={submitPurchase}
            className="w-full max-w-3xl rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden my-8"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">{t.pur.newPurchase}</h3>
              <button type="button" onClick={() => setShowCreate(false)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {t.pur.supplier}
                  </label>
                  <select
                    required
                    value={supplierId}
                    onChange={(e) => setSupplierId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                  >
                    <option value="">{t.validation.selectSupplier}</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {t.pur.supplierRef}
                  </label>
                  <input
                    type="text"
                    value={supplierRef}
                    onChange={(e) => setSupplierRef(e.target.value)}
                    placeholder={t.placeholders.supplierRef}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {t.pur.invoiceDate}
                  </label>
                  <input
                    type="date"
                    required
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              {/* Add Item Line */}
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                {/* Search by Name / Barcode + Category Filter */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-7 flex items-center gap-1.5">
                    <div className="relative flex-1 min-w-0">
                      <Search className="h-3.5 w-3.5 text-slate-400 absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        ref={searchInputRef}
                        type="text"
                        value={productSearch}
                        onChange={(e) => setProductSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            void handleBarcodeLookup(productSearch, false);
                          }
                        }}
                        placeholder={t.pur.searchPlaceholder}
                        className="w-full rounded-lg border border-slate-200 bg-white ps-8 pe-7 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
                      />
                      {productSearch && (
                        <button
                          type="button"
                          onClick={() => {
                            setProductSearch('');
                            searchInputRef.current?.focus();
                          }}
                          className="absolute end-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      title={t.pur.scanBarcodeBtn}
                      onClick={() => void handleBarcodeLookup(productSearch, true)}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Barcode className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">{t.pur.scanBarcodeBtn}</span>
                    </button>
                  </div>

                  <div className="sm:col-span-5">
                    <select
                      aria-label={t.prod.category}
                      value={selectedCategoryId}
                      onChange={(e) => setSelectedCategoryId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900"
                    >
                      <option value="">{t.pos.allCategories}</option>
                      <option value="favorites">★ {t.prod.favorites}</option>
                      {categories.map((c) => (
                        <option key={c.id} value={String(c.id)}>
                          {lang === 'ar' ? c.name_ar : c.name_fr}
                        </option>
                      ))}
                      {products.some((p) => p.category_id === null || p.category_id === undefined) && (
                        <option value="uncategorized">{t.pos.uncategorized}</option>
                      )}
                    </select>
                  </div>
                </div>

                {/* Product Selection, Qty, Unit Cost & Add */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                  <div className="sm:col-span-5">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {t.nav.products}{' '}
                      <span className="font-mono text-[11px] text-slate-400">
                        ({filteredProducts.length})
                      </span>
                    </label>
                    <select
                      value={selectedProdId}
                      onChange={(e) => {
                        setSelectedProdId(e.target.value);
                        const p = products.find((x) => String(x.id) === e.target.value);
                        if (p) {
                          setLineCost(p.purchase_price_cents > 0 ? centsToInput(p.purchase_price_cents) : '');
                        } else {
                          setLineCost('');
                        }
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                    >
                      <option value="">{t.validation.selectProduct}</option>
                      {filteredProducts.map((p) => (
                        <option key={p.id} value={String(p.id)}>
                          {lang === 'ar' ? p.name_ar || p.name_fr : p.name_fr || p.name_ar}
                          {p.unit_barcode ? ` · ${p.unit_barcode}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">{t.qty}</label>
                    <NumericKeypadInput
                      allowDecimal={Boolean(products.find((p) => String(p.id) === selectedProdId)?.allow_decimal)}
                      value={lineQty}
                      onChangeValue={setLineQty}
                      onEnter={addItemLine}
                      placeholder={t.placeholders.quantity}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {t.pur.unitCost}
                    </label>
                    <NumericKeypadInput
                      allowDecimal={true}
                      value={lineCost}
                      onChangeValue={setLineCost}
                      onEnter={addItemLine}
                      placeholder={t.placeholders.price}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="button"
                      onClick={addItemLine}
                      className="w-full rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      {t.addBtn}
                    </button>
                  </div>
                </div>
              </div>

              {/* Lines List */}
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {items.map((it, idx) => (
                  <div key={idx} className="px-3 py-2 flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-900">
                      {lang === 'ar' ? it.product.name_ar : it.product.name_fr}
                    </span>
                    <div className="flex items-center gap-4">
                      <span className="font-mono tabular-nums">
                        {formatQty(it.qty)} × {formatDZD(it.unitCostCents, lang, currency)}
                      </span>
                      <span className="font-mono font-bold tabular-nums">
                        {formatDZD(Math.round(it.qty * it.unitCostCents), lang, currency)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
                {items.length === 0 && (
                  <div className="py-6 text-center text-xs text-slate-400">{t.noData}</div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {t.pur.paidAmount}
                  </label>
                  <NumericKeypadInput
                    allowDecimal={true}
                    value={paidAmount}
                    onChangeValue={setPaidAmount}
                    placeholder={t.placeholders.paidAmount}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                  <div className="mt-2.5 space-y-2">
                    <label className="block text-[11px] font-medium text-slate-600">
                      {t.cash.paymentSource}
                    </label>
                    <select
                      value={paymentSource}
                      onChange={(e) => {
                        const next = e.target.value as 'register' | 'cashBox' | 'none';
                        setPaymentSource(next);
                        if (next === 'cashBox' && !cashBoxId && activeCashBoxes[0]) {
                          setCashBoxId(String(activeCashBoxes[0].id));
                        }
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                    >
                      <option value="register">{t.cash.sourceCashRegister}</option>
                      {activeCashBoxes.length > 0 && (
                        <option value="cashBox">{t.cash.sourceCashBox}</option>
                      )}
                      <option value="none">{t.cash.sourceExternal}</option>
                    </select>

                    {paymentSource === 'cashBox' && (
                      <select
                        value={cashBoxId}
                        onChange={(e) => setCashBoxId(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                      >
                        <option value="">{t.cash.selectCashBox}</option>
                        {activeCashBoxes.map((b) => (
                          <option key={b.id} value={String(b.id)}>
                            {b.name} — {formatDZD(b.current_balance_cents, lang, currency)}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span>{t.total}:</span>
                    <span className="font-mono font-bold tabular-nums">
                      {formatDZD(totalCents, lang, currency)}
                    </span>
                  </div>
                  <div className="flex justify-between text-red-600">
                    <span>{t.pur.remainingDebt}:</span>
                    <span className="font-mono font-bold tabular-nums">
                      {formatDZD(Math.max(0, totalCents - inputToCents(paidAmount)), lang, currency)}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200 px-6 py-4 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={items.length === 0}
                className="rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-45"
              >
                {t.pur.submitPurchase}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Purchase Detail Modal */}
      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                {detail.invoice_number} — {detail.supplier_name}
              </h3>
              <button type="button" onClick={() => setDetail(null)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {detail.items?.map((it, i) => (
                  <div key={i} className="p-2.5 flex justify-between">
                    <span className="font-medium">{it.product_name_snapshot}</span>
                    <span className="font-mono tabular-nums">
                      {formatQty(it.qty)} × {formatDZD(it.unit_cost_cents, lang, currency)} ={' '}
                      {formatDZD(it.line_total_cents, lang, currency)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex justify-between font-bold text-sm pt-2">
                <span>{t.total}</span>
                <span className="font-mono tabular-nums">
                  {formatDZD(detail.total_cents, lang, currency)}
                </span>
              </div>
              {detail.cash_box_name && (
                <div className="flex justify-between text-xs text-slate-600 pt-1 border-t border-slate-100">
                  <span>{t.cash.paidViaBox}</span>
                  <span className="font-semibold text-emerald-700">{detail.cash_box_name}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
