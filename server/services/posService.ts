import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ApplicationSettings,
  CashSession,
  CsvImportError,
  CsvImportResult,
  ExpenseCategory,
  InventoryStockItem,
  InventoryStockSummary,
  PaginatedInventoryStock,
  PaginatedStockMovements,
  Product,
  ProductRequest,
  StockMovement,
  StockMovementType,
  User,
  UserRole,
} from '../../src/types/omnipos.ts';
import { parseProductCsv } from '../../src/utils/csvProducts.ts';
import { calculateTieredLinePricing } from '../../src/utils/posCart.ts';
import { createDatabase, runTransaction, verifyDatabaseIntegrity } from '../db.ts';
import { hashPassword, resolveSafeBackupPath, verifyPassword } from '../security.ts';

export class AppError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = 'BAD_REQUEST') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function roundQty(val: number): number {
  return Math.round(val * 1000) / 1000;
}

export function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatDateTag(dateStr?: string): string {
  const d = dateStr ? dateStr.slice(0, 10) : todayISO();
  return d.replace(/-/g, '');
}

function nextSequenceNumber(db: DatabaseSync, table: string, col: string, prefix: string): string {
  const tag = formatDateTag();
  const pattern = `${prefix}-${tag}-%`;
  const row = db
    .prepare(`SELECT ${col} as val FROM ${table} WHERE ${col} LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(pattern) as { val?: string } | undefined;

  let seq = 1;
  if (row?.val) {
    const parts = row.val.split('-');
    const lastNum = Number.parseInt(parts[parts.length - 1] || '0', 10);
    if (!Number.isNaN(lastNum)) seq = lastNum + 1;
  }
  return `${prefix}-${tag}-${String(seq).padStart(4, '0')}`;
}

export function logAudit(
  db: DatabaseSync,
  user: { id: number | null; username: string },
  action: string,
  entityType: string,
  entityId: string | number | null,
  details?: unknown
): void {
  db.prepare(
    `INSERT INTO audit_logs (user_id, username_snapshot, action, entity_type, entity_id, details_json)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    user.id,
    user.username,
    action,
    entityType,
    entityId != null ? String(entityId) : null,
    details !== undefined ? JSON.stringify(details) : null
  );
}

