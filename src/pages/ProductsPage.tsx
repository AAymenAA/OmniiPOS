import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  Download,
  Edit2,
  FileSpreadsheet,
  FolderPlus,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { Pagination } from '../components/Pagination';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { ApiError, apiRequest } from '../services/api';
import type { Category, CsvImportResult, PaginatedProducts, Product } from '../types/omnipos';
import { generateSampleCsvTemplate, parseProductCsv, type ParsedCsvResult } from '../utils/csvProducts';
import {
  formatDZD,
  formatQty,
  inputToCents,
} from '../utils/format';
import {
  createEditProductForm,
  createEmptyProductForm,
  type ProductFormState,
  validateProductForm,
  validateRequiredText,
} from '../utils/formValidation';
import {
  productHasExactBarcode,
  productMatchesBarcode,
  shouldTreatTextSearchEnterAsBarcode,
} from '../utils/productSearch';

export interface ProductsPageProps {
  initialNewProductBarcode?: string | null;
  onConsumeInitialBarcode?: () => void;
}

export const ProductsPage: React.FC<ProductsPageProps> = ({
  initialNewProductBarcode,
  onConsumeInitialBarcode,
}) => {
  const { lang, t, settings, hasPerm, notify, confirmAction } = useApp();
  const currency = settings?.currency || 'DZD';
  const canManage = hasPerm('products.manage');
  const canEditPrice = hasPerm('products.edit_price');

  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [barcodeSearch, setBarcodeSearch] = useState('');
  const [debouncedBarcode, setDebouncedBarcode] = useState('');
  const [committedBarcode, setCommittedBarcode] = useState('');
  const [catFilter, setCatFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [showCatModal, setShowCatModal] = useState(false);
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);

  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const scanBufferRef = useRef<{ text: string; lastTs: number }>({ text: '', lastTs: 0 });

  // CSV Import state
  const csvFileInputRef = useRef<HTMLInputElement>(null);
  const [csvFileName, setCsvFileName] = useState('');
  const [csvRawText, setCsvRawText] = useState('');
  const [csvParsed, setCsvParsed] = useState<ParsedCsvResult | null>(null);
  const [csvDuplicateStrategy, setCsvDuplicateStrategy] = useState<'update' | 'skip'>('update');
  const [csvUpdatePrices, setCsvUpdatePrices] = useState(canEditPrice);
  const [csvImportStock, setCsvImportStock] = useState(true);
  const [csvClampNegativeStock, setCsvClampNegativeStock] = useState(true);
  const [csvAutoCategories, setCsvAutoCategories] = useState(true);
  const [csvDefaultCategoryId, setCsvDefaultCategoryId] = useState('');
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvResult, setCsvResult] = useState<CsvImportResult | null>(null);

  // Category form
  const [catFr, setCatFr] = useState('');
  const [catAr, setCatAr] = useState('');

  // Product form
  const [form, setForm] = useState<ProductFormState>(createEmptyProductForm);
  const [extraBarcodeDraft, setExtraBarcodeDraft] = useState('');

  const mountedRef = useRef(true);
  const productsReqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev !== search) setPage(1);
        return search;
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedBarcode((prev) => {
        if (prev !== barcodeSearch) setPage(1);
        return barcodeSearch;
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [barcodeSearch]);

  const activeBarcodeQuery = committedBarcode.trim() || debouncedBarcode.trim();

  const loadCategories = useCallback(async () => {
    try {
      const cats = await apiRequest<Category[]>('/categories');
      if (!mountedRef.current) return;
      setCategories(cats);
    } catch (err) {
      if (!mountedRef.current) return;
      notify('error', err instanceof Error ? err.message : 'Failed to load categories');
    }
  }, [notify]);

  const loadProductsPage = useCallback(
    async (
      pageToLoad: number,
      sizeToLoad: number,
      queryText: string,
      barcodeText: string,
      categoryValue: string
    ) => {
      const reqId = ++productsReqSeqRef.current;
      setLoading(true);
      try {
        const params = new URLSearchParams({
          paginated: 'true',
          page: String(pageToLoad),
          pageSize: String(sizeToLoad),
        });
        if (queryText.trim()) params.set('search', queryText.trim());
        if (barcodeText.trim()) params.set('barcode', barcodeText.trim());
        if (categoryValue === 'favorites') {
          params.set('favoritesOnly', 'true');
        } else if (categoryValue !== 'all') {
          params.set('categoryId', categoryValue);
        }
        const res = await apiRequest<PaginatedProducts>(`/products?${params.toString()}`);
        if (!mountedRef.current || reqId !== productsReqSeqRef.current) return;
        setProducts(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages);
        if (res.page !== pageToLoad) setPage(res.page);
      } catch (err) {
        if (!mountedRef.current || reqId !== productsReqSeqRef.current) return;
        notify('error', err instanceof Error ? err.message : 'Failed to load products');
      } finally {
        if (mountedRef.current && reqId === productsReqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [notify]
  );

  const loadData = useCallback(async () => {
    await Promise.all([
      loadProductsPage(page, pageSize, debouncedSearch, activeBarcodeQuery, catFilter),
      loadCategories(),
    ]);
  }, [activeBarcodeQuery, catFilter, debouncedSearch, loadCategories, loadProductsPage, page, pageSize]);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    void loadProductsPage(page, pageSize, debouncedSearch, activeBarcodeQuery, catFilter);
  }, [activeBarcodeQuery, catFilter, debouncedSearch, loadProductsPage, page, pageSize]);

  useRealtimeEvent(
    ['product:changed', 'sale:created', 'return:created', 'purchase:changed', 'database:restored'],
    () => {
      void loadData();
    },
    { debounceMs: 350 }
  );

  const openCreate = () => {
    setEditing(null);
    setExtraBarcodeDraft('');
    setForm(createEmptyProductForm());
    setShowModal(true);
  };

  useEffect(() => {
    if (!initialNewProductBarcode) return;
    const code = initialNewProductBarcode.trim();
    if (canManage && code) {
      setEditing(null);
      setExtraBarcodeDraft('');
      setForm({
        ...createEmptyProductForm(),
        unit_barcode: code,
      });
      setShowModal(true);
    }
    onConsumeInitialBarcode?.();
  }, [canManage, initialNewProductBarcode, onConsumeInitialBarcode]);

  const openEdit = (p: Product) => {
    setEditing(p);
    setExtraBarcodeDraft('');
    setForm(createEditProductForm(p));
    setShowModal(true);
  };

  const mergeExtraBarcodes = (existing: string[], rawInput: string): string[] => {
    const tokens = rawInput
      .split(/[\r\n,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const primary = form.unit_barcode.trim();
    const pack = form.has_pack ? form.pack_barcode.trim() : '';
    const next = [...existing];
    for (const code of tokens) {
      if (code === primary || code === pack || next.includes(code)) continue;
      next.push(code);
    }
    return next;
  };

  const addExtraBarcodeFromDraft = () => {
    if (!extraBarcodeDraft.trim()) return;
    setForm((prev) => ({
      ...prev,
      extra_barcodes: mergeExtraBarcodes(prev.extra_barcodes, extraBarcodeDraft),
    }));
    setExtraBarcodeDraft('');
  };

  const submitProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const validationError = validateProductForm(
      form,
      { isEditing: Boolean(editing), canEditPrice },
      t
    );
    if (validationError) {
      notify('error', validationError);
      return;
    }
    const unitsPerPack = form.has_pack ? Number.parseInt(form.units_per_pack, 10) : 1;
    const minStock = Number.parseFloat(form.min_stock_qty.replace(',', '.'));
    const initialStock =
      editing || form.initial_stock_qty.trim() === ''
        ? 0
        : Number.parseFloat(form.initial_stock_qty.replace(',', '.'));
    try {
      const mergedExtraBarcodes = extraBarcodeDraft.trim()
        ? mergeExtraBarcodes(form.extra_barcodes, extraBarcodeDraft)
        : form.extra_barcodes;

      const payload = {
        name_fr: form.name_fr.trim(),
        name_ar: form.name_ar.trim() || form.name_fr.trim(),
        category_id: form.category_id ? Number(form.category_id) : null,
        description: form.description || null,
        unit_barcode: form.unit_barcode.trim() || null,
        extra_barcodes: mergedExtraBarcodes,
        purchase_price_cents: inputToCents(form.purchase_price),
        unit_selling_price_cents: inputToCents(form.unit_selling_price),
        has_pack: form.has_pack,
        pack_barcode: form.has_pack ? form.pack_barcode.trim() || null : null,
        pack_selling_price_cents: form.has_pack ? inputToCents(form.pack_selling_price) : null,
        units_per_pack: unitsPerPack,
        min_stock_qty: minStock,
        ...(editing ? {} : { initial_stock_qty: initialStock }),
        allow_decimal: form.allow_decimal,
        expiration_date: form.expiration_date || null,
        is_active: form.is_active,
        is_favorite: form.is_favorite,
        loyalty_enabled: form.loyalty_enabled,
      };

      if (editing) {
        await apiRequest(`/products/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest('/products', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setShowModal(false);
      notify('success', t.saveBtn);
      loadData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save product');
    }
  };

  const handleExportCsv = async () => {
    try {
      const allProducts = await apiRequest<Product[]>('/products');
      const q = search.trim().toLowerCase();
      const bq = (committedBarcode.trim() || barcodeSearch.trim()).toLowerCase();
      const matching = allProducts.filter((p) => {
        if (catFilter === 'favorites') {
          if (!p.is_favorite) return false;
        } else if (catFilter !== 'all' && String(p.category_id || '') !== catFilter) {
          return false;
        }
        if (bq && !productMatchesBarcode(p, bq)) {
          return false;
        }
        if (!q) return true;
        return (
          p.name_fr.toLowerCase().includes(q) ||
          p.name_ar.toLowerCase().includes(q) ||
          (p.unit_barcode && p.unit_barcode.toLowerCase().includes(q)) ||
          (p.pack_barcode && p.pack_barcode.toLowerCase().includes(q)) ||
          (p.extra_barcodes?.some((b) => b.toLowerCase().includes(q)) ?? false) ||
          (p.description && p.description.toLowerCase().includes(q))
        );
      });
      if (bq) {
        matching.sort((a, b) => {
          const aExact = productHasExactBarcode(a, bq) ? 0 : 1;
          const bExact = productHasExactBarcode(b, bq) ? 0 : 1;
          return aExact - bExact;
        });
      }

      const dateStr = new Date().toISOString().slice(0, 10);
      const headers = [
        'ID',
        'Name (FR)',
        'Name (AR)',
        'Barcode',
        'Category',
        'Purchase Price (DA)',
        'Selling Price (DA)',
        'Stock Qty',
        'Has Pack',
        'Units Per Pack',
        'Pack Selling Price (DA)',
        'Pack Barcode',
        'Min Stock',
        'Status',
      ];

      const rows = matching.map((p) => {
        const cat = categories.find((c) => c.id === p.category_id);
        const catName = cat ? (lang === 'ar' ? cat.name_ar : cat.name_fr) : '';
        return [
          p.id,
          `"${String(p.name_fr || '').replace(/"/g, '""')}"`,
          `"${String(p.name_ar || '').replace(/"/g, '""')}"`,
          `"${String(p.unit_barcode || '').replace(/"/g, '""')}"`,
          `"${String(catName).replace(/"/g, '""')}"`,
          (p.purchase_price_cents / 100).toFixed(2),
          (p.unit_selling_price_cents / 100).toFixed(2),
          p.stock_qty,
          p.has_pack ? 'Yes' : 'No',
          p.units_per_pack,
          p.pack_selling_price_cents ? (p.pack_selling_price_cents / 100).toFixed(2) : '',
          `"${String(p.pack_barcode || '').replace(/"/g, '""')}"`,
          p.min_stock_qty,
          p.is_active ? 'Active' : 'Inactive',
        ].join(',');
      });

      const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `omnipos-products-${dateStr}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      notify('success', t.prod.exportSuccess);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to export products');
    }
  };

  const submitCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const catError = validateRequiredText(catFr, `${t.prod.newCategory} (FR)`, t);
    if (catError) {
      notify('error', catError);
      return;
    }
    try {
      await apiRequest('/categories', {
        method: 'POST',
        body: JSON.stringify({ name_fr: catFr.trim(), name_ar: catAr.trim() || catFr.trim() }),
      });
      setCatFr('');
      setCatAr('');
      loadData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create category');
    }
  };

  const handleDeleteCategory = (cat: Category) => {
    confirmAction({
      message: `${t.deleteBtn}: ${lang === 'ar' ? cat.name_ar : cat.name_fr}?`,
      onConfirm: async () => {
        try {
          await apiRequest(`/categories/${cat.id}`, { method: 'DELETE' });
          loadData();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Failed');
        }
      },
    });
  };

  const handleDeleteProduct = (p: Product) => {
    const productName = lang === 'ar' ? p.name_ar : p.name_fr;
    confirmAction({
      message: `${t.prod.confirmDeleteProduct} (${productName})`,
      onConfirm: async () => {
        try {
          await apiRequest(`/products/${p.id}`, { method: 'DELETE' });
          notify('success', t.prod.productDeleted);
          await loadData();
        } catch (err) {
          if (err instanceof ApiError && err.code === 'PRODUCT_IN_USE') {
            notify('error', t.prod.productInUseError);
          } else {
            notify('error', err instanceof Error ? err.message : 'Failed');
          }
        }
      },
    });
  };

  const openCsvModal = () => {
    setCsvFileName('');
    setCsvRawText('');
    setCsvParsed(null);
    setCsvResult(null);
    setCsvDuplicateStrategy('update');
    setCsvUpdatePrices(canEditPrice);
    setCsvImportStock(true);
    setCsvClampNegativeStock(true);
    setCsvAutoCategories(true);
    setCsvDefaultCategoryId('');
    setShowCsvModal(true);
  };

  const handleCsvFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseProductCsv(text);
      setCsvFileName(file.name);
      setCsvRawText(text);
      setCsvParsed(parsed);
      setCsvResult(null);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to read CSV file');
    }
  };

  const handleDownloadCsvTemplate = () => {
    const csv = generateSampleCsvTemplate();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'omnipos_products_template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleImportCsv = async () => {
    if (!csvRawText.trim()) return;
    setCsvImporting(true);
    try {
      const result = await apiRequest<CsvImportResult>('/products/import-csv', {
        method: 'POST',
        body: JSON.stringify({
          csvText: csvRawText,
          duplicateStrategy: csvDuplicateStrategy,
          updatePricesExisting: canEditPrice ? csvUpdatePrices : false,
          importStock: csvImportStock,
          clampNegativeStock: csvClampNegativeStock,
          autoCreateCategories: csvAutoCategories,
          defaultCategoryId: csvDefaultCategoryId ? Number(csvDefaultCategoryId) : null,
        }),
      });
      setCsvResult(result);
      notify('success', t.prod.importComplete);
      await loadData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to import CSV');
    } finally {
      setCsvImporting(false);
    }
  };

  const handleBarcodeLookup = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      setBarcodeSearch('');
      setDebouncedBarcode('');
      setSearch('');
      setDebouncedSearch('');
      if (!code) {
        setCommittedBarcode('');
        return;
      }
      setCommittedBarcode(code);
      setCatFilter('all');
      setPage(1);

      try {
        const res = await apiRequest<PaginatedProducts>(
          `/products?paginated=true&page=1&pageSize=1&barcode=${encodeURIComponent(code)}`
        );
        if (res.total === 0) {
          notify('error', `${t.pos.barcodeNotFound} (${code})`);
        }
      } catch {
        // loadProductsPage will surface any network/API error
      }
    },
    [notify, t.pos.barcodeNotFound]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showModal || showCatModal || showCsvModal) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const now = Date.now();
      if (e.key === 'Enter' && scanBufferRef.current.text.length >= 3) {
        const scanned = scanBufferRef.current.text;
        scanBufferRef.current = { text: '', lastTs: 0 };
        handleBarcodeLookup(scanned);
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
  }, [handleBarcodeLookup, showCatModal, showCsvModal, showModal]);

  const safePage = Math.min(page, totalPages);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div data-tour="products-search" className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="h-4 w-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && shouldTreatTextSearchEnterAsBarcode(products, search)) {
                  e.preventDefault();
                  handleBarcodeLookup(search);
                }
              }}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-lg border border-slate-200 ps-9 pe-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div data-tour="products-barcode" className="relative flex-1 min-w-[210px] max-w-xs">
            <Barcode className="h-4 w-4 text-emerald-600 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              ref={barcodeInputRef}
              type="text"
              value={barcodeSearch}
              onChange={(e) => {
                const nextVal = e.target.value;
                setBarcodeSearch(nextVal);
                if (committedBarcode) {
                  setCommittedBarcode('');
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleBarcodeLookup(barcodeSearch);
                } else if (e.key === 'Escape') {
                  setBarcodeSearch('');
                  setDebouncedBarcode('');
                  setCommittedBarcode('');
                  setPage(1);
                }
              }}
              placeholder={
                committedBarcode
                  ? `${committedBarcode} — ${t.prod.barcodeSearchPlaceholder}`
                  : t.prod.barcodeSearchPlaceholder
              }
              className="w-full rounded-lg border border-slate-200 ps-9 pe-8 py-2 font-mono text-sm focus:border-emerald-600 focus:outline-none"
            />
            {(barcodeSearch || committedBarcode) && (
              <button
                type="button"
                onClick={() => {
                  setBarcodeSearch('');
                  setDebouncedBarcode('');
                  setCommittedBarcode('');
                  setPage(1);
                  barcodeInputRef.current?.focus();
                }}
                className="absolute end-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <select
            data-tour="products-category"
            value={catFilter}
            onChange={(e) => {
              setCatFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
          >
            <option value="all">{t.all}</option>
            <option value="favorites">★ {t.prod.favorites}</option>
            {categories.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {lang === 'ar' ? c.name_ar : c.name_fr}
              </option>
            ))}
          </select>

          <span className="text-xs text-slate-500 tabular-nums">
            {total.toLocaleString()} {t.prod.totalItems}
          </span>
        </div>

        {canManage && (
          <div data-tour="products-manage-actions" className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openCsvModal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
            >
              <Upload className="h-4 w-4" />
              <span>{t.prod.importCsv}</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-4 w-4 text-emerald-600" />
              <span>{t.prod.exportCsv}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCatModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <FolderPlus className="h-4 w-4" />
              <span>{t.prod.categories}</span>
            </button>
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Plus className="h-4 w-4" />
              <span>{t.prod.newProduct}</span>
            </button>
          </div>
        )}
      </div>

      <div data-tour="products-table" className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">{t.nav.products}</th>
                <th className="px-4 py-3 text-start font-medium">{t.prod.category}</th>
                <th className="px-4 py-3 text-start font-medium">{t.prod.unitBarcode}</th>
                <th className="px-4 py-3 text-end font-medium">{t.prod.purchasePrice}</th>
                <th className="px-4 py-3 text-end font-medium">{t.prod.sellingPrice}</th>
                <th className="px-4 py-3 text-end font-medium">{t.prod.currentStock}</th>
                <th className="px-4 py-3 text-start font-medium">{t.status}</th>
                {canManage && <th className="px-4 py-3 text-end font-medium">{t.actions}</th>}
              </tr>
            </thead>
            <tbody
              className={`divide-y divide-slate-100 ${
                loading && products.length > 0 ? 'opacity-60 transition-opacity' : ''
              }`}
            >
              {products.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1.5 font-medium text-slate-900">
                      <span>{lang === 'ar' ? p.name_ar : p.name_fr}</span>
                      {Boolean(p.is_favorite) && (
                        <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-400 shrink-0" />
                      )}
                      {p.loyalty_enabled === 0 && (
                        <span className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                          {t.loyalty.excludedBadge}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500">
                      {lang === 'ar' ? p.name_fr : p.name_ar}
                      {p.has_pack === 1 && ` · ${t.pos.packBadge} ×${p.units_per_pack}`}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    {lang === 'ar' ? p.category_name_ar || '—' : p.category_name_fr || '—'}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">
                    <div>
                      {p.unit_barcode ||
                        (p.extra_barcodes && p.extra_barcodes.length > 0
                          ? p.extra_barcodes[0]
                          : t.prod.noBarcode)}
                    </div>
                    {p.extra_barcodes && p.extra_barcodes.length > 0 && (
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        {(p.unit_barcode ? p.extra_barcodes : p.extra_barcodes.slice(1)).map((code) => (
                          <span
                            key={code}
                            className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600"
                          >
                            +{code}
                          </span>
                        ))}
                      </div>
                    )}
                    {p.has_pack === 1 && p.pack_barcode && (
                      <div className="text-[11px] text-emerald-700">{p.pack_barcode}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-end font-mono text-xs text-slate-600 tabular-nums">
                    {formatDZD(p.purchase_price_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-3 text-end font-mono text-xs font-semibold text-slate-900 tabular-nums">
                    <div>{formatDZD(p.unit_selling_price_cents, lang, currency)}</div>
                    {p.has_pack === 1 && p.pack_selling_price_cents != null && (
                      <div className="text-[11px] text-emerald-700">
                        {formatDZD(p.pack_selling_price_cents, lang, currency)}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-end font-mono text-xs font-semibold tabular-nums">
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
                  <td className="px-4 py-3 text-xs">
                    <span className={p.is_active ? 'text-emerald-700 font-medium' : 'text-slate-400'}>
                      {p.is_active ? t.active : t.inactive}
                    </span>
                  </td>
                  {canManage && (
                    <td className="px-4 py-3 text-end">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                          <span>{t.editBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteProduct(p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-500/40 bg-red-50/70 dark:bg-red-950/40 px-2.5 py-1 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{t.deleteBtn}</span>
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
              {!loading && products.length === 0 && (
                <tr>
                  <td colSpan={canManage ? 8 : 7} className="py-10 text-center text-xs text-slate-400">
                    {t.noData}
                  </td>
                </tr>
              )}
              {loading && products.length === 0 && (
                <tr>
                  <td colSpan={canManage ? 8 : 7} className="py-10 text-center text-xs text-slate-400">
                    {t.loading}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <Pagination
          page={safePage}
          totalPages={totalPages}
          total={total}
          pageSize={pageSize}
          loading={loading}
          onPageChange={(nextPage) => setPage(nextPage)}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
        />
      </div>

      {/* Product Create/Edit Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <form
            noValidate
            onSubmit={submitProduct}
            className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden my-8"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editing ? t.prod.editProduct : t.prod.newProduct}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-4 max-h-[75vh] overflow-y-auto">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.prod.nameFr}</label>
                <input
                  type="text"
                  required
                  value={form.name_fr}
                  onChange={(e) => setForm({ ...form, name_fr: e.target.value })}
                  placeholder={t.placeholders.nameFr}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.prod.nameAr}</label>
                <input
                  type="text"
                  value={form.name_ar}
                  onChange={(e) => setForm({ ...form, name_ar: e.target.value })}
                  placeholder={t.placeholders.nameAr}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.prod.unitBarcode}</label>
                <input
                  type="text"
                  value={form.unit_barcode}
                  onChange={(e) => setForm({ ...form, unit_barcode: e.target.value })}
                  placeholder={t.placeholders.barcodeOptional}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.prod.additionalBarcodes}
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={extraBarcodeDraft}
                    onChange={(e) => setExtraBarcodeDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addExtraBarcodeFromDraft();
                      }
                    }}
                    placeholder={t.prod.additionalBarcodePlaceholder}
                    className="w-full min-w-0 rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                  <button
                    type="button"
                    onClick={addExtraBarcodeFromDraft}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{t.prod.addBarcodeBtn}</span>
                  </button>
                </div>
                {form.extra_barcodes.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {form.extra_barcodes.map((code) => (
                      <span
                        key={code}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700"
                      >
                        <span>{code}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              extra_barcodes: prev.extra_barcodes.filter((c) => c !== code),
                            }))
                          }
                          className="text-slate-400 hover:text-red-600"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.prod.category}</label>
                <select
                  value={form.category_id}
                  onChange={(e) => setForm({ ...form, category_id: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                >
                  <option value="">—</option>
                  {categories.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {lang === 'ar' ? c.name_ar : c.name_fr}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.prod.expirationDate}
                </label>
                <input
                  type="date"
                  value={form.expiration_date}
                  onChange={(e) => setForm({ ...form, expiration_date: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.prod.purchasePrice}
                </label>
                <NumericKeypadInput
                  allowDecimal={true}
                  required
                  disabled={Boolean(editing && !canEditPrice)}
                  value={form.purchase_price}
                  onChangeValue={(val) => setForm({ ...form, purchase_price: val })}
                  placeholder={t.placeholders.purchasePrice}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm disabled:bg-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.prod.sellingPrice}
                </label>
                <NumericKeypadInput
                  allowDecimal={true}
                  required
                  disabled={Boolean(editing && !canEditPrice)}
                  value={form.unit_selling_price}
                  onChangeValue={(val) => setForm({ ...form, unit_selling_price: val })}
                  placeholder={t.placeholders.sellingPrice}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm disabled:bg-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.prod.minStock}</label>
                <NumericKeypadInput
                  allowDecimal={true}
                  required
                  value={form.min_stock_qty}
                  onChangeValue={(val) => setForm({ ...form, min_stock_qty: val })}
                  placeholder={t.placeholders.minStock}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>

              {!editing && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {t.prod.initialStock}
                  </label>
                  <NumericKeypadInput
                    allowDecimal={form.allow_decimal}
                    value={form.initial_stock_qty}
                    onChangeValue={(val) => setForm({ ...form, initial_stock_qty: val })}
                    placeholder={t.placeholders.initialStock}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
              )}

              <div className="sm:col-span-2 flex flex-wrap items-center gap-4 pt-2">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={form.is_favorite}
                  onClick={() => setForm({ ...form, is_favorite: !form.is_favorite })}
                  className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    form.is_favorite
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Star
                    className={`h-3.5 w-3.5 ${
                      form.is_favorite ? 'text-amber-500 fill-amber-400' : 'text-slate-400'
                    }`}
                  />
                  <span>{t.prod.addToFavorites}</span>
                </button>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.has_pack}
                    onChange={(e) => setForm({ ...form, has_pack: e.target.checked })}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>{t.prod.hasPack}</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.allow_decimal}
                    onChange={(e) => setForm({ ...form, allow_decimal: e.target.checked })}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>{t.prod.allowDecimal}</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.is_active}
                    onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>{t.active}</span>
                </label>
              </div>

              <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                <div className="text-xs font-semibold text-slate-800">{t.loyalty.productSectionTitle}</div>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="radio"
                      name="loyalty_enabled"
                      checked={form.loyalty_enabled}
                      onChange={() => setForm({ ...form, loyalty_enabled: true })}
                      className="accent-emerald-600"
                    />
                    <span>{t.loyalty.productEligible}</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="radio"
                      name="loyalty_enabled"
                      checked={!form.loyalty_enabled}
                      onChange={() => setForm({ ...form, loyalty_enabled: false })}
                      className="accent-amber-600"
                    />
                    <span>{t.loyalty.productExcluded}</span>
                  </label>
                </div>
                <p className="text-[11px] text-slate-500">{t.loyalty.productHint}</p>
              </div>

              {form.has_pack && (
                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {t.prod.packBarcode}
                    </label>
                    <input
                      type="text"
                      value={form.pack_barcode}
                      onChange={(e) => setForm({ ...form, pack_barcode: e.target.value })}
                      placeholder={t.placeholders.packBarcode}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {t.prod.unitsPerPack}
                    </label>
                    <NumericKeypadInput
                      allowDecimal={false}
                      required
                      value={form.units_per_pack}
                      onChangeValue={(val) => setForm({ ...form, units_per_pack: val })}
                      placeholder={t.placeholders.unitsPerPack}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {t.prod.packSellingPrice}
                    </label>
                    <NumericKeypadInput
                      allowDecimal={true}
                      required
                      disabled={Boolean(editing && !canEditPrice)}
                      value={form.pack_selling_price}
                      onChangeValue={(val) => setForm({ ...form, pack_selling_price: val })}
                      placeholder={t.placeholders.packSellingPrice}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm disabled:bg-slate-100"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="border-t border-slate-200 px-6 py-4 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                {t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Categories Modal */}
      {showCatModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">{t.prod.categories}</h3>
              <button
                type="button"
                onClick={() => setShowCatModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <form noValidate onSubmit={submitCategory} className="space-y-2.5">
                <input
                  type="text"
                  required
                  value={catFr}
                  onChange={(e) => setCatFr(e.target.value)}
                  placeholder={t.placeholders.categoryFr}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  value={catAr}
                  onChange={(e) => setCatAr(e.target.value)}
                  placeholder={t.placeholders.categoryAr}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
                <button
                  type="submit"
                  className="w-full rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  {t.addBtn}
                </button>
              </form>

              <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
                <div className="py-2 flex items-center justify-between text-sm">
                  <span className="inline-flex items-center gap-1.5 font-medium text-amber-700">
                    <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-400" />
                    <span>Favoris · المفضلة</span>
                  </span>
                  <span className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                    {t.prod.builtInCategory}
                  </span>
                </div>
                {categories.map((c) => (
                  <div key={c.id} className="py-2 flex items-center justify-between text-sm">
                    <span>
                      {c.name_fr} · {c.name_ar}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDeleteCategory(c)}
                      className="p-1 text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* CSV Import Modal */}
      {showCsvModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="w-full max-w-4xl rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden my-6">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div className="flex items-center gap-2.5">
                <FileSpreadsheet className="h-5 w-5 text-emerald-600" />
                <div>
                  <h3 className="text-base font-semibold text-slate-900">{t.prod.csvTitle}</h3>
                  <p className="text-xs text-slate-500 mt-0.5">{t.prod.csvSubtitle}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCsvModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 space-y-5 max-h-[78vh] overflow-y-auto">
              {/* File picker + Template download */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    ref={csvFileInputRef}
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => csvFileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    <Upload className="h-4 w-4" />
                    <span>{t.prod.chooseCsvFile}</span>
                  </button>
                  {csvFileName && (
                    <span className="text-xs font-medium text-slate-700 font-mono">
                      {csvFileName}
                      {csvParsed ? ` (${csvParsed.totalRows.toLocaleString()} ${t.prod.totalItems})` : ''}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleDownloadCsvTemplate}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{t.prod.downloadTemplate}</span>
                </button>
              </div>

              {/* Options */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl border border-slate-200 p-4 bg-white">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {t.prod.duplicatePolicy}
                  </label>
                  <select
                    value={csvDuplicateStrategy}
                    onChange={(e) => setCsvDuplicateStrategy(e.target.value as 'update' | 'skip')}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs bg-white"
                  >
                    <option value="update">{t.prod.duplicateUpdate}</option>
                    <option value="skip">{t.prod.duplicateSkip}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {t.prod.defaultCategory}
                  </label>
                  <select
                    value={csvDefaultCategoryId}
                    onChange={(e) => setCsvDefaultCategoryId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs bg-white"
                  >
                    <option value="">—</option>
                    {categories.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {lang === 'ar' ? c.name_ar : c.name_fr}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canEditPrice || csvDuplicateStrategy === 'skip'}
                      checked={canEditPrice && csvUpdatePrices}
                      onChange={(e) => setCsvUpdatePrices(e.target.checked)}
                      className="rounded border-slate-300 text-emerald-600 disabled:opacity-50"
                    />
                    <span>{t.prod.updatePricesExisting}</span>
                  </label>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={csvAutoCategories}
                      onChange={(e) => setCsvAutoCategories(e.target.checked)}
                      className="rounded border-slate-300 text-emerald-600"
                    />
                    <span>{t.prod.autoCreateCategories}</span>
                  </label>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={csvImportStock}
                      onChange={(e) => setCsvImportStock(e.target.checked)}
                      className="rounded border-slate-300 text-emerald-600"
                    />
                    <span>{t.prod.importStockQty}</span>
                  </label>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!csvImportStock}
                      checked={csvClampNegativeStock}
                      onChange={(e) => setCsvClampNegativeStock(e.target.checked)}
                      className="rounded border-slate-300 text-emerald-600 disabled:opacity-50"
                    />
                    <span>{t.prod.clampNegativeStock}</span>
                  </label>
                </div>
              </div>

              {/* Warnings summary if parsed */}
              {csvParsed && (
                <>
                  {(csvParsed.warningSummary.negative_stock > 0 ||
                    csvParsed.warningSummary.price_below_cost > 0 ||
                    csvParsed.warningSummary.extreme_price > 0 ||
                    csvParsed.warningSummary.duplicate_barcode_in_file > 0 ||
                    csvParsed.warningSummary.missing_name > 0) && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 space-y-1.5">
                      <div className="font-semibold flex items-center gap-1.5">
                        <AlertTriangle className="h-4 w-4 text-amber-600" />
                        <span>{t.prod.warningsDetected}</span>
                      </div>
                      <div className="flex flex-wrap gap-3 tabular-nums">
                        {csvParsed.warningSummary.negative_stock > 0 && (
                          <span>
                            {t.prod.warnNegativeStock}: {csvParsed.warningSummary.negative_stock}
                          </span>
                        )}
                        {csvParsed.warningSummary.price_below_cost > 0 && (
                          <span>
                            {t.prod.warnPriceBelowCost}: {csvParsed.warningSummary.price_below_cost}
                          </span>
                        )}
                        {csvParsed.warningSummary.extreme_price > 0 && (
                          <span>
                            {t.prod.warnExtremePrice}: {csvParsed.warningSummary.extreme_price}
                          </span>
                        )}
                        {csvParsed.warningSummary.duplicate_barcode_in_file > 0 && (
                          <span>
                            {t.prod.warnDuplicateBarcode}: {csvParsed.warningSummary.duplicate_barcode_in_file}
                          </span>
                        )}
                        {csvParsed.warningSummary.missing_name > 0 && (
                          <span>
                            {t.prod.warnMissingName}: {csvParsed.warningSummary.missing_name}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Preview Table */}
                  <div className="rounded-xl border border-slate-200 overflow-hidden">
                    <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 flex items-center justify-between text-xs font-semibold text-slate-700">
                      <span>{t.prod.previewRows}</span>
                      <span className="tabular-nums text-slate-500">
                        {t.prod.totalRowsFound}: {csvParsed.totalRows.toLocaleString()}
                      </span>
                    </div>
                    <div className="overflow-x-auto max-h-64">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                          <tr>
                            <th className="px-3 py-2 text-start">#</th>
                            <th className="px-3 py-2 text-start">{t.nav.products}</th>
                            <th className="px-3 py-2 text-start">{t.prod.unitBarcode}</th>
                            <th className="px-3 py-2 text-start">{t.prod.category}</th>
                            <th className="px-3 py-2 text-end">{t.prod.purchasePrice}</th>
                            <th className="px-3 py-2 text-end">{t.prod.sellingPrice}</th>
                            <th className="px-3 py-2 text-end">{t.prod.currentStock}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {csvParsed.rows.slice(0, 15).map((row) => (
                            <tr key={row.rowNumber} className="hover:bg-slate-50">
                              <td className="px-3 py-2 font-mono text-slate-400">{row.rowNumber}</td>
                              <td className="px-3 py-2 font-medium text-slate-900">
                                <div>{row.name_fr || '—'}</div>
                                {row.warnings.length > 0 && (
                                  <div className="text-[10px] text-amber-700 font-normal">
                                    {row.warnings.join(', ')}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 font-mono text-slate-600">{row.unit_barcode || '—'}</td>
                              <td className="px-3 py-2 text-slate-600">{row.family || '—'}</td>
                              <td className="px-3 py-2 text-end font-mono tabular-nums">
                                {formatDZD(row.purchase_price_cents, lang, currency)}
                              </td>
                              <td className="px-3 py-2 text-end font-mono font-semibold tabular-nums">
                                {formatDZD(row.unit_selling_price_cents, lang, currency)}
                              </td>
                              <td className="px-3 py-2 text-end font-mono tabular-nums">
                                {formatQty(
                                  csvImportStock
                                    ? csvClampNegativeStock
                                      ? Math.max(0, row.stock_quantity)
                                      : row.stock_quantity
                                    : 0
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}

              {/* Import Result Banner */}
              {csvResult && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    <span>{t.prod.importComplete}</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs pt-1 tabular-nums">
                    <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                      <div className="text-slate-500">{t.prod.createdCount}</div>
                      <div className="text-base font-bold text-emerald-700">{csvResult.created.toLocaleString()}</div>
                    </div>
                    <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                      <div className="text-slate-500">{t.prod.updatedCount}</div>
                      <div className="text-base font-bold text-slate-900">{csvResult.updated.toLocaleString()}</div>
                    </div>
                    <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                      <div className="text-slate-500">{t.prod.skippedCount}</div>
                      <div className="text-base font-bold text-slate-600">{csvResult.skipped.toLocaleString()}</div>
                    </div>
                    <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                      <div className="text-slate-500">{t.prod.categoriesCreatedCount}</div>
                      <div className="text-base font-bold text-slate-900">
                        {csvResult.categoriesCreated.toLocaleString()}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                      <div className="text-slate-500">{t.prod.errorsCount}</div>
                      <div className="text-base font-bold text-amber-700">
                        {csvResult.totalErrors.toLocaleString()}
                      </div>
                    </div>
                  </div>
                  {csvResult.errors.length > 0 && (
                    <div className="max-h-28 overflow-y-auto rounded-lg bg-white border border-emerald-100 p-2 text-[11px] font-mono text-slate-600 space-y-0.5">
                      {csvResult.errors.map((e, i) => (
                        <div key={i}>
                          #{e.rowNumber} ({e.barcode || e.name || '—'}): {e.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="border-t border-slate-200 px-6 py-4 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCsvModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                {t.closeBtn}
              </button>
              <button
                type="button"
                disabled={!csvParsed || csvParsed.totalRows === 0 || csvImporting}
                onClick={handleImportCsv}
                className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-45"
              >
                {csvImporting ? t.prod.importing : t.prod.startImport}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
