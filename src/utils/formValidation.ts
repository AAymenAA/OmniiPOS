import type { Translations } from '../i18n/translations';
import type { Product } from '../types/omnipos';
import { centsToInput } from './format';

export interface ProductFormState {
  name_fr: string;
  name_ar: string;
  category_id: string;
  description: string;
  unit_barcode: string;
  extra_barcodes: string[];
  purchase_price: string;
  unit_selling_price: string;
  has_pack: boolean;
  pack_barcode: string;
  pack_selling_price: string;
  units_per_pack: string;
  min_stock_qty: string;
  initial_stock_qty: string;
  allow_decimal: boolean;
  expiration_date: string;
  is_active: boolean;
  is_favorite: boolean;
  loyalty_enabled: boolean;
}

export function createEmptyProductForm(): ProductFormState {
  return {
    name_fr: '',
    name_ar: '',
    category_id: '',
    description: '',
    unit_barcode: '',
    extra_barcodes: [],
    purchase_price: '',
    unit_selling_price: '',
    has_pack: false,
    pack_barcode: '',
    pack_selling_price: '',
    units_per_pack: '',
    min_stock_qty: '',
    initial_stock_qty: '',
    allow_decimal: false,
    expiration_date: '',
    is_active: true,
    is_favorite: false,
    loyalty_enabled: true,
  };
}

export function createEditProductForm(p: Product): ProductFormState {
  return {
    name_fr: p.name_fr,
    name_ar: p.name_ar,
    category_id: p.category_id ? String(p.category_id) : '',
    description: p.description || '',
    unit_barcode: p.unit_barcode || '',
    extra_barcodes: p.extra_barcodes ? [...p.extra_barcodes] : [],
    purchase_price: centsToInput(p.purchase_price_cents),
    unit_selling_price: centsToInput(p.unit_selling_price_cents),
    has_pack: Boolean(p.has_pack),
    pack_barcode: p.pack_barcode || '',
    pack_selling_price: centsToInput(p.pack_selling_price_cents),
    units_per_pack: p.has_pack ? String(p.units_per_pack || '') : p.units_per_pack > 1 ? String(p.units_per_pack) : '',
    min_stock_qty:
      p.min_stock_qty !== null && p.min_stock_qty !== undefined ? String(p.min_stock_qty) : '',
    initial_stock_qty: '',
    allow_decimal: Boolean(p.allow_decimal),
    expiration_date: p.expiration_date || '',
    is_active: Boolean(p.is_active),
    is_favorite: Boolean(p.is_favorite),
    loyalty_enabled: p.loyalty_enabled === 0 ? false : true,
  };
}

export function validateProductForm(
  form: ProductFormState,
  options: { isEditing: boolean; canEditPrice: boolean },
  t: Translations
): string | null {
  if (!form.name_fr.trim()) {
    return `${t.validation.requiredField}: ${t.prod.nameFr}`;
  }
  const shouldValidatePrices = !options.isEditing || options.canEditPrice;
  if (shouldValidatePrices) {
    if (form.purchase_price.trim() === '') {
      return `${t.validation.requiredField}: ${t.prod.purchasePrice}`;
    }
    const purchaseNum = Number.parseFloat(form.purchase_price.replace(',', '.'));
    if (Number.isNaN(purchaseNum) || purchaseNum < 0) {
      return `${t.prod.purchasePrice}: ${t.validation.mustBeNonNegative}`;
    }

    if (form.unit_selling_price.trim() === '') {
      return `${t.validation.requiredField}: ${t.prod.sellingPrice}`;
    }
    const sellingNum = Number.parseFloat(form.unit_selling_price.replace(',', '.'));
    if (Number.isNaN(sellingNum) || sellingNum < 0) {
      return `${t.prod.sellingPrice}: ${t.validation.mustBeNonNegative}`;
    }
  }

  if (form.min_stock_qty.trim() === '') {
    return `${t.validation.requiredField}: ${t.prod.minStock}`;
  }
  const minStock = Number.parseFloat(form.min_stock_qty.replace(',', '.'));
  if (Number.isNaN(minStock) || minStock < 0) {
    return `${t.prod.minStock}: ${t.validation.mustBeNonNegative}`;
  }

  if (!options.isEditing && form.initial_stock_qty.trim() !== '') {
    const initialStock = Number.parseFloat(form.initial_stock_qty.replace(',', '.'));
    if (Number.isNaN(initialStock) || initialStock < 0) {
      return `${t.prod.initialStock}: ${t.validation.mustBeNonNegative}`;
    }
  }

  if (form.has_pack) {
    if (form.units_per_pack.trim() === '') {
      return `${t.validation.requiredField}: ${t.prod.unitsPerPack}`;
    }
    const unitsPerPack = Number.parseInt(form.units_per_pack, 10);
    if (Number.isNaN(unitsPerPack) || unitsPerPack < 2) {
      return `${t.prod.unitsPerPack} >= 2`;
    }
    if (shouldValidatePrices) {
      if (form.pack_selling_price.trim() === '') {
        return `${t.validation.requiredField}: ${t.prod.packSellingPrice}`;
      }
      const packPriceNum = Number.parseFloat(form.pack_selling_price.replace(',', '.'));
      if (Number.isNaN(packPriceNum) || packPriceNum < 0) {
        return `${t.prod.packSellingPrice}: ${t.validation.mustBeNonNegative}`;
      }
    }
  }

  return null;
}

export function validateRequiredText(value: string, label: string, t: Translations): string | null {
  if (!value.trim()) {
    return `${t.validation.requiredField}: ${label}`;
  }
  return null;
}

export function validateNumericInput(
  raw: string,
  label: string,
  t: Translations,
  options: { required?: boolean; min?: number; strictPositive?: boolean } = {}
): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return options.required ? `${t.validation.requiredField}: ${label}` : null;
  }
  const parsed = Number.parseFloat(trimmed.replace(',', '.'));
  if (Number.isNaN(parsed)) {
    return `${label}: ${t.validation.invalidNumber}`;
  }
  if (options.strictPositive && parsed <= 0) {
    return `${label}: ${t.validation.mustBePositive}`;
  }
  if (options.min !== undefined && parsed < options.min) {
    return `${label}: ${t.validation.mustBeNonNegative}`;
  }
  return null;
}