export function getSettings(db: DatabaseSync): ApplicationSettings {
  const rows = db.prepare('SELECT key, value FROM application_settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value;
  return map as unknown as ApplicationSettings;
}

export function updateSettings(
  db: DatabaseSync,
  actor: User,
  updates: Partial<ApplicationSettings>
): ApplicationSettings {
  const allowedKeys = new Set([
    'store_name',
    'store_address',
    'store_phone',
    'store_logo_url',
    'currency',
    'default_language',
    'receipt_paper_width',
    'receipt_footer_fr',
    'receipt_footer_ar',
    'allow_negative_stock',
    'costing_policy',
    'expiry_alert_days',
    'invoice_prefix',
    'return_prefix',
    'purchase_prefix',
    'auto_backup_enabled',
    'auto_backup_interval_hours',
    'github_repo',
    'github_branch',
    'github_installed_sha',
    'github_last_checked_at',
  ]);

  runTransaction(db, () => {
    const stmt = db.prepare(
      'INSERT INTO application_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    for (const [k, v] of Object.entries(updates)) {
      if (allowedKeys.has(k) && v !== undefined && v !== null) {
        stmt.run(k, String(v));
      }
    }
    logAudit(db, actor, 'UPDATE_SETTINGS', 'settings', 'global', updates);
  });

  return getSettings(db);
}

// ============================================================================
// AUTHENTICATION & USERS
// ============================================================================

export function getSetupStatus(db: DatabaseSync): { needsSetup: boolean; storeName: string } {
  const row = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
  const settings = getSettings(db);
  return {
    needsSetup: row.cnt === 0,
    storeName: settings.store_name || 'OmniPOS Market',
  };
}

export function bootstrapAdmin(
  db: DatabaseSync,
  input: {
    username: string;
    full_name: string;
    password: string;
    store_name?: string;
    default_language?: 'fr' | 'ar';
    seed_catalog?: boolean;
  }
): User {
  const username = input.username.trim();
  const fullName = input.full_name.trim();
  if (!username || username.length < 3) {
    throw new AppError(400, 'Username must be at least 3 characters');
  }
  if (!fullName) {
    throw new AppError(400, 'Full name is required');
  }
  if (!input.password || input.password.length < 6) {
    throw new AppError(400, 'Password must be at least 6 characters');
  }

  return runTransaction(db, () => {
    const existing = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    if (existing.cnt > 0) {
      throw new AppError(409, 'Store is already initialized');
    }

    const passwordHash = hashPassword(input.password);
    const res = db
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, role, is_active)
         VALUES (?, ?, ?, 'admin', 1)`
      )
      .run(username, fullName, passwordHash);

    const userId = Number(res.lastInsertRowid);
    const admin = db
      .prepare('SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?')
      .get(userId) as unknown as User;

    if (input.store_name?.trim()) {
      db.prepare(
        'INSERT INTO application_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run('store_name', input.store_name.trim());
    }
    if (input.default_language) {
      db.prepare(
        'INSERT INTO application_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run('default_language', input.default_language);
    }

    if (input.seed_catalog) {
      seedStarterGroceryCatalog(db, admin);
    }

    logAudit(db, admin, 'BOOTSTRAP_ADMIN', 'user', userId, { username, seed_catalog: !!input.seed_catalog });
    return admin;
  });
}

export function seedStarterGroceryCatalog(db: DatabaseSync, actor: User): void {
  const catCount = (db.prepare('SELECT COUNT(*) as cnt FROM categories').get() as { cnt: number }).cnt;
  if (catCount > 0) return;

  const insertCat = db.prepare('INSERT INTO categories (name_fr, name_ar) VALUES (?, ?)');
  const catDairy = Number(insertCat.run('Produits Laitiers', 'منتجات الألبان').lastInsertRowid);
  const catBeverages = Number(insertCat.run('Boissons & Eaux', 'المشروبات والمياه').lastInsertRowid);
  const catGrocery = Number(insertCat.run('Épicerie Sèche', 'البقالة الجافة').lastInsertRowid);
  const catProduce = Number(insertCat.run('Fruits & Légumes (Vrac)', 'فواكه وخضروات (بالوزن)').lastInsertRowid);
  const catBakery = Number(insertCat.run('Boulangerie (Sans code-barres)', 'المخبوزات (بدون باركود)').lastInsertRowid);

  const productsSeed = [
    {
      name_fr: 'Eau Minérale Ifri 1.5L',
      name_ar: 'ماء معدني إفري 1.5 لتر',
      category_id: catBeverages,
      unit_barcode: '6130000100011',
      purchase_price_cents: 2800,
      unit_selling_price_cents: 3500,
      has_pack: 1,
      pack_barcode: '6130000100066',
      pack_selling_price_cents: 20000,
      units_per_pack: 6,
      min_stock_qty: 24,
      stock_qty: 120,
      allow_decimal: 0,
      expiration_date: '2027-06-30',
    },
    {
      name_fr: 'Lait UHT Candia 1L',
      name_ar: 'حليب كانديا 1 لتر',
      category_id: catDairy,
      unit_barcode: '6130000200018',
      purchase_price_cents: 11500,
      unit_selling_price_cents: 13500,
      has_pack: 1,
      pack_barcode: '6130000200124',
      pack_selling_price_cents: 158000,
      units_per_pack: 12,
      min_stock_qty: 20,
      stock_qty: 96,
      allow_decimal: 0,
      expiration_date: '2027-01-15',
    },
    {
      name_fr: 'Huile de Table Elio 5L',
      name_ar: 'زيت المائدة إيليو 5 لتر',
      category_id: catGrocery,
      unit_barcode: '6130000300015',
      purchase_price_cents: 59000,
      unit_selling_price_cents: 65000,
      has_pack: 0,
      pack_barcode: null,
      pack_selling_price_cents: null,
      units_per_pack: 1,
      min_stock_qty: 10,
      stock_qty: 40,
      allow_decimal: 0,
      expiration_date: '2027-10-01',
    },
    {
      name_fr: 'Sucre Blanc Cevital 1kg',
      name_ar: 'سكر أبيض سيفيتال 1 كغ',
      category_id: catGrocery,
      unit_barcode: '6130000300022',
      purchase_price_cents: 8500,
      unit_selling_price_cents: 9500,
      has_pack: 0,
      pack_barcode: null,
      pack_selling_price_cents: null,
      units_per_pack: 1,
      min_stock_qty: 15,
      stock_qty: 60,
      allow_decimal: 0,
      expiration_date: null,
    },
    {
      name_fr: 'Pommes Golden (Vrac kg)',
      name_ar: 'تفاح ذهبي (بالكيلو)',
      category_id: catProduce,
      unit_barcode: null,
      purchase_price_cents: 24000,
      unit_selling_price_cents: 32000,
      has_pack: 0,
      pack_barcode: null,
      pack_selling_price_cents: null,
      units_per_pack: 1,
      min_stock_qty: 5,
      stock_qty: 35.5,
      allow_decimal: 1,
      expiration_date: null,
    },
    {
      name_fr: 'Baguette Traditionnelle',
      name_ar: 'خبز تقليدي',
      category_id: catBakery,
      unit_barcode: null,
      purchase_price_cents: 1000,
      unit_selling_price_cents: 1500,
      has_pack: 0,
      pack_barcode: null,
      pack_selling_price_cents: null,
      units_per_pack: 1,
      min_stock_qty: 20,
      stock_qty: 80,
      allow_decimal: 0,
      expiration_date: null,
    },
  ];

  const insertProd = db.prepare(`
    INSERT INTO products (
      name_fr, name_ar, category_id, unit_barcode, purchase_price_cents,
      unit_selling_price_cents, has_pack, pack_barcode, pack_selling_price_cents,
      units_per_pack, min_stock_qty, stock_qty, allow_decimal, expiration_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMove = db.prepare(`
    INSERT INTO stock_movements (
      product_id, movement_type, quantity_delta, previous_stock, new_stock,
      reference_type, reference_id, user_id, user_name_snapshot, notes
    ) VALUES (?, 'initial', ?, 0, ?, 'seed', NULL, ?, ?, 'Initial starter catalog')
  `);

  for (const p of productsSeed) {
    const res = insertProd.run(
      p.name_fr,
      p.name_ar,
      p.category_id,
      p.unit_barcode,
      p.purchase_price_cents,
      p.unit_selling_price_cents,
      p.has_pack,
      p.pack_barcode,
      p.pack_selling_price_cents,
      p.units_per_pack,
      p.min_stock_qty,
      p.stock_qty,
      p.allow_decimal,
      p.expiration_date
    );
    const pid = Number(res.lastInsertRowid);
    insertMove.run(pid, p.stock_qty, p.stock_qty, actor.id, actor.full_name);
  }

  db.prepare(
    `INSERT INTO suppliers (name, phone, address, notes, opening_balance_cents, current_balance_cents)
     VALUES (?, ?, ?, ?, 0, 0)`
  ).run('SARL Distribution Nord', '+213 21 44 55 66', 'Zone Industrielle Rouiba, Alger', 'Boissons & Épicerie');

  db.prepare(
    `INSERT INTO suppliers (name, phone, address, notes, opening_balance_cents, current_balance_cents)
     VALUES (?, ?, ?, ?, 0, 0)`
  ).run('Laiterie Centrale Mitidja', '+213 25 32 10 98', 'Blida, Algérie', 'Produits laitiers frais');
}

export function authenticateUser(db: DatabaseSync, username: string, password: string): User {
  const row = db
    .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE')
    .get(username.trim()) as (User & { password_hash: string }) | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new AppError(401, 'Invalid username or password', 'INVALID_CREDENTIALS');
  }
  if (!row.is_active) {
    throw new AppError(403, 'User account is deactivated', 'USER_INACTIVE');
  }

  const { password_hash: _ignored, ...safeUser } = row;
  logAudit(db, safeUser, 'LOGIN', 'user', safeUser.id);
  return safeUser;
}

export function listUsers(db: DatabaseSync): User[] {
  return db
    .prepare(
      'SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users ORDER BY id ASC'
    )
    .all() as unknown as User[];
}

export function createUser(
  db: DatabaseSync,
  actor: User,
  input: { username: string; full_name: string; password: string; role: UserRole }
): User {
  const username = input.username.trim();
  const fullName = input.full_name.trim();
  if (!username || username.length < 3) throw new AppError(400, 'Username must be at least 3 characters');
  if (!fullName) throw new AppError(400, 'Full name is required');
  if (!input.password || input.password.length < 6) {
    throw new AppError(400, 'Password must be at least 6 characters');
  }
  if (!['admin', 'manager', 'cashier', 'inventory_manager'].includes(input.role)) {
    throw new AppError(400, 'Invalid user role');
  }

  return runTransaction(db, () => {
    const dup = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username);
    if (dup) throw new AppError(409, 'Username already exists');

    const res = db
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, role, is_active)
         VALUES (?, ?, ?, ?, 1)`
      )
      .run(username, fullName, hashPassword(input.password), input.role);
    const id = Number(res.lastInsertRowid);
    logAudit(db, actor, 'CREATE_USER', 'user', id, { username, role: input.role });
    return db
      .prepare('SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?')
      .get(id) as unknown as User;
  });
}

export function updateUser(
  db: DatabaseSync,
  actor: User,
  userId: number,
  input: { full_name?: string; role?: UserRole; is_active?: number; password?: string }
): User {
  return runTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as User | undefined;
    if (!existing) throw new AppError(404, 'User not found');

    if (
      existing.role === 'admin' &&
      existing.is_active === 1 &&
      ((input.role && input.role !== 'admin') || input.is_active === 0)
    ) {
      const activeAdmins = db
        .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?")
        .get(userId) as { cnt: number };
      if (activeAdmins.cnt === 0) {
        throw new AppError(400, 'Cannot deactivate or demote the last active administrator');
      }
    }

    const nextFullName = input.full_name?.trim() || existing.full_name;
    const nextRole = input.role || existing.role;
    const nextActive = input.is_active !== undefined ? (input.is_active ? 1 : 0) : existing.is_active;

    if (input.password && input.password.trim().length > 0) {
      if (input.password.length < 6) {
        throw new AppError(400, 'Password must be at least 6 characters');
      }
      db.prepare(
        `UPDATE users SET full_name = ?, role = ?, is_active = ?, password_hash = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(nextFullName, nextRole, nextActive, hashPassword(input.password), userId);
    } else {
      db.prepare(
        `UPDATE users SET full_name = ?, role = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(nextFullName, nextRole, nextActive, userId);
    }

    logAudit(db, actor, 'UPDATE_USER', 'user', userId, {
      full_name: nextFullName,
      role: nextRole,
      is_active: nextActive,
      password_reset: !!input.password,
    });

    return db
      .prepare('SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?')
      .get(userId) as unknown as User;
  });
}

// ============================================================================
// CATEGORIES & PRODUCTS
// ============================================================================

export function listCategories(db: DatabaseSync) {
  return db.prepare('SELECT * FROM categories ORDER BY id ASC').all();
}

export function createCategory(db: DatabaseSync, actor: User, input: { name_fr: string; name_ar: string }) {
  const fr = input.name_fr.trim();
  const ar = input.name_ar.trim() || fr;
  if (!fr) throw new AppError(400, 'Category name is required');
  return runTransaction(db, () => {
    const res = db.prepare('INSERT INTO categories (name_fr, name_ar) VALUES (?, ?)').run(fr, ar);
    const id = Number(res.lastInsertRowid);
    logAudit(db, actor, 'CREATE_CATEGORY', 'category', id, { fr, ar });
    return db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  });
}

export function deleteCategory(db: DatabaseSync, actor: User, id: number) {
  return runTransaction(db, () => {
    const res = db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    if (res.changes === 0) throw new AppError(404, 'Category not found');
    logAudit(db, actor, 'DELETE_CATEGORY', 'category', id);
    return { deleted: true };
  });
}

function normalizeExtraBarcodes(input: string[] | string | null | undefined): string[] {
  if (!input) return [];
  const rawList = Array.isArray(input) ? input : input.split(/[\r\n,;\s]+/);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of rawList) {
    const code = String(raw || '').trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    result.push(code);
  }
  return result;
}

function attachExtraBarcodes(db: DatabaseSync, products: Product[]): Product[] {
  if (products.length === 0) return products;
  const rows = db
    .prepare('SELECT product_id, barcode FROM product_barcodes ORDER BY id ASC')
    .all() as Array<{ product_id: number; barcode: string }>;
  const map = new Map<number, string[]>();
  for (const r of rows) {
    let list = map.get(r.product_id);
    if (!list) {
      list = [];
      map.set(r.product_id, list);
    }
    list.push(r.barcode);
  }
  return products.map((p) => ({
    ...p,
    extra_barcodes: map.get(p.id) ?? [],
  }));
}

function getExtraBarcodesForProduct(db: DatabaseSync, productId: number): string[] {
  const rows = db
    .prepare('SELECT barcode FROM product_barcodes WHERE product_id = ? ORDER BY id ASC')
    .all(productId) as Array<{ barcode: string }>;
  return rows.map((r) => r.barcode);
}

function replaceExtraBarcodes(db: DatabaseSync, productId: number, extraBarcodes: string[]): void {
  db.prepare('DELETE FROM product_barcodes WHERE product_id = ?').run(productId);
  if (extraBarcodes.length === 0) return;
  const insertStmt = db.prepare('INSERT INTO product_barcodes (product_id, barcode) VALUES (?, ?)');
  for (const code of extraBarcodes) {
    insertStmt.run(productId, code);
  }
}

function validateUniqueBarcodes(
  db: DatabaseSync,
  unitBarcode: string | null,
  packBarcode: string | null,
  extraBarcodes: string[] = [],
  excludeProductId?: number
): void {
  if (unitBarcode && packBarcode && unitBarcode === packBarcode) {
    throw new AppError(400, 'Unit barcode and pack barcode must be different', 'DUPLICATE_BARCODE');
  }
  for (const extra of extraBarcodes) {
    if ((unitBarcode && extra === unitBarcode) || (packBarcode && extra === packBarcode)) {
      throw new AppError(400, `Barcode "${extra}" is already set as primary or pack barcode`, 'DUPLICATE_BARCODE');
    }
  }
  const codes = [unitBarcode, packBarcode, ...extraBarcodes].filter((c): c is string => !!c);
  for (const code of codes) {
    const conflict = db
      .prepare(
        `SELECT id, name_fr FROM products
         WHERE (unit_barcode = ? OR pack_barcode = ?)
           AND (? IS NULL OR id != ?)`
      )
      .get(code, code, excludeProductId ?? null, excludeProductId ?? null) as
      | { id: number; name_fr: string }
      | undefined;
    if (conflict) {
      throw new AppError(409, `Barcode "${code}" already assigned to ${conflict.name_fr}`, 'DUPLICATE_BARCODE');
    }

    const extraConflict = db
      .prepare(
        `SELECT p.id, p.name_fr
         FROM product_barcodes pb
         JOIN products p ON p.id = pb.product_id
         WHERE pb.barcode = ?
           AND (? IS NULL OR pb.product_id != ?)`
      )
      .get(code, excludeProductId ?? null, excludeProductId ?? null) as
      | { id: number; name_fr: string }
      | undefined;
    if (extraConflict) {
      throw new AppError(409, `Barcode "${code}" already assigned to ${extraConflict.name_fr}`, 'DUPLICATE_BARCODE');
    }
  }
}

export function listProducts(db: DatabaseSync, includeInactive = true): Product[] {
  const where = includeInactive ? '' : 'WHERE p.is_active = 1';
  const rows = db
    .prepare(
      `SELECT p.*, c.name_fr as category_name_fr, c.name_ar as category_name_ar
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       ${where}
       ORDER BY p.id DESC`
    )
    .all() as unknown as Product[];
  return attachExtraBarcodes(db, rows);
}

export function findProductByBarcode(
  db: DatabaseSync,
  barcode: string
): { product: Product; matchedAs: 'unit' | 'pack' } | null {
  const code = barcode.trim();
  if (!code) return null;
  let row = db
    .prepare(
      `SELECT p.*, c.name_fr as category_name_fr, c.name_ar as category_name_ar
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.is_active = 1 AND (p.unit_barcode = ? OR p.pack_barcode = ?)
       LIMIT 1`
    )
    .get(code, code) as unknown as Product | undefined;
  let matchedAs: 'unit' | 'pack' = 'unit';
  if (row) {
    matchedAs = row.has_pack && row.pack_barcode === code ? 'pack' : 'unit';
  } else {
    row = db
      .prepare(
        `SELECT p.*, c.name_fr as category_name_fr, c.name_ar as category_name_ar
         FROM product_barcodes pb
         JOIN products p ON p.id = pb.product_id
         LEFT JOIN categories c ON c.id = p.category_id
         WHERE p.is_active = 1 AND pb.barcode = ?
         LIMIT 1`
      )
      .get(code) as unknown as Product | undefined;
  }
  if (!row) return null;
  return {
    product: {
      ...row,
      extra_barcodes: getExtraBarcodesForProduct(db, row.id),
    },
    matchedAs,
  };
}

export function getProductById(db: DatabaseSync, productId: number): Product | undefined {
  const row = db
    .prepare(
      `SELECT p.*, c.name_fr as category_name_fr, c.name_ar as category_name_ar
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.id = ?`
    )
    .get(productId) as unknown as Product | undefined;
  if (!row) return undefined;
  return {
    ...row,
    extra_barcodes: getExtraBarcodesForProduct(db, row.id),
  };
}

export interface ProductInput {
  name_fr: string;
  name_ar: string;
  category_id?: number | null;
  description?: string | null;
  unit_barcode?: string | null;
  extra_barcodes?: string[] | string | null;
  purchase_price_cents: number;
  unit_selling_price_cents: number;
  has_pack?: boolean | number;
  pack_barcode?: string | null;
  pack_selling_price_cents?: number | null;
  units_per_pack?: number;
  min_stock_qty?: number;
  initial_stock_qty?: number;
  allow_decimal?: boolean | number;
  expiration_date?: string | null;
  is_active?: boolean | number;
  is_favorite?: boolean | number;
}

export function createProduct(db: DatabaseSync, actor: User, input: ProductInput): Product {
  const nameFr = input.name_fr.trim();
  const nameAr = (input.name_ar || input.name_fr).trim();
  if (!nameFr) throw new AppError(400, 'Product name is required');
  if (input.purchase_price_cents < 0 || input.unit_selling_price_cents < 0) {
    throw new AppError(400, 'Prices cannot be negative');
  }

  const unitBarcode = input.unit_barcode?.trim() || null;
  const extraBarcodes = normalizeExtraBarcodes(input.extra_barcodes);
  const hasPack = input.has_pack ? 1 : 0;
  const packBarcode = hasPack ? input.pack_barcode?.trim() || null : null;
  const unitsPerPack = hasPack ? Math.max(2, Math.floor(Number(input.units_per_pack || 1))) : 1;
  const packSellingPrice = hasPack ? Math.round(Number(input.pack_selling_price_cents ?? 0)) : null;
  const allowDecimal = input.allow_decimal ? 1 : 0;
  const minStock = Math.max(0, roundQty(Number(input.min_stock_qty ?? 5)));
  const initialStock = roundQty(Number(input.initial_stock_qty ?? 0));

  if (!allowDecimal && !Number.isInteger(initialStock)) {
    throw new AppError(400, 'Decimal stock quantity is not allowed for this product');
  }
  if (initialStock < 0) {
    throw new AppError(400, 'Initial stock cannot be negative');
  }

  return runTransaction(db, () => {
    validateUniqueBarcodes(db, unitBarcode, packBarcode, extraBarcodes);

    const res = db
      .prepare(
        `INSERT INTO products (
          name_fr, name_ar, category_id, description, unit_barcode,
          purchase_price_cents, unit_selling_price_cents, has_pack,
          pack_barcode, pack_selling_price_cents, units_per_pack,
          min_stock_qty, stock_qty, allow_decimal, expiration_date, is_active, is_favorite
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        nameFr,
        nameAr,
        input.category_id ?? null,
        input.description?.trim() || null,
        unitBarcode,
        Math.round(input.purchase_price_cents),
        Math.round(input.unit_selling_price_cents),
        hasPack,
        packBarcode,
        packSellingPrice,
        unitsPerPack,
        minStock,
        initialStock,
        allowDecimal,
        input.expiration_date?.trim() || null,
        input.is_active === false || input.is_active === 0 ? 0 : 1,
        input.is_favorite === true || input.is_favorite === 1 ? 1 : 0
      );

    const productId = Number(res.lastInsertRowid);
    replaceExtraBarcodes(db, productId, extraBarcodes);

    if (initialStock > 0) {
      db.prepare(
        `INSERT INTO stock_movements (
          product_id, movement_type, quantity_delta, previous_stock, new_stock,
          reference_type, reference_id, user_id, user_name_snapshot, notes
        ) VALUES (?, 'initial', ?, 0, ?, 'product', ?, ?, ?, 'Initial stock registration')`
      ).run(productId, initialStock, initialStock, productId, actor.id, actor.full_name);
    }

    logAudit(db, actor, 'CREATE_PRODUCT', 'product', productId, {
      nameFr,
      unitBarcode,
      extraBarcodes,
      initialStock,
    });
    return getProductById(db, productId)!;
  });
}

export function updateProduct(
  db: DatabaseSync,
  actor: User,
  productId: number,
  input: Partial<ProductInput>,
  canEditPrice: boolean
): Product {
  return runTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as unknown as Product | undefined;
    if (!existing) throw new AppError(404, 'Product not found');

    if (
      !canEditPrice &&
      ((input.purchase_price_cents !== undefined && input.purchase_price_cents !== existing.purchase_price_cents) ||
        (input.unit_selling_price_cents !== undefined &&
          input.unit_selling_price_cents !== existing.unit_selling_price_cents) ||
        (input.pack_selling_price_cents !== undefined &&
          input.pack_selling_price_cents !== existing.pack_selling_price_cents))
    ) {
      throw new AppError(403, 'You do not have permission to modify product prices', 'FORBIDDEN_PRICE_EDIT');
    }

    const nameFr = input.name_fr !== undefined ? input.name_fr.trim() : existing.name_fr;
    const nameAr = input.name_ar !== undefined ? input.name_ar.trim() : existing.name_ar;
    if (!nameFr) throw new AppError(400, 'Product name is required');

    const unitBarcode = input.unit_barcode !== undefined ? input.unit_barcode?.trim() || null : existing.unit_barcode;
    const hasPack = input.has_pack !== undefined ? (input.has_pack ? 1 : 0) : existing.has_pack;
    const packBarcode = hasPack
      ? input.pack_barcode !== undefined
        ? input.pack_barcode?.trim() || null
        : existing.pack_barcode
      : null;
    const unitsPerPack = hasPack
      ? Math.max(2, Math.floor(Number(input.units_per_pack ?? existing.units_per_pack ?? 2)))
      : 1;
    const purchasePrice =
      input.purchase_price_cents !== undefined ? Math.round(input.purchase_price_cents) : existing.purchase_price_cents;
    const unitSellingPrice =
      input.unit_selling_price_cents !== undefined
        ? Math.round(input.unit_selling_price_cents)
        : existing.unit_selling_price_cents;
    const packSellingPrice = hasPack
      ? input.pack_selling_price_cents !== undefined
        ? input.pack_selling_price_cents !== null
          ? Math.round(input.pack_selling_price_cents)
          : null
        : existing.pack_selling_price_cents
      : null;

    if (purchasePrice < 0 || unitSellingPrice < 0 || (packSellingPrice !== null && packSellingPrice < 0)) {
      throw new AppError(400, 'Prices cannot be negative');
    }

    const existingExtraBarcodes = getExtraBarcodesForProduct(db, productId);
    const extraBarcodes =
      input.extra_barcodes !== undefined
        ? normalizeExtraBarcodes(input.extra_barcodes)
        : existingExtraBarcodes;

    validateUniqueBarcodes(db, unitBarcode, packBarcode, extraBarcodes, productId);

    db.prepare(
      `UPDATE products SET
        name_fr = ?, name_ar = ?, category_id = ?, description = ?, unit_barcode = ?,
        purchase_price_cents = ?, unit_selling_price_cents = ?, has_pack = ?,
        pack_barcode = ?, pack_selling_price_cents = ?, units_per_pack = ?,
        min_stock_qty = ?, allow_decimal = ?, expiration_date = ?, is_active = ?,
        is_favorite = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nameFr,
      nameAr || nameFr,
      input.category_id !== undefined ? input.category_id : existing.category_id,
      input.description !== undefined ? input.description?.trim() || null : existing.description,
      unitBarcode,
      purchasePrice,
      unitSellingPrice,
      hasPack,
      packBarcode,
      packSellingPrice,
      unitsPerPack,
      input.min_stock_qty !== undefined ? Math.max(0, roundQty(input.min_stock_qty)) : existing.min_stock_qty,
      input.allow_decimal !== undefined ? (input.allow_decimal ? 1 : 0) : existing.allow_decimal,
      input.expiration_date !== undefined ? input.expiration_date?.trim() || null : existing.expiration_date,
      input.is_active !== undefined ? (input.is_active ? 1 : 0) : existing.is_active,
      input.is_favorite !== undefined ? (input.is_favorite ? 1 : 0) : (existing.is_favorite ?? 0),
      productId
    );

    if (input.extra_barcodes !== undefined) {
      replaceExtraBarcodes(db, productId, extraBarcodes);
    }

    logAudit(db, actor, 'UPDATE_PRODUCT', 'product', productId, { nameFr, extraBarcodes });
    return getProductById(db, productId)!;
  });
}

export function deleteProduct(db: DatabaseSync, actor: User, productId: number): { deleted: true; id: number } {
  return runTransaction(db, () => {
    const existing = db
      .prepare('SELECT id, name_fr, name_ar FROM products WHERE id = ?')
      .get(productId) as { id: number; name_fr: string; name_ar: string } | undefined;
    if (!existing) {
      throw new AppError(404, 'Product not found', 'PRODUCT_NOT_FOUND');
    }

    // Remove stock movement & barcode rows; historical sale_items, purchase_items, and return_items
    // keep their stored snapshots while SQLite sets product_id to NULL via ON DELETE SET NULL.
    db.prepare('DELETE FROM stock_movements WHERE product_id = ?').run(productId);
    db.prepare('DELETE FROM product_barcodes WHERE product_id = ?').run(productId);
    const res = db.prepare('DELETE FROM products WHERE id = ?').run(productId);
    if (res.changes === 0) {
      throw new AppError(404, 'Product not found', 'PRODUCT_NOT_FOUND');
    }

    logAudit(db, actor, 'DELETE_PRODUCT', 'product', productId, {
      name_fr: existing.name_fr,
      name_ar: existing.name_ar,
      invoicesPreserved: true,
    });
    return { deleted: true, id: productId };
  });
}

export interface CsvImportInput {
  csvText: string;
  duplicateStrategy?: 'update' | 'skip';
  updatePricesExisting?: boolean;
  importStock?: boolean;
  clampNegativeStock?: boolean;
  autoCreateCategories?: boolean;
  defaultCategoryId?: number | null;
}

interface ExistingProdLite {
  id: number;
  category_id: number | null;
  description: string | null;
  unit_barcode: string | null;
  pack_barcode: string | null;
  purchase_price_cents: number;
  unit_selling_price_cents: number;
  stock_qty: number;
  allow_decimal: number;
}

export function importProductsFromCsv(
  db: DatabaseSync,
  actor: User,
  input: CsvImportInput,
  canEditPrice: boolean
): CsvImportResult {
  if (typeof input.csvText !== 'string' || !input.csvText.trim()) {
    throw new AppError(400, 'CSV content is required');
  }

  const duplicateStrategy = input.duplicateStrategy === 'skip' ? 'skip' : 'update';
  if (!canEditPrice && duplicateStrategy === 'update' && input.updatePricesExisting === true) {
    throw new AppError(403, 'You do not have permission to modify product prices', 'FORBIDDEN_PRICE_EDIT');
  }

  const effectiveUpdatePrices = canEditPrice && input.updatePricesExisting !== false;
  const importStock = input.importStock !== false;
  const clampNegativeStock = input.clampNegativeStock !== false;
  const autoCreateCategories = input.autoCreateCategories !== false;

  const parsed = parseProductCsv(input.csvText);
  if (parsed.rows.length === 0) {
    throw new AppError(400, 'CSV file contains no product rows');
  }

  return runTransaction(db, () => {
    const categoryMap = new Map<string, number>();
    const existingCats = db.prepare('SELECT id, name_fr, name_ar FROM categories').all() as Array<{
      id: number;
      name_fr: string;
      name_ar: string;
    }>;
    let validDefaultCatId: number | null = null;
    for (const c of existingCats) {
      if (c.name_fr.trim()) categoryMap.set(c.name_fr.trim().toLowerCase(), c.id);
      if (c.name_ar.trim()) categoryMap.set(c.name_ar.trim().toLowerCase(), c.id);
      if (input.defaultCategoryId && c.id === Number(input.defaultCategoryId)) {
        validDefaultCatId = c.id;
      }
    }

    const unitBarcodeMap = new Map<string, ExistingProdLite>();
    const packBarcodeMap = new Map<string, ExistingProdLite>();
    const extraBarcodeSet = new Set<string>();
    const existingProds = db
      .prepare(
        `SELECT id, category_id, description, unit_barcode, pack_barcode,
                purchase_price_cents, unit_selling_price_cents, stock_qty, allow_decimal
         FROM products`
      )
      .all() as unknown as ExistingProdLite[];
    for (const p of existingProds) {
      if (p.unit_barcode) unitBarcodeMap.set(p.unit_barcode, p);
      if (p.pack_barcode) packBarcodeMap.set(p.pack_barcode, p);
    }
    const existingExtraRows = db
      .prepare('SELECT barcode FROM product_barcodes')
      .all() as Array<{ barcode: string }>;
    for (const r of existingExtraRows) {
      extraBarcodeSet.add(r.barcode);
    }

    const insertCategoryStmt = db.prepare('INSERT INTO categories (name_fr, name_ar) VALUES (?, ?)');
    const insertProductStmt = db.prepare(
      `INSERT INTO products (
        name_fr, name_ar, category_id, description, unit_barcode,
        purchase_price_cents, unit_selling_price_cents, has_pack,
        pack_barcode, pack_selling_price_cents, units_per_pack,
        min_stock_qty, stock_qty, allow_decimal, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );
    const updateProductStmt = db.prepare(
      `UPDATE products SET
        name_fr = ?, name_ar = ?, category_id = ?, description = ?,
        purchase_price_cents = ?, unit_selling_price_cents = ?,
        stock_qty = ?, allow_decimal = ?, updated_at = datetime('now')
       WHERE id = ?`
    );
    const insertMovementStmt = db.prepare(
      `INSERT INTO stock_movements (
        product_id, movement_type, quantity_delta, previous_stock, new_stock,
        reference_type, reference_id, user_id, user_name_snapshot, notes
      ) VALUES (?, ?, ?, ?, ?, 'product', ?, ?, ?, ?)`
    );

    let created = 0;
    let updated = 0;
    let skipped = 0;
    let categoriesCreated = 0;
    const errors: CsvImportError[] = [];

    for (const row of parsed.rows) {
      if (!row.name_fr) {
        errors.push({
          rowNumber: row.rowNumber,
          name: '',
          barcode: row.unit_barcode,
          reason: 'Missing product name',
        });
        skipped++;
        continue;
      }

      let resolvedCatId: number | null = validDefaultCatId;
      if (row.family) {
        const key = row.family.toLowerCase();
        const foundCatId = categoryMap.get(key);
        if (foundCatId !== undefined) {
          resolvedCatId = foundCatId;
        } else if (autoCreateCategories) {
          const catRes = insertCategoryStmt.run(row.family, row.family);
          const newCatId = Number(catRes.lastInsertRowid);
          categoryMap.set(key, newCatId);
          resolvedCatId = newCatId;
          categoriesCreated++;
        }
      }

      if (row.unit_barcode && (packBarcodeMap.has(row.unit_barcode) || extraBarcodeSet.has(row.unit_barcode))) {
        errors.push({
          rowNumber: row.rowNumber,
          name: row.name_fr,
          barcode: row.unit_barcode,
          reason: 'Unit barcode conflicts with an existing pack or additional barcode',
        });
        skipped++;
        continue;
      }

      const existing = row.unit_barcode ? unitBarcodeMap.get(row.unit_barcode) : undefined;
      if (existing) {
        if (duplicateStrategy === 'skip') {
          skipped++;
          continue;
        }

        const nextPurchase = effectiveUpdatePrices ? row.purchase_price_cents : existing.purchase_price_cents;
        const nextSelling = effectiveUpdatePrices ? row.unit_selling_price_cents : existing.unit_selling_price_cents;
        const nextCatId = resolvedCatId ?? existing.category_id;
        const nextDesc = row.description ?? existing.description;
        const nextStock = importStock
          ? roundQty(clampNegativeStock ? Math.max(0, row.stock_quantity) : row.stock_quantity)
          : existing.stock_qty;
        const nextAllowDecimal =
          existing.allow_decimal || row.allow_decimal || !Number.isInteger(Math.abs(nextStock)) ? 1 : 0;

        updateProductStmt.run(
          row.name_fr,
          row.name_ar || row.name_fr,
          nextCatId,
          nextDesc,
          nextPurchase,
          nextSelling,
          nextStock,
          nextAllowDecimal,
          existing.id
        );

        if (importStock && nextStock !== existing.stock_qty) {
          const delta = roundQty(nextStock - existing.stock_qty);
          insertMovementStmt.run(
            existing.id,
            'adjustment',
            delta,
            existing.stock_qty,
            nextStock,
            existing.id,
            actor.id,
            actor.full_name,
            'CSV import stock update'
          );
        }

        existing.category_id = nextCatId;
        existing.description = nextDesc;
        existing.purchase_price_cents = nextPurchase;
        existing.unit_selling_price_cents = nextSelling;
        existing.stock_qty = nextStock;
        existing.allow_decimal = nextAllowDecimal;
        updated++;
      } else {
        let hasPack = 0;
        let packBarcode: string | null = null;
        let packSellingPrice: number | null = null;
        let unitsPerPack = 1;

        if (
          row.pack_barcode &&
          row.pack_barcode !== row.unit_barcode &&
          !unitBarcodeMap.has(row.pack_barcode) &&
          !packBarcodeMap.has(row.pack_barcode) &&
          !extraBarcodeSet.has(row.pack_barcode) &&
          row.units_per_pack &&
          row.units_per_pack >= 2
        ) {
          hasPack = 1;
          packBarcode = row.pack_barcode;
          unitsPerPack = row.units_per_pack;
          packSellingPrice = row.pack_selling_price_cents ?? 0;
        }

        const initialStock = importStock
          ? roundQty(clampNegativeStock ? Math.max(0, row.stock_quantity) : row.stock_quantity)
          : 0;
        const allowDecimal = row.allow_decimal || !Number.isInteger(Math.abs(initialStock)) ? 1 : 0;
        const minStock = row.min_stock_qty ?? 5;

        const insertRes = insertProductStmt.run(
          row.name_fr,
          row.name_ar || row.name_fr,
          resolvedCatId,
          row.description,
          row.unit_barcode,
          row.purchase_price_cents,
          row.unit_selling_price_cents,
          hasPack,
          packBarcode,
          packSellingPrice,
          unitsPerPack,
          minStock,
          initialStock,
          allowDecimal
        );
        const newId = Number(insertRes.lastInsertRowid);

        if (initialStock !== 0) {
          insertMovementStmt.run(
            newId,
            'initial',
            initialStock,
            0,
            initialStock,
            newId,
            actor.id,
            actor.full_name,
            'CSV import initial stock'
          );
        }

        const createdLite: ExistingProdLite = {
          id: newId,
          category_id: resolvedCatId,
          description: row.description,
          unit_barcode: row.unit_barcode,
          pack_barcode: packBarcode,
          purchase_price_cents: row.purchase_price_cents,
          unit_selling_price_cents: row.unit_selling_price_cents,
          stock_qty: initialStock,
          allow_decimal: allowDecimal,
        };
        if (row.unit_barcode) unitBarcodeMap.set(row.unit_barcode, createdLite);
        if (packBarcode) packBarcodeMap.set(packBarcode, createdLite);
        created++;
      }
    }

    logAudit(db, actor, 'IMPORT_PRODUCTS_CSV', 'product', null, {
      totalRows: parsed.rows.length,
      created,
      updated,
      skipped,
      categoriesCreated,
      totalErrors: errors.length,
    });

    return {
      totalRows: parsed.rows.length,
      created,
      updated,
      skipped,
      categoriesCreated,
      totalErrors: errors.length,
      errors: errors.slice(0, 100),
    };
  });
}

