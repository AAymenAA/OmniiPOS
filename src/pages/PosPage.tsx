import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Apple,
  Award,
  Barcode,
  Banknote,
  Calculator,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Coffee,
  Cookie,
  CreditCard,
  Croissant,
  Hash,
  LayoutGrid,
  List,
  Milk,
  Minus,
  Package,
  PauseCircle,
  Play,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  Search,
  ShoppingCart,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { NavPage } from '../components/Layout';
import { NumericKeypadPad } from '../components/NumericKeypad';
import { ThermalReceiptModal } from '../components/ThermalReceiptModal';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type {
  LoyaltyCustomer,
  LoyaltyReward,
  LoyaltySettingsPayload,
  Product,
  SaleInvoice,
} from '../types/omnipos';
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
  calculateEffectiveLinePricing,
  computeDiscountedUnitPriceCents,
  formatDiscountLabel,
  getActiveCartStorageKey,
  getPosCatalogPrefsStorageKey,
  getProductDiscountStatus,
  groupProductsByCategory,
  loadActiveCart,
  loadPosCatalogPrefs,
  reconcileCartWithProducts,
  saveActiveCart,
  savePosCatalogPrefs,
  type PosCartLine,
  type PosSortMode,
} from '../utils/posCart';
import {
  getHeldInvoicesStorageKey,
  holdCartToQueue,
  loadHeldInvoices,
  removeHeldInvoice,
  resumeHeldInvoice,
  saveHeldInvoices,
  summarizeHeldInvoice,
  updateHeldInvoiceLabel,
  type HeldInvoice,
} from '../utils/posQueue';
import {
  resolveKeypadBaseValue,
  shouldAcceptGlobalScannerKey,
  type PosKeypadTarget,
} from '../utils/posFocus';
import {
  DEFAULT_POS_LAYOUT,
  MAX_CATALOG_WIDTH_PERCENT,
  MAX_KEYPAD_HEIGHT_PX,
  MIN_CATALOG_WIDTH_PERCENT,
  MIN_KEYPAD_HEIGHT_PX,
  computeCatalogWidthPercentFromPointer,
  computeKeypadHeightFromPointer,
  getCatalogWidthClass,
  getKeypadHeightClass,
  getPosLayoutStorageKey,
  isDefaultPosLayout,
  loadPosLayoutPrefs,
  savePosLayoutPrefs,
  snapKeypadHeightPx,
  type PosLayoutPrefs,
} from '../utils/posLayout';

