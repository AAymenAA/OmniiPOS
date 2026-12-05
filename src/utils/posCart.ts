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
