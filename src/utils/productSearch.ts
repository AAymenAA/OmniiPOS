import type { Product } from '../types/omnipos';

export function productMatchesBarcode(product: Product, query: string): boolean {
  const bq = query.trim().toLowerCase();
  if (!bq) return false;
  return Boolean(
    (product.unit_barcode && product.unit_barcode.toLowerCase().includes(bq)) ||
      (product.pack_barcode && product.pack_barcode.toLowerCase().includes(bq)) ||
      product.extra_barcodes?.some((b) => b.toLowerCase().includes(bq))
  );
}

export function productHasExactBarcode(product: Product, query: string): boolean {
  const bq = query.trim().toLowerCase();
  if (!bq) return false;
  return Boolean(
    product.unit_barcode?.toLowerCase() === bq ||
      product.pack_barcode?.toLowerCase() === bq ||
      product.extra_barcodes?.some((b) => b.toLowerCase() === bq)
  );
}

export interface BarcodeLookupTransition {
  committedBarcode: string;
  inputValue: string;
  found: boolean;
}

export function resolveBarcodeLookupTransition(
  products: Product[],
  rawCode: string
): BarcodeLookupTransition {
  const code = rawCode.trim();
  if (!code) {
    return { committedBarcode: '', inputValue: '', found: false };
  }
  const found = products.some((p) => productMatchesBarcode(p, code));
  return {
    committedBarcode: code,
    inputValue: '',
    found,
  };
}

export function shouldTreatTextSearchEnterAsBarcode(products: Product[], rawSearch: string): boolean {
  const q = rawSearch.trim();
  if (!q) return false;
  if (products.some((p) => productHasExactBarcode(p, q))) {
    return true;
  }
  return /^\d{6,}$/.test(q);
}