type CartLine = PosCartLine;
type SortMode = PosSortMode;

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
  inputRef?: (el: HTMLInputElement | null) => void;
  onSelect: () => void;
  onChangeDraft: (next: string) => void;
  onCommitDraft: () => void;
  onConfirmEnter: () => void;
  onCancelDraft: () => void;
}> = ({
  value,
  allowDecimal,
  isSelected,
  inputRef,
  onSelect,
  onChangeDraft,
  onCommitDraft,
  onConfirmEnter,
  onCancelDraft,
}) => {
  return (
    <input
      ref={inputRef}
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
          onConfirmEnter();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancelDraft();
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
          ? 'border-[#174A83] bg-white ring-2 ring-[#174A83]/25 dark:border-sky-400 dark:ring-sky-400/30'
          : 'border-[#D8E3F1] bg-white'
      }`}
    />
  );
};

export const PosPage: React.FC<{
  onNavigate: (page: NavPage) => void;
  onAddProductForBarcode?: (barcode: string) => void;
}> = ({ onNavigate, onAddProductForBarcode }) => {
  const { user, lang, t, settings, activeCashSession, refreshActiveSession, hasPerm, notify, confirmAction } = useApp();
  const canAddProduct = hasPerm('products.manage') && hasPerm('products.view');
  const currency = settings?.currency || 'DZD';
  const allowNegative = settings?.allow_negative_stock === 'true';
  const queueStorageKey = useMemo(() => getHeldInvoicesStorageKey(user?.id), [user?.id]);
  const cartStorageKey = useMemo(() => getActiveCartStorageKey(user?.id), [user?.id]);
  const catalogPrefsStorageKey = useMemo(() => getPosCatalogPrefsStorageKey(user?.id), [user?.id]);
  const layoutStorageKey = useMemo(() => getPosLayoutStorageKey(user?.id), [user?.id]);

  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoaded, setProductsLoaded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState<CartLine[]>(() =>
    loadActiveCart(getActiveCartStorageKey(user?.id))
  );
  const [heldInvoices, setHeldInvoices] = useState<HeldInvoice[]>(() =>
    loadHeldInvoices(getHeldInvoicesStorageKey(user?.id))
  );
  const [showQueueModal, setShowQueueModal] = useState(false);
  const [unregisteredBarcode, setUnregisteredBarcode] = useState<string | null>(null);
  const [submittingSale, setSubmittingSale] = useState(false);
  const [completedSale, setCompletedSale] = useState<SaleInvoice | null>(null);
  const [autoPrintReceipt, setAutoPrintReceipt] = useState(false);
  const [hideReceiptChangeDetails, setHideReceiptChangeDetails] = useState(false);

  const [selectedCategories, setSelectedCategories] = useState<string[]>(
    () => loadPosCatalogPrefs(getPosCatalogPrefsStorageKey(user?.id)).selectedCategories
  );
  const [categoryDropdownOpen, setCategoryDropdownOpen] = useState(false);
  const [categorySearch, setCategorySearch] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>(
    () => loadPosCatalogPrefs(getPosCatalogPrefsStorageKey(user?.id)).sortMode
  );
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(
    () => loadPosCatalogPrefs(getPosCatalogPrefsStorageKey(user?.id)).viewMode
  );
  const [posLayout, setPosLayout] = useState<PosLayoutPrefs>(() =>
    loadPosLayoutPrefs(getPosLayoutStorageKey(user?.id))
  );
  const [draggingAxis, setDraggingAxis] = useState<'columns' | 'keypad' | null>(null);
  const [catalogPage, setCatalogPage] = useState(1);

  const [keypadTarget, setKeypadTarget] = useState<PosKeypadTarget>({ type: 'barcode' });
  const [qtyDraft, setQtyDraft] = useState<{ key: string; value: string } | null>(null);
  const [mobileTab, setMobileTab] = useState<'invoice' | 'products' | 'calculator'>('invoice');

  // Loyalty card & points state
  const [loyaltySettings, setLoyaltySettings] = useState<LoyaltySettingsPayload | null>(null);
  const [loyaltyRewards, setLoyaltyRewards] = useState<LoyaltyReward[]>([]);
  const [loyaltyQuery, setLoyaltyQuery] = useState('');
  const [loyaltyCustomer, setLoyaltyCustomer] = useState<LoyaltyCustomer | null>(null);
  const [loyaltyLookupLoading, setLoyaltyLookupLoading] = useState(false);
  const [redeemPointsInput, setRedeemPointsInput] = useState('');
  const [selectedRewardId, setSelectedRewardId] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const searchInputRef = useRef<HTMLInputElement>(null);
  const qtyInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const categoryDropdownRef = useRef<HTMLDivElement>(null);
  const workspaceContainerRef = useRef<HTMLDivElement>(null);
  const keypadContainerRef = useRef<HTMLDivElement>(null);
  const scanBufferRef = useRef<{ text: string; lastTs: number }>({ text: '', lastTs: 0 });
  const invoiceItemsRef = useRef<HTMLDivElement>(null);
  const previousCartRef = useRef<CartLine[]>(cart);
  const activeCartKeyRef = useRef<string>(cartStorageKey);
  const activeCatalogPrefsKeyRef = useRef<string>(catalogPrefsStorageKey);
  const activeLayoutKeyRef = useRef<string>(layoutStorageKey);
  const invoiceScrollFrameRef = useRef<number | null>(null);
  const shouldScrollInvoiceRef = useRef(false);
  const didInitialFocusRef = useRef(false);
  const pendingReplaceKeyRef = useRef<string | null>(null);
  const pendingSaleIdempotencyKeyRef = useRef<string | null>(null);
  const prevSaleCartSignatureRef = useRef<string>('');

  useEffect(() => {
    if (didInitialFocusRef.current) return;
    didInitialFocusRef.current = true;
    const input = searchInputRef.current;
    if (input && input.offsetParent !== null) {
      input.focus();
    }
  }, []);

  useEffect(() => {
    setHeldInvoices(loadHeldInvoices(queueStorageKey));
  }, [queueStorageKey]);

  useEffect(() => {
    saveHeldInvoices(queueStorageKey, heldInvoices);
  }, [heldInvoices, queueStorageKey]);

  useEffect(() => {
    if (activeCartKeyRef.current === cartStorageKey) return;
    activeCartKeyRef.current = cartStorageKey;
    setCart(loadActiveCart(cartStorageKey));
  }, [cartStorageKey]);

  useEffect(() => {
    if (activeCartKeyRef.current !== cartStorageKey) return;
    saveActiveCart(cartStorageKey, cart);
  }, [cart, cartStorageKey]);

  useEffect(() => {
    const signature = `${cart.map((l) => `${l.key}:${l.qty}:${l.unitPriceCents}`).join('|')}#c:${loyaltyCustomer?.id ?? 0}#r:${selectedRewardId ?? 0}#p:${redeemPointsInput}`;
    if (prevSaleCartSignatureRef.current !== signature) {
      prevSaleCartSignatureRef.current = signature;
      pendingSaleIdempotencyKeyRef.current = null;
    }
  }, [cart, loyaltyCustomer?.id, redeemPointsInput, selectedRewardId]);

  useEffect(() => {
    if (activeCatalogPrefsKeyRef.current === catalogPrefsStorageKey) return;
    activeCatalogPrefsKeyRef.current = catalogPrefsStorageKey;
    const loaded = loadPosCatalogPrefs(catalogPrefsStorageKey);
    setSelectedCategories(loaded.selectedCategories);
    setSortMode(loaded.sortMode);
    setViewMode(loaded.viewMode);
  }, [catalogPrefsStorageKey]);

  useEffect(() => {
    if (activeCatalogPrefsKeyRef.current !== catalogPrefsStorageKey) return;
    savePosCatalogPrefs(catalogPrefsStorageKey, {
      selectedCategories,
      sortMode,
      viewMode,
    });
  }, [catalogPrefsStorageKey, selectedCategories, sortMode, viewMode]);

  useEffect(() => {
    if (activeLayoutKeyRef.current === layoutStorageKey) return;
    activeLayoutKeyRef.current = layoutStorageKey;
    setPosLayout(loadPosLayoutPrefs(layoutStorageKey));
  }, [layoutStorageKey]);

  useEffect(() => {
    if (activeLayoutKeyRef.current !== layoutStorageKey) return;
    savePosLayoutPrefs(layoutStorageKey, posLayout);
  }, [layoutStorageKey, posLayout]);

  useEffect(() => {
    if (!draggingAxis) return;
    const isRtl = lang === 'ar';

    const handlePointerMove = (event: PointerEvent) => {
      if (draggingAxis === 'columns') {
        const container = workspaceContainerRef.current;
        if (!container) return;
        const nextWidth = computeCatalogWidthPercentFromPointer(
          container.getBoundingClientRect(),
          event.clientX,
          isRtl
        );
        setPosLayout((prev) =>
          prev.catalogWidthPercent === nextWidth
            ? prev
            : { ...prev, catalogWidthPercent: nextWidth }
        );
      } else {
        const keypadBox = keypadContainerRef.current;
        if (!keypadBox) return;
        const nextHeight = snapKeypadHeightPx(
          computeKeypadHeightFromPointer(keypadBox.getBoundingClientRect(), event.clientY)
        );
        setPosLayout((prev) =>
          prev.keypadHeightPx === nextHeight ? prev : { ...prev, keypadHeightPx: nextHeight }
        );
      }
    };

    const stopDragging = () => setDraggingAxis(null);

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopDragging);
    window.addEventListener('pointercancel', stopDragging);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopDragging);
      window.removeEventListener('pointercancel', stopDragging);
    };
  }, [draggingAxis, lang]);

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
    const hasNewRow = cart.some((line) => !previousCart.some((previous) => previous.key === line.key));
    const shouldScroll = shouldScrollInvoiceRef.current || hasNewRow;
    shouldScrollInvoiceRef.current = false;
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

  const mountedRef = useRef(true);
  const productsReqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadProducts = useCallback(async () => {
    const reqId = ++productsReqSeqRef.current;
    try {
      const list = await apiRequest<Product[]>('/products?active=true');
      if (!mountedRef.current || reqId !== productsReqSeqRef.current) return;
      setProducts(list);
      setProductsLoaded(true);
      setCart((prev) => reconcileCartWithProducts(prev, list));
    } catch (err) {
      if (!mountedRef.current || reqId !== productsReqSeqRef.current) return;
      notify('error', err instanceof Error ? err.message : 'Failed to load products');
    }
  }, [notify]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  useEffect(() => {
    let visTimer: number | null = null;
    const refreshVisibleProducts = () => {
      if (document.visibilityState === 'visible') {
        if (visTimer !== null) window.clearTimeout(visTimer);
        visTimer = window.setTimeout(() => {
          visTimer = null;
          if (mountedRef.current) void loadProducts();
        }, 250);
      }
    };
    document.addEventListener('visibilitychange', refreshVisibleProducts);
    return () => {
      if (visTimer !== null) window.clearTimeout(visTimer);
      document.removeEventListener('visibilitychange', refreshVisibleProducts);
    };
  }, [loadProducts]);

  const loadLoyaltyMeta = useCallback(async () => {
    try {
      const [ls, rewards] = await Promise.all([
        apiRequest<LoyaltySettingsPayload>('/loyalty/settings'),
        apiRequest<LoyaltyReward[]>('/loyalty/rewards?activeOnly=true'),
      ]);
      if (!mountedRef.current) return;
      setLoyaltySettings(ls);
      setLoyaltyRewards(rewards);
    } catch {
      // Keep POS usable if loyalty metadata fails transiently
    }
  }, []);

  const refreshSelectedLoyaltyCustomer = useCallback(async (customerId: number) => {
    try {
      const detail = await apiRequest<{ customer: LoyaltyCustomer }>(
        `/loyalty/customers/${customerId}`
      );
      if (!mountedRef.current) return;
      setLoyaltyCustomer((prev) => (prev && prev.id === customerId ? detail.customer : prev));
    } catch {
      // Ignore transient refresh errors
    }
  }, []);

  useEffect(() => {
    void loadLoyaltyMeta();
  }, [loadLoyaltyMeta]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  useRealtimeEvent(
    ['product:changed', 'discount:changed', 'sale:created', 'sale:voided', 'return:created', 'purchase:changed', 'database:restored'],
    () => {
      void loadProducts();
    },
    { debounceMs: 350 }
  );

  useRealtimeEvent(
    ['loyalty:changed', 'sale:created', 'sale:voided', 'return:created', 'database:restored'],
    () => {
      void loadLoyaltyMeta();
      if (loyaltyCustomer) {
        void refreshSelectedLoyaltyCustomer(loyaltyCustomer.id);
      }
    },
    { debounceMs: 350 }
  );

  const productGroups = useMemo(
    () => groupProductsByCategory(products, lang, t.pos.uncategorized),
    [lang, products, t.pos.uncategorized]
  );

  const favoriteProducts = useMemo(
    () => products.filter((p) => Boolean(p.is_favorite)),
    [products]
  );

  useEffect(() => {
    if (!productsLoaded) return;
    setSelectedCategories((current) => {
      if (current.length === 0) return current;
      const valid = current.filter(
        (key) => key === 'favorites' || productGroups.some((group) => group.categoryKey === key)
      );
      if (productGroups.length > 0 && valid.length === productGroups.length + 1) {
        return [];
      }
      if (
        valid.length === current.length &&
        valid.every((key, index) => key === current[index])
      ) {
        return current;
      }
      return valid;
    });
  }, [productGroups, productsLoaded]);

  const showFavoritesOption = useMemo(() => {
    const query = categorySearch.trim().toLowerCase();
    return !query || t.prod.favorites.toLowerCase().includes(query);
  }, [categorySearch, t.prod.favorites]);

  const filteredCategoryGroups = useMemo(() => {
    const query = categorySearch.trim().toLowerCase();
    return query
      ? productGroups.filter((group) => group.categoryName.toLowerCase().includes(query))
      : productGroups;
  }, [categorySearch, productGroups]);

  const selectedCategoryLabel = selectedCategories.length
    ? [
        ...(selectedCategories.includes('favorites') ? [t.prod.favorites] : []),
        ...productGroups
          .filter((group) => selectedCategories.includes(group.categoryKey))
          .map((group) => group.categoryName),
      ].join(', ')
    : t.all;

  const displayedCategoryProducts = useMemo(() => {
    let baseList: Product[];
    if (selectedCategories.length === 0) {
      baseList = productGroups.flatMap((g) => g.products);
    } else {
      const uniqueMap = new Map<number, Product>();
      if (selectedCategories.includes('favorites')) {
        for (const p of favoriteProducts) {
          uniqueMap.set(p.id, p);
        }
      }
      for (const g of productGroups) {
        if (selectedCategories.includes(g.categoryKey)) {
          for (const p of g.products) {
            uniqueMap.set(p.id, p);
          }
        }
      }
      baseList = Array.from(uniqueMap.values());
    }

    const q = searchQuery.trim().toLowerCase();
    const isNumericOnly = /^-?\d*(\.\d+)?$/.test(q);
    const filtered =
      q && !isNumericOnly
        ? baseList.filter(
            (p) =>
              p.name_fr.toLowerCase().includes(q) ||
              p.name_ar.toLowerCase().includes(q) ||
              (p.unit_barcode?.toLowerCase().includes(q) ?? false) ||
              (p.pack_barcode?.toLowerCase().includes(q) ?? false) ||
              (p.extra_barcodes?.some((b) => b.toLowerCase().includes(q)) ?? false) ||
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
  }, [favoriteProducts, lang, productGroups, searchQuery, selectedCategories, sortMode]);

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
      shouldScrollInvoiceRef.current = true;

      setCart((prev) => {
        const usedBase = getCartBaseUnitsForProduct(product.id, prev);
        if (!allowNegative && usedBase + unitsToAdd > product.stock_qty) {
          shouldScrollInvoiceRef.current = false;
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

  const selectedCartLine = useMemo(() => {
    if (keypadTarget.type !== 'qty') return null;
    return cart.find((l) => l.key === keypadTarget.key) || null;
  }, [cart, keypadTarget]);

  const effectiveKeypadTarget: PosKeypadTarget =
    keypadTarget.type === 'qty' && selectedCartLine ? keypadTarget : { type: 'barcode' };

  const keypadTargetRef = useRef<PosKeypadTarget>(effectiveKeypadTarget);
  keypadTargetRef.current = effectiveKeypadTarget;

  const focusQtyInput = useCallback((key: string, selectAll = false) => {
    const input = qtyInputRefs.current[key];
    if (!input || input.offsetParent === null) return;
    if (document.activeElement !== input) {
      input.focus();
    }
    if (selectAll) {
      pendingReplaceKeyRef.current = key;
      input.select();
    } else {
      pendingReplaceKeyRef.current = null;
    }
  }, []);

  const handleBarcodeLookup = useCallback(
    async (rawCode: string) => {
      if (unregisteredBarcode) return;
      const code = rawCode.trim();
      if (!code) return;
      const localUnit = products.find(
        (p) => p.unit_barcode === code || (p.extra_barcodes?.includes(code) ?? false)
      );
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
        scanBufferRef.current = { text: '', lastTs: 0 };
        setSearchQuery('');
        setUnregisteredBarcode(code);
        (document.activeElement as HTMLElement | null)?.blur?.();
      }
    },
    [addToCart, products, unregisteredBarcode]
  );

  const handleDismissUnregisteredBarcode = useCallback(() => {
    setUnregisteredBarcode(null);
    window.setTimeout(() => {
      if (searchInputRef.current && searchInputRef.current.offsetParent !== null) {
        searchInputRef.current.focus();
      }
    }, 0);
  }, []);

  const handleAddProductFromBarcodeModal = useCallback(() => {
    if (!unregisteredBarcode) return;
    const code = unregisteredBarcode;
    setUnregisteredBarcode(null);
    if (onAddProductForBarcode) {
      onAddProductForBarcode(code);
    } else {
      onNavigate('products');
    }
  }, [onAddProductForBarcode, onNavigate, unregisteredBarcode]);

  const updateLineQty = (
    key: string,
    nextQtyRaw: number,
    options: { removeOnZero?: boolean } = {}
  ): boolean => {
    const { removeOnZero = false } = options;
    if (Number.isNaN(nextQtyRaw) || nextQtyRaw <= 0) {
      if (removeOnZero) {
        setCart((prev) => prev.filter((l) => l.key !== key));
        setQtyDraft((prev) => (prev?.key === key ? null : prev));
        return true;
      }
      return false;
    }
    const line = cart.find((l) => l.key === key);
    if (!line) return false;

    const cleanQty = line.product.allow_decimal
      ? Math.round(nextQtyRaw * 1000) / 1000
      : Math.floor(nextQtyRaw);
    if (cleanQty <= 0) {
      if (removeOnZero) {
        setCart((prev) => prev.filter((l) => l.key !== key));
        setQtyDraft((prev) => (prev?.key === key ? null : prev));
        return true;
      }
      return false;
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

  const commitDraftForLine = (lineKey: string | null | undefined) => {
    if (!lineKey) {
      setQtyDraft(null);
      return;
    }
    if (qtyDraft && qtyDraft.key === lineKey) {
      const parsed = Number.parseFloat(qtyDraft.value);
      if (!Number.isNaN(parsed) && parsed > 0) {
        updateLineQty(lineKey, parsed);
      }
      setQtyDraft(null);
    }
  };

  const commitSelectedQtyDraft = () => {
    commitDraftForLine(selectedCartLine?.key);
  };

  const focusBarcodeInput = useCallback(() => {
    if (keypadTargetRef.current.type === 'qty') {
      const currentKey = keypadTargetRef.current.key;
      if (qtyDraft && qtyDraft.key === currentKey) {
        const parsed = Number.parseFloat(qtyDraft.value);
        if (!Number.isNaN(parsed) && parsed > 0) {
          updateLineQty(currentKey, parsed);
        }
      }
    }
    setQtyDraft(null);
    setKeypadTarget({ type: 'barcode' });
    const input = searchInputRef.current;
    if (input && input.offsetParent !== null) {
      input.focus();
    }
  }, [qtyDraft]);

  const handlePosKeypadPress = (key: string) => {
    if (key === 'CLEAR') {
      if (effectiveKeypadTarget.type === 'barcode') {
        setSearchQuery('');
      } else if (selectedCartLine) {
        setQtyDraft({ key: selectedCartLine.key, value: '' });
        focusQtyInput(selectedCartLine.key, false);
      }
      return;
    }

    if (effectiveKeypadTarget.type === 'barcode') {
      setSearchQuery((prev) => applyBarcodeKeypadKey(prev, key));
      return;
    }

    if (!selectedCartLine) return;

    const currentStr =
      qtyDraft && qtyDraft.key === selectedCartLine.key
        ? qtyDraft.value
        : String(selectedCartLine.qty);
    const activeQtyInput = qtyInputRefs.current[selectedCartLine.key];
    const isPendingReplace = pendingReplaceKeyRef.current === selectedCartLine.key;
    pendingReplaceKeyRef.current = null;
    const baseStr = isPendingReplace
      ? ''
      : resolveKeypadBaseValue(
          currentStr,
          activeQtyInput?.selectionStart,
          activeQtyInput?.selectionEnd,
          Boolean(activeQtyInput && document.activeElement === activeQtyInput)
        );
    const nextStr = applyKeypadKey(baseStr, key, {
      allowDecimal: Boolean(selectedCartLine.product.allow_decimal),
      allowNegative: false,
    });

    if (nextStr === '' || nextStr.endsWith('.')) {
      setQtyDraft({ key: selectedCartLine.key, value: nextStr });
      focusQtyInput(selectedCartLine.key, false);
      requestAnimationFrame(() => {
        const el = qtyInputRefs.current[selectedCartLine.key];
        if (el && document.activeElement === el) {
          const len = el.value.length;
          el.setSelectionRange(len, len);
        }
      });
      return;
    }

    const parsed = Number.parseFloat(nextStr);
    if (!Number.isNaN(parsed) && parsed > 0) {
      const ok = updateLineQty(selectedCartLine.key, parsed);
      setQtyDraft(ok ? { key: selectedCartLine.key, value: nextStr } : null);
    } else {
      setQtyDraft({ key: selectedCartLine.key, value: nextStr });
    }
    focusQtyInput(selectedCartLine.key, false);
    requestAnimationFrame(() => {
      const el = qtyInputRefs.current[selectedCartLine.key];
      if (el && document.activeElement === el) {
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  };

  const handlePosKeypadDone = () => {
    if (effectiveKeypadTarget.type === 'barcode') {
      if (searchQuery.trim()) {
        handleBarcodeLookup(searchQuery);
      }
      return;
    }

    commitSelectedQtyDraft();
    focusBarcodeInput();
  };

  const cartTotalCents = useMemo(
    () =>
      cart.reduce(
        (sum, l) => sum + calculateEffectiveLinePricing(l.product, l.qty, nowTick, currency).lineTotalCents,
        0
      ),
    [cart, nowTick, currency]
  );

  const cartPromoSavingsCents = useMemo(
    () =>
      cart.reduce(
        (sum, l) => sum + calculateEffectiveLinePricing(l.product, l.qty, nowTick, currency).discountAmountCents,
        0
      ),
    [cart, nowTick, currency]
  );

  const eligibleSubtotalCents = useMemo(
    () =>
      cart.reduce((sum, l) => {
        if (l.product.loyalty_enabled === 0) return sum;
        return sum + calculateEffectiveLinePricing(l.product, l.qty, nowTick, currency).lineTotalCents;
      }, 0),
    [cart, nowTick, currency]
  );

  const selectedReward = useMemo(
    () =>
      selectedRewardId !== null
        ? loyaltyRewards.find((r) => r.id === selectedRewardId && r.is_active === 1) ?? null
        : null,
    [loyaltyRewards, selectedRewardId]
  );

  const requestedRedeemPoints = useMemo(() => {
    if (!loyaltyCustomer || !loyaltyCustomer.is_active) return 0;
    if (!loyaltySettings?.loyalty_enabled || !loyaltySettings?.loyalty_allow_redeem) return 0;
    if (selectedReward) return 0;
    if ((loyaltySettings.loyalty_point_value_cents ?? 0) <= 0) return 0;
    const raw = Math.floor(Number.parseInt(redeemPointsInput || '0', 10));
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw;
  }, [loyaltyCustomer, loyaltySettings, redeemPointsInput, selectedReward]);

  const effectiveRedeemPoints = useMemo(() => {
    if (!loyaltyCustomer || !loyaltyCustomer.is_active) return 0;
    if (!loyaltySettings?.loyalty_enabled || !loyaltySettings?.loyalty_allow_redeem) return 0;
    if (selectedReward) {
      return loyaltyCustomer.points_balance >= selectedReward.points_cost
        ? selectedReward.points_cost
        : 0;
    }
    if (requestedRedeemPoints <= 0) return 0;
    if (requestedRedeemPoints > loyaltyCustomer.points_balance) return 0;
    if (requestedRedeemPoints < (loyaltySettings.loyalty_min_redeem_points ?? 0)) return 0;
    return requestedRedeemPoints;
  }, [loyaltyCustomer, loyaltySettings, requestedRedeemPoints, selectedReward]);

  const loyaltyDiscountCents = useMemo(() => {
    if (effectiveRedeemPoints <= 0) return 0;
    const rawDiscount = selectedReward
      ? selectedReward.discount_cents
      : effectiveRedeemPoints * (loyaltySettings?.loyalty_point_value_cents ?? 0);
    return Math.min(Math.max(0, rawDiscount), cartTotalCents);
  }, [cartTotalCents, effectiveRedeemPoints, loyaltySettings, selectedReward]);

  const payableTotalCents = useMemo(
    () => Math.max(0, cartTotalCents - loyaltyDiscountCents),
    [cartTotalCents, loyaltyDiscountCents]
  );

  const estimatedEarnedPoints = useMemo(() => {
    if (!loyaltyCustomer || !loyaltyCustomer.is_active) return 0;
    if (!loyaltySettings?.loyalty_enabled || !loyaltySettings?.loyalty_allow_earn) return 0;
    const earnAmountDzd = loyaltySettings.loyalty_earn_amount_dzd || 100;
    if (earnAmountDzd <= 0 || cartTotalCents <= 0 || eligibleSubtotalCents <= 0) return 0;
    const eligibleDiscountCents = Math.round(
      (loyaltyDiscountCents * eligibleSubtotalCents) / cartTotalCents
    );
    const finalEligibleCents = Math.max(0, eligibleSubtotalCents - eligibleDiscountCents);
    return Math.floor(finalEligibleCents / (earnAmountDzd * 100));
  }, [cartTotalCents, eligibleSubtotalCents, loyaltyCustomer, loyaltyDiscountCents, loyaltySettings]);

  const clearLoyaltySelection = useCallback(() => {
    setLoyaltyCustomer(null);
    setLoyaltyQuery('');
    setRedeemPointsInput('');
    setSelectedRewardId(null);
  }, []);

  const handleLoyaltyLookup = useCallback(async () => {
    const q = loyaltyQuery.trim();
    if (!q || loyaltyLookupLoading) return;
    setLoyaltyLookupLoading(true);
    try {
      const found = await apiRequest<LoyaltyCustomer>(
        `/loyalty/customers/lookup?q=${encodeURIComponent(q)}`
      );
      setLoyaltyCustomer(found);
      setLoyaltyQuery('');
      setRedeemPointsInput('');
      setSelectedRewardId(null);
      if (!found.is_active) {
        notify('error', t.loyalty.posInactiveWarning);
      }
    } catch {
      notify('error', t.loyalty.posNotFound);
    } finally {
      setLoyaltyLookupLoading(false);
    }
  }, [loyaltyLookupLoading, loyaltyQuery, notify, t.loyalty.posInactiveWarning, t.loyalty.posNotFound]);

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

  const executeSale = useCallback(
    async (withPrint: boolean, customReceivedCents?: number, hideChangeDetails = false) => {
      if (cart.length === 0 || submittingSale || unregisteredBarcode) return;
      if (!activeCashSession) {
        notify('error', t.pos.openSessionWarning);
        return;
      }
      if (loyaltyCustomer && !loyaltyCustomer.is_active) {
        notify('error', t.loyalty.posInactiveWarning);
        return;
      }
      if (
        !selectedReward &&
        requestedRedeemPoints > 0 &&
        loyaltyCustomer &&
        (requestedRedeemPoints > loyaltyCustomer.points_balance ||
          requestedRedeemPoints < (loyaltySettings?.loyalty_min_redeem_points ?? 0))
      ) {
        notify(
          'error',
          requestedRedeemPoints > loyaltyCustomer.points_balance
            ? `${t.loyalty.pointsBalance}: ${loyaltyCustomer.points_balance}`
            : `${t.loyalty.posMinPointsWarning} ${loyaltySettings?.loyalty_min_redeem_points ?? 0}`
        );
        return;
      }
      const effectiveReceived = customReceivedCents ?? payableTotalCents;
      if (effectiveReceived < payableTotalCents) {
        notify('error', t.pos.insufficientPayment);
        return;
      }

      const idempotencyKey =
        pendingSaleIdempotencyKeyRef.current ||
        (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `sale-${crypto.randomUUID()}`
          : `sale-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);
      pendingSaleIdempotencyKeyRef.current = idempotencyKey;

      setSubmittingSale(true);
      try {
        const sale = await apiRequest<SaleInvoice>('/sales', {
          method: 'POST',
          headers: {
            'X-Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            idempotency_key: idempotencyKey,
            items: cart.map((l) => ({
              product_id: l.product.id,
              qty: l.qty,
              is_pack: l.isPack,
              barcode_scanned: l.barcodeScanned,
            })),
            amount_received_cents: effectiveReceived,
            customer_id: loyaltyCustomer?.id ?? null,
            loyalty_reward_id:
              loyaltyCustomer && selectedReward && effectiveRedeemPoints > 0
                ? selectedReward.id
                : null,
            loyalty_points_to_redeem:
              loyaltyCustomer && !selectedReward && effectiveRedeemPoints > 0
                ? effectiveRedeemPoints
                : 0,
          }),
        });
        pendingSaleIdempotencyKeyRef.current = null;
        setCart([]);
        setQtyDraft(null);
        setKeypadTarget({ type: 'barcode' });
        clearLoyaltySelection();
        setAutoPrintReceipt(withPrint);
        setHideReceiptChangeDetails(hideChangeDetails);
        setCompletedSale(sale);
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
      clearLoyaltySelection,
      effectiveRedeemPoints,
      loadProducts,
      loyaltyCustomer,
      loyaltySettings?.loyalty_min_redeem_points,
      notify,
      payableTotalCents,
      refreshActiveSession,
      requestedRedeemPoints,
      selectedReward,
      submittingSale,
      t.loyalty.pointsBalance,
      t.loyalty.posInactiveWarning,
      t.loyalty.posMinPointsWarning,
      t.pos.openSessionWarning,
      unregisteredBarcode,
    ]
  );

  const handleClearCart = useCallback(() => {
    setCart([]);
    setQtyDraft(null);
    setKeypadTarget({ type: 'barcode' });
    clearLoyaltySelection();
    searchInputRef.current?.focus();
  }, [clearLoyaltySelection]);

  const handleHoldInvoice = useCallback(() => {
    if (cart.length === 0 || submittingSale || unregisteredBarcode) return;
    setHeldInvoices((prev) => holdCartToQueue(prev, cart).queue);
    setCart([]);
    setQtyDraft(null);
    setKeypadTarget({ type: 'barcode' });
    notify('success', t.pos.heldSuccess);
    searchInputRef.current?.focus();
  }, [cart, notify, submittingSale, t.pos.heldSuccess, unregisteredBarcode]);

  const handleResumeHeldInvoice = useCallback(
    (heldId: string) => {
      const result = resumeHeldInvoice(heldInvoices, heldId, cart, products);
      if (!result.resumed) return;
      setHeldInvoices(result.queue);
      setCart(result.cart);
      setQtyDraft(null);
      setKeypadTarget({ type: 'barcode' });
      setShowQueueModal(false);
      setMobileTab('invoice');
      notify(
        'success',
        result.autoHeld
          ? `${t.pos.resumedSuccess} · ${t.pos.autoHeldNotice}`
          : t.pos.resumedSuccess
      );
      searchInputRef.current?.focus();
    },
    [cart, heldInvoices, notify, products, t.pos.autoHeldNotice, t.pos.resumedSuccess]
  );

  const handleDeleteHeldInvoice = useCallback(
    (inv: HeldInvoice) => {
      confirmAction({
        message: `${t.deleteBtn}: ${t.pos.invoiceTicket} #${inv.ticketNumber}${inv.label ? ` (${inv.label})` : ''}?`,
        onConfirm: () => {
          setHeldInvoices((prev) => removeHeldInvoice(prev, inv.id));
        },
      });
    },
    [confirmAction, t.deleteBtn, t.pos.invoiceTicket]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (unregisteredBarcode) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === 'Escape' && showQueueModal) {
        e.preventDefault();
        setShowQueueModal(false);
        if (keypadTargetRef.current.type === 'qty') {
          focusQtyInput(keypadTargetRef.current.key, false);
        } else {
          searchInputRef.current?.focus();
        }
        return;
      }
      if (e.key === 'F7') {
        e.preventDefault();
        if (!completedSale) {
          setShowQueueModal((open) => !open);
        }
        return;
      }
      if (e.key === '+') {
        const activeEl = document.activeElement;
        const isBarcodeFocused = activeEl === searchInputRef.current || keypadTargetRef.current.type === 'barcode';
        if (isBarcodeFocused && cart.length > 0) {
          e.preventDefault();
          const targetLine = selectedCartLine || cart[cart.length - 1];
          setKeypadTarget({ type: 'qty', key: targetLine.key });
          focusQtyInput(targetLine.key, true);
          return;
        }
      }

      if (e.key === 'F1') {
        e.preventDefault();
        focusBarcodeInput();
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        if (cart.length > 0 && !submittingSale) {
          handleClearCart();
        }
        return;
      }
      if (e.key === 'F6') {
        e.preventDefault();
        if (!completedSale) {
          handleHoldInvoice();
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
        executeSale(false, payableTotalCents, true);
        return;
      }
      if (e.key === 'F9') {
        e.preventDefault();
        if (completedSale) {
          setCompletedSale(null);
          setAutoPrintReceipt(false);
          setHideReceiptChangeDetails(false);
          searchInputRef.current?.focus();
          return;
        }
        executeSale(true, payableTotalCents, false);
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      if (!shouldAcceptGlobalScannerKey(tag, keypadTargetRef.current)) return;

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
    autoPrintReceipt,
    cart,
    cart.length,
    payableTotalCents,
    completedSale,
    executeSale,
    focusBarcodeInput,
    focusQtyInput,
    handleBarcodeLookup,
    handleClearCart,
    handleHoldInvoice,
    selectedCartLine,
    showQueueModal,
    submittingSale,
    unregisteredBarcode,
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
      <div className="lg:hidden shrink-0 grid grid-cols-3 gap-1 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] p-1 mb-2 shadow-2xs">
        <button
          type="button"
          onClick={() => setMobileTab('invoice')}
          className={`py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            mobileTab === 'invoice'
              ? 'bg-[#102D55] text-white shadow-xs'
              : 'text-[#174A83] dark:text-sky-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Receipt className="h-3.5 w-3.5" />
          <span>{t.pos.salesInvoice}</span>
          {cart.length > 0 && (
            <span className="rounded-full bg-[#00875A] text-white px-1.5 py-0.2 text-[10px] font-mono">
              {cart.length}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('products')}
          className={`py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            mobileTab === 'products'
              ? 'bg-[#102D55] text-white shadow-xs'
              : 'text-[#174A83] dark:text-sky-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          <span>{t.nav.products}</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('calculator')}
          className={`py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            mobileTab === 'calculator'
              ? 'bg-[#102D55] text-white shadow-xs'
              : 'text-[#174A83] dark:text-sky-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Calculator className="h-3.5 w-3.5" />
          <span>{t.keypad.title}</span>
        </button>
      </div>

      {/* 2-Section POS Layout: [Resizable Catalog/Categories Workspace] | [Resizable Sales Invoice (Facture)] */}
      <div
        ref={workspaceContainerRef}
        className={`flex-1 min-h-0 h-full flex flex-col lg:flex-row lg:items-stretch lg:overflow-hidden gap-2.5 lg:gap-0 ${
          draggingAxis ? 'select-none' : ''
        }`}
      >
        {/* Section 1: Top Long Search Bar + Underneath Resizable Keypad & Categories/Products */}
        <div
          className={`w-full min-h-0 flex-1 lg:flex-none lg:shrink-0 flex-col gap-2.5 overflow-hidden ${getCatalogWidthClass(
            posLayout.catalogWidthPercent
          )} ${mobileTab === 'invoice' ? 'hidden lg:flex' : 'flex'}`}
        >
          {/* Framed Search & Barcode Scanner Section */}
          <form
            data-tour="pos-search"
            onSubmit={(e) => {
              e.preventDefault();
              if (searchQuery.trim()) handleBarcodeLookup(searchQuery);
            }}
            className="shrink-0 flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] p-2 shadow-xs"
          >
            <div className="relative flex-1 min-w-0">
              <Search className="h-4 w-4 text-[#174A83] dark:text-sky-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onFocus={() => {
                  if (keypadTargetRef.current.type !== 'barcode') {
                    commitSelectedQtyDraft();
                  }
                  setKeypadTarget({ type: 'barcode' });
                  setQtyDraft(null);
                }}
                onClick={() => {
                  if (keypadTargetRef.current.type !== 'barcode') {
                    commitSelectedQtyDraft();
                  }
                  setKeypadTarget({ type: 'barcode' });
                  setQtyDraft(null);
                }}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t.pos.scanOrSearch}
                className={`w-full h-10 rounded-lg border bg-white dark:bg-slate-900 ps-10 pe-10 text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-[#174A83] focus:outline-none transition-all ${
                  effectiveKeypadTarget.type === 'barcode'
                    ? 'border-[#174A83] ring-2 ring-[#174A83]/15 dark:border-sky-400 dark:ring-sky-400/20'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    focusBarcodeInput();
                  }}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              title={t.pos.keypadScanDone}
              aria-label={t.pos.keypadScanDone}
              className="shrink-0 h-10 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#102D55] px-4 text-xs font-bold text-white hover:bg-[#174A83] shadow-xs transition-colors cursor-pointer"
            >
              <Barcode className="h-4 w-4" />
              <span className="hidden sm:inline">{t.pos.keypadScanDone}</span>
            </button>
          </form>

          {/* Underneath: Resizable Horizontal Numeric Keypad on top + Categories & Products directly below */}
          <div className="flex-1 min-h-0 flex flex-col gap-2.5 lg:gap-0 overflow-hidden">
            {/* Part A (Top): Compact Horizontal Numeric Keypad (Digits + Barcode/Quantity Switcher, no display box) */}
            <div
              ref={keypadContainerRef}
              data-tour="pos-keypad"
              onMouseDown={(e) => e.preventDefault()}
              className={`shrink-0 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] p-2 shadow-xs overflow-hidden ${getKeypadHeightClass(
                posLayout.keypadHeightPx
              )} ${mobileTab === 'products' ? 'hidden lg:block' : 'block'}`}
            >
              <NumericKeypadPad
                layout="posHorizontal"
                fillHeight
                allowDecimal={
                  effectiveKeypadTarget.type === 'qty'
                    ? Boolean(selectedCartLine?.product.allow_decimal)
                    : false
                }
                clearLabel={t.keypad.clear}
                doneLabel={
                  effectiveKeypadTarget.type === 'barcode'
                    ? t.pos.keypadScanDone
                    : t.keypad.done
                }
                decimalTitle={t.keypad.decimalDisabled}
                onKeyPress={handlePosKeypadPress}
                onDone={handlePosKeypadDone}
                modeSwitcher={
                  <div className="h-10 lg:h-full lg:min-h-[34px] grid grid-cols-2 rounded-lg bg-slate-100 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 p-0.5 text-xs">
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={focusBarcodeInput}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        effectiveKeypadTarget.type === 'barcode'
                          ? 'bg-[#102D55] text-white shadow-2xs'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'
                      }`}
                    >
                      <Barcode className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{t.pos.keypadTargetBarcode}</span>
                    </button>
                    <button
                      type="button"
                      disabled={cart.length === 0}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (cart.length === 0) return;
                        const fallbackLine = selectedCartLine || cart[cart.length - 1];
                        if (qtyDraft?.key !== fallbackLine.key) {
                          commitSelectedQtyDraft();
                        }
                        const alreadyFocused =
                          effectiveKeypadTarget.type === 'qty' &&
                          effectiveKeypadTarget.key === fallbackLine.key &&
                          document.activeElement === qtyInputRefs.current[fallbackLine.key];
                        setKeypadTarget({ type: 'qty', key: fallbackLine.key });
                        focusQtyInput(fallbackLine.key, !alreadyFocused);
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 font-semibold transition-colors disabled:opacity-40 cursor-pointer whitespace-nowrap ${
                        effectiveKeypadTarget.type === 'qty'
                          ? 'bg-[#102D55] text-white shadow-2xs'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'
                      }`}
                    >
                      <Hash className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{t.pos.keypadTargetQty}</span>
                    </button>
                  </div>
                }
              />
            </div>

            {/* Draggable Horizontal Splitter between Numeric Keypad and Categories & Products */}
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label={t.pos.resizeKeypadHint}
              aria-valuemin={MIN_KEYPAD_HEIGHT_PX}
              aria-valuemax={MAX_KEYPAD_HEIGHT_PX}
              aria-valuenow={posLayout.keypadHeightPx}
              title={t.pos.resizeKeypadHint}
              tabIndex={0}
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                e.preventDefault();
                setDraggingAxis('keypad');
              }}
              onDoubleClick={() =>
                setPosLayout((prev) => ({
                  ...prev,
                  keypadHeightPx: DEFAULT_POS_LAYOUT.keypadHeightPx,
                }))
              }
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const delta = e.key === 'ArrowDown' ? 8 : -8;
                  setPosLayout((prev) => ({
                    ...prev,
                    keypadHeightPx: snapKeypadHeightPx(prev.keypadHeightPx + delta),
                  }));
                } else if (e.key === 'Home') {
                  e.preventDefault();
                  setPosLayout((prev) => ({
                    ...prev,
                    keypadHeightPx: DEFAULT_POS_LAYOUT.keypadHeightPx,
                  }));
                }
              }}
              className="hidden lg:flex h-2.5 shrink-0 items-center justify-center cursor-row-resize group touch-none focus:outline-none"
            >
              <span
                className={`w-14 h-1 rounded-full transition-colors ${
                  draggingAxis === 'keypad'
                    ? 'bg-[#102D55]'
                    : 'bg-[#B8CCE4] group-hover:bg-[#174A83] group-focus-visible:bg-[#174A83]'
                }`}
              />
            </div>

            {/* Part B (Underneath): Framed Products & Categories Section */}
            <div className={`flex-1 min-h-[360px] lg:min-h-0 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] p-2 shadow-xs flex-col gap-2 overflow-hidden ${mobileTab === 'calculator' ? 'hidden lg:flex' : 'flex'}`}>
              {/* Searchable Multi-Select Category Filter */}
              <div ref={categoryDropdownRef} className="relative z-20 shrink-0">
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={categoryDropdownOpen}
                  onClick={() => setCategoryDropdownOpen((open) => !open)}
                  className="flex h-10 w-full items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/70 px-3 text-start text-sm font-semibold text-slate-900 dark:text-slate-100 transition-colors hover:border-[#174A83]/60 dark:hover:border-sky-400/60 focus:outline-none focus:ring-2 focus:ring-[#174A83]/20"
                >
                  <span className="min-w-0 truncate">{selectedCategoryLabel}</span>
                  <span className="flex shrink-0 items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums font-semibold">
                      {selectedCategories.length || productGroups.length + 1}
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
                      {showFavoritesOption && (
                        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-50">
                          <span className="flex min-w-0 items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={selectedCategories.includes('favorites')}
                              onChange={() =>
                                setSelectedCategories((current) => {
                                  const next = current.includes('favorites')
                                    ? current.filter((key) => key !== 'favorites')
                                    : [...current, 'favorites'];
                                  return next.length === productGroups.length + 1 ? [] : next;
                                })
                              }
                              className="h-4 w-4 accent-amber-500"
                            />
                            <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-400 shrink-0" />
                            <span className="truncate">{t.prod.favorites}</span>
                          </span>
                          <span className="font-mono text-xs tabular-nums text-amber-700">
                            {favoriteProducts.length}
                          </span>
                        </label>
                      )}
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
                                  return next.length === productGroups.length + 1 ? [] : next;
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
                      {!showFavoritesOption && filteredCategoryGroups.length === 0 && (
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
                className="flex-1 min-h-0 rounded-lg border border-slate-200/80 dark:border-slate-700/70 bg-slate-50/40 dark:bg-slate-900/40 flex flex-col overflow-hidden"
              >
                <div className="shrink-0 px-3 py-2 border-b border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-medium text-slate-500 dark:text-slate-400">{t.pos.sortLabel}:</span>
                    <select
                      value={sortMode}
                      onChange={(e) => setSortMode(e.target.value as SortMode)}
                      className="h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:border-[#174A83] focus:outline-none"
                    >
                      <option value="alpha">{t.pos.sortAlpha}</option>
                      <option value="price_asc">{t.pos.sortPriceAsc}</option>
                      <option value="price_desc">{t.pos.sortPriceDesc}</option>
                      <option value="stock_desc">{t.pos.sortStockDesc}</option>
                    </select>
                    <span className="hidden sm:inline text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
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

                    {!isDefaultPosLayout(posLayout) && (
                      <button
                        type="button"
                        onClick={() => setPosLayout({ ...DEFAULT_POS_LAYOUT })}
                        title={t.pos.resetLayout}
                        aria-label={t.pos.resetLayout}
                        className="hidden lg:inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#D8E3F1] bg-white text-[#174A83] hover:bg-[#EAF2FC] hover:text-[#102D55] transition-colors cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex-1 min-h-0 p-3 flex flex-col overflow-y-auto">
                  {pagedCategoryProducts.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center text-sm text-slate-400 gap-1">
                      <span>{t.noData}</span>
                      <span className="text-xs text-slate-400">{t.pos.barcodeHint}</span>
                    </div>
                  ) : viewMode === 'grid' ? (
                    <div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2 content-start">
                      {pagedCategoryProducts.map((p) => {
                        const disc = p.active_discount;
                        const discActive = Boolean(disc && getProductDiscountStatus(disc, nowTick) === 'active');
                        const discPrice = discActive && disc
                          ? computeDiscountedUnitPriceCents(p.unit_selling_price_cents, disc).discountedUnitPriceCents
                          : p.unit_selling_price_cents;
                        const remPromo = discActive && disc && disc.max_quantity && disc.max_quantity > 0
                          ? Math.max(0, Math.round((disc.max_quantity - disc.used_quantity) * 1000) / 1000)
                          : null;
                        return (
                        <button
                          key={p.id}
                          type="button"
                          title={`${t.pos.stockAvail}: ${formatQty(p.stock_qty)}`}
                          disabled={!allowNegative && p.stock_qty <= 0}
                          onClick={() => addToCart(p, false)}
                          className="min-h-[108px] rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] p-3 flex flex-col justify-between text-start hover:border-[#174A83]/70 dark:hover:border-sky-400/60 hover:bg-blue-50/40 dark:hover:bg-slate-800/90 hover:shadow-xs disabled:opacity-40 transition-all active:scale-[0.985]"
                        >
                          <div className="min-w-0">
                            <div className="flex items-start justify-between gap-1.5 text-[13px] font-bold text-slate-900 dark:text-slate-100 leading-snug">
                              <span className="line-clamp-2">
                                {lang === 'ar' ? p.name_ar || p.name_fr : p.name_fr || p.name_ar}
                              </span>
                              {Boolean(p.is_favorite) && (
                                <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-400 shrink-0 mt-0.5" />
                              )}
                            </div>
                            <div className="mt-1 text-[10px] text-slate-500 truncate">
                              {lang === 'ar'
                                ? p.category_name_ar || p.category_name_fr || t.pos.uncategorized
                                : p.category_name_fr || p.category_name_ar || t.pos.uncategorized}
                              {(p.unit_barcode || p.pack_barcode || (p.extra_barcodes && p.extra_barcodes.length > 0)) && (
                                <span className="font-mono">
                                  {' · '}
                                  {[p.unit_barcode, ...(p.extra_barcodes ?? []), p.pack_barcode]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="mt-2 font-mono tabular-nums">
                            {discActive && disc ? (
                              <div className="flex flex-col">
                                <span className="text-[11px] font-semibold text-emerald-700">
                                  {formatDiscountLabel(disc, currency)}
                                  {remPromo !== null ? ` · ${formatQty(remPromo)} ${t.discounts.posPromoRemaining}` : ''}
                                </span>
                                <div className="flex items-baseline gap-1.5 flex-wrap">
                                  <span className="text-base font-extrabold text-[#174A83]">
                                    {formatDZD(discPrice, lang, currency)}
                                  </span>
                                  <span className="text-[11px] text-slate-400 line-through">
                                    {formatDZD(p.unit_selling_price_cents, lang, currency)}
                                  </span>
                                </div>
                              </div>
                            ) : (
                              <div className="text-base font-extrabold text-[#174A83]">
                                {formatDZD(p.unit_selling_price_cents, lang, currency)}
                              </div>
                            )}
                          </div>
                        </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-2 content-start">
                      {pagedCategoryProducts.map((p) => {
                        const disc = p.active_discount;
                        const discActive = Boolean(disc && getProductDiscountStatus(disc, nowTick) === 'active');
                        const discPrice = discActive && disc
                          ? computeDiscountedUnitPriceCents(p.unit_selling_price_cents, disc).discountedUnitPriceCents
                          : p.unit_selling_price_cents;
                        const remPromo = discActive && disc && disc.max_quantity && disc.max_quantity > 0
                          ? Math.max(0, Math.round((disc.max_quantity - disc.used_quantity) * 1000) / 1000)
                          : null;
                        return (
                        <button
                          key={p.id}
                          type="button"
                          title={`${t.pos.stockAvail}: ${formatQty(p.stock_qty)}`}
                          disabled={!allowNegative && p.stock_qty <= 0}
                          onClick={() => addToCart(p, false)}
                          className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] px-3.5 py-2.5 flex items-center justify-between gap-3 text-start hover:border-[#174A83]/70 dark:hover:border-sky-400/60 hover:bg-blue-50/40 dark:hover:bg-slate-800/90 disabled:opacity-40 transition-all active:scale-[0.99]"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900 dark:text-slate-100">
                              <span className="truncate">
                                {lang === 'ar' ? p.name_ar || p.name_fr : p.name_fr || p.name_ar}
                              </span>
                              {Boolean(p.is_favorite) && (
                                <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-400 shrink-0" />
                              )}
                            </span>
                            <span className="block text-[10px] text-slate-500 truncate">
                              {lang === 'ar'
                                ? p.category_name_ar || p.category_name_fr || t.pos.uncategorized
                                : p.category_name_fr || p.category_name_ar || t.pos.uncategorized}
                              {(p.unit_barcode || p.pack_barcode || (p.extra_barcodes && p.extra_barcodes.length > 0)) && (
                                <span className="font-mono">
                                  {' · '}
                                  {[p.unit_barcode, ...(p.extra_barcodes ?? []), p.pack_barcode]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </span>
                              )}
                              {discActive && disc && (
                                <span className="font-semibold text-emerald-700">
                                  {' · '}
                                  {formatDiscountLabel(disc, currency)}
                                  {remPromo !== null ? ` (${formatQty(remPromo)} ${t.discounts.posPromoRemaining})` : ''}
                                </span>
                              )}
                            </span>
                          </span>
                          <span className="font-mono tabular-nums shrink-0 text-end">
                            {discActive ? (
                              <>
                                <span className="block text-sm font-extrabold text-[#174A83]">
                                  {formatDZD(discPrice, lang, currency)}
                                </span>
                                <span className="block text-[10px] text-slate-400 line-through">
                                  {formatDZD(p.unit_selling_price_cents, lang, currency)}
                                </span>
                              </>
                            ) : (
                              <span className="text-sm font-extrabold text-[#174A83]">
                                {formatDZD(p.unit_selling_price_cents, lang, currency)}
                              </span>
                            )}
                          </span>
                        </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Draggable Vertical Splitter between Catalog/Categories and Sales Invoice */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t.pos.resizeColumnsHint}
          aria-valuemin={MIN_CATALOG_WIDTH_PERCENT}
          aria-valuemax={MAX_CATALOG_WIDTH_PERCENT}
          aria-valuenow={posLayout.catalogWidthPercent}
          title={t.pos.resizeColumnsHint}
          tabIndex={0}
          onPointerDown={(e) => {
            e.preventDefault();
            setDraggingAxis('columns');
          }}
          onDoubleClick={() =>
            setPosLayout((prev) => ({
              ...prev,
              catalogWidthPercent: DEFAULT_POS_LAYOUT.catalogWidthPercent,
            }))
          }
          onKeyDown={(e) => {
            const isRtl = lang === 'ar';
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault();
              const rawStep = e.key === 'ArrowRight' ? 2 : -2;
              const delta = isRtl ? -rawStep : rawStep;
              setPosLayout((prev) => ({
                ...prev,
                catalogWidthPercent: Math.min(
                  MAX_CATALOG_WIDTH_PERCENT,
                  Math.max(MIN_CATALOG_WIDTH_PERCENT, prev.catalogWidthPercent + delta)
                ),
              }));
            } else if (e.key === 'Home') {
              e.preventDefault();
              setPosLayout((prev) => ({
                ...prev,
                catalogWidthPercent: DEFAULT_POS_LAYOUT.catalogWidthPercent,
              }));
            }
          }}
          className="hidden lg:flex w-2.5 shrink-0 items-center justify-center cursor-col-resize group touch-none focus:outline-none"
        >
          <span
            className={`h-14 w-1 rounded-full transition-colors ${
              draggingAxis === 'columns'
                ? 'bg-[#102D55]'
                : 'bg-[#B8CCE4] group-hover:bg-[#174A83] group-focus-visible:bg-[#174A83]'
            }`}
          />
        </div>

        {/* Column 2: Framed Full-Height Sales Invoice (Facture) Section */}
        <div
          data-tour="pos-cart"
          className={`min-h-[520px] lg:min-h-0 lg:flex-1 lg:min-w-0 lg:h-full rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] flex-col overflow-hidden shadow-xs ${
            mobileTab === 'invoice' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* Compact Invoice Header with Series Prefix & Date */}
          <div className="shrink-0 px-4 py-2.5 border-b border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] text-slate-900 dark:text-white flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-9 w-9 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                <Receipt className="h-4.5 w-4.5 text-[#174A83] dark:text-sky-400" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold tracking-tight truncate">
                    {t.pos.salesInvoice}
                  </h2>
                  <span className="font-mono text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                    #{settings?.invoice_prefix || 'FAC'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  <Calendar className="h-3 w-3 shrink-0" />
                  <span>{invoiceDateLabel}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={cart.length === 0 || submittingSale}
                onClick={handleHoldInvoice}
                title={t.pos.holdInvoiceShortcut}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <PauseCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{t.pos.holdInvoiceShortcut}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowQueueModal(true)}
                title={`${t.pos.waitingQueue} [F7]`}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  heldInvoices.length > 0
                    ? 'border-[#174A83] bg-[#EAF2FC] text-[#102D55] hover:bg-[#D8E7FA]'
                    : 'border-[#B8CCE4] bg-white text-[#174A83] hover:bg-[#EAF2FC]'
                }`}
              >
                <Clock className="h-3.5 w-3.5 shrink-0" />
                <span>{t.pos.waitingQueue}</span>
                <span
                  className={`rounded-md px-1.5 py-0.2 font-mono text-[11px] font-extrabold tabular-nums ${
                    heldInvoices.length > 0
                      ? 'bg-amber-500 text-white'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {heldInvoices.length}
                </span>
              </button>

              {cart.length > 0 && (
                <span className="rounded-lg bg-[#EAF2FC] px-2.5 py-1.5 font-mono text-xs font-bold text-[#102D55] tabular-nums">
                  {cart.length} {t.pos.articlesCount}
                </span>
              )}
            </div>
          </div>

          {/* Spacious Table Columns Header */}
          <div className="shrink-0 bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-700/80 px-3 xl:px-4 py-2 grid grid-cols-[minmax(0,1.5fr)_96px_minmax(56px,0.7fr)_minmax(68px,0.8fr)_30px] xl:grid-cols-[minmax(0,2fr)_116px_minmax(74px,0.8fr)_minmax(88px,0.9fr)_36px] gap-2 xl:gap-2.5 text-[11px] xl:text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <span className="truncate">{t.pos.productCol}</span>
            <span className="text-center">{t.qty}</span>
            <span className="text-end truncate">{t.pos.unitPriceShort}</span>
            <span className="text-end truncate">{t.pos.lineTotalShort}</span>
            <span className="text-center truncate">{t.pos.deleteCol}</span>
          </div>

          {/* Maximum-Height Independently Scrollable Invoice Items Area */}
          <div
            ref={invoiceItemsRef}
            className="flex-1 min-h-0 overflow-y-auto px-2.5 divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-[#162032]"
          >
            {cart.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-sm font-medium text-slate-400 px-6 gap-2.5">
                <ShoppingCart className="h-11 w-11 text-slate-200 dark:text-slate-700" />
                <span>{t.pos.cartEmpty}</span>
              </div>
            ) : (
              cart.map((line) => {
                const pricing = calculateEffectiveLinePricing(line.product, line.qty, nowTick, currency);
                const isRowSelected =
                  effectiveKeypadTarget.type === 'qty' && effectiveKeypadTarget.key === line.key;
                const displayQty =
                  qtyDraft && qtyDraft.key === line.key ? qtyDraft.value : String(line.qty);

                return (
                  <div
                    key={line.key}
                    onClick={() => {
                      if (qtyDraft?.key !== line.key) {
                        commitSelectedQtyDraft();
                      }
                      setKeypadTarget({ type: 'qty', key: line.key });
                      focusQtyInput(line.key, true);
                    }}
                    className={`min-h-[58px] py-2.5 px-2 grid grid-cols-[minmax(0,1.5fr)_96px_minmax(56px,0.7fr)_minmax(68px,0.8fr)_30px] xl:grid-cols-[minmax(0,2fr)_116px_minmax(74px,0.8fr)_minmax(88px,0.9fr)_36px] items-center gap-2 xl:gap-2.5 cursor-pointer transition-colors ${
                      isRowSelected
                        ? 'bg-blue-50/80 dark:bg-sky-950/40 ring-1 ring-inset ring-[#174A83]/35 dark:ring-sky-400/50 rounded-lg'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm xl:text-[15px] font-bold text-slate-900 dark:text-slate-100 leading-snug line-clamp-2">
                        {lang === 'ar' ? line.product.name_ar : line.product.name_fr}
                      </div>
                      {pricing.hasActiveDiscount && (
                        <div className="mt-0.5 text-xs text-emerald-700 font-bold truncate tabular-nums">
                          {pricing.discountLabel}
                          {pricing.regularQty > 0
                            ? ` · ${formatQty(pricing.discountedQty)} ${t.discounts.posPromoSplit} + ${formatQty(pricing.regularQty)} ${t.discounts.posRegularPrice}`
                            : ` · -${formatDZD(pricing.discountAmountCents, lang, currency)}`}
                        </div>
                      )}
                      {!pricing.hasActiveDiscount && pricing.hasPackPricing && (
                        <div className="mt-0.5 text-xs text-[#00875A] font-bold truncate tabular-nums">
                          {pricing.packsCount} {t.pos.packBadge} (×{pricing.unitsPerPack})
                          {pricing.remainderUnits > 0 && ` + ${formatQty(pricing.remainderUnits)}`}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-center gap-1 xl:gap-1.5">
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          const nextQty = line.qty - (line.product.allow_decimal ? 0.5 : 1);
                          setQtyDraft(null);
                          if (nextQty > 0) {
                            setKeypadTarget({ type: 'qty', key: line.key });
                            updateLineQty(line.key, nextQty, { removeOnZero: true });
                            focusQtyInput(line.key, false);
                          } else {
                            updateLineQty(line.key, nextQty, { removeOnZero: true });
                          }
                        }}
                        className="h-9 w-7 xl:w-8 rounded-lg border border-[#D8E3F1] bg-white flex items-center justify-center text-[#102D55] hover:bg-[#EAF2FC] shrink-0"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <CartQtyField
                        value={displayQty}
                        allowDecimal={Boolean(line.product.allow_decimal)}
                        isSelected={isRowSelected}
                        inputRef={(el) => {
                          if (el) {
                            qtyInputRefs.current[line.key] = el;
                          } else {
                            delete qtyInputRefs.current[line.key];
                          }
                        }}
                        onSelect={() => {
                          pendingReplaceKeyRef.current = null;
                          if (qtyDraft?.key !== line.key) {
                            commitSelectedQtyDraft();
                          }
                          setKeypadTarget({ type: 'qty', key: line.key });
                        }}
                        onChangeDraft={(next) => {
                          pendingReplaceKeyRef.current = null;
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
                          pendingReplaceKeyRef.current = null;
                          commitDraftForLine(line.key);
                        }}
                        onConfirmEnter={() => {
                          commitDraftForLine(line.key);
                          focusBarcodeInput();
                        }}
                        onCancelDraft={() => {
                          setQtyDraft((prev) => (prev?.key === line.key ? null : prev));
                          focusBarcodeInput();
                        }}
                      />
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setQtyDraft(null);
                          setKeypadTarget({ type: 'qty', key: line.key });
                          updateLineQty(
                            line.key,
                            line.qty + (line.product.allow_decimal ? 0.5 : 1)
                          );
                          focusQtyInput(line.key, false);
                        }}
                        className="h-9 w-7 xl:w-8 rounded-lg border border-[#D8E3F1] bg-white flex items-center justify-center text-[#102D55] hover:bg-[#EAF2FC] shrink-0"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="text-end font-mono tabular-nums truncate">
                      {pricing.hasActiveDiscount ? (
                        <>
                          <div className="text-sm xl:text-base font-bold text-[#174A83]">
                            {formatDZD(pricing.effectiveUnitPriceCents, lang, currency)}
                          </div>
                          <div className="text-[10px] text-slate-400 line-through">
                            {formatDZD(pricing.unitPriceCents, lang, currency)}
                          </div>
                        </>
                      ) : (
                        <div className="text-sm xl:text-base font-bold text-[#174A83]">
                          {formatDZD(pricing.unitPriceCents, lang, currency)}
                        </div>
                      )}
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
            className="shrink-0 border-t border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#162032] px-4 py-3 space-y-2.5"
          >
            {/* Compact Loyalty Card & Points Panel */}
            {loyaltySettings?.loyalty_enabled !== false && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-900/50 px-3 py-2 space-y-1.5">
                {!loyaltyCustomer ? (
                  <div className="flex items-center gap-1.5">
                    <CreditCard className="h-4 w-4 text-emerald-700 shrink-0" />
                    <input
                      type="text"
                      value={loyaltyQuery}
                      onChange={(e) => setLoyaltyQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleLoyaltyLookup();
                        }
                      }}
                      placeholder={t.loyalty.posCardPlaceholder}
                      className="flex-1 min-w-0 rounded-md border border-[#D8E3F1] bg-white px-2.5 py-1 text-xs focus:border-emerald-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={loyaltyLookupLoading || !loyaltyQuery.trim()}
                      onClick={() => void handleLoyaltyLookup()}
                      className="rounded-md bg-[#102D55] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#174A83] disabled:opacity-40 whitespace-nowrap"
                    >
                      {t.loyalty.posFindCustomer}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Award className="h-4 w-4 text-emerald-700 shrink-0" />
                        <span className="font-bold text-[#102D55] truncate">
                          {loyaltyCustomer.full_name}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500 hidden sm:inline">
                          {loyaltyCustomer.card_number}
                        </span>
                        <span className="rounded bg-emerald-100 border border-emerald-200 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-emerald-800 whitespace-nowrap">
                          {loyaltyCustomer.points_balance} {t.loyalty.points}
                        </span>
                        {!loyaltyCustomer.is_active && (
                          <span className="rounded bg-red-100 border border-red-200 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                            {t.loyalty.inactive}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={clearLoyaltySelection}
                        className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        title={t.loyalty.posClearCustomer}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {loyaltyCustomer.is_active === 1 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                          <span>
                            {t.loyalty.posEligibleAmount}:{' '}
                            <strong className="font-mono text-slate-800">
                              {formatDZD(eligibleSubtotalCents, lang, currency)}
                            </strong>
                          </span>
                          {loyaltySettings?.loyalty_allow_earn && (
                            <span className="text-emerald-700 font-semibold">
                              {t.loyalty.posEstimatedEarn}:{' '}
                              <strong className="font-mono">+{estimatedEarnedPoints}</strong>
                            </span>
                          )}
                        </div>

                        {loyaltySettings?.loyalty_allow_redeem && loyaltyCustomer.points_balance > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {loyaltyRewards.length > 0 && (
                              <select
                                value={selectedRewardId ?? ''}
                                onChange={(e) => {
                                  const next = e.target.value ? Number(e.target.value) : null;
                                  setSelectedRewardId(next);
                                  if (next !== null) setRedeemPointsInput('');
                                }}
                                className="rounded-md border border-[#D8E3F1] bg-white px-1.5 py-0.5 text-[11px] text-slate-800 max-w-[165px]"
                              >
                                <option value="">{t.loyalty.posNoReward}</option>
                                {loyaltyRewards.map((r) => {
                                  const canAfford = loyaltyCustomer.points_balance >= r.points_cost;
                                  return (
                                    <option key={r.id} value={r.id} disabled={!canAfford}>
                                      {(lang === 'ar' ? r.name_ar : r.name_fr)} ({r.points_cost}{' '}
                                      {t.loyalty.points} → -{formatDZD(r.discount_cents, lang, currency)})
                                    </option>
                                  );
                                })}
                              </select>
                            )}

                            {(loyaltySettings.loyalty_point_value_cents ?? 0) > 0 ? (
                              <input
                                type="text"
                                inputMode="numeric"
                                disabled={selectedRewardId !== null}
                                value={redeemPointsInput}
                                onChange={(e) =>
                                  setRedeemPointsInput(e.target.value.replace(/[^\d]/g, ''))
                                }
                                placeholder={t.loyalty.posPointsToUse}
                                className="w-24 rounded-md border border-[#D8E3F1] bg-white px-2 py-0.5 font-mono text-[11px] text-slate-800 disabled:bg-slate-100"
                              />
                            ) : (
                              loyaltyRewards.length === 0 && (
                                <span className="text-[10px] text-amber-700">
                                  {t.loyalty.posPointValueUnset}
                                </span>
                              )
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {loyaltyDiscountCents > 0 && (
                      <div className="flex items-center justify-between border-t border-slate-200 pt-1 text-[11px]">
                        <span className="text-slate-500">
                          {t.loyalty.posSubtotal}:{' '}
                          <span className="font-mono font-semibold text-slate-700">
                            {formatDZD(cartTotalCents, lang, currency)}
                          </span>
                        </span>
                        <span className="font-bold text-emerald-700">
                          {t.loyalty.posDiscountApplied} (-{effectiveRedeemPoints} {t.loyalty.points}):{' '}
                          <span className="font-mono">
                            -{formatDZD(loyaltyDiscountCents, lang, currency)}
                          </span>
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {cartPromoSavingsCents > 0 && (
              <div className="flex items-center justify-between px-1 text-xs font-bold text-emerald-700">
                <span>{t.discounts.posPromoSavings}</span>
                <span className="font-mono tabular-nums">
                  -{formatDZD(cartPromoSavingsCents, lang, currency)}
                </span>
              </div>
            )}

            {/* Very Large, Prominent Green Grand Total Banner (Alone) */}
            <div className="rounded-xl bg-gradient-to-r from-[#00875A] to-[#059669] px-5 py-3.5 flex items-center justify-between gap-3 text-white shadow-md shadow-emerald-900/15">
              <span className="text-base xl:text-lg font-bold uppercase tracking-wider text-emerald-50">
                {t.total}
              </span>
              <span className="font-mono text-3xl sm:text-4xl xl:text-[42px] font-black tracking-tight text-white tabular-nums leading-none">
                {formatDZD(payableTotalCents, lang, currency)}
              </span>
            </div>

            {/* Exactly 3 Action Buttons Under the Total in One Horizontal Row with [F] Function Badges */}
            <div className="grid grid-cols-3 gap-2">
              {/* Button 1: Sell with Print [F9] */}
              <button
                type="button"
                title={t.pos.sellWithPrint}
                disabled={cart.length === 0 || !activeCashSession || submittingSale || Boolean(unregisteredBarcode)}
                onClick={() => executeSale(true, payableTotalCents, false)}
                className="h-11 inline-flex items-center justify-center gap-1.5 rounded-xl bg-violet-700 px-2.5 text-xs sm:text-[13px] font-bold text-white hover:bg-violet-800 active:scale-[0.985] disabled:opacity-45 transition-all shadow-xs whitespace-nowrap cursor-pointer"
              >
                <Printer className="h-4 w-4 shrink-0" />
                <span className="truncate">{t.pos.sellWithPrintLabel}</span>
                <span className="rounded bg-white/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white shrink-0">
                  F9
                </span>
              </button>

              {/* Button 2: Sell without Print [F8] */}
              <button
                type="button"
                title={t.pos.sellWithoutPrint}
                disabled={cart.length === 0 || !activeCashSession || submittingSale || Boolean(unregisteredBarcode)}
                onClick={() => executeSale(false, payableTotalCents, true)}
                className="h-11 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#174A83] px-2.5 text-xs sm:text-[13px] font-bold text-white hover:bg-[#102D55] active:scale-[0.985] disabled:opacity-45 transition-all shadow-xs whitespace-nowrap cursor-pointer"
              >
                <Banknote className="h-4 w-4 shrink-0" />
                <span className="truncate">{t.pos.sellWithoutPrintLabel}</span>
                <span className="rounded bg-white/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white shrink-0">
                  F8
                </span>
              </button>

              {/* Button 3: Annuler / Cancel [F4] */}
              <button
                type="button"
                title={`${t.pos.cancelInvoice} [F4]`}
                disabled={cart.length === 0 || Boolean(unregisteredBarcode)}
                onClick={handleClearCart}
                className="h-11 inline-flex items-center justify-center gap-1.5 rounded-xl bg-red-600 px-2.5 text-xs sm:text-[13px] font-bold text-white hover:bg-red-700 active:scale-[0.985] disabled:opacity-40 transition-all shadow-xs whitespace-nowrap cursor-pointer"
              >
                <Trash2 className="h-4 w-4 shrink-0" />
                <span className="truncate">{t.pos.cancelInvoice}</span>
                <span className="rounded bg-white/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white shrink-0">
                  F4
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Waiting Queue Modal */}
      {showQueueModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-[1px] p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] shadow-2xl overflow-hidden my-6">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Clock className="h-5 w-5 text-[#174A83]" />
                <h3 className="text-base font-extrabold text-[#102D55]">
                  {t.pos.waitingQueue}
                </h3>
                <span className="rounded-md bg-[#102D55] px-2 py-0.5 font-mono text-xs font-bold text-white tabular-nums">
                  {heldInvoices.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowQueueModal(false);
                  searchInputRef.current?.focus();
                }}
                className="rounded-lg p-1 text-slate-500 hover:bg-white hover:text-[#102D55]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 max-h-[75vh] overflow-y-auto">
              {cart.length > 0 && heldInvoices.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-800">
                  {t.pos.autoHeldNotice}
                </div>
              )}

              {heldInvoices.length === 0 ? (
                <div className="py-12 flex flex-col items-center justify-center text-center gap-2 text-slate-400">
                  <Clock className="h-10 w-10 text-slate-300" />
                  <p className="text-sm font-medium">{t.pos.waitingQueueEmpty}</p>
                </div>
              ) : (
                heldInvoices.map((inv) => {
                  const summary = summarizeHeldInvoice(inv);
                  const heldTime = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-DZ' : 'fr-FR', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  }).format(new Date(inv.createdAt));

                  return (
                    <div
                      key={inv.id}
                      className="rounded-xl border border-[#B8CCE4] dark:border-slate-600 bg-slate-50/70 p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-lg bg-[#102D55] px-2.5 py-1 font-mono text-xs font-extrabold text-white">
                            {t.pos.invoiceTicket} #{inv.ticketNumber}
                          </span>
                          <span className="font-mono text-xs text-slate-500">{heldTime}</span>
                          <span className="rounded-md bg-[#EAF2FC] px-2 py-0.5 text-xs font-semibold text-[#174A83] tabular-nums">
                            {summary.linesCount} {t.pos.articlesCount} · {formatQty(summary.unitsCount)} {t.qty}
                          </span>
                        </div>
                        <div className="font-mono text-base font-black text-[#00875A] tabular-nums">
                          {formatDZD(summary.totalCents, lang, currency)}
                        </div>
                      </div>

                      <input
                        type="text"
                        value={inv.label}
                        onChange={(e) =>
                          setHeldInvoices((prev) =>
                            updateHeldInvoiceLabel(prev, inv.id, e.target.value)
                          )
                        }
                        placeholder={t.pos.customerNotePlaceholder}
                        className="w-full rounded-lg bg-white px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400"
                      />

                      <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 max-h-40 overflow-y-auto">
                        {inv.items.map((line) => {
                          const pricing = calculateEffectiveLinePricing(line.product, line.qty, nowTick, currency);
                          return (
                            <div
                              key={line.key}
                              className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="font-medium text-slate-800 truncate">
                                {lang === 'ar' ? line.product.name_ar : line.product.name_fr}
                              </span>
                              <span className="shrink-0 flex items-center gap-3 font-mono tabular-nums">
                                <span className="text-slate-500">×{formatQty(line.qty)}</span>
                                <span className="font-semibold text-[#102D55]">
                                  {formatDZD(pricing.lineTotalCents, lang, currency)}
                                </span>
                              </span>
                            </div>
                          );
                        })}
                      </div>

                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => handleDeleteHeldInvoice(inv)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{t.pos.deleteHeldInvoice}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleResumeHeldInvoice(inv.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#00875A] px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                        >
                          <Play className="h-3.5 w-3.5" />
                          <span>{t.pos.resumeInvoice}</span>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Unregistered Barcode Blocking Modal */}
      {unregisteredBarcode && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/65 backdrop-blur-[2px] p-4"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="unregistered-barcode-title"
          aria-describedby="unregistered-barcode-desc"
        >
          <div className="w-full max-w-md rounded-2xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-[#162032] shadow-2xl overflow-hidden">
            <div className="p-6 text-center space-y-4">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-red-100 text-red-600 dark:bg-red-950/70 dark:text-red-400">
                <AlertTriangle className="h-7 w-7" />
              </div>

              <div className="space-y-2">
                <h3
                  id="unregistered-barcode-title"
                  className="text-lg font-extrabold text-slate-900 dark:text-slate-100"
                >
                  {t.pos.barcodeNotFoundTitle}
                </h3>
                <p
                  id="unregistered-barcode-desc"
                  className="text-sm text-slate-600 dark:text-slate-300"
                >
                  {t.pos.barcodeNotFound}
                </p>
              </div>

              <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 px-4 py-2">
                <Barcode className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
                <span
                  dir="ltr"
                  className="font-mono text-base font-extrabold tracking-wider text-slate-900 dark:text-slate-100 tabular-nums select-all"
                >
                  {unregisteredBarcode}
                </span>
              </div>

              <div className={`grid gap-2.5 pt-1 ${canAddProduct ? 'grid-cols-2' : 'grid-cols-1'}`}>
                <button
                  type="button"
                  onClick={handleDismissUnregisteredBarcode}
                  className="h-11 inline-flex items-center justify-center rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600 px-4 text-sm font-bold text-white transition-colors cursor-pointer"
                >
                  {t.pos.barcodeModalOk}
                </button>
                {canAddProduct && (
                  <button
                    type="button"
                    onClick={handleAddProductFromBarcodeModal}
                    className="h-11 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#174A83] hover:bg-[#102D55] dark:bg-sky-600 dark:hover:bg-sky-500 px-4 text-sm font-bold text-white transition-colors cursor-pointer"
                  >
                    <Plus className="h-4 w-4 shrink-0" />
                    <span>{t.pos.addProductFromBarcode}</span>
                  </button>
                )}
              </div>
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
