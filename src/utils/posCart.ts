import type { Product } from '../types/omnipos';

export interface PosCartLine {
  key: string;
  product: Product;
  isPack: boolean;
  qty: number;
  unitPriceCents: number;
  barcodeScanned: string | null;
}

export interface TieredLinePricing {
  qty: number;
  packsCount: number;
  remainderUnits: number;
  unitsPerPack: number;
  unitPriceCents: number;
  packPriceCents: number;
  lineTotalCents: number;
  hasPackPricing: boolean;
}

export function calculateTieredLinePricing(
  product: Pick<
    Product,
    'has_pack' | 'units_per_pack' | 'unit_selling_price_cents' | 'pack_selling_price_cents'
  >,
  qty: number
): TieredLinePricing {
  const cleanQty = Math.max(0, Math.round(qty * 1000) / 1000);
  const unitPriceCents = product.unit_selling_price_cents;

  if (product.has_pack && product.units_per_pack >= 2) {
    const unitsPerPack = product.units_per_pack;
    const packPriceCents = Number(
      product.pack_selling_price_cents ?? unitPriceCents * unitsPerPack
    );
    const packsCount = Math.floor((cleanQty + 1e-9) / unitsPerPack);
    const remainderUnits = Math.max(
      0,
      Math.round((cleanQty - packsCount * unitsPerPack) * 1000) / 1000
    );
    const lineTotalCents =
      packsCount * packPriceCents + Math.round(remainderUnits * unitPriceCents);

    return {
      qty: cleanQty,
      packsCount,
      remainderUnits,
      unitsPerPack,
      unitPriceCents,
      packPriceCents,
      lineTotalCents,
      hasPackPricing: packsCount > 0,
    };
  }

  return {
    qty: cleanQty,
    packsCount: 0,
    remainderUnits: cleanQty,
    unitsPerPack: 1,
    unitPriceCents,
    packPriceCents: unitPriceCents,
    lineTotalCents: Math.round(cleanQty * unitPriceCents),
    hasPackPricing: false,
  };
}

export function parseDiscountTimestampMs(raw?: string | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Support 'YYYY-MM-DD', 'YYYY-MM-DD HH:MM:SS', 'YYYY-MM-DDTHH:MM', ISO UTC
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number);
    return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  }
  const normalized = trimmed.replace(' ', 'T');
  const parsed = new Date(normalized).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

export function getProductDiscountStatus(
  discount: {
    is_active: number;
    starts_at: string;
    ends_at: string | null;
    max_quantity: number | null;
    used_quantity: number;
  },
  nowMs = Date.now()
): 'active' | 'scheduled' | 'expired' | 'exhausted' | 'paused' {
  if (Number(discount.is_active) !== 1) return 'paused';
  if (
    discount.max_quantity !== null &&
    discount.max_quantity !== undefined &&
    Number(discount.max_quantity) > 0 &&
    Number(discount.used_quantity) + 1e-9 >= Number(discount.max_quantity)
  ) {
    return 'exhausted';
  }
  const startMs = parseDiscountTimestampMs(discount.starts_at);
  if (startMs !== null && nowMs < startMs) return 'scheduled';
  if (discount.ends_at) {
    const endMs = parseDiscountTimestampMs(discount.ends_at);
    if (endMs !== null && nowMs > endMs) return 'expired';
  }
  return 'active';
}

export function computeDiscountedUnitPriceCents(
  normalUnitPriceCents: number,
  discount: { discount_type: 'percentage' | 'fixed_amount'; discount_value: number }
): { discountedUnitPriceCents: number; discountPerUnitCents: number } {
  const base = Math.max(0, Math.round(Number(normalUnitPriceCents || 0)));
  const val = Number(discount.discount_value || 0);
  if (val <= 0 || base <= 0) {
    return { discountedUnitPriceCents: base, discountPerUnitCents: 0 };
  }
  let discountPerUnit = 0;
  if (discount.discount_type === 'percentage') {
    const pct = Math.min(100, Math.max(0, val));
    discountPerUnit = Math.round(base * (pct / 100));
  } else {
    discountPerUnit = Math.round(val);
  }
  discountPerUnit = Math.min(base, Math.max(0, discountPerUnit));
  return {
    discountedUnitPriceCents: Math.max(0, base - discountPerUnit),
    discountPerUnitCents: discountPerUnit,
  };
}

export function formatDiscountLabel(discount: {
  discount_type: 'percentage' | 'fixed_amount';
  discount_value: number;
}, currency = 'DZD'): string {
  if (discount.discount_type === 'percentage') {
    const pct = Number(discount.discount_value || 0);
    return `-${Number.isInteger(pct) ? pct : pct.toFixed(1).replace(/\.0$/, '')}%`;
  }
  const dzd = Number(discount.discount_value || 0) / 100;
  return `-${Number.isInteger(dzd) ? dzd : dzd.toFixed(2).replace(/\.?0+$/, '')} ${currency}`;
}

