import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Apple,
  Barcode,
  Banknote,
  Calculator,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coffee,
  Cookie,
  Croissant,
  Hash,
  LayoutGrid,
  List,
  Lock,
  Milk,
  Minus,
  Package,
  Plus,
  Printer,
  Receipt,
  Search,
  ShoppingCart,
  StickyNote,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { NavPage } from '../components/Layout';
import { NumericKeypadPad } from '../components/NumericKeypad';
import { ThermalReceiptModal } from '../components/ThermalReceiptModal';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { Product, SaleInvoice } from '../types/omnipos';
import {
  formatDZD,
  formatQty,
} from '../utils/format';
import {
  applyBarcodeKeypadKey,
  applyKeypadKey,
  sanitizeTypedNumericValue,
} from '../utils/keypad';
import {
  calculateTieredLinePricing,
  groupProductsByCategory,
  type PosCartLine,
} from '../utils/posCart';

type CartLine = PosCartLine;
type PosKeypadTarget = { type: 'barcode' } | { type: 'qty'; key: string };
type SortMode = 'alpha' | 'price_asc' | 'price_desc' | 'stock_desc';
type CalcOperator = '+' | '-' | '×' | '÷';

function evaluateCalcOp(left: number, right: number, op: CalcOperator): number {
  let res = left;
  if (op === '+') res = left + right;
  else if (op === '-') res = left - right;
  else if (op === '×') res = left * right;
  else if (op === '÷') res = right === 0 ? left : left / right;
  return Math.round(res * 1000) / 1000;
}

function getCategoryIcon(name: string): React.ComponentType<{ className?: string }> {
  const n = name.toLowerCase();
  if (n.includes('مشروب') || n.includes('boisson') || n.includes('café') || n.includes('thé')) {
    return Coffee;
  }
  if (n.includes('ألبان') || n.includes('حليب') || n.includes('lait')) {
    return Milk;
  }
  if (n.includes('فواكه') || n.includes('خضر') || n.includes('fruit') || n.includes('légume')) {
    return Apple;
  }
  if (n.includes('مخبوز') || n.includes('خبز') || n.includes('pain') || n.includes('boulanger')) {
    return Croissant;
  }
  if (n.includes('وجبات') || n.includes('بسكويت') || n.includes('حلا') || n.includes('snack') || n.includes('biscuit')) {
    return Cookie;
  }
  if (n.includes('بدون') || n.includes('sans') || n.includes('autre') || n.includes('أخرى')) {
    return Package;
  }
  return Tag;
}

const CartQtyField: React.FC<{
  value: string;
  allowDecimal: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onChangeDraft: (next: string) => void;
  onCommitDraft: () => void;
}> = ({ value, allowDecimal, isSelected, onSelect, onChangeDraft, onCommitDraft }) => {
  return (
    <input
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      value={value}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onFocus={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onCommitDraft();
          return;
        }
        if (!allowDecimal && (e.key === '.' || e.key === ',')) {
          e.preventDefault();
          return;
        }
        if (e.key === 'e' || e.key === 'E' || e.key === '+') {
          e.preventDefault();
        }
      }}
      onChange={(e) => {
        onChangeDraft(sanitizeTypedNumericValue(e.target.value, { allowDecimal, allowNegative: false }));
      }}
      onBlur={onCommitDraft}
      className={`w-11 xl:w-12 h-9 rounded-lg border py-0.5 text-center font-mono text-base font-extrabold text-[#102D55] tabular-nums focus:outline-none transition-colors ${
        isSelected
          ? 'border-[#174A83] bg-white ring-2 ring-[#174A83]/25'
          : 'border-[#D8E3F1] bg-white'
      }`}
    />
  );
};