// ============================================================================
// INVENTORY & STOCK MOVEMENTS LEDGER (IMMUTABLE)
// ============================================================================

export function adjustStock(
  db: DatabaseSync,
  actor: User,
  input: {
    product_id: number;
    movement_type: Extract<
      StockMovementType,
      'initial' | 'addition' | 'reduction' | 'adjustment' | 'damaged' | 'lost' | 'transfer'
    >;
    quantity: number;
    notes?: string;
  }
) {
  const qty = roundQty(Number(input.quantity));
  if (Number.isNaN(qty) || (input.movement_type !== 'adjustment' && qty <= 0)) {
    throw new AppError(400, 'Invalid quantity');
  }

  return runTransaction(db, () => {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(input.product_id) as unknown as
      | Product
      | undefined;
    if (!product) throw new AppError(404, 'Product not found');

    if (!product.allow_decimal && !Number.isInteger(qty)) {
      throw new AppError(400, 'Decimal quantities are disabled for this product');
    }

    const settings = getSettings(db);
    const allowNegative = settings.allow_negative_stock === 'true';

    let delta = 0;
    let damagedDelta = 0;
    if (input.movement_type === 'initial' || input.movement_type === 'addition') {
      delta = qty;
    } else if (
      input.movement_type === 'reduction' ||
      input.movement_type === 'lost' ||
      input.movement_type === 'transfer'
    ) {
      delta = -qty;
    } else if (input.movement_type === 'damaged') {
      delta = -qty;
      damagedDelta = qty;
    } else if (input.movement_type === 'adjustment') {
      // For adjustment, quantity represents the target new stock level
      if (qty < 0 && !allowNegative) {
        throw new AppError(400, 'Target stock cannot be negative');
      }
      delta = roundQty(qty - product.stock_qty);
    }

    const prevStock = roundQty(product.stock_qty);
    const newStock = roundQty(prevStock + delta);

    if (!allowNegative && newStock < 0) {
      throw new AppError(400, 'Insufficient stock for this operation', 'INSUFFICIENT_STOCK');
    }

    db.prepare(
      `UPDATE products SET stock_qty = ?, damaged_qty = damaged_qty + ?, updated_at = datetime('now') WHERE id = ?`
    ).run(newStock, damagedDelta, product.id);

    const moveRes = db
      .prepare(
        `INSERT INTO stock_movements (
          product_id, movement_type, quantity_delta, previous_stock, new_stock,
          reference_type, reference_id, user_id, user_name_snapshot, notes
        ) VALUES (?, ?, ?, ?, ?, 'manual', NULL, ?, ?, ?)`
      )
      .run(
        product.id,
        input.movement_type,
        delta,
        prevStock,
        newStock,
        actor.id,
        actor.full_name,
        input.notes?.trim() || null
      );

    logAudit(db, actor, 'STOCK_ADJUSTMENT', 'product', product.id, {
      movement_type: input.movement_type,
      delta,
      prevStock,
      newStock,
    });

    return {
      movement_id: Number(moveRes.lastInsertRowid),
      product_id: product.id,
      previous_stock: prevStock,
      new_stock: newStock,
      delta,
    };
  });
}

