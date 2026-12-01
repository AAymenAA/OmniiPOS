export type CsvRowWarning =
  | 'missing_name'
  | 'negative_stock'
  | 'price_below_cost'
  | 'extreme_price'
  | 'invalid_price'
  | 'duplicate_barcode_in_file';

export interface ParsedCsvProductRow {
  rowNumber: number;
  codeart: string;
  name_fr: string;
  name_ar: string;
  unit_barcode: string | null;
  reference: string;
  purchase_price_cents: number;
  unit_selling_price_cents: number;
  family: string;
  brand: string;
  sales_unit: string;
  stock_quantity: number;
  min_stock_qty: number | null;
  pack_barcode: string | null;
  pack_selling_price_cents: number | null;
  units_per_pack: number | null;
  description: string | null;
  allow_decimal: boolean;
  warnings: CsvRowWarning[];
}

export interface ParsedCsvResult {
  headers: string[];
  delimiter: ',' | ';' | '\t';
  rows: ParsedCsvProductRow[];
  totalRows: number;
  warningSummary: Record<CsvRowWarning, number>;
}

function detectDelimiter(text: string): ',' | ';' | '\t' {
  let inQuotes = false;
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes) {
      if (ch === '\n' || ch === '\r') break;
      if (ch === ',') commas++;
      else if (ch === ';') semis++;
      else if (ch === '\t') tabs++;
    }
  }
  if (semis > commas && semis >= tabs) return ';';
  if (tabs > commas && tabs > semis) return '\t';
  return ',';
}

export function parseCsvRows(rawText: string): { delimiter: ',' | ';' | '\t'; records: string[][] } {
  const clean = rawText.replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(clean);
  const records: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];

    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      currentRow.push(currentField);
      records.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      records.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    records.push(currentRow);
  }

  // Filter completely blank rows
  const nonEmpty = records.filter((r) => r.some((cell) => cell.trim() !== ''));
  return { delimiter, records: nonEmpty };
}

function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/^\uFEFF/, '')
    .replace(/[\s\-./]+/g, '_');
}