export const PosPage: React.FC<{ onNavigate: (page: NavPage) => void }> = ({ onNavigate }) => {
  const { lang, t, user, settings, activeCashSession, refreshActiveSession, notify } = useApp();
  const currency = settings?.currency || 'DZD';
  const allowNegative = settings?.allow_negative_stock === 'true';

  const [products, setProducts] = useState<Product[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);
  const [submittingSale, setSubmittingSale] = useState(false);
  const [completedSale, setCompletedSale] = useState<SaleInvoice | null>(null);
  const [cartInvoicePreview, setCartInvoicePreview] = useState<SaleInvoice | null>(null);
  const [autoPrintReceipt, setAutoPrintReceipt] = useState(false);
  const [hideReceiptChangeDetails, setHideReceiptChangeDetails] = useState(false);
  const [pendingPrintMode, setPendingPrintMode] = useState<boolean>(true);

  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [categoryDropdownOpen, setCategoryDropdownOpen] = useState(false);
  const [categorySearch, setCategorySearch] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('alpha');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [catalogPage, setCatalogPage] = useState(1);

  const [keypadTarget, setKeypadTarget] = useState<PosKeypadTarget>({ type: 'barcode' });
  const [qtyDraft, setQtyDraft] = useState<{ key: string; value: string } | null>(null);
  const [calcOp, setCalcOp] = useState<{
    target: string | 'barcode';
    left: number;
    op: CalcOperator;
    freshInput: boolean;
  } | null>(null);
  const [invoiceNote, setInvoiceNote] = useState('');
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [mobileTab, setMobileTab] = useState<'invoice' | 'products' | 'calculator'>('invoice');

  const searchInputRef = useRef<HTMLInputElement>(null);
  const categoryDropdownRef = useRef<HTMLDivElement>(null);
  const scanBufferRef = useRef<{ text: string; lastTs: number }>({ text: '', lastTs: 0 });
  const invoiceItemsRef = useRef<HTMLDivElement>(null);
  const previousCartRef = useRef<CartLine[]>(cart);
  const invoiceScrollFrameRef = useRef<number | null>(null);

  useEffect(() => {
    if (!categoryDropdownOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (event.target instanceof Node && !categoryDropdownRef.current?.contains(event.target)) {
        setCategoryDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [categoryDropdownOpen]);

  useEffect(() => {
    const previousCart = previousCartRef.current;
    const shouldScroll = cart.some((line) => {
      const previousLine = previousCart.find((previous) => previous.key === line.key);
      return !previousLine || line.qty > previousLine.qty;
    });
    previousCartRef.current = cart;

    if (!shouldScroll) return;

    if (invoiceScrollFrameRef.current !== null) {
      cancelAnimationFrame(invoiceScrollFrameRef.current);
    }
    invoiceScrollFrameRef.current = requestAnimationFrame(() => {
      const container = invoiceItemsRef.current;
      if (container) {
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
      }
      invoiceScrollFrameRef.current = null;
    });

    return () => {
      if (invoiceScrollFrameRef.current !== null) {
        cancelAnimationFrame(invoiceScrollFrameRef.current);
        invoiceScrollFrameRef.current = null;
      }
    };
  }, [cart]);

  const loadProducts = useCallback(async () => {
    try {
      const list = await apiRequest<Product[]>('/products?active=true');
      setProducts(list);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load products');
    }
  }, [notify]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  useEffect(() => {
    const refreshVisibleProducts = () => {
      if (document.visibilityState === 'visible') {
        void loadProducts();
      }
    };
    document.addEventListener('visibilitychange', refreshVisibleProducts);
    return () => document.removeEventListener('visibilitychange', refreshVisibleProducts);
  }, [loadProducts]);

  const productGroups = useMemo(
    () => groupProductsByCategory(products, lang, t.pos.uncategorized),
    [lang, products, t.pos.uncategorized]
  );

  useEffect(() => {
    setSelectedCategories((current) => {
      const valid = current.filter((key) =>
        productGroups.some((group) => group.categoryKey === key)
      );
      return valid.length === productGroups.length ? [] : valid;
    });
  }, [productGroups]);

  const filteredCategoryGroups = useMemo(() => {
    const query = categorySearch.trim().toLowerCase();
    return query
      ? productGroups.filter((group) => group.categoryName.toLowerCase().includes(query))
      : productGroups;
  }, [categorySearch, productGroups]);

  const selectedCategoryLabel = selectedCategories.length
    ? productGroups
        .filter((group) => selectedCategories.includes(group.categoryKey))
        .map((group) => group.categoryName)
        .join(', ')
    : t.all;

  const displayedCategoryProducts = useMemo(() => {
    const baseList =
      selectedCategories.length === 0
        ? productGroups.flatMap((g) => g.products)
        : productGroups
            .filter((g) => selectedCategories.includes(g.categoryKey))
            .flatMap((g) => g.products);

    const q = searchQuery.trim().toLowerCase();
    const isNumericOnly = Boolean(calcOp) || /^-?\d*(\.\d+)?$/.test(q);
    const filtered =
      q && !isNumericOnly
        ? baseList.filter(
            (p) =>
              p.name_fr.toLowerCase().includes(q) ||
              p.name_ar.toLowerCase().includes(q) ||
              (p.unit_barcode?.toLowerCase().includes(q) ?? false) ||
              (p.pack_barcode?.toLowerCase().includes(q) ?? false) ||
              (p.description && p.description.toLowerCase().includes(q))
          )
        : baseList;

    const locale = lang === 'ar' ? 'ar' : 'fr';
    return [...filtered].sort((a, b) => {
      if (sortMode === 'price_asc') {
        return a.unit_selling_price_cents - b.unit_selling_price_cents;
      }
      if (sortMode === 'price_desc') {
        return b.unit_selling_price_cents - a.unit_selling_price_cents;
      }
      if (sortMode === 'stock_desc') {
        return b.stock_qty - a.stock_qty;
      }
      const nameA = lang === 'ar' ? a.name_ar || a.name_fr : a.name_fr || a.name_ar;
      const nameB = lang === 'ar' ? b.name_ar || b.name_fr : b.name_fr || b.name_ar;
      return nameA.localeCompare(nameB, locale);
    });
  }, [calcOp, lang, productGroups, searchQuery, selectedCategories, sortMode]);

  useEffect(() => {
    setCatalogPage(1);
  }, [selectedCategories, sortMode, viewMode, searchQuery]);

  const pageSize = viewMode === 'grid' ? 12 : 8;
  const totalCatalogPages = Math.max(1, Math.ceil(displayedCategoryProducts.length / pageSize));
  const safeCatalogPage = Math.min(catalogPage, totalCatalogPages);
  const pagedCategoryProducts = useMemo(() => {
    const start = (safeCatalogPage - 1) * pageSize;
    return displayedCategoryProducts.slice(start, start + pageSize);
  }, [displayedCategoryProducts, pageSize, safeCatalogPage]);

  const getCartBaseUnitsForProduct = useCallback(
    (productId: number, currentCart: CartLine[]) => {
      return currentCart
        .filter((l) => l.product.id === productId)
        .reduce((acc, l) => acc + l.qty, 0);
    },
    []
  );

  const addToCart = useCallback(
    (product: Product, isPackScan: boolean, barcodeScanned: string | null = null) => {
      const unitsToAdd = isPackScan && product.has_pack ? Math.max(1, product.units_per_pack) : 1;

      setCart((prev) => {
        const usedBase = getCartBaseUnitsForProduct(product.id, prev);
        if (!allowNegative && usedBase + unitsToAdd > product.stock_qty) {
          notify('error', `${t.pos.stockAvail}: ${formatQty(product.stock_qty)}`);
          return prev;
        }
        const key = String(product.id);
        const existingIdx = prev.findIndex((l) => l.key === key);
        if (existingIdx >= 0) {
          const next = [...prev];
          next[existingIdx] = {
            ...next[existingIdx],
            qty: Math.round((next[existingIdx].qty + unitsToAdd) * 1000) / 1000,
          };
          return next;
        }
        return [
          ...prev,
          {
            key,
            product,
            isPack: false,
            qty: unitsToAdd,
            unitPriceCents: product.unit_selling_price_cents,
            barcodeScanned,
          },
        ];
      });
    },
    [allowNegative, getCartBaseUnitsForProduct, notify, t.pos.stockAvail]
  );

  const handleBarcodeLookup = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!code) return;
      const localUnit = products.find((p) => p.unit_barcode === code);
      if (localUnit) {
        addToCart(localUnit, false, code);
        setSearchQuery('');
        return;
      }
      const localPack = products.find((p) => p.has_pack && p.pack_barcode === code);
      if (localPack) {
        addToCart(localPack, true, code);
        setSearchQuery('');
        return;
      }

      try {
        const match = await apiRequest<{ product: Product; matchedAs: 'unit' | 'pack' }>(
          `/products/barcode/${encodeURIComponent(code)}`
        );
        addToCart(match.product, match.matchedAs === 'pack', code);
        setSearchQuery('');
      } catch {
        notify('error', `${t.pos.barcodeNotFound} (${code})`);
        setSearchQuery('');
        searchInputRef.current?.focus();
      }
    },
    [addToCart, notify, products, t.pos.barcodeNotFound]
  );

  const selectedCartLine = useMemo(() => {
    if (keypadTarget.type !== 'qty') return null;
    return cart.find((l) => l.key === keypadTarget.key) || null;
  }, [cart, keypadTarget]);

  const effectiveKeypadTarget: PosKeypadTarget =
    keypadTarget.type === 'qty' && selectedCartLine ? keypadTarget : { type: 'barcode' };

  const updateLineQty = (key: string, nextQtyRaw: number): boolean => {
    if (Number.isNaN(nextQtyRaw) || nextQtyRaw <= 0) {
      setCart((prev) => prev.filter((l) => l.key !== key));
      setQtyDraft((prev) => (prev?.key === key ? null : prev));
      return true;
    }
    const line = cart.find((l) => l.key === key);
    if (!line) return false;

    const cleanQty = line.product.allow_decimal
      ? Math.round(nextQtyRaw * 1000) / 1000
      : Math.floor(nextQtyRaw);
    if (cleanQty <= 0) {
      setCart((prev) => prev.filter((l) => l.key !== key));
      setQtyDraft((prev) => (prev?.key === key ? null : prev));
      return true;
    }

    const otherBase = cart
      .filter((l) => l.product.id === line.product.id && l.key !== key)
      .reduce((acc, l) => acc + l.qty, 0);
    const needed = otherBase + cleanQty;

    if (!allowNegative && needed > line.product.stock_qty) {
      notify('error', `${t.pos.stockAvail}: ${formatQty(line.product.stock_qty)}`);
      return false;
    }

    setCart((prev) => prev.map((l) => (l.key === key ? { ...l, qty: cleanQty } : l)));
    return true;
  };

  const handlePosKeypadPress = (key: string) => {
    if (key === 'CLEAR') {
      setCalcOp(null);
      if (effectiveKeypadTarget.type === 'barcode') {
        setSearchQuery('');
      } else if (selectedCartLine) {
        setQtyDraft({ key: selectedCartLine.key, value: '' });
      }
      return;
    }

    if (effectiveKeypadTarget.type === 'barcode') {
      if (calcOp && calcOp.target === 'barcode') {
        if (calcOp.freshInput && (/^\d+$/.test(key) || key === '.')) {
          setSearchQuery(applyKeypadKey('', key, { allowDecimal: true, allowNegative: true }));
          setCalcOp({ ...calcOp, freshInput: false });
          return;
        }
        setSearchQuery((prev) => applyKeypadKey(prev, key, { allowDecimal: true, allowNegative: true }));
        return;
      }
      setSearchQuery((prev) => applyBarcodeKeypadKey(prev, key));
      return;
    }

    if (!selectedCartLine) return;

    if (calcOp && calcOp.target === selectedCartLine.key) {
      const startsFresh = calcOp.freshInput && (/^\d+$/.test(key) || key === '.');
      const currentStr = startsFresh
        ? ''
        : qtyDraft && qtyDraft.key === selectedCartLine.key
          ? qtyDraft.value
          : String(selectedCartLine.qty);
      const nextStr = applyKeypadKey(currentStr, key, {
        allowDecimal: true,
        allowNegative: false,
      });
      setQtyDraft({ key: selectedCartLine.key, value: nextStr });
      if (startsFresh) {
        setCalcOp({ ...calcOp, freshInput: false });
      }
      return;
    }

    const currentStr =
      qtyDraft && qtyDraft.key === selectedCartLine.key
        ? qtyDraft.value
        : String(selectedCartLine.qty);
    const nextStr = applyKeypadKey(currentStr, key, {
      allowDecimal: Boolean(selectedCartLine.product.allow_decimal),
      allowNegative: false,
    });

    if (nextStr === '' || nextStr.endsWith('.')) {
      setQtyDraft({ key: selectedCartLine.key, value: nextStr });
      return;
    }

    const parsed = Number.parseFloat(nextStr);
    if (!Number.isNaN(parsed) && parsed > 0) {
      const ok = updateLineQty(selectedCartLine.key, parsed);
      setQtyDraft(ok ? { key: selectedCartLine.key, value: nextStr } : null);
    } else {
      setQtyDraft({ key: selectedCartLine.key, value: nextStr });
    }
  };

  const handlePosStepQty = (deltaSign: 1 | -1) => {
    if (effectiveKeypadTarget.type !== 'qty' || !selectedCartLine) return;
    setQtyDraft(null);
    setCalcOp(null);
    const step = selectedCartLine.product.allow_decimal ? 0.5 : 1;
    updateLineQty(selectedCartLine.key, selectedCartLine.qty + deltaSign * step);
  };

  const handleCalcOperator = (op: CalcOperator) => {
    if (effectiveKeypadTarget.type === 'barcode') {
      if (calcOp && calcOp.target === 'barcode' && !calcOp.freshInput) {
        const rightVal = Number.parseFloat(searchQuery) || 0;
        const nextLeft = evaluateCalcOp(calcOp.left, rightVal, calcOp.op);
        setSearchQuery(String(nextLeft));
        setCalcOp({ target: 'barcode', left: nextLeft, op, freshInput: true });
      } else {
        const leftVal = Number.parseFloat(searchQuery) || 0;
        setCalcOp({ target: 'barcode', left: leftVal, op, freshInput: true });
      }
      return;
    }

    if (!selectedCartLine) return;
    if ((op === '+' || op === '-') && (!calcOp || calcOp.target !== selectedCartLine.key)) {
      handlePosStepQty(op === '+' ? 1 : -1);
      return;
    }

    if (calcOp && calcOp.target === selectedCartLine.key && !calcOp.freshInput) {
      const rightStr =
        qtyDraft && qtyDraft.key === selectedCartLine.key ? qtyDraft.value : String(selectedCartLine.qty);
      const rightVal = Number.parseFloat(rightStr) || 0;
      const nextLeft = Math.max(0, evaluateCalcOp(calcOp.left, rightVal, calcOp.op));
      setQtyDraft({ key: selectedCartLine.key, value: String(nextLeft) });
      setCalcOp({ target: selectedCartLine.key, left: nextLeft, op, freshInput: true });
    } else {
      const curStr =
        qtyDraft && qtyDraft.key === selectedCartLine.key ? qtyDraft.value : String(selectedCartLine.qty);
      const leftVal = Number.parseFloat(curStr) || selectedCartLine.qty;
      setQtyDraft({ key: selectedCartLine.key, value: String(leftVal) });
      setCalcOp({ target: selectedCartLine.key, left: leftVal, op, freshInput: true });
    }
  };

  const commitSelectedQtyDraft = () => {
    if (!selectedCartLine) {
      setQtyDraft(null);
      return;
    }
    if (qtyDraft && qtyDraft.key === selectedCartLine.key) {
      const parsed = Number.parseFloat(qtyDraft.value);
      if (!Number.isNaN(parsed) && parsed > 0) {
        updateLineQty(selectedCartLine.key, parsed);
      }
      setQtyDraft(null);
    }
  };

  const handlePosKeypadDone = () => {
    if (effectiveKeypadTarget.type === 'barcode') {
      if (calcOp && calcOp.target === 'barcode') {
        const rightVal = calcOp.freshInput ? calcOp.left : Number.parseFloat(searchQuery) || 0;
        const result = evaluateCalcOp(calcOp.left, rightVal, calcOp.op);
        setSearchQuery(String(result));
        setCalcOp(null);
        return;
      }
      if (searchQuery.trim()) {
        handleBarcodeLookup(searchQuery);
      }
      return;
    }

    if (selectedCartLine && calcOp && calcOp.target === selectedCartLine.key) {
      const curStr =
        qtyDraft && qtyDraft.key === selectedCartLine.key ? qtyDraft.value : String(selectedCartLine.qty);
      const rightVal = calcOp.freshInput ? calcOp.left : Number.parseFloat(curStr) || 0;
      const result = evaluateCalcOp(calcOp.left, rightVal, calcOp.op);
      if (result > 0) {
        updateLineQty(selectedCartLine.key, result);
      }
      setCalcOp(null);
      setQtyDraft(null);
      return;
    }

    commitSelectedQtyDraft();
  };

  const cartTotalCents = useMemo(
    () =>
      cart.reduce(
        (sum, l) => sum + calculateTieredLinePricing(l.product, l.qty).lineTotalCents,
        0
      ),
    [cart]
  );

  const cartUnitsCount = useMemo(
    () => Math.round(cart.reduce((sum, l) => sum + l.qty, 0) * 1000) / 1000,
    [cart]
  );

  const invoiceDateLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(lang === 'ar' ? 'ar-DZ' : 'fr-FR', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date()),
    [lang]
  );

  const buildCartInvoicePreview = (): SaleInvoice => ({
      id: 0,
      invoice_number: '—',
      user_id: user?.id || 0,
      cashier_name_snapshot: user?.full_name || '',
      cash_session_id: activeCashSession?.id || null,
      total_cents: cartTotalCents,
      amount_received_cents: cartTotalCents,
      change_cents: 0,
      payment_method: 'cash',
      created_at: new Date().toISOString(),
      items: cart.map((line, index) => ({
        id: index,
        sale_id: 0,
        product_id: line.product.id,
        product_name_snapshot:
          lang === 'ar' ? line.product.name_ar || line.product.name_fr : line.product.name_fr || line.product.name_ar,
        barcode_scanned: line.barcodeScanned,
        is_pack: line.isPack ? 1 : 0,
        units_per_pack_snapshot: line.product.units_per_pack,
        qty: line.qty,
        base_units_deducted: Math.round(line.qty * (line.isPack ? line.product.units_per_pack : 1)),
        unit_price_cents: line.product.unit_selling_price_cents,
        unit_cost_cents_snapshot: line.product.purchase_price_cents,
        line_total_cents: calculateTieredLinePricing(line.product, line.qty).lineTotalCents,
      })),
    });

  const executeSale = useCallback(
    async (withPrint: boolean, customReceivedCents?: number, hideChangeDetails = false) => {
      if (cart.length === 0 || submittingSale) return;
      if (!activeCashSession) {
        notify('error', t.pos.openSessionWarning);
        return;
      }
      const effectiveReceived = customReceivedCents ?? cartTotalCents;
      if (effectiveReceived < cartTotalCents) {
        notify('error', 'Amount received is less than total');
        return;
      }

      setSubmittingSale(true);
      try {
        const sale = await apiRequest<SaleInvoice>('/sales', {
          method: 'POST',
          body: JSON.stringify({
            items: cart.map((l) => ({
              product_id: l.product.id,
              qty: l.qty,
              is_pack: l.isPack,
              barcode_scanned: l.barcodeScanned,
            })),
            amount_received_cents: effectiveReceived,
          }),
        });
        setCart([]);
        setQtyDraft(null);
        setCalcOp(null);
        setInvoiceNote('');
        setShowNoteInput(false);
        setKeypadTarget({ type: 'barcode' });
        setShowCheckoutModal(false);
        setCartInvoicePreview(null);
        setAutoPrintReceipt(withPrint);
        setHideReceiptChangeDetails(hideChangeDetails);
        setCompletedSale(sale);
        notify(
          'success',
          !hideChangeDetails && sale.change_cents > 0
            ? `${t.pos.saleSuccess} (${t.pos.changeDue}: ${formatDZD(sale.change_cents, lang, currency)})`
            : t.pos.saleSuccess
        );
        await Promise.all([loadProducts(), refreshActiveSession()]);
        searchInputRef.current?.focus();
      } catch (err) {
        notify('error', err instanceof Error ? err.message : 'Sale failed');
      } finally {
        setSubmittingSale(false);
      }
    },
    [
      activeCashSession,
      cart,
      cartTotalCents,
      currency,
      lang,
      loadProducts,
      notify,
      refreshActiveSession,
      submittingSale,
      t.pos.changeDue,
      t.pos.openSessionWarning,
      t.pos.saleSuccess,
    ]
  );

  const openCheckoutWithMode = useCallback(
    (withPrint: boolean) => {
      if (cart.length === 0) return;
      if (!activeCashSession) {
        notify('error', t.pos.openSessionWarning);
        return;
      }
      setPendingPrintMode(withPrint);
      setCartInvoicePreview(buildCartInvoicePreview());
      setShowCheckoutModal(true);
    },
    [activeCashSession, cart.length, cartTotalCents, notify, t.pos.openSessionWarning]
  );

  const handleClearCart = useCallback(() => {
    setCart([]);
    setQtyDraft(null);
    setCalcOp(null);
    setInvoiceNote('');
    setShowNoteInput(false);
    setKeypadTarget({ type: 'barcode' });
    setShowCheckoutModal(false);
    setCartInvoicePreview(null);
    searchInputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (e.key === 'F2') {
        e.preventDefault();
        setShowNoteInput((prev) => !prev);
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        if (cart.length > 0 && !submittingSale) {
          handleClearCart();
        }
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        if (completedSale) {
          if (!autoPrintReceipt) {
            setCompletedSale(null);
            setAutoPrintReceipt(false);
            setHideReceiptChangeDetails(false);
            searchInputRef.current?.focus();
          }
          return;
        }
        if (showCheckoutModal) {
          if (cart.length > 0 && activeCashSession && !submittingSale) {
            executeSale(false);
          }
        } else {
          executeSale(false, cartTotalCents, true);
        }
        return;
      }
      if (e.key === 'F12' || e.key === 'F9') {
        e.preventDefault();
        if (completedSale) return;
        if (showCheckoutModal) {
          if (cart.length > 0 && activeCashSession && !submittingSale) {
            executeSale(true);
          }
        } else {
          openCheckoutWithMode(true);
        }
        return;
      }
      if (e.key === 'Escape') {
        setShowCheckoutModal(false);
        setCartInvoicePreview(null);
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const now = Date.now();
      if (e.key === 'Enter' && scanBufferRef.current.text.length >= 4) {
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
  }, [
    activeCashSession,
    autoPrintReceipt,
    cart.length,
    cartTotalCents,
    completedSale,
    executeSale,
    handleBarcodeLookup,
    handleClearCart,
    openCheckoutWithMode,
    showCheckoutModal,
    submittingSale,
  ]);

  return (
    <div className="h-full min-h-0 flex-1 flex flex-col gap-2 lg:overflow-hidden">
      {!activeCashSession && (
        <div className="shrink-0 rounded-xl border border-red-200 bg-red-50 px-4 py-2 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs sm:text-sm font-semibold text-[#DC2626]">
            {t.pos.openSessionWarning}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('cashRegister')}
            className="rounded-lg bg-[#102D55] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#174A83]"
          >
            {t.pos.goToCashRegister}
          </button>
        </div>
      )}

      {/* Mobile / Tablet Tab Bar (Visible on mobile/tablet viewports < lg) */}
      <div className="lg:hidden shrink-0 grid grid-cols-3 gap-1.5 rounded-xl border border-[#D8E3F1] bg-white p-1 mb-2 shadow-2xs">
        <button
          type="button"
          onClick={() => setMobileTab('invoice')}
          className={`py-2 px-3 rounded-lg text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors ${
            mobileTab === 'invoice' ? 'bg-[#102D55] text-white shadow-xs' : 'text-[#174A83] hover:bg-[#EAF2FC]'
          }`}
        >
          <Receipt className="h-3.5 w-3.5" />
          <span>{t.pos.salesInvoice}</span>
          {cart.length > 0 && (
            <span className="rounded-full bg-emerald-500 text-white px-1.5 py-0.2 text-[10px] font-mono">
              {cart.length}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('products')}
          className={`py-2 px-3 rounded-lg text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors ${
            mobileTab === 'products' ? 'bg-[#102D55] text-white shadow-xs' : 'text-[#174A83] hover:bg-[#EAF2FC]'
          }`}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          <span>{t.nav.products}</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('calculator')}
          className={`py-2 px-3 rounded-lg text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors ${
            mobileTab === 'calculator' ? 'bg-[#102D55] text-white shadow-xs' : 'text-[#174A83] hover:bg-[#EAF2FC]'
          }`}
        >
          <Calculator className="h-3.5 w-3.5" />
          <span>{t.keypad.title}</span>
        </button>
      </div>

      {/* 2-Section POS Layout: [Products Workspace with Long Search Bar & Calculatrice next to Facture] | [Dominant Full-Height Sales Invoice (Facture)] */}
      <div className="flex-1 min-h-0 h-full grid grid-cols-1 lg:grid-cols-[minmax(0,54fr)_minmax(0,46fr)] xl:grid-cols-[minmax(0,54fr)_minmax(0,46fr)] gap-2.5 lg:overflow-hidden items-stretch">
        {/* Section 1: Top Long Search Bar + Underneath Row with Items & Calculatrice (Calculatrice adjacent to Facture) */}
        <div className={`flex-1 min-h-0 flex-col gap-2 overflow-hidden ${mobileTab === 'invoice' ? 'hidden lg:flex' : 'flex'}`}>
          {/* Longer Product Search & Barcode Scanner Input Spanning ABOVE both Items & Calculatrice */}
          <form
            data-tour="pos-search"
            onSubmit={(e) => {
              e.preventDefault();
              if (searchQuery.trim()) handleBarcodeLookup(searchQuery);
            }}
            className="shrink-0 flex items-center gap-2"
          >
            <div className="relative flex-1 min-w-0">
              <Search className="h-4 w-4 text-[#174A83] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                autoFocus
                value={searchQuery}
                onFocus={() => {
                  setKeypadTarget({ type: 'barcode' });
                  setQtyDraft(null);
                }}
                onClick={() => {
                  setKeypadTarget({ type: 'barcode' });
                  setQtyDraft(null);
                }}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t.pos.scanOrSearch}
                className={`w-full rounded-xl border bg-white ps-10 pe-10 py-2.5 text-sm font-semibold text-[#102D55] placeholder:text-slate-400 focus:border-[#174A83] focus:outline-none transition-all shadow-xs ${
                  effectiveKeypadTarget.type === 'barcode'
                    ? 'border-[#174A83] ring-2 ring-[#174A83]/15'
                    : 'border-[#D8E3F1]'
                }`}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                  className="absolute end-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-[#EAF2FC] hover:text-[#102D55]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              title={t.pos.keypadScanDone}
              aria-label={t.pos.keypadScanDone}
              className="shrink-0 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#102D55] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#174A83] shadow-xs transition-colors cursor-pointer"
            >
              <Barcode className="h-4 w-4" />
              <span className="hidden sm:inline">{t.pos.keypadScanDone}</span>
            </button>
          </form>

          {/* Underneath: Row with Section of Items & Calculatrice (Positioned next to Facture) */}
          <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(230px,260px)] xl:grid-cols-[minmax(0,1fr)_minmax(248px,280px)] gap-2.5 overflow-hidden items-stretch">
            {/* Part A: Section of Items (Categories & Product Cards on the side) */}
            <div className={`flex-col gap-2 min-h-[420px] lg:min-h-0 lg:h-full overflow-hidden ${mobileTab === 'calculator' ? 'hidden lg:flex' : 'flex'}`}>
              {/* Searchable Multi-Select Category Filter */}
              <div ref={categoryDropdownRef} className="relative z-20 shrink-0">
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={categoryDropdownOpen}
                  onClick={() => setCategoryDropdownOpen((open) => !open)}
                  className="flex h-10 w-full items-center justify-between gap-3 rounded-xl border border-[#D8E3F1] bg-white px-3 text-start text-sm font-semibold text-[#102D55] shadow-xs transition-colors hover:border-[#174A83] focus:outline-none focus:ring-2 focus:ring-[#174A83]/20"
                >
                  <span className="min-w-0 truncate">{selectedCategoryLabel}</span>
                  <span className="flex shrink-0 items-center gap-2 text-xs text-[#174A83]">
                    <span className="rounded-md bg-[#EAF2FC] px-2 py-1 font-mono tabular-nums">
                      {selectedCategories.length || productGroups.length}
                    </span>
                    <ChevronDown
                      className={`h-4 w-4 transition-transform ${categoryDropdownOpen ? 'rotate-180' : ''}`}
                    />
                  </span>
                </button>

                {categoryDropdownOpen && (
                  <div className="absolute inset-x-0 top-full mt-1 overflow-hidden rounded-xl border border-[#D8E3F1] bg-white shadow-lg">
                    <div className="border-b border-[#D8E3F1] p-2">
                      <div className="relative">
                        <Search className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                          type="search"
                          value={categorySearch}
                          onChange={(event) => setCategorySearch(event.target.value)}
                          placeholder={t.searchPlaceholder}
                          aria-label={t.searchPlaceholder}
                          className="h-9 w-full rounded-lg border border-[#D8E3F1] bg-[#F8FAFD] ps-8 pe-3 text-sm text-[#102D55] outline-none placeholder:text-slate-400 focus:border-[#174A83]"
                        />
                      </div>
                    </div>
                    <div className="max-h-64 overflow-y-auto p-1.5">
                      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-sm font-semibold text-[#102D55] hover:bg-[#EAF2FC]">
                        <span className="flex min-w-0 items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={selectedCategories.length === 0}
                            onChange={() => setSelectedCategories([])}
                            className="h-4 w-4 accent-[#174A83]"
                          />
                          <span className="truncate">{t.all}</span>
                        </span>
                        <span className="font-mono text-xs tabular-nums text-[#174A83]">
                          {productGroups.reduce((sum, group) => sum + group.products.length, 0)}
                        </span>
                      </label>
                      {filteredCategoryGroups.map((group) => (
                        <label
                          key={group.categoryKey}
                          className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-sm text-[#102D55] hover:bg-[#EAF2FC]"
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={selectedCategories.includes(group.categoryKey)}
                              onChange={() =>
                                setSelectedCategories((current) => {
                                  const next = current.includes(group.categoryKey)
                                    ? current.filter((key) => key !== group.categoryKey)
                                    : [...current, group.categoryKey];
                                  return next.length === productGroups.length ? [] : next;
                                })
                              }
                              className="h-4 w-4 accent-[#174A83]"
                            />
                            <span className="truncate">{group.categoryName}</span>
                          </span>
                          <span className="font-mono text-xs tabular-nums text-[#174A83]">
                            {group.products.length}
                          </span>
                        </label>
                      ))}
                      {filteredCategoryGroups.length === 0 && (
                        <p className="px-3 py-4 text-center text-xs text-slate-500">
                          {t.noData}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Product Cards Grid */}
              <div
                data-tour="pos-products-card"
                className="flex-1 min-h-0 rounded-xl border border-[#D8E3F1] bg-white flex flex-col overflow-hidden shadow-xs"
              >
                <div className="shrink-0 px-3.5 py-2 border-b border-[#D8E3F1] bg-[#EAF2FC]/45 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-semibold text-[#174A83]">{t.pos.sortLabel}:</span>
                    <select
                      value={sortMode}
                      onChange={(e) => setSortMode(e.target.value as SortMode)}
                      className="rounded-lg border border-[#D8E3F1] bg-white px-2.5 py-1 text-xs font-semibold text-[#102D55] focus:border-[#174A83] focus:outline-none"
                    >
                      <option value="alpha">{t.pos.sortAlpha}</option>
                      <option value="price_asc">{t.pos.sortPriceAsc}</option>
                      <option value="price_desc">{t.pos.sortPriceDesc}</option>
                      <option value="stock_desc">{t.pos.sortStockDesc}</option>
                    </select>
                    <span className="hidden sm:inline text-[11px] font-medium text-[#174A83] tabular-nums">
                      · {displayedCategoryProducts.length} {t.prod.totalItems}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {totalCatalogPages > 1 && (
                      <div className="flex items-center gap-1 text-xs">
                        <button
                          type="button"
                          disabled={safeCatalogPage <= 1}
                          onClick={() => setCatalogPage((p) => Math.max(1, p - 1))}
                          className="h-7 w-7 rounded-lg border border-[#D8E3F1] bg-white flex items-center justify-center text-[#102D55] hover:bg-[#EAF2FC] disabled:opacity-40"
                        >
                          <ChevronLeft className="h-3.5 w-3.5 rtl:rotate-180" />
                        </button>
                        <span className="px-1.5 font-mono text-[11px] font-semibold text-[#102D55] tabular-nums">
                          {safeCatalogPage}/{totalCatalogPages}
                        </span>
                        <button
                          type="button"
                          disabled={safeCatalogPage >= totalCatalogPages}
                          onClick={() => setCatalogPage((p) => Math.min(totalCatalogPages, p + 1))}
                          className="h-7 w-7 rounded-lg border border-[#D8E3F1] bg-white flex items-center justify-center text-[#102D55] hover:bg-[#EAF2FC] disabled:opacity-40"
                        >
                          <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
                        </button>
                      </div>
                    )}

                    <div className="inline-flex rounded-lg bg-[#EAF2FC] border border-[#D8E3F1] p-0.5">
                      <button
                        type="button"
                        onClick={() => setViewMode('grid')}
                        className={`rounded-md p-1.5 transition-colors ${
                          viewMode === 'grid'
                            ? 'bg-[#102D55] text-white'
                            : 'text-[#174A83] hover:text-[#102D55]'
                        }`}
                      >
                        <LayoutGrid className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('list')}
                        className={`rounded-md p-1.5 transition-colors ${
                          viewMode === 'list'
                            ? 'bg-[#102D55] text-white'
                            : 'text-[#174A83] hover:text-[#102D55]'
                        }`}
                      >
                        <List className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex-1 min-h-0 p-3 flex flex-col overflow-y-auto">
                  {pagedCategoryProducts.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center text-sm text-slate-400 gap-1">
                      <span>{t.noData}</span>
                      <span className="text-xs text-slate-400">{t.pos.barcodeHint}</span>
                    </div>
                  ) : viewMode === 'grid' ? (
                    <div className="grid grid-cols-2 gap-2 content-start">
                      {pagedCategoryProducts.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          title={`${t.pos.stockAvail}: ${formatQty(p.stock_qty)}`}
                          disabled={!allowNegative && p.stock_qty <= 0}
                          onClick={() => addToCart(p, false)}
                          className="min-h-[112px] rounded-xl border border-[#D8E3F1] bg-white p-3 flex flex-col justify-between text-start hover:border-[#174A83] hover:bg-[#EAF2FC]/70 disabled:opacity-40 transition-all shadow-2xs active:scale-[0.99]"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-[#102D55] line-clamp-2 leading-snug">
                              {lang === 'ar' ? p.name_ar || p.name_fr : p.name_fr || p.name_ar}
                            </div>
                            <div className="mt-1 text-[10px] text-slate-500 truncate">
                              {lang === 'ar'
                                ? p.category_name_ar || p.category_name_fr || t.pos.uncategorized
                                : p.category_name_fr || p.category_name_ar || t.pos.uncategorized}
                              {(p.unit_barcode || p.pack_barcode) && (
                                <span className="font-mono">
                                  {' · '}
                                  {[p.unit_barcode, p.pack_barcode].filter(Boolean).join(' · ')}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="mt-2 font-mono text-base font-extrabold text-[#174A83] tabular-nums">
                            {formatDZD(p.unit_selling_price_cents, lang, currency)}
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-2 content-start">
                      {pagedCategoryProducts.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          title={`${t.pos.stockAvail}: ${formatQty(p.stock_qty)}`}
                          disabled={!allowNegative && p.stock_qty <= 0}
                          onClick={() => addToCart(p, false)}
                          className="rounded-xl border border-[#D8E3F1] bg-white px-3.5 py-3 flex items-center justify-between gap-3 text-start hover:border-[#174A83] hover:bg-[#EAF2FC]/70 disabled:opacity-40 transition-all"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-bold text-[#102D55] truncate">
                              {lang === 'ar' ? p.name_ar || p.name_fr : p.name_fr || p.name_ar}
                            </span>
                            <span className="block text-[10px] text-slate-500 truncate">
                              {lang === 'ar'
                                ? p.category_name_ar || p.category_name_fr || t.pos.uncategorized
                                : p.category_name_fr || p.category_name_ar || t.pos.uncategorized}
                              {(p.unit_barcode || p.pack_barcode) && (
                                <span className="font-mono">
                                  {' · '}
                                  {[p.unit_barcode, p.pack_barcode].filter(Boolean).join(' · ')}
                                </span>
                              )}
                            </span>
                          </span>
                          <span className="font-mono text-sm font-extrabold text-[#174A83] tabular-nums shrink-0">
                            {formatDZD(p.unit_selling_price_cents, lang, currency)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Part B: Calculatrice (Calculator / Numeric Keypad) - Directly NEXT TO Facture */}
            <div
              data-tour="pos-keypad"
              className={`min-h-[380px] lg:min-h-0 rounded-xl border border-[#D8E3F1] bg-white flex flex-col overflow-hidden shadow-xs ${
                mobileTab === 'products' ? 'hidden lg:flex' : 'flex'
              }`}
            >
              {/* Compact Mode Switcher Header */}
              <div className="shrink-0 px-2 py-1.5 border-b border-[#D8E3F1] bg-[#EAF2FC]/65 flex items-center gap-1.5">
                <Calculator className="h-4 w-4 text-[#174A83] shrink-0" />
                <div className="flex-1 grid grid-cols-2 rounded-lg bg-white border border-[#D8E3F1] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setQtyDraft(null);
                      setCalcOp(null);
                      setKeypadTarget({ type: 'barcode' });
                      searchInputRef.current?.focus();
                    }}
                    className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 font-bold transition-colors cursor-pointer ${
                      effectiveKeypadTarget.type === 'barcode'
                        ? 'bg-[#102D55] text-white'
                        : 'text-[#174A83] hover:bg-[#EAF2FC]'
                    }`}
                  >
                    <Barcode className="h-3 w-3 shrink-0" />
                    <span className="truncate">{t.pos.keypadTargetBarcode}</span>
                  </button>
                  <button
                    type="button"
                    disabled={cart.length === 0}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (cart.length === 0) return;
                      const fallbackLine = selectedCartLine || cart[cart.length - 1];
                      setKeypadTarget({ type: 'qty', key: fallbackLine.key });
                      setQtyDraft(null);
                      setCalcOp(null);
                    }}
                    className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 font-bold transition-colors disabled:opacity-40 cursor-pointer ${
                      effectiveKeypadTarget.type === 'qty'
                        ? 'bg-[#102D55] text-white'
                        : 'text-[#174A83] hover:bg-[#EAF2FC]'
                    }`}
                  >
                    <Hash className="h-3 w-3 shrink-0" />
                    <span className="truncate">{t.pos.keypadTargetQty}</span>
                  </button>
                </div>
              </div>

              {/* Large, High-Contrast Calculator Display */}
              <div className="flex-[1] mx-2 mt-2 min-h-[96px] xl:min-h-[110px] rounded-xl border-2 border-[#B8CCE4] bg-[#EAF2FC] px-3.5 py-2.5 flex flex-col justify-between shadow-inner">
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#174A83]">
                  <span className="truncate">
                    {effectiveKeypadTarget.type === 'barcode'
                      ? t.pos.keypadTargetBarcode
                      : selectedCartLine
                        ? lang === 'ar'
                          ? selectedCartLine.product.name_ar
                          : selectedCartLine.product.name_fr
                        : t.pos.keypadTargetQty}
                  </span>
                  {calcOp && (
                    <span dir="ltr" className="shrink-0 rounded-md bg-white border border-[#C6D8ED] px-2 py-0.5 font-mono text-xs font-black text-[#102D55]">
                      {calcOp.left} {calcOp.op}
                    </span>
                  )}
                </div>
                <div
                  dir="ltr"
                  className="font-mono text-4xl xl:text-[44px] font-black text-[#102D55] tabular-nums text-end truncate leading-none tracking-tight"
                >
                  {effectiveKeypadTarget.type === 'barcode'
                    ? searchQuery || '0'
                    : selectedCartLine
                      ? (qtyDraft && qtyDraft.key === selectedCartLine.key
                          ? qtyDraft.value
                          : String(selectedCartLine.qty)) || '0'
                      : '0'}
                </div>
              </div>

              {/* Spacious Full-Height Colorful 4x5 Calculator Keypad */}
              <div className="flex-[2] min-h-0 p-2 flex flex-col">
                <NumericKeypadPad
                  layout="pos4"
                  fillHeight
                  allowDecimal={
                    effectiveKeypadTarget.type === 'qty'
                      ? Boolean(selectedCartLine?.product.allow_decimal) ||
                        Boolean(calcOp && calcOp.target === selectedCartLine?.key)
                      : Boolean(calcOp && calcOp.target === 'barcode')
                  }
                  canStepQty={effectiveKeypadTarget.type === 'qty' && Boolean(selectedCartLine)}
                  onStepPlus={() => handleCalcOperator('+')}
                  onStepMinus={() => handleCalcOperator('-')}
                  onMultiply={() => handleCalcOperator('×')}
                  onDivide={() => handleCalcOperator('÷')}
                  clearLabel={t.keypad.clear}
                  doneLabel={
                    effectiveKeypadTarget.type === 'barcode' && !calcOp
                      ? t.pos.keypadScanDone
                      : t.keypad.done
                  }
                  decimalTitle={t.keypad.decimalDisabled}
                  onKeyPress={handlePosKeypadPress}
                  onDone={handlePosKeypadDone}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Column 2 (46% in RTL): Dominant Full-Height Sales Invoice (Facture) */}
        <div
          data-tour="pos-cart"
          className={`min-h-[520px] lg:min-h-0 lg:h-full rounded-xl border-2 border-[#D8E3F1] bg-white flex-col overflow-hidden shadow-md ${
            mobileTab === 'invoice' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* Compact White Invoice Header with Series Prefix & Date */}
          <div className="shrink-0 px-4 py-2.5 border-b border-[#D8E3F1] bg-white text-[#102D55] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-9 w-9 rounded-lg bg-[#EAF2FC] flex items-center justify-center shrink-0">
                <Receipt className="h-5 w-5 text-[#174A83]" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-base sm:text-lg font-extrabold tracking-tight truncate">
                    {t.pos.salesInvoice}
                  </h2>
                  <span className="rounded-md bg-[#EAF2FC] px-2 py-0.5 font-mono text-xs font-bold text-[#174A83] tabular-nums">
                    #{settings?.invoice_prefix || 'FAC'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-[#174A83] tabular-nums">
                  <Calendar className="h-3 w-3 shrink-0" />
                  <span>{invoiceDateLabel}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {cart.length > 0 && (
                <span className="rounded-lg bg-[#EAF2FC] px-2.5 py-1 font-mono text-xs font-bold text-[#102D55] tabular-nums">
                  {cart.length} {t.pos.articlesCount}
                </span>
              )}
              <span className="inline-flex items-center gap-1 rounded-lg bg-[#EAF2FC] px-2.5 py-1 text-[11px] font-semibold text-[#174A83]">
                <Lock className="h-3 w-3" />
                <span className="hidden xl:inline">{t.pos.cashierPriceLocked}</span>
              </span>
            </div>
          </div>

          {/* Spacious Table Columns Header */}
          <div className="shrink-0 bg-[#EAF2FC] border-b border-[#D8E3F1] px-3 xl:px-4 py-2.5 grid grid-cols-[minmax(0,2fr)_108px_minmax(66px,0.75fr)_minmax(82px,0.85fr)_34px] xl:grid-cols-[minmax(0,2fr)_124px_minmax(84px,0.8fr)_minmax(100px,0.9fr)_40px] gap-2 xl:gap-2.5 text-xs xl:text-sm font-extrabold text-[#102D55]">
            <span className="truncate">{t.pos.productCol}</span>
            <span className="text-center">{t.qty}</span>
            <span className="text-end truncate">{t.pos.unitPriceShort}</span>
            <span className="text-end truncate">{t.pos.lineTotalShort}</span>
            <span className="text-center truncate">{t.pos.deleteCol}</span>
          </div>

          {/* Maximum-Height Independently Scrollable Invoice Items Area */}
          <div
            ref={invoiceItemsRef}
            className="flex-1 min-h-0 overflow-y-auto px-3 divide-y divide-[#D8E3F1] bg-white"
          >
            {cart.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-base font-semibold text-slate-400 px-6 gap-2.5">
                <ShoppingCart className="h-12 w-12 text-[#D8E3F1]" />
                <span>{t.pos.cartEmpty}</span>
              </div>
            ) : (
              cart.map((line) => {
                const pricing = calculateTieredLinePricing(line.product, line.qty);
                const isRowSelected =
                  effectiveKeypadTarget.type === 'qty' && effectiveKeypadTarget.key === line.key;
                const displayQty =
                  qtyDraft && qtyDraft.key === line.key ? qtyDraft.value : String(line.qty);

                return (
                  <div
                    key={line.key}
                    onClick={() => {
                      setKeypadTarget({ type: 'qty', key: line.key });
                      if (qtyDraft?.key !== line.key) setQtyDraft(null);
                    }}
                    className={`min-h-[62px] py-3.5 px-2 grid grid-cols-[minmax(0,2fr)_108px_minmax(66px,0.75fr)_minmax(82px,0.85fr)_34px] xl:grid-cols-[minmax(0,2fr)_124px_minmax(84px,0.8fr)_minmax(100px,0.9fr)_40px] items-center gap-2 xl:gap-2.5 cursor-pointer transition-colors ${
                      isRowSelected
                        ? 'bg-[#EAF2FC] ring-1 ring-inset ring-[#174A83]/50 rounded-xl'
                        : 'hover:bg-[#EAF2FC]/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-base xl:text-[17px] font-extrabold text-[#102D55] leading-snug line-clamp-2">
                        {lang === 'ar' ? line.product.name_ar : line.product.name_fr}
                      </div>
                      {pricing.hasPackPricing && (
                        <div className="mt-0.5 text-xs text-[#00875A] font-bold truncate tabular-nums">
                          {pricing.packsCount} {t.pos.packBadge} (×{pricing.unitsPerPack})
                          {pricing.remainderUnits > 0 && ` + ${formatQty(pricing.remainderUnits)}`}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-center gap-1 xl:gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setQtyDraft(null);
                          setKeypadTarget({ type: 'qty', key: line.key });
                          updateLineQty(
                            line.key,
                            line.qty - (line.product.allow_decimal ? 0.5 : 1)
                          );
                        }}
                        className="h-9 w-7 xl:w-8 rounded-lg border border-[#D8E3F1] bg-white flex items-center justify-center text-[#102D55] hover:bg-[#EAF2FC] shrink-0"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <CartQtyField
                        value={displayQty}
                        allowDecimal={Boolean(line.product.allow_decimal)}
                        isSelected={isRowSelected}
                        onSelect={() => {
                          setKeypadTarget({ type: 'qty', key: line.key });
                          if (qtyDraft?.key !== line.key) setQtyDraft(null);
                        }}
                        onChangeDraft={(next) => {
                          setKeypadTarget({ type: 'qty', key: line.key });
                          if (next === '' || next.endsWith('.')) {
                            setQtyDraft({ key: line.key, value: next });
                            return;
                          }
                          const parsed = Number.parseFloat(next);
                          if (!Number.isNaN(parsed) && parsed > 0) {
                            const ok = updateLineQty(line.key, parsed);
                            setQtyDraft(ok ? { key: line.key, value: next } : null);
                          } else {
                            setQtyDraft({ key: line.key, value: next });
                          }
                        }}
                        onCommitDraft={() => {
                          if (qtyDraft && qtyDraft.key === line.key) {
                            const parsed = Number.parseFloat(qtyDraft.value);
                            if (!Number.isNaN(parsed) && parsed > 0) {
                              updateLineQty(line.key, parsed);
                            }
                            setQtyDraft(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setQtyDraft(null);
                          setKeypadTarget({ type: 'qty', key: line.key });
                          updateLineQty(
                            line.key,
                            line.qty + (line.product.allow_decimal ? 0.5 : 1)
                          );
                        }}
                        className="h-9 w-7 xl:w-8 rounded-lg border border-[#D8E3F1] bg-white flex items-center justify-center text-[#102D55] hover:bg-[#EAF2FC] shrink-0"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="text-end font-mono text-sm xl:text-base font-bold text-[#174A83] tabular-nums truncate">
                      {formatDZD(pricing.unitPriceCents, lang, currency)}
                    </div>

                    <div className="text-end font-mono text-base xl:text-lg font-black text-[#102D55] tabular-nums truncate">
                      {formatDZD(pricing.lineTotalCents, lang, currency)}
                    </div>

                    <div className="flex items-center justify-center">
                      <button
                        type="button"
                        aria-label={t.deleteBtn}
                        onClick={(e) => {
                          e.stopPropagation();
                          setQtyDraft((prev) => (prev?.key === line.key ? null : prev));
                          setCart((prev) => prev.filter((l) => l.key !== line.key));
                        }}
                        className="h-9 w-9 rounded-lg flex items-center justify-center text-slate-400 hover:bg-red-50 hover:text-[#DC2626] shrink-0 transition-colors"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Sticky Compact Invoice Footer */}
          <div
            data-tour="pos-checkout-actions"
            className="shrink-0 border-t-2 border-[#D8E3F1] bg-white px-4 py-2.5 space-y-2"
          >
            {/* Optional Invoice Note Input */}
            {(showNoteInput || invoiceNote.trim().length > 0) && (
              <div className="flex items-center gap-2 rounded-xl border border-[#D8E3F1] bg-[#EAF2FC]/55 px-3 py-1.5">
                <StickyNote className="h-4 w-4 text-[#174A83] shrink-0" />
                <input
                  type="text"
                  value={invoiceNote}
                  onChange={(e) => setInvoiceNote(e.target.value)}
                  placeholder={t.pos.notePlaceholder}
                  className="flex-1 bg-transparent text-xs sm:text-sm font-medium text-[#102D55] placeholder:text-slate-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    setInvoiceNote('');
                    setShowNoteInput(false);
                  }}
                  className="rounded p-1 text-slate-400 hover:text-[#102D55]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Compact Subtotal & Payment Summary Strip */}
            <div className="rounded-xl border border-[#D8E3F1] bg-[#EAF2FC]/65 px-3.5 py-1.5 grid grid-cols-2 gap-2">
              <div>
                <div className="text-[11px] font-semibold text-[#174A83] leading-tight">{t.subtotal}</div>
                <div className="font-mono text-sm xl:text-base font-extrabold text-[#102D55] tabular-nums">
                  {formatDZD(cartTotalCents, lang, currency)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold text-[#174A83] leading-tight">
                  {t.receipt.paymentMethod}
                </div>
                <div className="text-sm xl:text-base font-bold text-[#102D55] truncate">
                  {t.receipt.cashOnly} · {formatQty(cartUnitsCount)}
                </div>
              </div>
            </div>

            {/* Very Large, Prominent Green Grand Total Banner (Alone) */}
            <div className="rounded-xl bg-[#00875A] px-5 py-3.5 flex items-center justify-between gap-3 text-white shadow-sm">
              <span className="text-lg xl:text-xl font-black uppercase tracking-wide text-emerald-50">
                {t.total}
              </span>
              <span className="font-mono text-3xl sm:text-4xl xl:text-[42px] font-black tracking-tight text-white tabular-nums leading-none">
                {formatDZD(cartTotalCents, lang, currency)}
              </span>
            </div>

            {/* Exactly 3 Action Buttons Under the Total in One Horizontal Row with [F] Function Badges */}
            <div className="grid grid-cols-3 gap-2">
              {/* Button 1: Imprimer / Print [F12] */}
              <button
                type="button"
                title={`${t.pos.printInvoice} [F12]`}
                disabled={cart.length === 0 || !activeCashSession || submittingSale}
                onClick={() => openCheckoutWithMode(true)}
                className="h-9 inline-flex items-center justify-center gap-1 rounded-lg bg-purple-700 px-2 py-1.5 text-xs font-bold text-white hover:bg-purple-800 active:scale-[0.99] disabled:opacity-45 transition-colors shadow-2xs whitespace-nowrap cursor-pointer"
              >
                <Printer className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t.pos.printInvoice}</span>
                <span className="rounded bg-white/20 px-1 py-0.2 font-mono text-[10px] font-extrabold text-white shrink-0">
                  F12
                </span>
              </button>

              {/* Button 2: Note / Add Note [F2] */}
              <button
                type="button"
                title={`${t.pos.addNote} [F2]`}
                onClick={() => setShowNoteInput((prev) => !prev)}
                className="h-9 inline-flex items-center justify-center gap-1 rounded-lg bg-[#174A83] px-2 py-1.5 text-xs font-bold text-white hover:bg-[#102D55] active:scale-[0.99] transition-colors shadow-2xs whitespace-nowrap cursor-pointer"
              >
                <StickyNote className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t.pos.addNote}</span>
                <span className="rounded bg-white/20 px-1 py-0.2 font-mono text-[10px] font-extrabold text-white shrink-0">
                  F2
                </span>
              </button>

              {/* Button 3: Annuler / Cancel [F4] */}
              <button
                type="button"
                title={`${t.pos.cancelInvoice} [F4]`}
                disabled={cart.length === 0 && !invoiceNote}
                onClick={handleClearCart}
                className="h-9 inline-flex items-center justify-center gap-1 rounded-lg bg-[#DC2626] px-2 py-1.5 text-xs font-bold text-white hover:bg-red-700 active:scale-[0.99] disabled:opacity-40 transition-colors shadow-2xs whitespace-nowrap cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t.pos.cancelInvoice}</span>
                <span className="rounded bg-white/20 px-1 py-0.2 font-mono text-[10px] font-extrabold text-white shrink-0">
                  F4
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Cash Payment Modal (Fixed dimensions with internal scroll) */}
      {showCheckoutModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div
            className="w-full max-w-md h-[min(85vh,620px)] flex flex-col rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex-1 min-h-0">
              <ThermalReceiptModal
                sale={cartInvoicePreview}
                embedded
                onClose={() => {
                  setShowCheckoutModal(false);
                  setCartInvoicePreview(null);
                }}
              />
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-5 py-3 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowCheckoutModal(false);
                  setCartInvoicePreview(null);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                {t.cancelBtn}
              </button>
              <button
                type="button"
                disabled={submittingSale}
                onClick={() => executeSale(false, cartTotalCents)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50 ${
                  !pendingPrintMode
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
                }`}
              >
                <Banknote className="h-3.5 w-3.5" />
                <span>{submittingSale ? t.loading : t.pos.completeWithoutPrint}</span>
              </button>
              <button
                type="button"
                disabled={submittingSale}
                onClick={() => executeSale(true, cartTotalCents)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50 ${
                  pendingPrintMode
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
                }`}
              >
                <Printer className="h-3.5 w-3.5" />
                <span>{submittingSale ? t.loading : t.pos.completeWithPrint}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Thermal Receipt Modal */}
      {completedSale && (
        <ThermalReceiptModal
          sale={completedSale}
          autoPrint={autoPrintReceipt}
          hideChangeDetails={hideReceiptChangeDetails}
          onClose={() => {
            setCompletedSale(null);
            setAutoPrintReceipt(false);
            setHideReceiptChangeDetails(false);
            searchInputRef.current?.focus();
          }}
        />
      )}
    </div>
  );
};