export function deleteAllProducts(
  db: DatabaseSync,
  actor: User
): { deletedCount: number } {
  if (actor.role !== 'admin') {
    throw new AppError(403, 'Administrator access required', 'FORBIDDEN');
  }

  return runTransaction(db, () => {
    const countRow = db.prepare('SELECT COUNT(*) as cnt FROM products').get() as { cnt: number };
    const deletedCount = Number(countRow?.cnt || 0);

    // Clear inventory movement and barcode records, then delete products while preserving historical invoices via ON DELETE SET NULL
    db.prepare('DELETE FROM stock_movements').run();
    db.prepare('DELETE FROM product_barcodes').run();
    db.prepare('DELETE FROM products').run();

    logAudit(db, actor, 'DELETE_ALL_PRODUCTS', 'product', 'ALL', {
      deletedCount,
      invoicesPreserved: true,
    });

    return { deletedCount };
  });
}

export function resetAllStockToZero(
  db: DatabaseSync,
  actor: User
): { affectedCount: number } {
  if (actor.role !== 'admin') {
    throw new AppError(403, 'Administrator access required', 'FORBIDDEN');
  }

  return runTransaction(db, () => {
    const rows = db
      .prepare('SELECT id, stock_qty FROM products WHERE stock_qty != 0')
      .all() as Array<{ id: number; stock_qty: number }>;

    const updateStmt = db.prepare(
      `UPDATE products SET stock_qty = 0, updated_at = datetime('now') WHERE id = ?`
    );
    const insertMoveStmt = db.prepare(
      `INSERT INTO stock_movements (
        product_id, movement_type, quantity_delta, previous_stock, new_stock,
        reference_type, reference_id, user_id, user_name_snapshot, notes
      ) VALUES (?, 'adjustment', ?, ?, 0, 'system_reset', NULL, ?, ?, 'Reset all stock to 0')`
    );

    for (const row of rows) {
      const prevStock = roundQty(row.stock_qty);
      const delta = roundQty(-prevStock);
      updateStmt.run(row.id);
      insertMoveStmt.run(row.id, delta, prevStock, actor.id, actor.full_name);
    }

    logAudit(db, actor, 'RESET_ALL_STOCK', 'product', 'ALL', {
      affectedCount: rows.length,
    });

    return { affectedCount: rows.length };
  });
}

export function resetNegativeStockToZero(
  db: DatabaseSync,
  actor: User
): { affectedCount: number } {
  if (actor.role !== 'admin') {
    throw new AppError(403, 'Administrator access required', 'FORBIDDEN');
  }

  return runTransaction(db, () => {
    const rows = db
      .prepare('SELECT id, stock_qty FROM products WHERE stock_qty < 0')
      .all() as Array<{ id: number; stock_qty: number }>;

    const updateStmt = db.prepare(
      `UPDATE products SET stock_qty = 0, updated_at = datetime('now') WHERE id = ?`
    );
    const insertMoveStmt = db.prepare(
      `INSERT INTO stock_movements (
        product_id, movement_type, quantity_delta, previous_stock, new_stock,
        reference_type, reference_id, user_id, user_name_snapshot, notes
      ) VALUES (?, 'adjustment', ?, ?, 0, 'system_reset', NULL, ?, ?, 'Reset negative stock to 0')`
    );

    for (const row of rows) {
      const prevStock = roundQty(row.stock_qty);
      const delta = roundQty(-prevStock);
      updateStmt.run(row.id);
      insertMoveStmt.run(row.id, delta, prevStock, actor.id, actor.full_name);
    }

    logAudit(db, actor, 'RESET_NEGATIVE_STOCK', 'product', 'NEGATIVE', {
      affectedCount: rows.length,
    });

    return { affectedCount: rows.length };
  });
}

export function listStockMovements(db: DatabaseSync, productId?: number, limit = 200) {
  if (productId) {
    return db
      .prepare(
        `SELECT sm.*, p.name_fr as product_name_fr, p.name_ar as product_name_ar
         FROM stock_movements sm
         JOIN products p ON p.id = sm.product_id
         WHERE sm.product_id = ?
         ORDER BY sm.id DESC LIMIT ?`
      )
      .all(productId, limit);
  }
  return db
    .prepare(
      `SELECT sm.*, p.name_fr as product_name_fr, p.name_ar as product_name_ar
       FROM stock_movements sm
       JOIN products p ON p.id = sm.product_id
       ORDER BY sm.id DESC LIMIT ?`
    )
    .all(limit);
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function listInventoryStock(
  db: DatabaseSync,
  options: { search?: string; alertsOnly?: boolean; page?: number; pageSize?: number } = {}
): PaginatedInventoryStock {
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(options.pageSize) || 50)));
  const requestedPage = Math.max(1, Math.floor(Number(options.page) || 1));

  const summary = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN stock_qty > 0 THEN ROUND(stock_qty * purchase_price_cents) ELSE 0 END), 0) AS total_cost_valuation_cents,
         COALESCE(SUM(CASE WHEN stock_qty > 0 THEN ROUND(stock_qty * unit_selling_price_cents) ELSE 0 END), 0) AS total_retail_valuation_cents,
         COALESCE(SUM(CASE WHEN stock_qty <= min_stock_qty THEN 1 ELSE 0 END), 0) AS low_stock_count,
         COUNT(*) AS total_products
       FROM products`
    )
    .get() as unknown as InventoryStockSummary;

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options.alertsOnly) {
    clauses.push('p.stock_qty <= p.min_stock_qty');
  }

  const rawSearch = (options.search || '').trim().toLowerCase();
  if (rawSearch) {
    const likePattern = `%${escapeLikePattern(rawSearch)}%`;
    clauses.push(
      `(LOWER(p.name_fr) LIKE ? ESCAPE '\\' OR LOWER(p.name_ar) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(p.unit_barcode, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(p.pack_barcode, '')) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM product_barcodes pb WHERE pb.product_id = p.id AND LOWER(pb.barcode) LIKE ? ESCAPE '\\'))`
    );
    params.push(likePattern, likePattern, likePattern, likePattern, likePattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM products p ${whereSql}`)
    .get(...params) as { total: number };
  const total = Number(countRow?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const items = db
    .prepare(
      `SELECT p.id, p.name_fr, p.name_ar, p.unit_barcode, p.pack_barcode,
              p.purchase_price_cents, p.unit_selling_price_cents, p.min_stock_qty,
              p.stock_qty, p.damaged_qty, p.allow_decimal, p.expiration_date
       FROM products p
       ${whereSql}
       ORDER BY p.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, offset) as unknown as InventoryStockItem[];

  return {
    summary: {
      total_cost_valuation_cents: Number(summary?.total_cost_valuation_cents || 0),
      total_retail_valuation_cents: Number(summary?.total_retail_valuation_cents || 0),
      low_stock_count: Number(summary?.low_stock_count || 0),
      total_products: Number(summary?.total_products || 0),
    },
    items,
    total,
    page,
    pageSize,
    totalPages,
  };
}

export function listStockMovementsPage(
  db: DatabaseSync,
  options: { productId?: number; search?: string; page?: number; pageSize?: number } = {}
): PaginatedStockMovements {
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(options.pageSize) || 50)));
  const requestedPage = Math.max(1, Math.floor(Number(options.page) || 1));

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options.productId) {
    clauses.push('sm.product_id = ?');
    params.push(options.productId);
  }

  const rawSearch = (options.search || '').trim().toLowerCase();
  if (rawSearch) {
    const likePattern = `%${escapeLikePattern(rawSearch)}%`;
    clauses.push(
      `(LOWER(p.name_fr) LIKE ? ESCAPE '\\' OR LOWER(p.name_ar) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(sm.user_name_snapshot, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(sm.notes, '')) LIKE ? ESCAPE '\\')`
    );
    params.push(likePattern, likePattern, likePattern, likePattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM stock_movements sm
       JOIN products p ON p.id = sm.product_id
       ${whereSql}`
    )
    .get(...params) as { total: number };

  const total = Number(countRow?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const items = db
    .prepare(
      `SELECT sm.*, p.name_fr as product_name_fr, p.name_ar as product_name_ar
       FROM stock_movements sm
       JOIN products p ON p.id = sm.product_id
       ${whereSql}
       ORDER BY sm.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, offset) as unknown as StockMovement[];

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
  };
}

// ============================================================================
// CASH REGISTER SESSIONS
// ============================================================================

export function computeExpectedCash(s: {
  opening_cash_cents: number;
  opening_float_cents: number;
  cash_sales_cents: number;
  cash_returns_cents: number;
  cash_expenses_cents: number;
  supplier_payments_cents: number;
}): number {
  // Exact formula: Opening Cash (+ Float) + Cash Sales - Cash Returns - Cash Expenses - Supplier Payments
  return (
    s.opening_cash_cents +
    s.opening_float_cents +
    s.cash_sales_cents -
    s.cash_returns_cents -
    s.cash_expenses_cents -
    s.supplier_payments_cents
  );
}

export function getActiveCashSession(db: DatabaseSync): CashSession | null {
  const row = db
    .prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1")
    .get() as unknown as CashSession | undefined;
  if (!row) return null;
  row.expected_cash_cents = computeExpectedCash(row);
  return row;
}

export function listCashSessions(db: DatabaseSync, limit = 100): CashSession[] {
  return db
    .prepare('SELECT * FROM cash_sessions ORDER BY id DESC LIMIT ?')
    .all(limit) as unknown as CashSession[];
}

export function openCashSession(
  db: DatabaseSync,
  actor: User,
  input: { opening_cash_cents: number; opening_float_cents?: number; notes?: string }
): CashSession {
  const openingCash = Math.round(Number(input.opening_cash_cents || 0));
  const openingFloat = Math.round(Number(input.opening_float_cents || 0));
  if (openingCash < 0 || openingFloat < 0) {
    throw new AppError(400, 'Opening balances cannot be negative');
  }

  return runTransaction(db, () => {
    const active = db.prepare("SELECT id FROM cash_sessions WHERE status = 'open'").get();
    if (active) {
      throw new AppError(409, 'A cash register session is already open', 'SESSION_ALREADY_OPEN');
    }

    const expected = openingCash + openingFloat;
    const res = db
      .prepare(
        `INSERT INTO cash_sessions (
          user_id, user_name_snapshot, opening_cash_cents, opening_float_cents,
          expected_cash_cents, status, notes
        ) VALUES (?, ?, ?, ?, ?, 'open', ?)`
      )
      .run(actor.id, actor.full_name, openingCash, openingFloat, expected, input.notes?.trim() || null);

    const sessionId = Number(res.lastInsertRowid);
    db.prepare(
      `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
       VALUES (?, 'opening', ?, 'cash_session', ?, ?, ?)`
    ).run(sessionId, expected, sessionId, actor.id, input.notes?.trim() || 'Opening session');

    logAudit(db, actor, 'OPEN_CASH_SESSION', 'cash_session', sessionId, { openingCash, openingFloat });
    return db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(sessionId) as unknown as CashSession;
  });
}

export function closeCashSession(
  db: DatabaseSync,
  actor: User,
  sessionId: number,
  input: { actual_cash_cents: number; notes?: string }
): CashSession {
  const actualCash = Math.round(Number(input.actual_cash_cents));
  if (Number.isNaN(actualCash) || actualCash < 0) {
    throw new AppError(400, 'Actual counted cash must be zero or positive');
  }

  return runTransaction(db, () => {
    const session = db
      .prepare('SELECT * FROM cash_sessions WHERE id = ?')
      .get(sessionId) as unknown as CashSession | undefined;
    if (!session) throw new AppError(404, 'Cash session not found');
    if (session.status !== 'open') throw new AppError(400, 'Cash session is already closed');

    const expected = computeExpectedCash(session);
    const difference = actualCash - expected;

    db.prepare(
      `UPDATE cash_sessions SET
        expected_cash_cents = ?,
        actual_cash_cents = ?,
        difference_cents = ?,
        status = 'closed',
        closed_at = datetime('now'),
        notes = COALESCE(?, notes)
       WHERE id = ?`
    ).run(expected, actualCash, difference, input.notes?.trim() || null, sessionId);

    db.prepare(
      `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
       VALUES (?, 'closing', ?, 'cash_session', ?, ?, ?)`
    ).run(sessionId, actualCash, sessionId, actor.id, `Expected ${expected}, Actual ${actualCash}, Diff ${difference}`);

    logAudit(db, actor, 'CLOSE_CASH_SESSION', 'cash_session', sessionId, {
      expected,
      actualCash,
      difference,
    });

    return db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(sessionId) as unknown as CashSession;
  });
}

// ============================================================================
// POS SALES
// ============================================================================

export interface SaleLineInput {
  product_id: number;
  qty: number;
  is_pack: boolean;
  barcode_scanned?: string | null;
}

export function createSale(
  db: DatabaseSync,
  actor: User,
  input: { items: SaleLineInput[]; amount_received_cents: number },
  lang: 'fr' | 'ar' = 'fr'
) {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new AppError(400, 'Cart is empty');
  }

  return runTransaction(db, () => {
    const activeSession = getActiveCashSession(db);
    if (!activeSession) {
      throw new AppError(400, 'Open a cash register session before completing sales', 'NO_OPEN_CASH_SESSION');
    }

    const settings = getSettings(db);
    const allowNegative = settings.allow_negative_stock === 'true';
    const prefix = settings.invoice_prefix || 'FAC';

    // Validate all lines & accumulate base units required per product
    const requiredByProduct = new Map<number, number>();
    const preparedLines: Array<{
      product: Product;
      qty: number;
      isPack: boolean;
      unitsPerPack: number;
      baseUnitsDeducted: number;
      unitPriceCents: number;
      lineTotalCents: number;
      barcodeScanned: string | null;
    }> = [];

    let totalCents = 0;

    for (const item of input.items) {
      const qty = roundQty(Number(item.qty));
      if (Number.isNaN(qty) || qty <= 0) {
        throw new AppError(400, 'Quantity must be positive');
      }

      const product = db
        .prepare('SELECT * FROM products WHERE id = ? AND is_active = 1')
        .get(item.product_id) as unknown as Product | undefined;
      if (!product) {
        throw new AppError(404, `Product #${item.product_id} not found or inactive`);
      }

      if (item.is_pack && !product.has_pack) {
        throw new AppError(400, `Product "${product.name_fr}" is not configured for pack sales`);
      }

      if (!item.is_pack && !product.allow_decimal && !Number.isInteger(qty)) {
        throw new AppError(400, `Product "${product.name_fr}" does not allow decimal quantities`);
      }
      if (item.is_pack && !Number.isInteger(qty)) {
        throw new AppError(400, 'Pack quantity must be a whole number');
      }

      const unitsPerPackSnapshot = product.has_pack ? Math.max(1, product.units_per_pack) : 1;
      const baseUnits = item.is_pack
        ? roundQty(qty * Math.max(1, product.units_per_pack))
        : qty;

      let unitPrice = product.unit_selling_price_cents;
      let lineTotal = 0;

      if (item.is_pack) {
        const packUnits = Math.max(1, product.units_per_pack);
        unitPrice = Number(product.pack_selling_price_cents ?? product.unit_selling_price_cents * packUnits);
        lineTotal = Math.round(qty * unitPrice);
      } else {
        const pricing = calculateTieredLinePricing(product, qty);
        unitPrice = pricing.unitPriceCents;
        lineTotal = pricing.lineTotalCents;
      }

      requiredByProduct.set(product.id, roundQty((requiredByProduct.get(product.id) || 0) + baseUnits));
      totalCents += lineTotal;

      preparedLines.push({
        product,
        qty,
        isPack: !!item.is_pack,
        unitsPerPack: unitsPerPackSnapshot,
        baseUnitsDeducted: baseUnits,
        unitPriceCents: unitPrice,
        lineTotalCents: lineTotal,
        barcodeScanned: item.barcode_scanned ?? null,
      });
    }

    // Stock consistency check across aggregated base units
    if (!allowNegative) {
      for (const [productId, needed] of requiredByProduct.entries()) {
        const prod = db.prepare('SELECT name_fr, stock_qty FROM products WHERE id = ?').get(productId) as {
          name_fr: string;
          stock_qty: number;
        };
        if (roundQty(prod.stock_qty) < needed) {
          throw new AppError(
            400,
            `Insufficient stock for ${prod.name_fr}: available ${prod.stock_qty}, requested ${needed}`,
            'INSUFFICIENT_STOCK'
          );
        }
      }
    }

    const amountReceived = Math.round(Number(input.amount_received_cents));
    if (Number.isNaN(amountReceived) || amountReceived < totalCents) {
      throw new AppError(400, 'Amount received is less than total', 'INSUFFICIENT_PAYMENT');
    }
    const changeCents = amountReceived - totalCents;

    const invoiceNumber = nextSequenceNumber(db, 'sales', 'invoice_number', prefix);
    const saleRes = db
      .prepare(
        `INSERT INTO sales (
          invoice_number, user_id, cashier_name_snapshot, cash_session_id,
          total_cents, amount_received_cents, change_cents, payment_method
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'cash')`
      )
      .run(
        invoiceNumber,
        actor.id,
        actor.full_name,
        activeSession.id,
        totalCents,
        amountReceived,
        changeCents
      );
    const saleId = Number(saleRes.lastInsertRowid);

    const insertItem = db.prepare(
      `INSERT INTO sale_items (
        sale_id, product_id, product_name_snapshot, barcode_scanned, is_pack,
        units_per_pack_snapshot, qty, base_units_deducted, unit_price_cents,
        unit_cost_cents_snapshot, line_total_cents
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const updateStock = db.prepare(
      `UPDATE products SET stock_qty = ?, updated_at = datetime('now') WHERE id = ?`
    );

    const insertMove = db.prepare(
      `INSERT INTO stock_movements (
        product_id, movement_type, quantity_delta, previous_stock, new_stock,
        reference_type, reference_id, user_id, user_name_snapshot, notes
      ) VALUES (?, 'sale', ?, ?, ?, 'sale', ?, ?, ?, ?)`
    );

    for (const line of preparedLines) {
      const currentRow = db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(line.product.id) as {
        stock_qty: number;
      };
      const prevStock = roundQty(currentRow.stock_qty);
      const newStock = roundQty(prevStock - line.baseUnitsDeducted);

      const snapshotName = lang === 'ar' ? line.product.name_ar : line.product.name_fr;
      insertItem.run(
        saleId,
        line.product.id,
        snapshotName,
        line.barcodeScanned,
        line.isPack ? 1 : 0,
        line.unitsPerPack,
        line.qty,
        line.baseUnitsDeducted,
        line.unitPriceCents,
        line.product.purchase_price_cents,
        line.lineTotalCents
      );

      updateStock.run(newStock, line.product.id);
      insertMove.run(
        line.product.id,
        -line.baseUnitsDeducted,
        prevStock,
        newStock,
        saleId,
        actor.id,
        actor.full_name,
        `${invoiceNumber} (${line.isPack ? `${line.qty} pack x ${line.unitsPerPack}` : `${line.qty} unit`})`
      );
    }

    // Update cash session totals
    const nextSales = activeSession.cash_sales_cents + totalCents;
    const nextExpected = computeExpectedCash({
      ...activeSession,
      cash_sales_cents: nextSales,
    });
    db.prepare(
      'UPDATE cash_sessions SET cash_sales_cents = ?, expected_cash_cents = ? WHERE id = ?'
    ).run(nextSales, nextExpected, activeSession.id);

    db.prepare(
      `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
       VALUES (?, 'sale', ?, 'sale', ?, ?, ?)`
    ).run(activeSession.id, totalCents, saleId, actor.id, invoiceNumber);

    logAudit(db, actor, 'CREATE_SALE', 'sale', saleId, { invoiceNumber, totalCents });

    return getSaleById(db, saleId);
  });
}

export function listSales(db: DatabaseSync, limit = 150) {
  return db
    .prepare('SELECT * FROM sales ORDER BY id DESC LIMIT ?')
    .all(limit);
}

export function getSaleById(db: DatabaseSync, saleId: number) {
  const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
  if (!sale) throw new AppError(404, 'Sale invoice not found');
  const items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
  return { ...sale, items };
}

// ============================================================================
// RETURNS MANAGEMENT
// ============================================================================

export function createReturn(
  db: DatabaseSync,
  actor: User,
  input: {
    items: Array<{ product_id: number; qty: number; condition: 'sellable' | 'damaged' }>;
    notes?: string;
  },
  lang: 'fr' | 'ar' = 'fr'
) {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new AppError(400, 'Return items list cannot be empty');
  }

  return runTransaction(db, () => {
    const activeSession = getActiveCashSession(db);
    if (!activeSession) {
      throw new AppError(400, 'Open a cash register session before processing returns', 'NO_OPEN_CASH_SESSION');
    }

    const settings = getSettings(db);
    const prefix = settings.return_prefix || 'RET';
    const returnNumber = nextSequenceNumber(db, 'return_invoices', 'return_number', prefix);

    let totalCents = 0;
    const prepared: Array<{
      product: Product;
      qty: number;
      condition: 'sellable' | 'damaged';
      unitPriceCents: number;
      lineTotalCents: number;
    }> = [];

    for (const item of input.items) {
      const qty = roundQty(Number(item.qty));
      if (Number.isNaN(qty) || qty <= 0) throw new AppError(400, 'Return quantity must be positive');
      if (item.condition !== 'sellable' && item.condition !== 'damaged') {
        throw new AppError(400, 'Invalid return condition');
      }

      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id) as unknown as
        | Product
        | undefined;
      if (!product) throw new AppError(404, `Product #${item.product_id} not found`);

      if (!product.allow_decimal && !Number.isInteger(qty)) {
        throw new AppError(400, `Product "${product.name_fr}" does not allow decimal quantities`);
      }

      const lineTotal = Math.round(qty * product.unit_selling_price_cents);
      totalCents += lineTotal;
      prepared.push({
        product,
        qty,
        condition: item.condition,
        unitPriceCents: product.unit_selling_price_cents,
        lineTotalCents: lineTotal,
      });
    }

    const retRes = db
      .prepare(
        `INSERT INTO return_invoices (
          return_number, user_id, user_name_snapshot, cash_session_id, total_cents, notes
        ) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(returnNumber, actor.id, actor.full_name, activeSession.id, totalCents, input.notes?.trim() || null);
    const returnId = Number(retRes.lastInsertRowid);

    const insertItem = db.prepare(
      `INSERT INTO return_items (
        return_invoice_id, product_id, product_name_snapshot, qty, unit_price_cents, line_total_cents, condition
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    const insertMove = db.prepare(
      `INSERT INTO stock_movements (
        product_id, movement_type, quantity_delta, previous_stock, new_stock,
        reference_type, reference_id, user_id, user_name_snapshot, notes
      ) VALUES (?, ?, ?, ?, ?, 'return', ?, ?, ?, ?)`
    );

    for (const line of prepared) {
      const currentRow = db
        .prepare('SELECT stock_qty, damaged_qty FROM products WHERE id = ?')
        .get(line.product.id) as { stock_qty: number; damaged_qty: number };
      const prevStock = roundQty(currentRow.stock_qty);
      const snapshotName = lang === 'ar' ? line.product.name_ar : line.product.name_fr;

      insertItem.run(
        returnId,
        line.product.id,
        snapshotName,
        line.qty,
        line.unitPriceCents,
        line.lineTotalCents,
        line.condition
      );

      if (line.condition === 'sellable') {
        const newStock = roundQty(prevStock + line.qty);
        db.prepare(`UPDATE products SET stock_qty = ?, updated_at = datetime('now') WHERE id = ?`).run(
          newStock,
          line.product.id
        );
        insertMove.run(
          line.product.id,
          'return_sellable',
          line.qty,
          prevStock,
          newStock,
          returnId,
          actor.id,
          actor.full_name,
          `${returnNumber} (sellable)`
        );
      } else {
        const newDamaged = roundQty(currentRow.damaged_qty + line.qty);
        db.prepare(`UPDATE products SET damaged_qty = ?, updated_at = datetime('now') WHERE id = ?`).run(
          newDamaged,
          line.product.id
        );
        insertMove.run(
          line.product.id,
          'return_damaged',
          0,
          prevStock,
          prevStock,
          returnId,
          actor.id,
          actor.full_name,
          `${returnNumber} (damaged +${line.qty} to damaged stock)`
        );
      }
    }

    const nextReturns = activeSession.cash_returns_cents + totalCents;
    const nextExpected = computeExpectedCash({
      ...activeSession,
      cash_returns_cents: nextReturns,
    });
    db.prepare(
      'UPDATE cash_sessions SET cash_returns_cents = ?, expected_cash_cents = ? WHERE id = ?'
    ).run(nextReturns, nextExpected, activeSession.id);

    db.prepare(
      `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
       VALUES (?, 'return', ?, 'return', ?, ?, ?)`
    ).run(activeSession.id, -totalCents, returnId, actor.id, returnNumber);

    logAudit(db, actor, 'CREATE_RETURN', 'return', returnId, { returnNumber, totalCents });
    return getReturnById(db, returnId);
  });
}