function cleanText(val: string | undefined): string {
  if (!val) return '';
  return val
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function parseCsvNumber(raw: string | undefined): { value: number | null; invalid: boolean } {
  if (!raw) return { value: null, invalid: false };
  const trimmed = raw.trim().replace(/\s+/g, '');
  if (!trimmed) return { value: null, invalid: false };
  // Handle European comma decimal when no dot is present
  const normalized = !trimmed.includes('.') && trimmed.includes(',') ? trimmed.replace(',', '.') : trimmed;
  const num = Number(normalized);
  if (!Number.isFinite(num)) return { value: null, invalid: true };
  return { value: num, invalid: false };
}

function roundQty3(qty: number): number {
  return Math.round(qty * 1000) / 1000;
}

const DECIMAL_UNITS = new Set(['kg', 'g', 'gr', 'l', 'litre', 'liter', 'ml', 'vrac', 'm']);

export function parseProductCsv(rawText: string): ParsedCsvResult {
  const { delimiter, records } = parseCsvRows(rawText);
  const emptySummary: Record<CsvRowWarning, number> = {
    missing_name: 0,
    negative_stock: 0,
    price_below_cost: 0,
    extreme_price: 0,
    invalid_price: 0,
    duplicate_barcode_in_file: 0,
  };

  if (records.length === 0) {
    return { headers: [], delimiter, rows: [], totalRows: 0, warningSummary: emptySummary };
  }

  const rawHeaders = records[0];
  const headers = rawHeaders.map(normalizeHeader);
  const idxOf = (...aliases: string[]) => {
    for (const a of aliases) {
      const idx = headers.indexOf(a);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const col = {
    codeart: idxOf('codeart', 'code_art', 'code', 'sku', 'article_code'),
    designation: idxOf('designation', 'name_fr', 'name', 'product_name', 'libelle', 'nom', 'article'),
    nameAr: idxOf('name_ar', 'designation_ar', 'arabic_name', 'nom_ar'),
    barcode: idxOf('barcode', 'unit_barcode', 'code_barre', 'code_barres', 'ean', 'gtin'),
    reference: idxOf('reference', 'ref'),
    purchasePrice: idxOf('purchase_price', 'cost_price', 'cost', 'prix_achat', 'purchase_price_dzd', 'pa'),
    salePrice: idxOf('sale_price', 'selling_price', 'unit_selling_price', 'price', 'prix_vente', 'pv'),
    family: idxOf('family', 'famille', 'category', 'categorie', 'category_name'),
    brand: idxOf('brand', 'marque'),
    salesUnit: idxOf('sales_unit', 'unit', 'unite', 'uom'),
    stockQty: idxOf('stock_quantity', 'stock_qty', 'stock', 'qty', 'quantite', 'qte'),
    availableQty: idxOf('available_quantity', 'available_qty', 'qte_disponible'),
    minStock: idxOf('min_stock_qty', 'min_stock', 'stock_min'),
    packBarcode: idxOf('pack_barcode', 'barcode_pack'),
    packSellingPrice: idxOf('pack_selling_price', 'pack_price', 'prix_pack'),
    unitsPerPack: idxOf('units_per_pack', 'pack_qty', 'colisage'),
  };

  const seenBarcodes = new Set<string>();
  const rows: ParsedCsvProductRow[] = [];

  for (let r = 1; r < records.length; r++) {
    const rec = records[r];
    const get = (i: number) => (i >= 0 && i < rec.length ? rec[i] : '');

    const codeart = cleanText(get(col.codeart));
    const designation = cleanText(get(col.designation));
    const explicitAr = cleanText(get(col.nameAr));
    const nameFr = designation || explicitAr;
    const nameAr = explicitAr || designation;

    const rawBarcode = cleanText(get(col.barcode));
    const unitBarcode = rawBarcode ? rawBarcode : null;
    const reference = cleanText(get(col.reference));
    const family = cleanText(get(col.family));
    const brand = cleanText(get(col.brand));
    const salesUnit = cleanText(get(col.salesUnit));

    const warnings: CsvRowWarning[] = [];

    if (!nameFr) {
      warnings.push('missing_name');
    }

    if (unitBarcode) {
      if (seenBarcodes.has(unitBarcode)) {
        warnings.push('duplicate_barcode_in_file');
      } else {
        seenBarcodes.add(unitBarcode);
      }
    }

    const parsedPurchase = parseCsvNumber(get(col.purchasePrice));
    const parsedSale = parseCsvNumber(get(col.salePrice));
    if (parsedPurchase.invalid || parsedSale.invalid) {
      warnings.push('invalid_price');
    }

    const purchaseDzd = parsedPurchase.value !== null && parsedPurchase.value >= 0 ? parsedPurchase.value : 0;
    const saleDzd = parsedSale.value !== null && parsedSale.value >= 0 ? parsedSale.value : 0;
    if ((parsedPurchase.value !== null && parsedPurchase.value < 0) || (parsedSale.value !== null && parsedSale.value < 0)) {
      warnings.push('invalid_price');
    }

    const purchasePriceCents = Math.round(purchaseDzd * 100);
    const salePriceCents = Math.round(saleDzd * 100);

    if (purchasePriceCents > 100_000_000 || salePriceCents > 100_000_000) {
      warnings.push('extreme_price');
    }
    if (salePriceCents > 0 && purchasePriceCents > salePriceCents) {
      warnings.push('price_below_cost');
    }

    const parsedStock = parseCsvNumber(get(col.stockQty));
    const parsedAvailable = parsedStock.value === null ? parseCsvNumber(get(col.availableQty)) : { value: null, invalid: false };
    const stockRaw = parsedStock.value !== null ? parsedStock.value : (parsedAvailable.value ?? 0);
    const stockQuantity = roundQty3(stockRaw);

    if (stockQuantity < 0) {
      warnings.push('negative_stock');
    }

    const parsedMinStock = parseCsvNumber(get(col.minStock));
    const minStockQty =
      parsedMinStock.value !== null && parsedMinStock.value >= 0 ? roundQty3(parsedMinStock.value) : null;

    const rawPackBarcode = cleanText(get(col.packBarcode));
    const packBarcode = rawPackBarcode || null;
    const parsedPackPrice = parseCsvNumber(get(col.packSellingPrice));
    const packSellingPriceCents =
      parsedPackPrice.value !== null && parsedPackPrice.value >= 0 ? Math.round(parsedPackPrice.value * 100) : null;
    const parsedUnitsPerPack = parseCsvNumber(get(col.unitsPerPack));
    const unitsPerPack =
      parsedUnitsPerPack.value !== null && parsedUnitsPerPack.value >= 2
        ? Math.floor(parsedUnitsPerPack.value)
        : null;

    const allowDecimal =
      !Number.isInteger(Math.abs(stockQuantity)) ||
      (salesUnit !== '' && DECIMAL_UNITS.has(salesUnit.toLowerCase())) ||
      /\bvrac\b/i.test(nameFr);

    const descParts: string[] = [];
    if (codeart) descParts.push(`Code: ${codeart}`);
    if (reference) descParts.push(`Ref: ${reference}`);
    if (brand) descParts.push(`Marque: ${brand}`);
    if (salesUnit) descParts.push(`Unité: ${salesUnit}`);
    const description = descParts.length > 0 ? descParts.join(' · ') : null;

    for (const w of warnings) {
      emptySummary[w]++;
    }

    rows.push({
      rowNumber: r,
      codeart,
      name_fr: nameFr,
      name_ar: nameAr,
      unit_barcode: unitBarcode,
      reference,
      purchase_price_cents: purchasePriceCents,
      unit_selling_price_cents: salePriceCents,
      family,
      brand,
      sales_unit: salesUnit,
      stock_quantity: stockQuantity,
      min_stock_qty: minStockQty,
      pack_barcode: packBarcode,
      pack_selling_price_cents: packSellingPriceCents,
      units_per_pack: unitsPerPack,
      description,
      allow_decimal: allowDecimal,
      warnings,
    });
  }

  return {
    headers: rawHeaders.map((h) => h.trim()),
    delimiter,
    rows,
    totalRows: rows.length,
    warningSummary: emptySummary,
  };
}

export function generateSampleCsvTemplate(): string {
  const lines = [
    'codeart,designation,barcode,reference,purchase_price,sale_price,family,brand,sales_unit,vat_rate,stock_quantity,available_quantity',
    '00001,DANETTE DANONE CHOCOLAT,6130646000745,,31.5,35,Produits Laitiers,Danone,,0,24,24',
    '00002,HUILE FLEURIAL 5L,6130112000112,,580,650,Epicerie,Cevital,,0,12,12',
  ];
  return '\uFEFF' + lines.join('\r\n');
}