export interface EffectiveLinePricing extends TieredLinePricing {
  originalLineTotalCents: number;
  effectiveUnitPriceCents: number;
  discountAmountCents: number;
  discountedQty: number;
  regularQty: number;
  remainingPromoQtyAfterLine: number | null;
  discountId: number | null;
  discountLabel: string | null;
  hasActiveDiscount: boolean;
}

export function calculateEffectiveLinePricing(
  product: Pick<
    Product,
    | 'has_pack'
    | 'units_per_pack'
    | 'unit_selling_price_cents'
    | 'pack_selling_price_cents'
    | 'active_discount'
  >,
  qty: number,
  nowMs = Date.now(),
  currency = 'DZD'
): EffectiveLinePricing {
  const base = calculateTieredLinePricing(product, qty);
  const disc = product.active_discount;
  if (!disc || base.qty <= 0 || getProductDiscountStatus(disc, nowMs) !== 'active') {
    return {
      ...base,
      originalLineTotalCents: base.lineTotalCents,
      effectiveUnitPriceCents: base.unitPriceCents,
      discountAmountCents: 0,
      discountedQty: 0,
      regularQty: base.qty,
      remainingPromoQtyAfterLine: null,
      discountId: null,
      discountLabel: null,
      hasActiveDiscount: false,
    };
  }

  const maxQty =
    disc.max_quantity !== null && disc.max_quantity !== undefined && Number(disc.max_quantity) > 0
      ? Number(disc.max_quantity)
      : null;
  const remainingBefore =
    maxQty !== null ? Math.max(0, Math.round((maxQty - Number(disc.used_quantity || 0)) * 1000) / 1000) : null;
  const eligibleQty =
    remainingBefore !== null ? Math.min(base.qty, remainingBefore) : base.qty;
  const regularQty = Math.max(0, Math.round((base.qty - eligibleQty) * 1000) / 1000);

  if (eligibleQty <= 0) {
    return {
      ...base,
      originalLineTotalCents: base.lineTotalCents,
      effectiveUnitPriceCents: base.unitPriceCents,
      discountAmountCents: 0,
      discountedQty: 0,
      regularQty: base.qty,
      remainingPromoQtyAfterLine: 0,
      discountId: null,
      discountLabel: null,
      hasActiveDiscount: false,
    };
  }

  const { discountedUnitPriceCents } = computeDiscountedUnitPriceCents(base.unitPriceCents, disc);
  const promoLineTotalCents =
    Math.round(eligibleQty * discountedUnitPriceCents) +
    Math.round(regularQty * base.unitPriceCents);

  // Never charge MORE than tiered pack pricing when a product has both pack tier and promo
  if (promoLineTotalCents >= base.lineTotalCents) {
    return {
      ...base,
      originalLineTotalCents: base.lineTotalCents,
      effectiveUnitPriceCents: base.unitPriceCents,
      discountAmountCents: 0,
      discountedQty: 0,
      regularQty: base.qty,
      remainingPromoQtyAfterLine: remainingBefore,
      discountId: null,
      discountLabel: null,
      hasActiveDiscount: false,
    };
  }

  const discountAmountCents = base.lineTotalCents - promoLineTotalCents;
  return {
    ...base,
    lineTotalCents: promoLineTotalCents,
    originalLineTotalCents: base.lineTotalCents,
    effectiveUnitPriceCents: discountedUnitPriceCents,
    discountAmountCents,
    discountedQty: eligibleQty,
    regularQty,
    remainingPromoQtyAfterLine:
      remainingBefore !== null
        ? Math.max(0, Math.round((remainingBefore - eligibleQty) * 1000) / 1000)
        : null,
    discountId: disc.id,
    discountLabel: formatDiscountLabel(disc, currency),
    hasActiveDiscount: true,
    hasPackPricing: false,
  };
}

export interface ProductCategoryGroup {
  categoryKey: string;
  categoryId: number | null;
  categoryName: string;
  products: Product[];
}

export function groupNoBarcodeProductsByCategory(
  products: Product[],
  lang: 'fr' | 'ar',
  uncategorizedLabel: string
): ProductCategoryGroup[] {
  return groupProductsByCategory(
    products.filter(
      (p) => !p.unit_barcode && !p.pack_barcode && !(p.extra_barcodes && p.extra_barcodes.length > 0)
    ),
    lang,
    uncategorizedLabel
  );
}