export function listReturns(db: DatabaseSync, limit = 150) {
  return db.prepare('SELECT * FROM return_invoices ORDER BY id DESC LIMIT ?').all(limit);
}

export function getReturnById(db: DatabaseSync, id: number) {
  const ret = db.prepare('SELECT * FROM return_invoices WHERE id = ?').get(id);
  if (!ret) throw new AppError(404, 'Return invoice not found');
  const items = db.prepare('SELECT * FROM return_items WHERE return_invoice_id = ?').all(id);
  return { ...ret, items };
}

// ============================================================================
// SUPPLIERS & PURCHASES
// ============================================================================

export function listSuppliers(db: DatabaseSync) {
  return db.prepare('SELECT * FROM suppliers ORDER BY id DESC').all();
}

export function createSupplier(
  db: DatabaseSync,
  actor: User,
  input: {
    name: string;
    phone?: string;
    address?: string;
    email?: string;
    notes?: string;
    opening_balance_cents?: number;
  }
) {
  const name = input.name.trim();
  if (!name) throw new AppError(400, 'Supplier name is required');
  const opening = Math.round(Number(input.opening_balance_cents || 0));

  return runTransaction(db, () => {
    const res = db
      .prepare(
        `INSERT INTO suppliers (name, phone, address, email, notes, opening_balance_cents, current_balance_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        name,
        input.phone?.trim() || null,
        input.address?.trim() || null,
        input.email?.trim() || null,
        input.notes?.trim() || null,
        opening,
        opening
      );
    const id = Number(res.lastInsertRowid);
    logAudit(db, actor, 'CREATE_SUPPLIER', 'supplier', id, { name });
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
  });
}

export function updateSupplier(
  db: DatabaseSync,
  actor: User,
  supplierId: number,
  input: { name?: string; phone?: string; address?: string; email?: string; notes?: string; is_active?: number }
) {
  return runTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId) as
      | { name: string; phone: string | null; address: string | null; email: string | null; notes: string | null; is_active: number }
      | undefined;
    if (!existing) throw new AppError(404, 'Supplier not found');

    const name = input.name?.trim() || existing.name;
    db.prepare(
      `UPDATE suppliers SET name = ?, phone = ?, address = ?, email = ?, notes = ?, is_active = ? WHERE id = ?`
    ).run(
      name,
      input.phone !== undefined ? input.phone?.trim() || null : existing.phone,
      input.address !== undefined ? input.address?.trim() || null : existing.address,
      input.email !== undefined ? input.email?.trim() || null : existing.email,
      input.notes !== undefined ? input.notes?.trim() || null : existing.notes,
      input.is_active !== undefined ? (input.is_active ? 1 : 0) : existing.is_active,
      supplierId
    );
    logAudit(db, actor, 'UPDATE_SUPPLIER', 'supplier', supplierId, { name });
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId);
  });
}

export function getSupplierStatement(db: DatabaseSync, supplierId: number) {
  const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId);
  if (!supplier) throw new AppError(404, 'Supplier not found');
  const invoices = db
    .prepare('SELECT * FROM purchase_invoices WHERE supplier_id = ? ORDER BY invoice_date DESC, id DESC')
    .all(supplierId);
  const payments = db
    .prepare('SELECT * FROM supplier_payments WHERE supplier_id = ? ORDER BY payment_date DESC, id DESC')
    .all(supplierId);
  return { supplier, invoices, payments };
}

export function createPurchaseInvoice(
  db: DatabaseSync,
  actor: User,
  input: {
    supplier_id: number;
    supplier_ref?: string;
    invoice_date?: string;
    paid_cents: number;
    pay_from_cash_register?: boolean;
    notes?: string;
    items: Array<{ product_id: number; qty: number; unit_cost_cents: number }>;
  }
) {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new AppError(400, 'Purchase invoice must contain at least one item');
  }

  return runTransaction(db, () => {
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(input.supplier_id) as
      | { id: number; name: string; current_balance_cents: number }
      | undefined;
    if (!supplier) throw new AppError(404, 'Supplier not found');

    const supplierRef = input.supplier_ref?.trim() || null;
    if (supplierRef) {
      const dupRef = db
        .prepare('SELECT id FROM purchase_invoices WHERE supplier_id = ? AND supplier_ref = ?')
        .get(supplier.id, supplierRef);
      if (dupRef) {
        throw new AppError(409, 'Duplicate supplier invoice reference', 'DUPLICATE_PURCHASE_REF');
      }
    }

    const settings = getSettings(db);
    const prefix = settings.purchase_prefix || 'ACH';
    const costingPolicy = settings.costing_policy || 'last_cost';
    const invoiceNumber = nextSequenceNumber(db, 'purchase_invoices', 'invoice_number', prefix);
    const invoiceDate = input.invoice_date?.slice(0, 10) || todayISO();

    let totalCents = 0;
    const prepared: Array<{
      product: Product;
      qty: number;
      unitCostCents: number;
      lineTotalCents: number;
    }> = [];

    for (const item of input.items) {
      const qty = roundQty(Number(item.qty));
      const unitCost = Math.round(Number(item.unit_cost_cents));
      if (Number.isNaN(qty) || qty <= 0) throw new AppError(400, 'Purchase quantity must be positive');
      if (Number.isNaN(unitCost) || unitCost < 0) throw new AppError(400, 'Purchase cost cannot be negative');

      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id) as unknown as
        | Product
        | undefined;
      if (!product) throw new AppError(404, `Product #${item.product_id} not found`);

      const lineTotal = Math.round(qty * unitCost);
      totalCents += lineTotal;
      prepared.push({ product, qty, unitCostCents: unitCost, lineTotalCents: lineTotal });
    }

    const paidCents = Math.round(Number(input.paid_cents || 0));
    if (paidCents < 0 || paidCents > totalCents) {
      throw new AppError(400, 'Paid amount must be between 0 and invoice total');
    }
    const remainingCents = totalCents - paidCents;
    const status = remainingCents === 0 ? 'paid' : paidCents > 0 ? 'partial' : 'unpaid';

    const activeSession = paidCents > 0 && input.pay_from_cash_register !== false ? getActiveCashSession(db) : null;

    const invRes = db
      .prepare(
        `INSERT INTO purchase_invoices (
          invoice_number, supplier_id, supplier_ref, user_id, total_cents,
          paid_cents, remaining_cents, costing_policy, status, invoice_date, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        invoiceNumber,
        supplier.id,
        supplierRef,
        actor.id,
        totalCents,
        paidCents,
        remainingCents,
        costingPolicy,
        status,
        invoiceDate,
        input.notes?.trim() || null
      );
    const purchaseId = Number(invRes.lastInsertRowid);

    const insertItem = db.prepare(
      `INSERT INTO purchase_items (
        purchase_invoice_id, product_id, product_name_snapshot, qty, unit_cost_cents, line_total_cents
      ) VALUES (?, ?, ?, ?, ?, ?)`
    );
    const insertMove = db.prepare(
      `INSERT INTO stock_movements (
        product_id, movement_type, quantity_delta, previous_stock, new_stock,
        reference_type, reference_id, user_id, user_name_snapshot, notes
      ) VALUES (?, 'purchase', ?, ?, ?, 'purchase', ?, ?, ?, ?)`
    );

    for (const line of prepared) {
      const current = db
        .prepare('SELECT stock_qty, purchase_price_cents FROM products WHERE id = ?')
        .get(line.product.id) as { stock_qty: number; purchase_price_cents: number };
      const prevStock = roundQty(current.stock_qty);
      const newStock = roundQty(prevStock + line.qty);

      let nextCost = current.purchase_price_cents;
      if (costingPolicy === 'last_cost') {
        nextCost = line.unitCostCents;
      } else if (costingPolicy === 'weighted_average') {
        const existingQty = Math.max(0, prevStock);
        const totalUnits = existingQty + line.qty;
        if (totalUnits > 0) {
          nextCost = Math.round(
            (existingQty * current.purchase_price_cents + line.qty * line.unitCostCents) / totalUnits
          );
        } else {
          nextCost = line.unitCostCents;
        }
      }

      insertItem.run(
        purchaseId,
        line.product.id,
        line.product.name_fr,
        line.qty,
        line.unitCostCents,
        line.lineTotalCents
      );
      db.prepare(
        `UPDATE products SET stock_qty = ?, purchase_price_cents = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(newStock, nextCost, line.product.id);

      insertMove.run(
        line.product.id,
        line.qty,
        prevStock,
        newStock,
        purchaseId,
        actor.id,
        actor.full_name,
        `${invoiceNumber} (${supplier.name})`
      );
    }

    // Add unpaid debt to supplier balance
    if (remainingCents > 0) {
      db.prepare('UPDATE suppliers SET current_balance_cents = current_balance_cents + ? WHERE id = ?').run(
        remainingCents,
        supplier.id
      );
    }

    if (paidCents > 0) {
      const payRes = db
        .prepare(
          `INSERT INTO supplier_payments (
            supplier_id, purchase_invoice_id, user_id, cash_session_id, amount_cents, payment_date, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          supplier.id,
          purchaseId,
          actor.id,
          activeSession?.id ?? null,
          paidCents,
          invoiceDate,
          `Initial payment for ${invoiceNumber}`
        );

      if (activeSession) {
        const nextSupPay = activeSession.supplier_payments_cents + paidCents;
        const nextExpected = computeExpectedCash({
          ...activeSession,
          supplier_payments_cents: nextSupPay,
        });
        db.prepare(
          'UPDATE cash_sessions SET supplier_payments_cents = ?, expected_cash_cents = ? WHERE id = ?'
        ).run(nextSupPay, nextExpected, activeSession.id);

        db.prepare(
          `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
           VALUES (?, 'supplier_payment', ?, 'supplier_payment', ?, ?, ?)`
        ).run(activeSession.id, -paidCents, Number(payRes.lastInsertRowid), actor.id, `${invoiceNumber} (${supplier.name})`);
      }
    }

    logAudit(db, actor, 'CREATE_PURCHASE', 'purchase_invoice', purchaseId, {
      invoiceNumber,
      supplierId: supplier.id,
      totalCents,
      paidCents,
      remainingCents,
    });

    return getPurchaseById(db, purchaseId);
  });
}

export function listPurchases(db: DatabaseSync, limit = 150) {
  return db
    .prepare(
      `SELECT pi.*, s.name as supplier_name, u.full_name as user_name
       FROM purchase_invoices pi
       JOIN suppliers s ON s.id = pi.supplier_id
       JOIN users u ON u.id = pi.user_id
       ORDER BY pi.id DESC LIMIT ?`
    )
    .all(limit);
}

export function getPurchaseById(db: DatabaseSync, id: number) {
  const inv = db
    .prepare(
      `SELECT pi.*, s.name as supplier_name, u.full_name as user_name
       FROM purchase_invoices pi
       JOIN suppliers s ON s.id = pi.supplier_id
       JOIN users u ON u.id = pi.user_id
       WHERE pi.id = ?`
    )
    .get(id);
  if (!inv) throw new AppError(404, 'Purchase invoice not found');
  const items = db.prepare('SELECT * FROM purchase_items WHERE purchase_invoice_id = ?').all(id);
  return { ...inv, items };
}

export function recordSupplierPayment(
  db: DatabaseSync,
  actor: User,
  input: {
    supplier_id: number;
    purchase_invoice_id?: number | null;
    amount_cents: number;
    payment_date?: string;
    pay_from_cash_register?: boolean;
    notes?: string;
  }
) {
  const amount = Math.round(Number(input.amount_cents));
  if (Number.isNaN(amount) || amount <= 0) {
    throw new AppError(400, 'Payment amount must be positive');
  }

  return runTransaction(db, () => {
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(input.supplier_id) as
      | { id: number; name: string; current_balance_cents: number }
      | undefined;
    if (!supplier) throw new AppError(404, 'Supplier not found');

    if (input.purchase_invoice_id) {
      const inv = db
        .prepare('SELECT * FROM purchase_invoices WHERE id = ? AND supplier_id = ?')
        .get(input.purchase_invoice_id, supplier.id) as
        | { id: number; paid_cents: number; remaining_cents: number; total_cents: number }
        | undefined;
      if (!inv) throw new AppError(404, 'Purchase invoice not found for this supplier');
      if (amount > inv.remaining_cents) {
        throw new AppError(400, 'Payment exceeds invoice remaining debt');
      }
      const nextPaid = inv.paid_cents + amount;
      const nextRem = inv.remaining_cents - amount;
      const nextStatus = nextRem === 0 ? 'paid' : 'partial';
      db.prepare(
        'UPDATE purchase_invoices SET paid_cents = ?, remaining_cents = ?, status = ? WHERE id = ?'
      ).run(nextPaid, nextRem, nextStatus, inv.id);
    }

    const activeSession = input.pay_from_cash_register !== false ? getActiveCashSession(db) : null;
    const payDate = input.payment_date?.slice(0, 10) || todayISO();

    const payRes = db
      .prepare(
        `INSERT INTO supplier_payments (
          supplier_id, purchase_invoice_id, user_id, cash_session_id, amount_cents, payment_date, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        supplier.id,
        input.purchase_invoice_id ?? null,
        actor.id,
        activeSession?.id ?? null,
        amount,
        payDate,
        input.notes?.trim() || null
      );
    const paymentId = Number(payRes.lastInsertRowid);

    db.prepare('UPDATE suppliers SET current_balance_cents = current_balance_cents - ? WHERE id = ?').run(
      amount,
      supplier.id
    );

    if (activeSession) {
      const nextSupPay = activeSession.supplier_payments_cents + amount;
      const nextExpected = computeExpectedCash({
        ...activeSession,
        supplier_payments_cents: nextSupPay,
      });
      db.prepare(
        'UPDATE cash_sessions SET supplier_payments_cents = ?, expected_cash_cents = ? WHERE id = ?'
      ).run(nextSupPay, nextExpected, activeSession.id);

      db.prepare(
        `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
         VALUES (?, 'supplier_payment', ?, 'supplier_payment', ?, ?, ?)`
      ).run(activeSession.id, -amount, paymentId, actor.id, input.notes?.trim() || `Supplier ${supplier.name}`);
    }

    logAudit(db, actor, 'SUPPLIER_PAYMENT', 'supplier_payment', paymentId, {
      supplierId: supplier.id,
      amount,
    });

    return db.prepare('SELECT * FROM supplier_payments WHERE id = ?').get(paymentId);
  });
}

// ============================================================================
// EXPENSES
// ============================================================================

export function listExpenses(db: DatabaseSync, filters?: { startDate?: string; endDate?: string; category?: string }) {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.startDate) {
    clauses.push('e.expense_date >= ?');
    params.push(filters.startDate);
  }
  if (filters?.endDate) {
    clauses.push('e.expense_date <= ?');
    params.push(filters.endDate);
  }
  if (filters?.category && filters.category !== 'all') {
    clauses.push('e.category = ?');
    params.push(filters.category);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT e.*, u.full_name as user_name
       FROM expenses e
       JOIN users u ON u.id = e.user_id
       ${where}
       ORDER BY e.expense_date DESC, e.id DESC`
    )
    .all(...params);
}

export function createExpense(
  db: DatabaseSync,
  actor: User,
  input: {
    category: ExpenseCategory;
    amount_cents: number;
    description: string;
    expense_date?: string;
    deduct_from_cash_register?: boolean;
    supplier_id?: number;
  }
) {
  const amount = Math.round(Number(input.amount_cents));
  if (Number.isNaN(amount) || amount <= 0) throw new AppError(400, 'Expense amount must be positive');
  const desc = input.description.trim();
  if (!desc) throw new AppError(400, 'Expense description is required');

  const validCats: ExpenseCategory[] = [
    'rent',
    'electricity',
    'water',
    'transport',
    'maintenance',
    'salaries',
    'supplier_payment',
    'other',
  ];
  if (!validCats.includes(input.category)) {
    throw new AppError(400, 'Invalid expense category');
  }

  // If category is supplier_payment and supplier_id is supplied, integrate without double-counting
  if (input.category === 'supplier_payment' && input.supplier_id) {
    const payment = recordSupplierPayment(db, actor, {
      supplier_id: input.supplier_id,
      amount_cents: amount,
      payment_date: input.expense_date,
      pay_from_cash_register: input.deduct_from_cash_register,
      notes: desc,
    }) as { id: number; cash_session_id: number | null };

    // Record linked reference row in expenses (excluded from general cash_expenses_cents & financial expense double-count)
    const expRes = db
      .prepare(
        `INSERT INTO expenses (category, amount_cents, description, expense_date, user_id, cash_session_id, supplier_payment_id)
         VALUES ('supplier_payment', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        amount,
        desc,
        input.expense_date?.slice(0, 10) || todayISO(),
        actor.id,
        payment.cash_session_id,
        payment.id
      );
    return db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(expRes.lastInsertRowid));
  }

  return runTransaction(db, () => {
    const activeSession = input.deduct_from_cash_register !== false ? getActiveCashSession(db) : null;
    const expDate = input.expense_date?.slice(0, 10) || todayISO();

    const res = db
      .prepare(
        `INSERT INTO expenses (category, amount_cents, description, expense_date, user_id, cash_session_id, supplier_payment_id)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(input.category, amount, desc, expDate, actor.id, activeSession?.id ?? null);
    const expenseId = Number(res.lastInsertRowid);

    if (activeSession) {
      const nextExp = activeSession.cash_expenses_cents + amount;
      const nextExpected = computeExpectedCash({
        ...activeSession,
        cash_expenses_cents: nextExp,
      });
      db.prepare(
        'UPDATE cash_sessions SET cash_expenses_cents = ?, expected_cash_cents = ? WHERE id = ?'
      ).run(nextExp, nextExpected, activeSession.id);

      db.prepare(
        `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
         VALUES (?, 'expense', ?, 'expense', ?, ?, ?)`
      ).run(activeSession.id, -amount, expenseId, actor.id, desc);
    }

    logAudit(db, actor, 'CREATE_EXPENSE', 'expense', expenseId, { category: input.category, amount });
    return db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
  });
}

// ============================================================================
// DASHBOARD & REPORTS (100% CALCULATED FROM SQLITE)
// ============================================================================

export type DashboardMode = 'today' | 'session' | 'range';

export function getDashboardMetrics(
  db: DatabaseSync,
  startDate?: string,
  endDate?: string,
  mode?: DashboardMode
) {
  const effectiveMode: DashboardMode = mode || (startDate || endDate ? 'range' : 'today');
  const start = effectiveMode === 'today' ? todayISO() : startDate || todayISO();
  const end = effectiveMode === 'today' ? todayISO() : endDate || todayISO();
  const startTs = `${start} 00:00:00`;
  const endTs = `${end} 23:59:59`;

  const settings = getSettings(db);
  const expiryDays = Math.max(1, Number.parseInt(settings.expiry_alert_days || '30', 10) || 30);
  const activeCashSession = getActiveCashSession(db);

  let salesAgg = { total_sales_cents: 0, sales_count: 0 };
  let returnsAgg = { total_returns_cents: 0, returns_count: 0 };
  let cogsSales = { cogs_cents: 0 };
  let cogsReturns = { returned_cost_cents: 0 };
  let purchasesAgg = { total_purchases_cents: 0 };
  let supplierPaymentsAgg = { paid_purchases_cents: 0 };
  let expensesAgg = { total_expenses_cents: 0 };
  let bestSelling: Array<Record<string, unknown>> = [];
  let recentSales: Array<Record<string, unknown>> = [];

  if (effectiveMode === 'session') {
    if (activeCashSession) {
      const sid = activeCashSession.id;
      const openedAt = activeCashSession.opened_at;

      salesAgg = db
        .prepare(
          `SELECT COALESCE(SUM(total_cents), 0) as total_sales_cents,
                  COUNT(*) as sales_count
           FROM sales
           WHERE cash_session_id = ?`
        )
        .get(sid) as { total_sales_cents: number; sales_count: number };

      returnsAgg = db
        .prepare(
          `SELECT COALESCE(SUM(total_cents), 0) as total_returns_cents,
                  COUNT(*) as returns_count
           FROM return_invoices
           WHERE cash_session_id = ?`
        )
        .get(sid) as { total_returns_cents: number; returns_count: number };

      cogsSales = db
        .prepare(
          `SELECT COALESCE(SUM(ROUND(si.base_units_deducted * si.unit_cost_cents_snapshot)), 0) as cogs_cents
           FROM sale_items si
           JOIN sales s ON s.id = si.sale_id
           WHERE s.cash_session_id = ?`
        )
        .get(sid) as { cogs_cents: number };

      cogsReturns = db
        .prepare(
          `SELECT COALESCE(SUM(ROUND(ri.qty * COALESCE(p.purchase_price_cents, 0))), 0) as returned_cost_cents
           FROM return_items ri
           JOIN return_invoices r ON r.id = ri.return_invoice_id
           LEFT JOIN products p ON p.id = ri.product_id
           WHERE ri.condition = 'sellable'
             AND r.cash_session_id = ?`
        )
        .get(sid) as { returned_cost_cents: number };

      purchasesAgg = db
        .prepare(
          `SELECT COALESCE(SUM(total_cents), 0) as total_purchases_cents
           FROM purchase_invoices
           WHERE datetime(created_at) >= datetime(?)`
        )
        .get(openedAt) as { total_purchases_cents: number };

      supplierPaymentsAgg = db
        .prepare(
          `SELECT COALESCE(SUM(amount_cents), 0) as paid_purchases_cents
           FROM supplier_payments
           WHERE cash_session_id = ?
              OR (cash_session_id IS NULL AND datetime(created_at) >= datetime(?))`
        )
        .get(sid, openedAt) as { paid_purchases_cents: number };

      expensesAgg = db
        .prepare(
          `SELECT COALESCE(SUM(amount_cents), 0) as total_expenses_cents
           FROM expenses
           WHERE supplier_payment_id IS NULL
             AND (cash_session_id = ?
                  OR (cash_session_id IS NULL AND datetime(created_at) >= datetime(?)))`
        )
        .get(sid, openedAt) as { total_expenses_cents: number };

      bestSelling = db
        .prepare(
          `SELECT COALESCE(si.product_id, -MIN(si.id)) as product_id,
                  MAX(si.product_name_snapshot) as product_name,
                  COALESCE(p.name_fr, MAX(si.product_name_snapshot)) as name_fr,
                  COALESCE(p.name_ar, MAX(si.product_name_snapshot)) as name_ar,
                  SUM(si.base_units_deducted) as total_units,
                  SUM(si.line_total_cents) as total_revenue_cents
           FROM sale_items si
           JOIN sales s ON s.id = si.sale_id
           LEFT JOIN products p ON p.id = si.product_id
           WHERE s.cash_session_id = ?
           GROUP BY COALESCE(CAST(si.product_id AS TEXT), 'deleted:' || si.product_name_snapshot)
           ORDER BY total_revenue_cents DESC LIMIT 8`
        )
        .all(sid) as Array<Record<string, unknown>>;

      recentSales = db
        .prepare('SELECT * FROM sales WHERE cash_session_id = ? ORDER BY id DESC LIMIT 10')
        .all(sid) as Array<Record<string, unknown>>;
    }
  } else {
    salesAgg = db
      .prepare(
        `SELECT COALESCE(SUM(total_cents), 0) as total_sales_cents,
                COUNT(*) as sales_count
         FROM sales
         WHERE datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?)`
      )
      .get(startTs, endTs) as { total_sales_cents: number; sales_count: number };

    returnsAgg = db
      .prepare(
        `SELECT COALESCE(SUM(total_cents), 0) as total_returns_cents,
                COUNT(*) as returns_count
         FROM return_invoices
         WHERE datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?)`
      )
      .get(startTs, endTs) as { total_returns_cents: number; returns_count: number };

    cogsSales = db
      .prepare(
        `SELECT COALESCE(SUM(ROUND(si.base_units_deducted * si.unit_cost_cents_snapshot)), 0) as cogs_cents
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         WHERE datetime(s.created_at) >= datetime(?) AND datetime(s.created_at) <= datetime(?)`
      )
      .get(startTs, endTs) as { cogs_cents: number };

    cogsReturns = db
      .prepare(
        `SELECT COALESCE(SUM(ROUND(ri.qty * COALESCE(p.purchase_price_cents, 0))), 0) as returned_cost_cents
         FROM return_items ri
         JOIN return_invoices r ON r.id = ri.return_invoice_id
         LEFT JOIN products p ON p.id = ri.product_id
         WHERE ri.condition = 'sellable'
           AND datetime(r.created_at) >= datetime(?) AND datetime(r.created_at) <= datetime(?)`
      )
      .get(startTs, endTs) as { returned_cost_cents: number };

    purchasesAgg = db
      .prepare(
        `SELECT COALESCE(SUM(total_cents), 0) as total_purchases_cents
         FROM purchase_invoices
         WHERE invoice_date >= ? AND invoice_date <= ?`
      )
      .get(start, end) as { total_purchases_cents: number };

    supplierPaymentsAgg = db
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) as paid_purchases_cents
         FROM supplier_payments
         WHERE payment_date >= ? AND payment_date <= ?`
      )
      .get(start, end) as { paid_purchases_cents: number };

    expensesAgg = db
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) as total_expenses_cents
         FROM expenses
         WHERE supplier_payment_id IS NULL
           AND expense_date >= ? AND expense_date <= ?`
      )
      .get(start, end) as { total_expenses_cents: number };

    bestSelling = db
      .prepare(
        `SELECT COALESCE(si.product_id, -MIN(si.id)) as product_id,
                MAX(si.product_name_snapshot) as product_name,
                COALESCE(p.name_fr, MAX(si.product_name_snapshot)) as name_fr,
                COALESCE(p.name_ar, MAX(si.product_name_snapshot)) as name_ar,
                SUM(si.base_units_deducted) as total_units,
                SUM(si.line_total_cents) as total_revenue_cents
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         LEFT JOIN products p ON p.id = si.product_id
         WHERE datetime(s.created_at) >= datetime(?) AND datetime(s.created_at) <= datetime(?)
         GROUP BY COALESCE(CAST(si.product_id AS TEXT), 'deleted:' || si.product_name_snapshot)
         ORDER BY total_revenue_cents DESC LIMIT 8`
      )
      .all(startTs, endTs) as Array<Record<string, unknown>>;

    recentSales = db
      .prepare(
        `SELECT * FROM sales
         WHERE datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?)
         ORDER BY id DESC LIMIT 10`
      )
      .all(startTs, endTs) as Array<Record<string, unknown>>;
  }

  const netSales = salesAgg.total_sales_cents - returnsAgg.total_returns_cents;
  const netCogs = Math.max(0, cogsSales.cogs_cents - cogsReturns.returned_cost_cents);
  const grossProfit = netSales - netCogs;

  const productStats = db
    .prepare(
      `SELECT COUNT(*) as total_products,
              SUM(CASE WHEN stock_qty <= 0 THEN 1 ELSE 0 END) as out_of_stock_count,
              SUM(CASE WHEN stock_qty > 0 AND stock_qty <= min_stock_qty THEN 1 ELSE 0 END) as low_stock_count
       FROM products WHERE is_active = 1`
    )
    .get() as { total_products: number; out_of_stock_count: number; low_stock_count: number };

  const lowStockProducts = db
    .prepare(
      `SELECT id, name_fr, name_ar, stock_qty, min_stock_qty
       FROM products
       WHERE is_active = 1 AND stock_qty <= min_stock_qty
       ORDER BY stock_qty ASC LIMIT 12`
    )
    .all();

  const expiringProducts = db
    .prepare(
      `SELECT id, name_fr, name_ar, expiration_date, stock_qty
       FROM products
       WHERE is_active = 1 AND expiration_date IS NOT NULL AND expiration_date != ''
         AND date(expiration_date) <= date('now', '+' || ? || ' days')
       ORDER BY date(expiration_date) ASC LIMIT 12`
    )
    .all(expiryDays);

  const dailyChart = db
    .prepare(
      `SELECT substr(created_at, 1, 10) as day,
              SUM(total_cents) as sales_cents,
              COUNT(*) as invoice_count
       FROM sales
       WHERE date(created_at) >= date('now', '-13 days')
       GROUP BY substr(created_at, 1, 10)
       ORDER BY day ASC`
    )
    .all();

  const monthlyChart = db
    .prepare(
      `SELECT substr(created_at, 1, 7) as month,
              SUM(total_cents) as sales_cents
       FROM sales
       WHERE date(created_at) >= date('now', '-11 months')
       GROUP BY substr(created_at, 1, 7)
       ORDER BY month ASC`
    )
    .all();

  return {
    mode: effectiveMode,
    range: { start, end },
    kpis: {
      total_sales_cents: salesAgg.total_sales_cents,
      total_returns_cents: returnsAgg.total_returns_cents,
      net_sales_cents: netSales,
      total_purchase_cost_cents: purchasesAgg.total_purchases_cents,
      paid_purchase_cost_cents: supplierPaymentsAgg.paid_purchases_cents,
      cogs_cents: netCogs,
      gross_profit_cents: grossProfit,
      total_expenses_cents: expensesAgg.total_expenses_cents,
      sales_count: salesAgg.sales_count,
      returns_count: returnsAgg.returns_count,
      total_products: productStats.total_products || 0,
      low_stock_count: productStats.low_stock_count || 0,
      out_of_stock_count: productStats.out_of_stock_count || 0,
      expiring_count: expiringProducts.length,
    },
    lowStockProducts,
    expiringProducts,
    bestSelling,
    recentSales,
    dailyChart,
    monthlyChart,
    activeCashSession,
  };
}

export function getReports(
  db: DatabaseSync,
  filters: {
    startDate?: string;
    endDate?: string;
    categoryId?: number;
    productId?: number;
    supplierId?: number;
    userId?: number;
  }
) {
  const start = filters.startDate || '2000-01-01';
  const end = filters.endDate || '2099-12-31';
  const startTs = `${start} 00:00:00`;
  const endTs = `${end} 23:59:59`;

  // Sales by product & profit by product
  const prodClauses = [`datetime(s.created_at) >= datetime(?)`, `datetime(s.created_at) <= datetime(?)`];
  const prodParams: Array<string | number> = [startTs, endTs];
  if (filters.categoryId) {
    prodClauses.push('p.category_id = ?');
    prodParams.push(filters.categoryId);
  }
  if (filters.productId) {
    prodClauses.push('si.product_id = ?');
    prodParams.push(filters.productId);
  }
  if (filters.userId) {
    prodClauses.push('s.user_id = ?');
    prodParams.push(filters.userId);
  }

  const salesByProduct = db
    .prepare(
      `SELECT COALESCE(si.product_id, -MIN(si.id)) as product_id,
              COALESCE(p.name_fr, MAX(si.product_name_snapshot)) as name_fr,
              COALESCE(p.name_ar, MAX(si.product_name_snapshot)) as name_ar,
              c.name_fr as category_fr, c.name_ar as category_ar,
              SUM(si.base_units_deducted) as units_sold,
              SUM(si.line_total_cents) as revenue_cents,
              SUM(ROUND(si.base_units_deducted * si.unit_cost_cents_snapshot)) as cogs_cents,
              SUM(si.line_total_cents) - SUM(ROUND(si.base_units_deducted * si.unit_cost_cents_snapshot)) as profit_cents
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE ${prodClauses.join(' AND ')}
       GROUP BY COALESCE(CAST(si.product_id AS TEXT), 'deleted:' || si.product_name_snapshot)
       ORDER BY revenue_cents DESC`
    )
    .all(...prodParams);

  const salesByCategory = db
    .prepare(
      `SELECT COALESCE(c.id, 0) as category_id,
              COALESCE(c.name_fr, 'Sans catégorie') as category_fr,
              COALESCE(c.name_ar, 'بدون فئة') as category_ar,
              SUM(si.base_units_deducted) as units_sold,
              SUM(si.line_total_cents) as revenue_cents
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE ${prodClauses.join(' AND ')}
       GROUP BY COALESCE(c.id, 0)
       ORDER BY revenue_cents DESC`
    )
    .all(...prodParams);

  const cashierClauses = [`datetime(s.created_at) >= datetime(?)`, `datetime(s.created_at) <= datetime(?)`];
  const cashierParams: Array<string | number> = [startTs, endTs];
  if (filters.userId) {
    cashierClauses.push('s.user_id = ?');
    cashierParams.push(filters.userId);
  }

  const salesByCashier = db
    .prepare(
      `SELECT s.user_id, s.cashier_name_snapshot as cashier_name,
              COUNT(*) as invoice_count,
              SUM(s.total_cents) as revenue_cents
       FROM sales s
       WHERE ${cashierClauses.join(' AND ')}
       GROUP BY s.user_id
       ORDER BY revenue_cents DESC`
    )
    .all(...cashierParams);

  const inventoryValuation = db
    .prepare(
      `SELECT p.id, p.name_fr, p.name_ar, p.stock_qty, p.damaged_qty, p.min_stock_qty,
              p.purchase_price_cents, p.unit_selling_price_cents, p.expiration_date,
              ROUND(p.stock_qty * p.purchase_price_cents) as cost_value_cents,
              ROUND(p.stock_qty * p.unit_selling_price_cents) as retail_value_cents
       FROM products p
       WHERE p.is_active = 1
       ORDER BY cost_value_cents DESC`
    )
    .all();

  const purClauses = ['pi.invoice_date >= ?', 'pi.invoice_date <= ?'];
  const purParams: Array<string | number> = [start, end];
  if (filters.supplierId) {
    purClauses.push('pi.supplier_id = ?');
    purParams.push(filters.supplierId);
  }

  const purchasesReport = db
    .prepare(
      `SELECT pi.id, pi.invoice_number, pi.invoice_date, pi.supplier_ref,
              s.name as supplier_name, pi.total_cents, pi.paid_cents, pi.remaining_cents, pi.status
       FROM purchase_invoices pi
       JOIN suppliers s ON s.id = pi.supplier_id
       WHERE ${purClauses.join(' AND ')}
       ORDER BY pi.invoice_date DESC, pi.id DESC`
    )
    .all(...purParams);

  const supplierBalances = db
    .prepare('SELECT id, name, phone, opening_balance_cents, current_balance_cents FROM suppliers ORDER BY current_balance_cents DESC')
    .all();

  const rawCashSessions = db
    .prepare(
      `SELECT * FROM cash_sessions
       WHERE (datetime(opened_at) >= datetime(?) AND datetime(opened_at) <= datetime(?))
          OR (closed_at IS NOT NULL AND datetime(closed_at) >= datetime(?) AND datetime(closed_at) <= datetime(?))
       ORDER BY id DESC`
    )
    .all(startTs, endTs, startTs, endTs) as unknown as CashSession[];

  const salesCountMap = new Map<number, number>();
  for (const row of db
    .prepare(
      `SELECT cash_session_id, COUNT(*) as cnt
       FROM sales WHERE cash_session_id IS NOT NULL
       GROUP BY cash_session_id`
    )
    .all() as Array<{ cash_session_id: number; cnt: number }>) {
    salesCountMap.set(row.cash_session_id, row.cnt);
  }

  const salesCogsMap = new Map<number, number>();
  for (const row of db
    .prepare(
      `SELECT s.cash_session_id,
              COALESCE(SUM(ROUND(si.base_units_deducted * si.unit_cost_cents_snapshot)), 0) as cogs_cents
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.cash_session_id IS NOT NULL
       GROUP BY s.cash_session_id`
    )
    .all() as Array<{ cash_session_id: number; cogs_cents: number }>) {
    salesCogsMap.set(row.cash_session_id, row.cogs_cents);
  }

  const returnsCountMap = new Map<number, number>();
  for (const row of db
    .prepare(
      `SELECT cash_session_id, COUNT(*) as cnt
       FROM return_invoices WHERE cash_session_id IS NOT NULL
       GROUP BY cash_session_id`
    )
    .all() as Array<{ cash_session_id: number; cnt: number }>) {
    returnsCountMap.set(row.cash_session_id, row.cnt);
  }

  const returnsCogsMap = new Map<number, number>();
  for (const row of db
    .prepare(
      `SELECT r.cash_session_id,
              COALESCE(SUM(ROUND(ri.qty * COALESCE(p.purchase_price_cents, 0))), 0) as returned_cost_cents
       FROM return_items ri
       JOIN return_invoices r ON r.id = ri.return_invoice_id
       LEFT JOIN products p ON p.id = ri.product_id
       WHERE ri.condition = 'sellable' AND r.cash_session_id IS NOT NULL
       GROUP BY r.cash_session_id`
    )
    .all() as Array<{ cash_session_id: number; returned_cost_cents: number }>) {
    returnsCogsMap.set(row.cash_session_id, row.returned_cost_cents);
  }

  const expensesCountMap = new Map<number, number>();
  for (const row of db
    .prepare(
      `SELECT cash_session_id, COUNT(*) as cnt
       FROM expenses
       WHERE cash_session_id IS NOT NULL AND supplier_payment_id IS NULL
       GROUP BY cash_session_id`
    )
    .all() as Array<{ cash_session_id: number; cnt: number }>) {
    expensesCountMap.set(row.cash_session_id, row.cnt);
  }

  const cashSessions = rawCashSessions.map((c) => {
    const expectedCash = c.status === 'open' ? computeExpectedCash(c) : c.expected_cash_cents;
    const netSales = c.cash_sales_cents - c.cash_returns_cents;
    const cogs = Math.max(0, (salesCogsMap.get(c.id) || 0) - (returnsCogsMap.get(c.id) || 0));
    return {
      ...c,
      expected_cash_cents: expectedCash,
      sales_count: salesCountMap.get(c.id) || 0,
      returns_count: returnsCountMap.get(c.id) || 0,
      expenses_count: expensesCountMap.get(c.id) || 0,
      net_sales_cents: netSales,
      cogs_cents: cogs,
      gross_profit_cents: netSales - cogs,
    };
  });

  const expClauses = ['e.supplier_payment_id IS NULL', 'e.expense_date >= ?', 'e.expense_date <= ?'];
  const expParams: Array<string | number> = [start, end];
  if (filters.userId) {
    expClauses.push('e.user_id = ?');
    expParams.push(filters.userId);
  }

  const expensesReport = db
    .prepare(
      `SELECT e.id, e.category, e.amount_cents, e.description, e.expense_date, u.full_name as user_name
       FROM expenses e
       JOIN users u ON u.id = e.user_id
       WHERE ${expClauses.join(' AND ')}
       ORDER BY e.expense_date DESC, e.id DESC`
    )
    .all(...expParams);

  const expensesByCategory = db
    .prepare(
      `SELECT e.category,
              COUNT(*) as expense_count,
              COALESCE(SUM(e.amount_cents), 0) as total_cents
       FROM expenses e
       WHERE ${expClauses.join(' AND ')}
       GROUP BY e.category
       ORDER BY total_cents DESC`
    )
    .all(...expParams);

  const spClauses = ['sp.payment_date >= ?', 'sp.payment_date <= ?'];
  const spParams: Array<string | number> = [start, end];
  if (filters.supplierId) {
    spClauses.push('sp.supplier_id = ?');
    spParams.push(filters.supplierId);
  }

  const supplierPaymentsReport = db
    .prepare(
      `SELECT sp.id, sp.payment_date, sp.amount_cents, sp.notes, sp.purchase_invoice_id,
              s.name as supplier_name, u.full_name as user_name,
              pi.invoice_number as invoice_number
       FROM supplier_payments sp
       JOIN suppliers s ON s.id = sp.supplier_id
       JOIN users u ON u.id = sp.user_id
       LEFT JOIN purchase_invoices pi ON pi.id = sp.purchase_invoice_id
       WHERE ${spClauses.join(' AND ')}
       ORDER BY sp.payment_date DESC, sp.id DESC`
    )
    .all(...spParams);

  const dashboard = getDashboardMetrics(db, start, end);

  return {
    summary: dashboard.kpis,
    salesByProduct,
    salesByCategory,
    salesByCashier,
    inventoryValuation,
    purchasesReport,
    supplierPaymentsReport,
    supplierBalances,
    cashSessions,
    expensesReport,
    expensesByCategory,
  };
}

// ============================================================================
// AUDIT LOGS, BACKUP & RESTORE
// ============================================================================

export function listAuditLogs(db: DatabaseSync, limit = 200) {
  return db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
}

export function listBackups(db: DatabaseSync) {
  return db.prepare('SELECT * FROM backup_history ORDER BY id DESC LIMIT 100').all();
}

export function createDatabaseBackup(
  db: DatabaseSync,
  backupDir: string,
  actor: User,
  label = 'manual'
) {
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `omnipos_${label}_${ts}.db`;
  const targetPath = resolveSafeBackupPath(backupDir, filename);

  // SQLite hot consistent snapshot via VACUUM INTO
  const escapedPath = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedPath}';`);

  // Verify integrity of newly created backup
  const checkDb = new DatabaseSync(targetPath);
  const ok = verifyDatabaseIntegrity(checkDb);
  checkDb.close();

  if (!ok) {
    fs.unlinkSync(targetPath);
    throw new AppError(500, 'Backup integrity verification failed');
  }

  const stats = fs.statSync(targetPath);
  const res = db
    .prepare(
      `INSERT INTO backup_history (filename, file_path, size_bytes, created_by, status)
       VALUES (?, ?, ?, ?, 'verified')`
    )
    .run(filename, targetPath, stats.size, actor.username);

  logAudit(db, actor, 'CREATE_BACKUP', 'backup', Number(res.lastInsertRowid), { filename, size_bytes: stats.size });
  return db.prepare('SELECT * FROM backup_history WHERE id = ?').get(Number(res.lastInsertRowid));
}