export function groupProductsByCategory(
  products: Product[],
  lang: 'fr' | 'ar',
  uncategorizedLabel: string
): ProductCategoryGroup[] {
  const groupsMap = new Map<string, ProductCategoryGroup>();
  const locale = lang === 'ar' ? 'ar' : 'fr';

  for (const product of products) {
    const hasCat = product.category_id != null;
    const categoryKey = hasCat ? String(product.category_id) : 'uncategorized';
    const rawName = lang === 'ar'
      ? product.category_name_ar || product.category_name_fr
      : product.category_name_fr || product.category_name_ar;
    const categoryName = hasCat && rawName?.trim() ? rawName.trim() : uncategorizedLabel;

    let group = groupsMap.get(categoryKey);
    if (!group) {
      group = {
        categoryKey,
        categoryId: product.category_id ?? null,
        categoryName,
        products: [],
      };
      groupsMap.set(categoryKey, group);
    }
    group.products.push(product);
  }

  const groups = Array.from(groupsMap.values());
  for (const group of groups) {
    group.products.sort((a, b) => {
      const nameA = lang === 'ar' ? a.name_ar || a.name_fr : a.name_fr || a.name_ar;
      const nameB = lang === 'ar' ? b.name_ar || b.name_fr : b.name_fr || b.name_ar;
      return nameA.localeCompare(nameB, locale);
    });
  }

  groups.sort((a, b) => {
    if (a.categoryKey === 'uncategorized' && b.categoryKey !== 'uncategorized') return 1;
    if (b.categoryKey === 'uncategorized' && a.categoryKey !== 'uncategorized') return -1;
    return a.categoryName.localeCompare(b.categoryName, locale);
  });

  return groups;
}

export function getActiveCartStorageKey(userId?: number | null): string {
  return `omnipos:pos-active-cart:${userId ?? 'guest'}`;
}

function cloneCartLine(line: PosCartLine): PosCartLine {
  return {
    ...line,
    product: {
      ...line.product,
      extra_barcodes: line.product.extra_barcodes ? [...line.product.extra_barcodes] : undefined,
    },
  };
}

export function loadActiveCart(storageKey: string): PosCartLine[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is PosCartLine =>
          Boolean(entry) &&
          typeof entry.key === 'string' &&
          typeof entry.qty === 'number' &&
          Number.isFinite(entry.qty) &&
          entry.qty > 0 &&
          typeof entry.unitPriceCents === 'number' &&
          typeof entry.isPack === 'boolean' &&
          Boolean(entry.product) &&
          typeof entry.product.id === 'number'
      )
      .map(cloneCartLine);
  } catch {
    return [];
  }
}

export function saveActiveCart(storageKey: string, cart: PosCartLine[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (cart.length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(cart));
    }
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
}

export function reconcileCartWithProducts(
  cart: PosCartLine[],
  latestProducts: Product[]
): PosCartLine[] {
  if (cart.length === 0) return cart;
  const productMap = new Map<number, Product>();
  for (const p of latestProducts) {
    productMap.set(p.id, p);
  }
  const reconciled: PosCartLine[] = [];
  for (const line of cart) {
    const latest = productMap.get(line.product.id);
    if (!latest) continue;
    reconciled.push({
      ...line,
      unitPriceCents: latest.unit_selling_price_cents,
      product: {
        ...latest,
        extra_barcodes: latest.extra_barcodes ? [...latest.extra_barcodes] : undefined,
      },
    });
  }
  return reconciled;
}

export type PosSortMode = 'alpha' | 'price_asc' | 'price_desc' | 'stock_desc';
export type PosViewMode = 'grid' | 'list';

export interface PosCatalogPrefs {
  selectedCategories: string[];
  sortMode: PosSortMode;
  viewMode: PosViewMode;
}

const VALID_SORT_MODES = new Set<PosSortMode>(['alpha', 'price_asc', 'price_desc', 'stock_desc']);

export function getPosCatalogPrefsStorageKey(userId?: number | null): string {
  return `omnipos:pos-catalog-prefs:${userId ?? 'guest'}`;
}

function resolveStorage(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

export function loadPosCatalogPrefs(
  storageKey: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): PosCatalogPrefs {
  const targetStorage = resolveStorage(storage);
  const fallback: PosCatalogPrefs = {
    selectedCategories: [],
    sortMode: 'alpha',
    viewMode: 'grid',
  };
  if (!targetStorage) return fallback;
  try {
    const raw = targetStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PosCatalogPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;

    const seen = new Set<string>();
    const selectedCategories: string[] = [];
    if (Array.isArray(parsed.selectedCategories)) {
      for (const item of parsed.selectedCategories) {
        if (typeof item === 'string') {
          const trimmed = item.trim();
          if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            selectedCategories.push(trimmed);
          }
        }
      }
    }

    const sortMode: PosSortMode =
      typeof parsed.sortMode === 'string' && VALID_SORT_MODES.has(parsed.sortMode as PosSortMode)
        ? (parsed.sortMode as PosSortMode)
        : 'alpha';
    const viewMode: PosViewMode = parsed.viewMode === 'list' ? 'list' : 'grid';

    return { selectedCategories, sortMode, viewMode };
  } catch {
    return fallback;
  }
}

export function savePosCatalogPrefs(
  storageKey: string,
  prefs: PosCatalogPrefs,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): void {
  const targetStorage = resolveStorage(storage);
  if (!targetStorage) return;
  try {
    if (
      prefs.selectedCategories.length === 0 &&
      prefs.sortMode === 'alpha' &&
      prefs.viewMode === 'grid'
    ) {
      targetStorage.removeItem(storageKey);
    } else {
      targetStorage.setItem(storageKey, JSON.stringify(prefs));
    }
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
}