export function restoreDatabaseFromBackup(
  currentDbRef: { db: DatabaseSync; dbPath: string },
  backupDir: string,
  filename: string,
  actor: User
) {
  const targetBackup = resolveSafeBackupPath(backupDir, filename);
  if (!fs.existsSync(targetBackup)) {
    throw new AppError(404, 'Backup file not found');
  }

  // Verify integrity of target backup BEFORE touching active DB
  const verifyDb = new DatabaseSync(targetBackup);
  const isOk = verifyDatabaseIntegrity(verifyDb);
  verifyDb.close();
  if (!isOk) {
    throw new AppError(400, 'Selected backup file failed integrity verification');
  }

  // Automatic pre-restore safety backup to prevent accidental data loss
  createDatabaseBackup(currentDbRef.db, backupDir, actor, 'pre_restore');

  // Close current DB, swap file, reopen cleanly
  currentDbRef.db.close();
  fs.copyFileSync(targetBackup, currentDbRef.dbPath);
  // Remove stale WAL/SHM files if present
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(currentDbRef.dbPath + suffix)) {
      fs.unlinkSync(currentDbRef.dbPath + suffix);
    }
  }
  currentDbRef.db = createDatabase(currentDbRef.dbPath);
  logAudit(currentDbRef.db, actor, 'RESTORE_BACKUP', 'backup', filename, { restored_from: filename });
  return { restored: true, filename };
}

const SQLITE_MAGIC_HEADER = 'SQLite format 3\0';

export function importDatabaseFromBuffer(
  currentDbRef: { db: DatabaseSync; dbPath: string },
  backupDir: string,
  fileBuffer: Buffer,
  originalFilename: string,
  actor: User
) {
  if (!Buffer.isBuffer(fileBuffer) || fileBuffer.length < 100) {
    throw new AppError(400, 'Backup file is empty or invalid');
  }
  if (fileBuffer.subarray(0, 16).toString('utf8') !== SQLITE_MAGIC_HEADER) {
    throw new AppError(400, 'Invalid SQLite database file');
  }

  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const stagingName = `omnipos_staging_${ts}_${Math.random().toString(36).slice(2, 8)}.db`;
  const stagingPath = resolveSafeBackupPath(backupDir, stagingName);
  const storedName = `omnipos_imported_${ts}.db`;
  const storedPath = resolveSafeBackupPath(backupDir, storedName);

  const cleanupStaging = () => {
    for (const candidate of [stagingPath, `${stagingPath}-wal`, `${stagingPath}-shm`]) {
      try {
        if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
      } catch {
        // ignore cleanup failure
      }
    }
  };

  try {
    fs.writeFileSync(stagingPath, fileBuffer);

    const verifyDb = new DatabaseSync(stagingPath);
    try {
      if (!verifyDatabaseIntegrity(verifyDb)) {
        throw new AppError(400, 'Selected backup file failed integrity verification');
      }
      const requiredTables = ['users', 'products', 'sales', 'application_settings'];
      const foundTables = verifyDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'products', 'sales', 'application_settings')"
        )
        .all() as Array<{ name: string }>;
      if (foundTables.length < requiredTables.length) {
        throw new AppError(400, 'File is not a valid OmniPOS database backup');
      }
    } finally {
      try {
        verifyDb.close();
      } catch {
        // ignore
      }
    }

    // Create automatic pre-restore safety backup before swapping the live database
    createDatabaseBackup(currentDbRef.db, backupDir, actor, 'pre_restore');

    fs.copyFileSync(stagingPath, storedPath);
    cleanupStaging();

    currentDbRef.db.close();
    fs.copyFileSync(storedPath, currentDbRef.dbPath);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(currentDbRef.dbPath + suffix)) {
        fs.unlinkSync(currentDbRef.dbPath + suffix);
      }
    }
    currentDbRef.db = createDatabase(currentDbRef.dbPath);

    const safeOriginalName = path.basename(String(originalFilename || storedName)).slice(0, 120);
    const stats = fs.statSync(storedPath);
    currentDbRef.db
      .prepare(
        `INSERT INTO backup_history (filename, file_path, size_bytes, created_by, status)
         VALUES (?, ?, ?, ?, 'verified')`
      )
      .run(storedName, storedPath, stats.size, actor.username);

    logAudit(currentDbRef.db, actor, 'IMPORT_BACKUP', 'backup', storedName, {
      original_filename: safeOriginalName,
      size_bytes: stats.size,
    });
    return { restored: true, filename: storedName };
  } catch (err) {
    cleanupStaging();
    throw err;
  }
}

export function listPendingProductRequests(db: DatabaseSync): ProductRequest[] {
  return db
    .prepare(
      `SELECT id, product_name, notes, status, requested_by_user_id, requested_by_name,
              purchased_by_user_id, purchased_at, created_at
       FROM product_requests
       WHERE status = 'pending'
       ORDER BY id DESC`
    )
    .all() as unknown as ProductRequest[];
}

export function createProductRequest(
  db: DatabaseSync,
  actor: User,
  input: { product_name?: unknown; notes?: unknown }
): ProductRequest {
  if (typeof input.product_name !== 'string') {
    throw new AppError(400, 'Product name is required');
  }
  const productName = input.product_name.trim();
  if (!productName) {
    throw new AppError(400, 'Product name is required');
  }
  if (productName.length > 160) {
    throw new AppError(400, 'Product name must be 160 characters or fewer');
  }

  let cleanNotes: string | null = null;
  if (input.notes !== undefined && input.notes !== null) {
    if (typeof input.notes !== 'string') {
      throw new AppError(400, 'Invalid notes format');
    }
    const trimmedNotes = input.notes.trim();
    if (trimmedNotes.length > 300) {
      throw new AppError(400, 'Notes must be 300 characters or fewer');
    }
    cleanNotes = trimmedNotes.length > 0 ? trimmedNotes : null;
  }

  const requesterName = (actor.full_name || actor.username).trim();
  const res = db
    .prepare(
      `INSERT INTO product_requests (
        product_name, notes, status, requested_by_user_id, requested_by_name
      ) VALUES (?, ?, 'pending', ?, ?)`
    )
    .run(productName, cleanNotes, actor.id, requesterName);

  const insertedId = Number(res.lastInsertRowid);
  const created = db
    .prepare(
      `SELECT id, product_name, notes, status, requested_by_user_id, requested_by_name,
              purchased_by_user_id, purchased_at, created_at
       FROM product_requests
       WHERE id = ?`
    )
    .get(insertedId) as unknown as ProductRequest;

  logAudit(db, actor, 'CREATE_PRODUCT_REQUEST', 'product_request', insertedId, {
    product_name: productName,
  });

  return created;
}

export function markProductRequestPurchased(
  db: DatabaseSync,
  actor: User,
  id: number
): { purchased: true; id: number } {
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(400, 'Invalid product request id');
  }

  const existing = db
    .prepare('SELECT id, product_name, status FROM product_requests WHERE id = ?')
    .get(id) as { id: number; product_name: string; status: string } | undefined;

  if (!existing || existing.status !== 'pending') {
    throw new AppError(404, 'Requested product not found');
  }

  db.prepare(
    `UPDATE product_requests
     SET status = 'purchased',
         purchased_by_user_id = ?,
         purchased_at = datetime('now')
     WHERE id = ? AND status = 'pending'`
  ).run(actor.id, id);

  logAudit(db, actor, 'MARK_PRODUCT_REQUEST_PURCHASED', 'product_request', id, {
    product_name: existing.product_name,
  });

  return { purchased: true, id };
}


