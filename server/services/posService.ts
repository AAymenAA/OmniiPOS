import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ApplicationSettings,
  CashBox,
  CashBoxPeriodStats,
  CashBoxesStatsResponse,
  CashBoxTransaction,
  CashBoxTransactionsResponse,
  CashBoxTxType,
  CashSession,
  CsvImportError,
  CsvImportResult,
  DashboardTerminalStat,
  DiscountStatus,
  DiscountType,
  EmployeeAttendanceRecord,
  EmployeeMonthlyReportResponse,
  EmployeePayrollAdjustment,
  EmployeePayrollProfile,
  EmployeePayrollSummaryRow,
  EmployeeSalaryPayment,
  ExpenseCategory,
  InventoryStockItem,
  InventoryStockSummary,
  LoyaltyCustomer,
  LoyaltyCustomerDetail,
  LoyaltyCustomersSummary,
  LoyaltyReward,
  LoyaltySettingsPayload,
  LoyaltyTransaction,
  NetworkAddressEntry,
  PaginatedInventoryStock,
  PaginatedLoyaltyCustomers,
  PaginatedPurchases,
  PaginatedSales,
  PermissionKey,
  PaginatedProducts,
  PaginatedStockMovements,
  PayrollAdjustmentType,
  PayrollOverviewResponse,
  PayrollPayMode,
  PayrollPaymentKind,
  PayrollPaymentSource,
  PayrollSettingsPayload,
  Product,
  ProductDiscount,
  ProductDiscountSummary,
  ProductRequest,
  PurchaseInvoice,
  SaleInvoice,
  StockMovement,
  StockMovementType,
  TerminalInfo,
  User,
  UserRole,
} from '../../src/types/omnipos.ts';
import { parseProductCsv } from '../../src/utils/csvProducts.ts';
import {
  calculateEffectiveLinePricing,
  computeDiscountedUnitPriceCents,
  getProductDiscountStatus,
} from '../../src/utils/posCart.ts';
import { createDatabase, createRawSqliteDatabase, verifyDatabaseIntegrity } from '../db.ts';
import { createSqliteClient, type DbClient } from '../dbClient.ts';
import {
  copyDatabaseContents,
  normalizeTimestampValue,
  OMNIPOS_TABLES_IN_ORDER,
  SERIAL_TABLES,
  TIMESTAMP_COLUMNS,
} from '../dbPostgres.ts';
import {
  BackupValidationError,
  generateOpaqueRefreshToken,
  getRefreshTokenTtlMs,
  hashPassword,
  hashRefreshToken,
  hasUserPermission,
  parseCustomPermissions,
  resolveSafeBackupPath,
  resolveUserPermissions,
  sanitizeCustomPermissions,
  verifyPassword,
  type RefreshTokenRow,
} from '../security.ts';

export class AppError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = 'BAD_REQUEST') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface TerminalContext {
  terminalId: string;
  terminalName: string;
  ipAddress?: string | null;
}

export const DEFAULT_TERMINAL: TerminalContext = {
  terminalId: 'POS-MAIN',
  terminalName: 'Caisse Principale',
  ipAddress: null,
};

export function normalizeTerminalContext(ctx?: Partial<TerminalContext>): TerminalContext {
  const rawId = String(ctx?.terminalId || DEFAULT_TERMINAL.terminalId)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40);
  const rawName = String(ctx?.terminalName || DEFAULT_TERMINAL.terminalName)
    .trim()
    .slice(0, 60);
  return {
    terminalId: rawId || DEFAULT_TERMINAL.terminalId,
    terminalName: rawName || DEFAULT_TERMINAL.terminalName,
    ipAddress: ctx?.ipAddress ?? null,
  };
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

async function nextSequenceNumber(db: DbClient, table: string, col: string, prefix: string): Promise<string> {
  const tag = formatDateTag();
  const pattern = `${prefix}-${tag}-%`;
  const row = await db.get<{ val?: string }>(
    `SELECT ${col} as val FROM ${table} WHERE ${col} LIKE ? ORDER BY id DESC LIMIT 1`,
    pattern
  );

  let seq = 1;
  if (row?.val) {
    const parts = row.val.split('-');
    const lastNum = Number.parseInt(parts[parts.length - 1] || '0', 10);
    if (!Number.isNaN(lastNum)) seq = lastNum + 1;
  }
  return `${prefix}-${tag}-${String(seq).padStart(4, '0')}`;
}

export async function logAudit(
  db: DbClient,
  user: { id: number | null; username: string },
  action: string,
  entityType: string,
  entityId: string | number | null,
  details?: unknown
): Promise<void> {
  await db.run(
    `INSERT INTO audit_logs (user_id, username_snapshot, action, entity_type, entity_id, details_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
    user.id,
    user.username,
    action,
    entityType,
    entityId != null ? String(entityId) : null,
    details !== undefined ? JSON.stringify(details) : null
  );
}

export async function getSettings(db: DbClient): Promise<ApplicationSettings> {
  const rows = await db.all<{ key: string; value: string }>(
    "SELECT key, value FROM application_settings WHERE key != 'omnipos_license_anchor'"
  );
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value;
  return map as unknown as ApplicationSettings;
}

export async function updateSettings(
  db: DbClient,
  actor: User,
  updates: Partial<ApplicationSettings>
): Promise<ApplicationSettings> {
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
    'loyalty_enabled',
    'loyalty_earn_amount_dzd',
    'loyalty_min_redeem_points',
    'loyalty_point_value_cents',
    'loyalty_allow_earn',
    'loyalty_allow_redeem',
    'payroll_default_minute_rate_cents',
    'payroll_default_work_hours_per_day',
    'github_repo',
    'github_branch',
    'github_installed_sha',
    'github_last_checked_at',
  ]);

  await db.transaction(async (tx) => {
    for (const [k, v] of Object.entries(updates)) {
      if (allowedKeys.has(k) && v !== undefined && v !== null) {
        await tx.run(
          'INSERT INTO application_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          k,
          String(v)
        );
      }
    }
    await logAudit(tx, actor, 'UPDATE_SETTINGS', 'settings', 'global', updates);
  });

  return getSettings(db);
}

// ============================================================================
// NETWORK & POS TERMINALS
// ============================================================================

export function getLanNetworkAddresses(port: number): {
  hostname: string;
  urls: NetworkAddressEntry[];
} {
  const hostname = os.hostname();
  const interfaces = os.networkInterfaces();
  const urls: NetworkAddressEntry[] = [];
  const seen = new Set<string>();

  for (const [ifaceName, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const info of addrs) {
      if (info.family === 'IPv4' && !info.internal && info.address && !seen.has(info.address)) {
        seen.add(info.address);
        urls.push({
          interfaceName: ifaceName,
          address: info.address,
          url: `http://${info.address}:${port}`,
        });
      }
    }
  }

  urls.sort((a, b) => {
    const score = (ip: string) =>
      ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3;
    return score(a.address) - score(b.address);
  });

  return { hostname, urls };
}

interface CachedTerminalActivity {
  terminal: TerminalInfo;
  userId: number | null;
  fullName: string | null;
  ipAddress: string | null;
  terminalName: string;
  syncedAtMs: number;
}

const TERMINAL_ACTIVITY_THROTTLE_MS = 30_000;
const TERMINAL_ACTIVITY_MAX_ENTRIES = 500;
const terminalActivityStore = new WeakMap<DbClient, Map<string, CachedTerminalActivity>>();

function getTerminalActivityMap(db: DbClient): Map<string, CachedTerminalActivity> {
  let map = terminalActivityStore.get(db);
  if (!map) {
    map = new Map();
    terminalActivityStore.set(db, map);
  }
  return map;
}

export function invalidateTerminalActivityCache(db?: DbClient, terminalCode?: string): void {
  if (!db) return;
  const map = terminalActivityStore.get(db);
  if (!map) return;
  if (terminalCode) {
    map.delete(terminalCode);
  } else {
    map.clear();
  }
}

function cacheTerminalActivity(
  db: DbClient,
  terminal: TerminalInfo,
  clean: TerminalContext,
  user?: User,
  effectiveIp?: string | null
): void {
  const map = getTerminalActivityMap(db);
  if (map.has(clean.terminalId)) {
    map.delete(clean.terminalId);
  } else if (map.size >= TERMINAL_ACTIVITY_MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(clean.terminalId, {
    terminal,
    userId: user?.id ?? null,
    fullName: user?.full_name ?? null,
    ipAddress: effectiveIp ?? null,
    terminalName: clean.terminalName,
    syncedAtMs: Date.now(),
  });
}

export async function upsertTerminalActivity(
  db: DbClient,
  terminal: TerminalContext,
  user?: User,
  ipAddress?: string | null
): Promise<TerminalInfo> {
  const clean = normalizeTerminalContext(terminal);
  const effectiveIp = ipAddress ?? clean.ipAddress ?? null;
  const userId = user?.id ?? null;
  const fullName = user?.full_name ?? null;

  const map = getTerminalActivityMap(db);
  const cached = map.get(clean.terminalId);
  if (
    cached &&
    Date.now() - cached.syncedAtMs < TERMINAL_ACTIVITY_THROTTLE_MS &&
    cached.userId === userId &&
    cached.fullName === fullName &&
    cached.ipAddress === effectiveIp &&
    cached.terminalName === clean.terminalName
  ) {
    return cached.terminal;
  }

  const existing = await db.get<TerminalInfo>(
    'SELECT * FROM terminals WHERE terminal_code = ?',
    clean.terminalId
  );

  if (!existing) {
    const initialRole = clean.terminalId === 'POS-MAIN' ? 'server' : 'client';
    try {
      const id = await db.insertReturningId(
        `INSERT INTO terminals (
          terminal_code, name, ip_address, device_role, last_user_id, last_user_name, is_active, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ${db.nowExpr()})`,
        clean.terminalId,
        clean.terminalName,
        effectiveIp,
        initialRole,
        userId,
        fullName
      );
      const created = (await db.get<TerminalInfo>('SELECT * FROM terminals WHERE id = ?', id))!;
      cacheTerminalActivity(db, created, clean, user, effectiveIp);
      return created;
    } catch (err) {
      const concurrent = await db.get<TerminalInfo>(
        'SELECT * FROM terminals WHERE terminal_code = ?',
        clean.terminalId
      );
      if (!concurrent) throw err;
      cacheTerminalActivity(db, concurrent, clean, user, effectiveIp);
      return concurrent;
    }
  }

  const nextName =
    existing.name === DEFAULT_TERMINAL.terminalName &&
    clean.terminalName &&
    clean.terminalName !== DEFAULT_TERMINAL.terminalName
      ? clean.terminalName
      : existing.name;

  await db.run(
    `UPDATE terminals SET
      name = ?,
      ip_address = COALESCE(?, ip_address),
      last_user_id = COALESCE(?, last_user_id),
      last_user_name = COALESCE(?, last_user_name),
      last_seen_at = ${db.nowExpr()}
     WHERE id = ?`,
    nextName,
    effectiveIp,
    userId,
    fullName,
    existing.id
  );
  const updated = (await db.get<TerminalInfo>('SELECT * FROM terminals WHERE id = ?', existing.id))!;
  cacheTerminalActivity(db, updated, clean, user, effectiveIp);
  return updated;
}

export async function listTerminals(db: DbClient, onlineTerminalIds?: Set<string>): Promise<TerminalInfo[]> {
  const rows = await db.all<TerminalInfo>('SELECT * FROM terminals ORDER BY id ASC');
  const openSessions = await db.all<{ terminal_id: string }>(
    "SELECT DISTINCT terminal_id FROM cash_sessions WHERE status = 'open'"
  );
  const openSet = new Set(openSessions.map((r) => r.terminal_id));

  return rows.map((t) => ({
    ...t,
    device_role: t.device_role === 'server' ? 'server' : 'client',
    online: onlineTerminalIds ? onlineTerminalIds.has(t.terminal_code) : false,
    has_open_session: openSet.has(t.terminal_code),
  }));
}

export async function createManagedTerminal(
  db: DbClient,
  actor: { id: number | null; username: string },
  input: {
    terminal_code: string;
    name: string;
    ip_address?: string | null;
    device_role?: 'server' | 'client';
    is_active?: number | boolean;
  }
): Promise<TerminalInfo> {
  const cleanCode = String(input.terminal_code || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40);
  if (!cleanCode || cleanCode.length < 2) {
    throw new AppError(400, 'Terminal code must be at least 2 valid characters');
  }
  const cleanName = String(input.name || '').trim().slice(0, 60);
  if (!cleanName) {
    throw new AppError(400, 'Terminal name is required');
  }
  const existing = await db.get<TerminalInfo>(
    'SELECT * FROM terminals WHERE terminal_code = ?',
    cleanCode
  );
  if (existing) {
    throw new AppError(409, 'Terminal code already exists', 'DUPLICATE_TERMINAL');
  }

  const cleanIp = input.ip_address ? String(input.ip_address).trim().slice(0, 120) : null;
  const deviceRole = input.device_role === 'server' ? 'server' : 'client';
  const isActive = input.is_active === false || input.is_active === 0 ? 0 : 1;

  const id = await db.insertReturningId(
    `INSERT INTO terminals (
      terminal_code, name, ip_address, device_role, is_active, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ${db.nowExpr()})`,
    cleanCode,
    cleanName,
    cleanIp || null,
    deviceRole,
    isActive
  );
  await logAudit(db, actor, 'CREATE_TERMINAL', 'terminal', id, {
    terminal_code: cleanCode,
    name: cleanName,
    ip_address: cleanIp || null,
    device_role: deviceRole,
    is_active: isActive,
  });
  invalidateTerminalActivityCache(db, cleanCode);
  return (await db.get<TerminalInfo>('SELECT * FROM terminals WHERE id = ?', id))!;
}

export async function updateTerminal(
  db: DbClient,
  actor: { id: number | null; username: string },
  id: number,
  input: {
    name?: string;
    ip_address?: string | null;
    device_role?: 'server' | 'client';
    is_active?: number | boolean;
  }
): Promise<TerminalInfo> {
  const existing = await db.get<TerminalInfo>('SELECT * FROM terminals WHERE id = ?', id);
  if (!existing) throw new AppError(404, 'Terminal not found');

  const nextName = input.name?.trim().slice(0, 60) || existing.name;
  const nextActive =
    input.is_active !== undefined ? (input.is_active ? 1 : 0) : existing.is_active;
  const nextIp =
    input.ip_address !== undefined
      ? input.ip_address
        ? String(input.ip_address).trim().slice(0, 120)
        : null
      : existing.ip_address;
  const nextRole =
    input.device_role === 'server' || input.device_role === 'client'
      ? input.device_role
      : existing.device_role === 'server'
        ? 'server'
        : 'client';

  await db.run(
    'UPDATE terminals SET name = ?, ip_address = ?, device_role = ?, is_active = ? WHERE id = ?',
    nextName,
    nextIp,
    nextRole,
    nextActive,
    id
  );
  await logAudit(db, actor, 'UPDATE_TERMINAL', 'terminal', id, {
    terminal_code: existing.terminal_code,
    name: nextName,
    ip_address: nextIp,
    device_role: nextRole,
    is_active: nextActive,
  });
  invalidateTerminalActivityCache(db, existing.terminal_code);

  return (await db.get<TerminalInfo>('SELECT * FROM terminals WHERE id = ?', id))!;
}

export async function deleteManagedTerminal(
  db: DbClient,
  actor: { id: number | null; username: string },
  id: number
): Promise<{ deleted: true; id: number; terminal_code: string }> {
  const existing = await db.get<TerminalInfo>('SELECT * FROM terminals WHERE id = ?', id);
  if (!existing) throw new AppError(404, 'Terminal not found');

  const openSession = await db.get<{ id: number }>(
    "SELECT id FROM cash_sessions WHERE terminal_id = ? AND status = 'open' LIMIT 1",
    existing.terminal_code
  );
  if (openSession) {
    throw new AppError(
      400,
      'Cannot delete a terminal while it has an open cash session',
      'TERMINAL_HAS_OPEN_SESSION'
    );
  }

  await db.run('DELETE FROM terminals WHERE id = ?', id);
  await logAudit(db, actor, 'DELETE_TERMINAL', 'terminal', id, {
    terminal_code: existing.terminal_code,
    name: existing.name,
  });
  invalidateTerminalActivityCache(db, existing.terminal_code);
  return { deleted: true, id, terminal_code: existing.terminal_code };
}

// ============================================================================
// AUTHENTICATION & USERS
// ============================================================================

export async function getSetupStatus(db: DbClient): Promise<{ needsSetup: boolean; storeName: string }> {
  const row = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');
  const settings = await getSettings(db);
  return {
    needsSetup: Number(row?.cnt || 0) === 0,
    storeName: settings.store_name || 'OmniPOS Market',
  };
}

export async function bootstrapAdmin(
  db: DbClient,
  input: {
    username: string;
    full_name: string;
    password: string;
    store_name?: string;
    default_language?: 'fr' | 'ar';
    seed_catalog?: boolean;
  }
): Promise<User> {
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

  return db.transaction(async (tx) => {
    const existing = await tx.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');
    if (Number(existing?.cnt || 0) > 0) {
      throw new AppError(409, 'Store is already initialized');
    }

    const passwordHash = hashPassword(input.password);
    const userId = await tx.insertReturningId(
      `INSERT INTO users (username, full_name, password_hash, role, is_active)
       VALUES (?, ?, ?, 'admin', 1)`,
      username,
      fullName,
      passwordHash
    );

    const adminRow = (await tx.get<User & { custom_permissions?: string | null }>(
      'SELECT id, username, full_name, role, is_active, custom_permissions, created_at, updated_at FROM users WHERE id = ?',
      userId
    ))!;
    const admin = mapSafeUser(adminRow);

    if (input.store_name?.trim()) {
      await tx.run(
        'INSERT INTO application_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        'store_name',
        input.store_name.trim()
      );
    }
    if (input.default_language) {
      await tx.run(
        'INSERT INTO application_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        'default_language',
        input.default_language
      );
    }

    if (input.seed_catalog) {
      await seedStarterGroceryCatalog(tx, admin);
    }

    await logAudit(tx, admin, 'BOOTSTRAP_ADMIN', 'user', userId, {
      username,
      seed_catalog: !!input.seed_catalog,
    });
    return admin;
  });
}

export async function seedStarterGroceryCatalog(db: DbClient, actor: User): Promise<void> {
  const catRow = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM categories');
  if (Number(catRow?.cnt || 0) > 0) return;

  const insertCatSql = 'INSERT INTO categories (name_fr, name_ar) VALUES (?, ?)';
  const catDairy = await db.insertReturningId(insertCatSql, 'Produits Laitiers', 'منتجات الألبان');
  const catBeverages = await db.insertReturningId(insertCatSql, 'Boissons & Eaux', 'المشروبات والمياه');
  const catGrocery = await db.insertReturningId(insertCatSql, 'Épicerie Sèche', 'البقالة الجافة');
  const catProduce = await db.insertReturningId(
    insertCatSql,
    'Fruits & Légumes (Vrac)',
    'فواكه وخضروات (بالوزن)'
  );
  const catBakery = await db.insertReturningId(
    insertCatSql,
    'Boulangerie (Sans code-barres)',
    'المخبوزات (بدون باركود)'
  );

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

  const insertProdSql = `
    INSERT INTO products (
      name_fr, name_ar, category_id, unit_barcode, purchase_price_cents,
      unit_selling_price_cents, has_pack, pack_barcode, pack_selling_price_cents,
      units_per_pack, min_stock_qty, stock_qty, allow_decimal, expiration_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const insertMoveSql = `
    INSERT INTO stock_movements (
      product_id, movement_type, quantity_delta, previous_stock, new_stock,
      reference_type, reference_id, user_id, user_name_snapshot, notes
    ) VALUES (?, 'initial', ?, 0, ?, 'seed', NULL, ?, ?, 'Initial starter catalog')
  `;

  for (const p of productsSeed) {
    const pid = await db.insertReturningId(
      insertProdSql,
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
    await db.run(insertMoveSql, pid, p.stock_qty, p.stock_qty, actor.id, actor.full_name);
  }

  await db.run(
    `INSERT INTO suppliers (name, phone, address, notes, opening_balance_cents, current_balance_cents)
     VALUES (?, ?, ?, ?, 0, 0)`,
    'SARL Distribution Nord',
    '+213 21 44 55 66',
    'Zone Industrielle Rouiba, Alger',
    'Boissons & Épicerie'
  );

  await db.run(
    `INSERT INTO suppliers (name, phone, address, notes, opening_balance_cents, current_balance_cents)
     VALUES (?, ?, ?, ?, 0, 0)`,
    'Laiterie Centrale Mitidja',
    '+213 25 32 10 98',
    'Blida, Algérie',
    'Produits laitiers frais'
  );
}

type RawUserRow = Omit<User, 'custom_permissions'> & {
  custom_permissions?: string | PermissionKey[] | null;
  password_hash?: string;
};

export function mapSafeUser(row: RawUserRow): User {
  const { password_hash: _ignored, custom_permissions, ...rest } = row;
  return {
    ...rest,
    custom_permissions: parseCustomPermissions(custom_permissions),
  };
}

function normalizeCustomPermissionsInput(input: unknown): PermissionKey[] | null | undefined {
  if (input === undefined) return undefined;
  try {
    return sanitizeCustomPermissions(input);
  } catch (err) {
    if (err instanceof BackupValidationError) {
      throw new AppError(400, err.message, err.code);
    }
    throw err;
  }
}

export async function authenticateUser(db: DbClient, username: string, password: string): Promise<User> {
  const row = await db.get<RawUserRow & { password_hash: string }>(
    'SELECT * FROM users WHERE LOWER(username) = LOWER(?)',
    username.trim()
  );

  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new AppError(401, 'Invalid username or password', 'INVALID_CREDENTIALS');
  }
  if (!row.is_active) {
    throw new AppError(403, 'User account is deactivated', 'USER_INACTIVE');
  }

  const safeUser = mapSafeUser(row);
  await logAudit(db, safeUser, 'LOGIN', 'user', safeUser.id);
  return safeUser;
}

export async function listUsers(db: DbClient): Promise<User[]> {
  const rows = await db.all<RawUserRow>(
    'SELECT id, username, full_name, role, is_active, custom_permissions, created_at, updated_at FROM users ORDER BY id ASC'
  );
  return rows.map(mapSafeUser);
}

export async function createUser(
  db: DbClient,
  actor: User,
  input: {
    username: string;
    full_name: string;
    password: string;
    role: UserRole;
    custom_permissions?: PermissionKey[] | null;
  }
): Promise<User> {
  if (typeof input.username !== 'string' || typeof input.full_name !== 'string') {
    throw new AppError(400, 'Username and full name are required');
  }
  if (typeof input.password !== 'string') {
    throw new AppError(400, 'Password must be at least 6 characters');
  }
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
  const normalizedPerms = normalizeCustomPermissionsInput(input.custom_permissions);
  if (actor.role !== 'admin') {
    if (input.role === 'admin') {
      throw new AppError(
        403,
        'Only administrators can create administrator accounts',
        'FORBIDDEN_ROLE_ESCALATION'
      );
    }
    const actorPerms = new Set(resolveUserPermissions(actor));
    const requestedPerms =
      normalizedPerms ?? resolveUserPermissions({ role: input.role, custom_permissions: null });
    const unheld = requestedPerms.filter((p) => !actorPerms.has(p));
    if (unheld.length > 0) {
      throw new AppError(
        403,
        `Cannot grant permissions you do not hold: ${unheld.join(', ')}`,
        'FORBIDDEN_PERMISSION_ESCALATION'
      );
    }
  }
  const permsJson =
    normalizedPerms === undefined || normalizedPerms === null ? null : JSON.stringify(normalizedPerms);

  return db.transaction(async (tx) => {
    const dup = await tx.get('SELECT id FROM users WHERE LOWER(username) = LOWER(?)', username);
    if (dup) throw new AppError(409, 'Username already exists');

    const id = await tx.insertReturningId(
      `INSERT INTO users (username, full_name, password_hash, role, is_active, custom_permissions)
       VALUES (?, ?, ?, ?, 1, ?)`,
      username,
      fullName,
      hashPassword(input.password),
      input.role,
      permsJson
    );
    await logAudit(tx, actor, 'CREATE_USER', 'user', id, {
      username,
      role: input.role,
      custom_permissions_count: normalizedPerms ? normalizedPerms.length : null,
    });
    const created = (await tx.get<RawUserRow>(
      'SELECT id, username, full_name, role, is_active, custom_permissions, created_at, updated_at FROM users WHERE id = ?',
      id
    ))!;
    return mapSafeUser(created);
  });
}

export async function updateUser(
  db: DbClient,
  actor: User,
  userId: number,
  input: {
    full_name?: string;
    role?: UserRole;
    is_active?: number | boolean;
    password?: string;
    custom_permissions?: PermissionKey[] | null;
  }
): Promise<User> {
  if (input.full_name !== undefined && typeof input.full_name !== 'string') {
    throw new AppError(400, 'Full name must be a string');
  }
  if (input.password !== undefined && typeof input.password !== 'string') {
    throw new AppError(400, 'Password must be a string');
  }
  const normalizedPerms = normalizeCustomPermissionsInput(input.custom_permissions);

  return db.transaction(async (tx) => {
    const existing = await tx.get<RawUserRow>('SELECT * FROM users WHERE id = ?', userId);
    if (!existing) throw new AppError(404, 'User not found');

    const nextFullName =
      input.full_name !== undefined ? input.full_name.trim() || existing.full_name : existing.full_name;
    const nextRole = input.role || existing.role;
    if (!['admin', 'manager', 'cashier', 'inventory_manager'].includes(nextRole)) {
      throw new AppError(400, 'Invalid user role');
    }
    const nextActive =
      input.is_active !== undefined
        ? input.is_active === false || input.is_active === 0 || input.is_active === null
          ? 0
          : 1
        : existing.is_active;

    const existingPerms = parseCustomPermissions(existing.custom_permissions);
    const nextPerms = normalizedPerms !== undefined ? normalizedPerms : existingPerms;
    const nextPermsJson = nextPerms === null ? null : JSON.stringify(nextPerms);

    if (actor.role !== 'admin') {
      if (existing.role === 'admin') {
        throw new AppError(
          403,
          'Only administrators can modify administrator accounts',
          'FORBIDDEN_ADMIN_MODIFICATION'
        );
      }
      if (nextRole === 'admin') {
        throw new AppError(
          403,
          'Only administrators can assign the administrator role',
          'FORBIDDEN_ROLE_ESCALATION'
        );
      }
      const actorPerms = new Set(resolveUserPermissions(actor));
      const existingUserPerms = new Set(
        resolveUserPermissions({ role: existing.role, custom_permissions: existingPerms })
      );
      const nextEffectivePerms = resolveUserPermissions({
        role: nextRole,
        custom_permissions: nextPerms,
      });
      const addedPerms = nextEffectivePerms.filter(
        (p) => !existingUserPerms.has(p) && !actorPerms.has(p)
      );
      if (addedPerms.length > 0) {
        throw new AppError(
          403,
          `Cannot grant permissions you do not hold: ${addedPerms.join(', ')}`,
          'FORBIDDEN_PERMISSION_ESCALATION'
        );
      }
    }

    const removingAdminStatus =
      existing.role === 'admin' &&
      existing.is_active === 1 &&
      (nextRole !== 'admin' || nextActive === 0);

    const removingUsersManage =
      existing.role === 'admin' &&
      existing.is_active === 1 &&
      nextPerms !== null &&
      !nextPerms.includes('users.manage');

    if (removingAdminStatus || removingUsersManage) {
      const activeAdmins = await tx.get<{ cnt: number }>(
        "SELECT COUNT(*) as cnt FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?",
        userId
      );
      if (Number(activeAdmins?.cnt || 0) === 0) {
        throw new AppError(
          400,
          removingUsersManage && !removingAdminStatus
            ? 'Cannot remove user management permission from the last active administrator'
            : 'Cannot deactivate or demote the last active administrator'
        );
      }
    }

    if (input.password && input.password.trim().length > 0) {
      if (input.password.length < 6) {
        throw new AppError(400, 'Password must be at least 6 characters');
      }
      await tx.run(
        `UPDATE users SET full_name = ?, role = ?, is_active = ?, custom_permissions = ?, password_hash = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
        nextFullName,
        nextRole,
        nextActive,
        nextPermsJson,
        hashPassword(input.password),
        userId
      );
    } else {
      await tx.run(
        `UPDATE users SET full_name = ?, role = ?, is_active = ?, custom_permissions = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
        nextFullName,
        nextRole,
        nextActive,
        nextPermsJson,
        userId
      );
    }

    if (input.password || nextActive === 0) {
      await revokeUserRefreshTokens(tx, userId);
    }

    await logAudit(tx, actor, 'UPDATE_USER', 'user', userId, {
      full_name: nextFullName,
      role: nextRole,
      is_active: nextActive,
      password_reset: !!input.password,
      custom_permissions_updated: normalizedPerms !== undefined,
      custom_permissions_count: nextPerms ? nextPerms.length : null,
    });

    const updated = (await tx.get<RawUserRow>(
      'SELECT id, username, full_name, role, is_active, custom_permissions, created_at, updated_at FROM users WHERE id = ?',
      userId
    ))!;
    return mapSafeUser(updated);
  });
}

export async function listStoreAdminUsers(db: DbClient): Promise<User[]> {
  return db.all<User>(
    "SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE role = 'admin' ORDER BY id ASC"
  );
}

export async function resetStoreAdminPasswordByCompanyAdmin(
  db: DbClient,
  actor: { id: number | null; username: string },
  userId: number,
  newPassword: string,
  reactivate = false
): Promise<User> {
  if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 200) {
    throw new AppError(400, 'Password must be between 6 and 200 characters', 'WEAK_PASSWORD');
  }

  return db.transaction(async (tx) => {
    const existing = await tx.get<User>(
      'SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?',
      userId
    );
    if (!existing) {
      throw new AppError(404, 'Store admin user not found', 'NOT_FOUND');
    }
    if (existing.role !== 'admin') {
      throw new AppError(403, 'Target user is not a store administrator', 'NOT_STORE_ADMIN');
    }

    const nextActive = reactivate ? 1 : existing.is_active;
    await tx.run(
      `UPDATE users SET password_hash = ?, is_active = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
      hashPassword(newPassword),
      nextActive,
      userId
    );
    await revokeUserRefreshTokens(tx, userId);

    await logAudit(tx, actor, 'COMPANY_ADMIN_RESET_STORE_ADMIN_PASSWORD', 'user', userId, {
      username: existing.username,
      reactivated: Boolean(reactivate && existing.is_active === 0),
    });

    const updated = (await tx.get<RawUserRow>(
      'SELECT id, username, full_name, role, is_active, custom_permissions, created_at, updated_at FROM users WHERE id = ?',
      userId
    ))!;
    return mapSafeUser(updated);
  });
}

export async function issueRefreshToken(
  db: DbClient,
  userId: number,
  terminalId = 'POS-MAIN',
  ttlMsOverride?: number
): Promise<{ refreshToken: string; expiresAt: string }> {
  const ttl =
    typeof ttlMsOverride === 'number' && Number.isFinite(ttlMsOverride) && ttlMsOverride > 0
      ? Math.floor(ttlMsOverride)
      : getRefreshTokenTtlMs();
  const refreshToken = generateOpaqueRefreshToken();
  const tokenHash = hashRefreshToken(refreshToken);
  const expiresAt = new Date(Date.now() + ttl).toISOString();
  const nowIso = new Date().toISOString();

  await db.run(
    'DELETE FROM refresh_tokens WHERE user_id = ? AND expires_at <= ?',
    userId,
    nowIso
  );
  await db.run(
    `INSERT INTO refresh_tokens (user_id, token_hash, terminal_id, expires_at)
     VALUES (?, ?, ?, ?)`,
    userId,
    tokenHash,
    terminalId || 'POS-MAIN',
    expiresAt
  );

  return { refreshToken, expiresAt };
}

export async function rotateRefreshToken(
  db: DbClient,
  rawRefreshToken: string,
  terminalCtx?: Partial<TerminalContext>
): Promise<{ user: User; refreshToken: string; expiresAt: string }> {
  const cleanToken = typeof rawRefreshToken === 'string' ? rawRefreshToken.trim() : '';
  if (cleanToken.length < 20) {
    throw new AppError(401, 'Invalid refresh token', 'REFRESH_TOKEN_INVALID');
  }
  const tokenHash = hashRefreshToken(cleanToken);
  const termCtx = normalizeTerminalContext(terminalCtx);

  type RotateOutcome =
    | { ok: true; user: User; refreshToken: string; expiresAt: string }
    | { ok: false; status: number; message: string; code: string };

  const outcome = await db.transaction<RotateOutcome>(async (tx) => {
    const row = await tx.get<RefreshTokenRow>(
      'SELECT id, user_id, token_hash, terminal_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = ?',
      tokenHash
    );
    if (!row) {
      return { ok: false, status: 401, message: 'Invalid refresh token', code: 'REFRESH_TOKEN_INVALID' };
    }

    if (row.revoked_at) {
      await tx.run(
        `UPDATE refresh_tokens SET revoked_at = ${tx.nowExpr()} WHERE user_id = ? AND revoked_at IS NULL`,
        row.user_id
      );
      return {
        ok: false,
        status: 401,
        message: 'Refresh token has been revoked',
        code: 'REFRESH_TOKEN_REVOKED',
      };
    }

    const expiresMs = new Date(row.expires_at).getTime();
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      await tx.run(
        `UPDATE refresh_tokens SET revoked_at = ${tx.nowExpr()} WHERE id = ? AND revoked_at IS NULL`,
        row.id
      );
      return { ok: false, status: 401, message: 'Refresh token expired', code: 'REFRESH_TOKEN_EXPIRED' };
    }

    const userRow = await tx.get<RawUserRow>(
      'SELECT id, username, full_name, role, is_active, custom_permissions, created_at, updated_at FROM users WHERE id = ?',
      row.user_id
    );
    const user = userRow ? mapSafeUser(userRow) : undefined;
    if (!user || !user.is_active) {
      await tx.run(
        `UPDATE refresh_tokens SET revoked_at = ${tx.nowExpr()} WHERE user_id = ? AND revoked_at IS NULL`,
        row.user_id
      );
      return {
        ok: false,
        status: 401,
        message: 'Account unavailable or deactivated',
        code: 'USER_INACTIVE',
      };
    }

    const terminal = await upsertTerminalActivity(tx, termCtx, user, termCtx.ipAddress);
    if (terminal.is_active === 0) {
      return {
        ok: false,
        status: 403,
        message: 'This POS terminal is deactivated',
        code: 'TERMINAL_DISABLED',
      };
    }

    const revokeRes = await tx.run(
      `UPDATE refresh_tokens SET revoked_at = ${tx.nowExpr()} WHERE id = ? AND revoked_at IS NULL`,
      row.id
    );
    if (!revokeRes || revokeRes.changes === 0) {
      return {
        ok: false,
        status: 401,
        message: 'Refresh token already rotated',
        code: 'REFRESH_TOKEN_REVOKED',
      };
    }

    const nextRefreshToken = generateOpaqueRefreshToken();
    const nextHash = hashRefreshToken(nextRefreshToken);
    const expiresAt = new Date(Date.now() + getRefreshTokenTtlMs()).toISOString();

    await tx.run(
      `INSERT INTO refresh_tokens (user_id, token_hash, terminal_id, expires_at)
       VALUES (?, ?, ?, ?)`,
      user.id,
      nextHash,
      termCtx.terminalId,
      expiresAt
    );

    return { ok: true, user, refreshToken: nextRefreshToken, expiresAt };
  });

  if (!outcome.ok) {
    throw new AppError(outcome.status, outcome.message, outcome.code);
  }

  return {
    user: outcome.user,
    refreshToken: outcome.refreshToken,
    expiresAt: outcome.expiresAt,
  };
}

export async function revokeRefreshToken(db: DbClient, rawRefreshToken: string): Promise<void> {
  const clean = typeof rawRefreshToken === 'string' ? rawRefreshToken.trim() : '';
  if (!clean) return;
  const tokenHash = hashRefreshToken(clean);
  await db.run(
    `UPDATE refresh_tokens SET revoked_at = ${db.nowExpr()} WHERE token_hash = ? AND revoked_at IS NULL`,
    tokenHash
  );
}

export async function revokeUserRefreshTokens(db: DbClient, userId: number): Promise<void> {
  await db.run(
    `UPDATE refresh_tokens SET revoked_at = ${db.nowExpr()} WHERE user_id = ? AND revoked_at IS NULL`,
    userId
  );
}

export async function purgeExpiredRefreshTokens(db: DbClient): Promise<number> {
  const nowIso = new Date().toISOString();
  const staleRevokedIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const res = await db.run(
    `DELETE FROM refresh_tokens
     WHERE expires_at <= ?
        OR (revoked_at IS NOT NULL AND ${db.tsExpr('revoked_at')} <= ${db.tsParam()})`,
    nowIso,
    staleRevokedIso
  );
  return Number(res.changes || 0);
}

// ============================================================================
// CATEGORIES & PRODUCTS
// ============================================================================

export async function listCategories(db: DbClient) {
  return db.all('SELECT * FROM categories ORDER BY id ASC');
}

export async function createCategory(
  db: DbClient,
  actor: User,
  input: { name_fr: string; name_ar: string }
) {
  if (typeof input.name_fr !== 'string') {
    throw new AppError(400, 'Category name is required');
  }
  const fr = input.name_fr.trim();
  const ar = typeof input.name_ar === 'string' && input.name_ar.trim() ? input.name_ar.trim() : fr;
  if (!fr) throw new AppError(400, 'Category name is required');
  return db.transaction(async (tx) => {
    const id = await tx.insertReturningId('INSERT INTO categories (name_fr, name_ar) VALUES (?, ?)', fr, ar);
    await logAudit(tx, actor, 'CREATE_CATEGORY', 'category', id, { fr, ar });
    return tx.get('SELECT * FROM categories WHERE id = ?', id);
  });
}

export async function deleteCategory(db: DbClient, actor: User, id: number) {
  return db.transaction(async (tx) => {
    const res = await tx.run('DELETE FROM categories WHERE id = ?', id);
    if (res.changes === 0) throw new AppError(404, 'Category not found');
    await logAudit(tx, actor, 'DELETE_CATEGORY', 'category', id);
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

async function getActiveDiscountsByProductIds(
  db: DbClient,
  productIds: number[],
  nowMs = Date.now()
): Promise<Map<number, ProductDiscountSummary>> {
  const result = new Map<number, ProductDiscountSummary>();
  if (productIds.length === 0) return result;
  const rows = await db.all<ProductDiscountSummary>(
    `SELECT id, product_id, name, discount_type, discount_value, starts_at, ends_at,
            max_quantity, used_quantity, is_active
     FROM product_discounts
     WHERE is_active = 1
     ORDER BY id DESC`
  );
  const idSet = new Set(productIds);
  for (const row of rows) {
    if (!idSet.has(row.product_id) || result.has(row.product_id)) continue;
    const normalized: ProductDiscountSummary = {
      id: Number(row.id),
      product_id: Number(row.product_id),
      name: row.name ?? null,
      discount_type: row.discount_type as DiscountType,
      discount_value: Number(row.discount_value),
      starts_at: String(row.starts_at),
      ends_at: row.ends_at ?? null,
      max_quantity:
        row.max_quantity !== null && row.max_quantity !== undefined
          ? Number(row.max_quantity)
          : null,
      used_quantity: Number(row.used_quantity || 0),
      is_active: Number(row.is_active),
    };
    if (getProductDiscountStatus(normalized, nowMs) === 'active') {
      result.set(row.product_id, normalized);
    }
  }
  return result;
}

async function getActiveDiscountForProduct(
  db: DbClient,
  productId: number,
  nowMs = Date.now()
): Promise<ProductDiscountSummary | null> {
  const rows = await db.all<ProductDiscountSummary>(
    `SELECT id, product_id, name, discount_type, discount_value, starts_at, ends_at,
            max_quantity, used_quantity, is_active
     FROM product_discounts
     WHERE product_id = ? AND is_active = 1
     ORDER BY id DESC`,
    productId
  );
  for (const row of rows) {
    const normalized: ProductDiscountSummary = {
      id: Number(row.id),
      product_id: Number(row.product_id),
      name: row.name ?? null,
      discount_type: row.discount_type as DiscountType,
      discount_value: Number(row.discount_value),
      starts_at: String(row.starts_at),
      ends_at: row.ends_at ?? null,
      max_quantity:
        row.max_quantity !== null && row.max_quantity !== undefined
          ? Number(row.max_quantity)
          : null,
      used_quantity: Number(row.used_quantity || 0),
      is_active: Number(row.is_active),
    };
    if (getProductDiscountStatus(normalized, nowMs) === 'active') {
      return normalized;
    }
  }
  return null;
}

async function attachExtraBarcodes(db: DbClient, products: Product[]): Promise<Product[]> {
  if (products.length === 0) return products;
  const rows =
    products.length <= 250
      ? await db.all<{ product_id: number; barcode: string }>(
          `SELECT product_id, barcode FROM product_barcodes WHERE product_id IN (${products
            .map(() => '?')
            .join(',')}) ORDER BY id ASC`,
          ...products.map((p) => p.id)
        )
      : await db.all<{ product_id: number; barcode: string }>(
          'SELECT product_id, barcode FROM product_barcodes ORDER BY id ASC'
        );
  const map = new Map<number, string[]>();
  for (const r of rows) {
    let list = map.get(r.product_id);
    if (!list) {
      list = [];
      map.set(r.product_id, list);
    }
    list.push(r.barcode);
  }
  const activeDiscounts = await getActiveDiscountsByProductIds(
    db,
    products.map((p) => p.id)
  );
  return products.map((p) => ({
    ...p,
    extra_barcodes: map.get(p.id) ?? [],
    active_discount: activeDiscounts.get(p.id) ?? null,
  }));
}

async function getExtraBarcodesForProduct(db: DbClient, productId: number): Promise<string[]> {
  const rows = await db.all<{ barcode: string }>(
    'SELECT barcode FROM product_barcodes WHERE product_id = ? ORDER BY id ASC',
    productId
  );
  return rows.map((r) => r.barcode);
}

async function replaceExtraBarcodes(db: DbClient, productId: number, extraBarcodes: string[]): Promise<void> {
  await db.run('DELETE FROM product_barcodes WHERE product_id = ?', productId);
  if (extraBarcodes.length === 0) return;
  for (const code of extraBarcodes) {
    await db.run('INSERT INTO product_barcodes (product_id, barcode) VALUES (?, ?)', productId, code);
  }
}

async function validateUniqueBarcodes(
  db: DbClient,
  unitBarcode: string | null,
  packBarcode: string | null,
  extraBarcodes: string[] = [],
  excludeProductId?: number
): Promise<void> {
  if (unitBarcode && packBarcode && unitBarcode === packBarcode) {
    throw new AppError(400, 'Unit barcode and pack barcode must be different', 'DUPLICATE_BARCODE');
  }
  for (const extra of extraBarcodes) {
    if ((unitBarcode && extra === unitBarcode) || (packBarcode && extra === packBarcode)) {
      throw new AppError(
        400,
        `Barcode "${extra}" is already set as primary or pack barcode`,
        'DUPLICATE_BARCODE'
      );
    }
  }
  const codes = [unitBarcode, packBarcode, ...extraBarcodes].filter((c): c is string => !!c);
  for (const code of codes) {
    const conflict =
      excludeProductId !== undefined
        ? await db.get<{ id: number; name_fr: string }>(
            `SELECT id, name_fr FROM products
             WHERE (unit_barcode = ? OR pack_barcode = ?) AND id != ?`,
            code,
            code,
            excludeProductId
          )
        : await db.get<{ id: number; name_fr: string }>(
            `SELECT id, name_fr FROM products
             WHERE (unit_barcode = ? OR pack_barcode = ?)`,
            code,
            code
          );
    if (conflict) {
      throw new AppError(409, `Barcode "${code}" already assigned to ${conflict.name_fr}`, 'DUPLICATE_BARCODE');
    }

    const extraConflict =
      excludeProductId !== undefined
        ? await db.get<{ id: number; name_fr: string }>(
            `SELECT p.id, p.name_fr
             FROM product_barcodes pb
             JOIN products p ON p.id = pb.product_id
             WHERE pb.barcode = ? AND pb.product_id != ?`,
            code,
            excludeProductId
          )
        : await db.get<{ id: number; name_fr: string }>(
            `SELECT p.id, p.name_fr
             FROM product_barcodes pb
             JOIN products p ON p.id = pb.product_id
             WHERE pb.barcode = ?`,
            code
          );
    if (extraConflict) {
      throw new AppError(
        409,
        `Barcode "${code}" already assigned to ${extraConflict.name_fr}`,
        'DUPLICATE_BARCODE'
      );
    }
  }
}

export async function listProducts(db: DbClient, includeInactive = true): Promise<Product[]> {
  const where = includeInactive ? '' : 'WHERE p.is_active = 1';
  const rows = await db.all<Product>(
    `SELECT p.*, c.name_fr as category_name_fr, c.name_ar as category_name_ar
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     ${where}
     ORDER BY p.id DESC`
  );
  return attachExtraBarcodes(db, rows);
}

export async function listProductsPage(
  db: DbClient,
  options: {
    includeInactive?: boolean;
    search?: string;
    barcode?: string;
    categoryId?: number | null;
    favoritesOnly?: boolean;
    page?: number;
    pageSize?: number;
  } = {}
): Promise<PaginatedProducts> {
  const includeInactive = options.includeInactive !== false;
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(options.pageSize) || 20)));
  const requestedPage = Math.max(1, Math.floor(Number(options.page) || 1));

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (!includeInactive) {
    clauses.push('p.is_active = 1');
  }

  if (options.favoritesOnly) {
    clauses.push('p.is_favorite = 1');
  } else if (options.categoryId !== null && options.categoryId !== undefined && Number.isFinite(options.categoryId)) {
    clauses.push('p.category_id = ?');
    params.push(Math.floor(options.categoryId));
  }

  const rawBarcode = (options.barcode || '').trim().toLowerCase();
  if (rawBarcode) {
    const barcodePattern = `%${escapeLikePattern(rawBarcode)}%`;
    clauses.push(
      `(${db.ilikeExpr('p.unit_barcode')} OR ${db.ilikeExpr('p.pack_barcode')} OR EXISTS (SELECT 1 FROM product_barcodes pb WHERE pb.product_id = p.id AND ${db.ilikeExpr('pb.barcode')}))`
    );
    params.push(barcodePattern, barcodePattern, barcodePattern);
  }

  const rawSearch = (options.search || '').trim().toLowerCase();
  if (rawSearch) {
    const searchPattern = `%${escapeLikePattern(rawSearch)}%`;
    clauses.push(
      `(${db.ilikeExpr('p.name_fr')} OR ${db.ilikeExpr('p.name_ar')} OR ${db.ilikeExpr('p.unit_barcode')} OR ${db.ilikeExpr('p.pack_barcode')} OR ${db.ilikeExpr('p.description')} OR EXISTS (SELECT 1 FROM product_barcodes pb WHERE pb.product_id = p.id AND ${db.ilikeExpr('pb.barcode')}))`
    );
    params.push(searchPattern, searchPattern, searchPattern, searchPattern, searchPattern, searchPattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM products p ${whereSql}`,
    ...params
  );
  const total = Number(countRow?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const orderParams: Array<string | number> = [];
  let orderSql = 'ORDER BY p.id DESC';
  if (rawBarcode) {
    orderSql = `ORDER BY CASE WHEN LOWER(COALESCE(p.unit_barcode, '')) = ? OR LOWER(COALESCE(p.pack_barcode, '')) = ? OR EXISTS (SELECT 1 FROM product_barcodes pb WHERE pb.product_id = p.id AND LOWER(pb.barcode) = ?) THEN 0 ELSE 1 END, p.id DESC`;
    orderParams.push(rawBarcode, rawBarcode, rawBarcode);
  }

  const rows = await db.all<Product>(
    `SELECT p.*, c.name_fr as category_name_fr, c.name_ar as category_name_ar
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     ${whereSql}
     ${orderSql}
     LIMIT ? OFFSET ?`,
    ...params,
    ...orderParams,
    pageSize,
    offset
  );

  const items = await attachExtraBarcodes(db, rows);
  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
  };
}

export async function findProductByBarcode(
  db: DbClient,
  barcode: string
): Promise<{ product: Product; matchedAs: 'unit' | 'pack' } | null> {
  const code = barcode.trim();
  if (!code) return null;
  let row = await db.get<Product>(
    `SELECT p.*, c.name_fr as category_name_fr, c.name_ar as category_name_ar
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.is_active = 1 AND (p.unit_barcode = ? OR p.pack_barcode = ?)
     LIMIT 1`,
    code,
    code
  );
  let matchedAs: 'unit' | 'pack' = 'unit';
  if (row) {
    matchedAs = row.has_pack && row.pack_barcode === code ? 'pack' : 'unit';
  } else {
    row = await db.get<Product>(
      `SELECT p.*, c.name_fr as category_name_fr, c.name_ar as category_name_ar
       FROM product_barcodes pb
       JOIN products p ON p.id = pb.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.is_active = 1 AND pb.barcode = ?
       LIMIT 1`,
      code
    );
  }
  if (!row) return null;
  return {
    product: {
      ...row,
      extra_barcodes: await getExtraBarcodesForProduct(db, row.id),
      active_discount: await getActiveDiscountForProduct(db, row.id),
    },
    matchedAs,
  };
}

export async function getProductById(db: DbClient, productId: number): Promise<Product | undefined> {
  const row = await db.get<Product>(
    `SELECT p.*, c.name_fr as category_name_fr, c.name_ar as category_name_ar
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.id = ?`,
    productId
  );
  if (!row) return undefined;
  return {
    ...row,
    extra_barcodes: await getExtraBarcodesForProduct(db, row.id),
    active_discount: await getActiveDiscountForProduct(db, row.id),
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
  loyalty_enabled?: boolean | number;
}

export async function createProduct(db: DbClient, actor: User, input: ProductInput): Promise<Product> {
  const nameFr = typeof input.name_fr === 'string' ? input.name_fr.trim() : '';
  const nameAr = (typeof input.name_ar === 'string' && input.name_ar.trim() ? input.name_ar : nameFr).trim();
  if (!nameFr) throw new AppError(400, 'Product name is required');
  const purchasePriceCents = Number(input.purchase_price_cents);
  const unitSellingPriceCents = Number(input.unit_selling_price_cents);
  if (
    input.purchase_price_cents === undefined ||
    input.purchase_price_cents === null ||
    !Number.isFinite(purchasePriceCents) ||
    input.unit_selling_price_cents === undefined ||
    input.unit_selling_price_cents === null ||
    !Number.isFinite(unitSellingPriceCents)
  ) {
    throw new AppError(400, 'Valid purchase and selling prices are required', 'INVALID_PRICE');
  }
  if (purchasePriceCents < 0 || unitSellingPriceCents < 0) {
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

  return db.transaction(async (tx) => {
    await validateUniqueBarcodes(tx, unitBarcode, packBarcode, extraBarcodes);

    const productId = await tx.insertReturningId(
      `INSERT INTO products (
        name_fr, name_ar, category_id, description, unit_barcode,
        purchase_price_cents, unit_selling_price_cents, has_pack,
        pack_barcode, pack_selling_price_cents, units_per_pack,
        min_stock_qty, stock_qty, allow_decimal, expiration_date, is_active, is_favorite, loyalty_enabled
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      nameFr,
      nameAr,
      input.category_id ?? null,
      input.description?.trim() || null,
      unitBarcode,
      Math.round(purchasePriceCents),
      Math.round(unitSellingPriceCents),
      hasPack,
      packBarcode,
      packSellingPrice,
      unitsPerPack,
      minStock,
      initialStock,
      allowDecimal,
      input.expiration_date?.trim() || null,
      input.is_active === false || input.is_active === 0 ? 0 : 1,
      input.is_favorite === true || input.is_favorite === 1 ? 1 : 0,
      input.loyalty_enabled === false || input.loyalty_enabled === 0 ? 0 : 1
    );

    await replaceExtraBarcodes(tx, productId, extraBarcodes);

    if (initialStock > 0) {
      await tx.run(
        `INSERT INTO stock_movements (
          product_id, movement_type, quantity_delta, previous_stock, new_stock,
          reference_type, reference_id, user_id, user_name_snapshot, notes
        ) VALUES (?, 'initial', ?, 0, ?, 'product', ?, ?, ?, 'Initial stock registration')`,
        productId,
        initialStock,
        initialStock,
        productId,
        actor.id,
        actor.full_name
      );
    }

    await logAudit(tx, actor, 'CREATE_PRODUCT', 'product', productId, {
      nameFr,
      unitBarcode,
      extraBarcodes,
      initialStock,
    });
    return (await getProductById(tx, productId))!;
  });
}

export async function updateProduct(
  db: DbClient,
  actor: User,
  productId: number,
  input: Partial<ProductInput>,
  canEditPrice: boolean
): Promise<Product> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<Product>('SELECT * FROM products WHERE id = ?', productId);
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
      input.purchase_price_cents !== undefined ? Math.round(Number(input.purchase_price_cents)) : existing.purchase_price_cents;
    const unitSellingPrice =
      input.unit_selling_price_cents !== undefined
        ? Math.round(Number(input.unit_selling_price_cents))
        : existing.unit_selling_price_cents;
    const packSellingPrice = hasPack
      ? input.pack_selling_price_cents !== undefined
        ? input.pack_selling_price_cents !== null
          ? Math.round(Number(input.pack_selling_price_cents))
          : null
        : existing.pack_selling_price_cents
      : null;

    if (
      !Number.isFinite(purchasePrice) ||
      !Number.isFinite(unitSellingPrice) ||
      (packSellingPrice !== null && !Number.isFinite(packSellingPrice))
    ) {
      throw new AppError(400, 'Prices must be valid numbers', 'INVALID_PRICE');
    }
    if (purchasePrice < 0 || unitSellingPrice < 0 || (packSellingPrice !== null && packSellingPrice < 0)) {
      throw new AppError(400, 'Prices cannot be negative');
    }

    const existingExtraBarcodes = await getExtraBarcodesForProduct(tx, productId);
    const extraBarcodes =
      input.extra_barcodes !== undefined ? normalizeExtraBarcodes(input.extra_barcodes) : existingExtraBarcodes;

    await validateUniqueBarcodes(tx, unitBarcode, packBarcode, extraBarcodes, productId);

    await tx.run(
      `UPDATE products SET
        name_fr = ?, name_ar = ?, category_id = ?, description = ?, unit_barcode = ?,
        purchase_price_cents = ?, unit_selling_price_cents = ?, has_pack = ?,
        pack_barcode = ?, pack_selling_price_cents = ?, units_per_pack = ?,
        min_stock_qty = ?, allow_decimal = ?, expiration_date = ?, is_active = ?,
        is_favorite = ?, loyalty_enabled = ?, updated_at = ${tx.nowExpr()}
       WHERE id = ?`,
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
      input.loyalty_enabled !== undefined
        ? (input.loyalty_enabled ? 1 : 0)
        : (existing.loyalty_enabled === 0 ? 0 : 1),
      productId
    );

    if (input.extra_barcodes !== undefined) {
      await replaceExtraBarcodes(tx, productId, extraBarcodes);
    }

    await logAudit(tx, actor, 'UPDATE_PRODUCT', 'product', productId, { nameFr, extraBarcodes });
    return (await getProductById(tx, productId))!;
  });
}

export async function deleteProduct(
  db: DbClient,
  actor: User,
  productId: number
): Promise<{ deleted: true; id: number }> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<{ id: number; name_fr: string; name_ar: string }>(
      'SELECT id, name_fr, name_ar FROM products WHERE id = ?',
      productId
    );
    if (!existing) {
      throw new AppError(404, 'Product not found', 'PRODUCT_NOT_FOUND');
    }

    await tx.run('DELETE FROM stock_movements WHERE product_id = ?', productId);
    await tx.run('DELETE FROM product_barcodes WHERE product_id = ?', productId);
    const res = await tx.run('DELETE FROM products WHERE id = ?', productId);
    if (res.changes === 0) {
      throw new AppError(404, 'Product not found', 'PRODUCT_NOT_FOUND');
    }

    await logAudit(tx, actor, 'DELETE_PRODUCT', 'product', productId, {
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

export async function importProductsFromCsv(
  db: DbClient,
  actor: User,
  input: CsvImportInput,
  canEditPrice: boolean
): Promise<CsvImportResult> {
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

  return db.transaction(async (tx) => {
    const categoryMap = new Map<string, number>();
    const existingCats = await tx.all<{ id: number; name_fr: string; name_ar: string }>(
      'SELECT id, name_fr, name_ar FROM categories'
    );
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
    const existingProds = await tx.all<ExistingProdLite>(
      `SELECT id, category_id, description, unit_barcode, pack_barcode,
              purchase_price_cents, unit_selling_price_cents, stock_qty, allow_decimal
       FROM products`
    );
    for (const p of existingProds) {
      if (p.unit_barcode) unitBarcodeMap.set(p.unit_barcode, p);
      if (p.pack_barcode) packBarcodeMap.set(p.pack_barcode, p);
    }
    const existingExtraRows = await tx.all<{ barcode: string }>('SELECT barcode FROM product_barcodes');
    for (const r of existingExtraRows) {
      extraBarcodeSet.add(r.barcode);
    }

    const insertCategorySql = 'INSERT INTO categories (name_fr, name_ar) VALUES (?, ?)';
    const insertProductSql = `INSERT INTO products (
      name_fr, name_ar, category_id, description, unit_barcode,
      purchase_price_cents, unit_selling_price_cents, has_pack,
      pack_barcode, pack_selling_price_cents, units_per_pack,
      min_stock_qty, stock_qty, allow_decimal, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`;
    const updateProductSql = `UPDATE products SET
      name_fr = ?, name_ar = ?, category_id = ?, description = ?,
      purchase_price_cents = ?, unit_selling_price_cents = ?,
      stock_qty = ?, allow_decimal = ?, updated_at = ${tx.nowExpr()}
     WHERE id = ?`;
    const insertMovementSql = `INSERT INTO stock_movements (
      product_id, movement_type, quantity_delta, previous_stock, new_stock,
      reference_type, reference_id, user_id, user_name_snapshot, notes
    ) VALUES (?, ?, ?, ?, ?, 'product', ?, ?, ?, ?)`;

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

      if (row.warnings.includes('invalid_price')) {
        errors.push({
          rowNumber: row.rowNumber,
          name: row.name_fr,
          barcode: row.unit_barcode,
          reason: 'Invalid or negative price',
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
          const newCatId = await tx.insertReturningId(insertCategorySql, row.family, row.family);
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

        await tx.run(
          updateProductSql,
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
          await tx.run(
            insertMovementSql,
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

        const newId = await tx.insertReturningId(
          insertProductSql,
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

        if (initialStock !== 0) {
          await tx.run(
            insertMovementSql,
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

    await logAudit(tx, actor, 'IMPORT_PRODUCTS_CSV', 'product', null, {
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

export async function adjustStock(
  db: DbClient,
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

  return db.transaction(async (tx) => {
    const product = await tx.get<Product>('SELECT * FROM products WHERE id = ?', input.product_id);
    if (!product) throw new AppError(404, 'Product not found');

    if (!product.allow_decimal && !Number.isInteger(qty)) {
      throw new AppError(400, 'Decimal quantities are disabled for this product');
    }

    const settings = await getSettings(tx);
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

    await tx.run(
      `UPDATE products SET stock_qty = ?, damaged_qty = damaged_qty + ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
      newStock,
      damagedDelta,
      product.id
    );

    const movementId = await tx.insertReturningId(
      `INSERT INTO stock_movements (
        product_id, movement_type, quantity_delta, previous_stock, new_stock,
        reference_type, reference_id, user_id, user_name_snapshot, notes
      ) VALUES (?, ?, ?, ?, ?, 'manual', NULL, ?, ?, ?)`,
      product.id,
      input.movement_type,
      delta,
      prevStock,
      newStock,
      actor.id,
      actor.full_name,
      input.notes?.trim() || null
    );

    await logAudit(tx, actor, 'STOCK_ADJUSTMENT', 'product', product.id, {
      movement_type: input.movement_type,
      delta,
      prevStock,
      newStock,
    });

    return {
      movement_id: movementId,
      product_id: product.id,
      previous_stock: prevStock,
      new_stock: newStock,
      delta,
    };
  });
}

export async function deleteAllProducts(
  db: DbClient,
  actor: User
): Promise<{ deletedCount: number }> {
  if (actor.role !== 'admin') {
    throw new AppError(403, 'Administrator access required', 'FORBIDDEN');
  }

  return db.transaction(async (tx) => {
    const countRow = await tx.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM products');
    const deletedCount = Number(countRow?.cnt || 0);

    await tx.run('DELETE FROM stock_movements');
    await tx.run('DELETE FROM product_barcodes');
    await tx.run('DELETE FROM products');

    await logAudit(tx, actor, 'DELETE_ALL_PRODUCTS', 'product', 'ALL', {
      deletedCount,
      invoicesPreserved: true,
    });

    return { deletedCount };
  });
}

export async function resetAllStockToZero(
  db: DbClient,
  actor: User
): Promise<{ affectedCount: number }> {
  if (actor.role !== 'admin') {
    throw new AppError(403, 'Administrator access required', 'FORBIDDEN');
  }

  return db.transaction(async (tx) => {
    const rows = await tx.all<{ id: number; stock_qty: number }>(
      'SELECT id, stock_qty FROM products WHERE stock_qty != 0'
    );

    const updateSql = `UPDATE products SET stock_qty = 0, updated_at = ${tx.nowExpr()} WHERE id = ?`;
    const insertMoveSql = `INSERT INTO stock_movements (
      product_id, movement_type, quantity_delta, previous_stock, new_stock,
      reference_type, reference_id, user_id, user_name_snapshot, notes
    ) VALUES (?, 'adjustment', ?, ?, 0, 'system_reset', NULL, ?, ?, 'Reset all stock to 0')`;

    for (const row of rows) {
      const prevStock = roundQty(row.stock_qty);
      const delta = roundQty(-prevStock);
      await tx.run(updateSql, row.id);
      await tx.run(insertMoveSql, row.id, delta, prevStock, actor.id, actor.full_name);
    }

    await logAudit(tx, actor, 'RESET_ALL_STOCK', 'product', 'ALL', {
      affectedCount: rows.length,
    });

    return { affectedCount: rows.length };
  });
}

export async function resetNegativeStockToZero(
  db: DbClient,
  actor: User
): Promise<{ affectedCount: number }> {
  if (actor.role !== 'admin') {
    throw new AppError(403, 'Administrator access required', 'FORBIDDEN');
  }

  return db.transaction(async (tx) => {
    const rows = await tx.all<{ id: number; stock_qty: number }>(
      'SELECT id, stock_qty FROM products WHERE stock_qty < 0'
    );

    const updateSql = `UPDATE products SET stock_qty = 0, updated_at = ${tx.nowExpr()} WHERE id = ?`;
    const insertMoveSql = `INSERT INTO stock_movements (
      product_id, movement_type, quantity_delta, previous_stock, new_stock,
      reference_type, reference_id, user_id, user_name_snapshot, notes
    ) VALUES (?, 'adjustment', ?, ?, 0, 'system_reset', NULL, ?, ?, 'Reset negative stock to 0')`;

    for (const row of rows) {
      const prevStock = roundQty(row.stock_qty);
      const delta = roundQty(-prevStock);
      await tx.run(updateSql, row.id);
      await tx.run(insertMoveSql, row.id, delta, prevStock, actor.id, actor.full_name);
    }

    await logAudit(tx, actor, 'RESET_NEGATIVE_STOCK', 'product', 'NEGATIVE', {
      affectedCount: rows.length,
    });

    return { affectedCount: rows.length };
  });
}

export async function listStockMovements(db: DbClient, productId?: number, limit = 200) {
  if (productId) {
    return db.all(
      `SELECT sm.*, p.name_fr as product_name_fr, p.name_ar as product_name_ar
       FROM stock_movements sm
       JOIN products p ON p.id = sm.product_id
       WHERE sm.product_id = ?
       ORDER BY sm.id DESC LIMIT ?`,
      productId,
      limit
    );
  }
  return db.all(
    `SELECT sm.*, p.name_fr as product_name_fr, p.name_ar as product_name_ar
     FROM stock_movements sm
     JOIN products p ON p.id = sm.product_id
     ORDER BY sm.id DESC LIMIT ?`,
    limit
  );
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function listInventoryStock(
  db: DbClient,
  options: { search?: string; alertsOnly?: boolean; page?: number; pageSize?: number } = {}
): Promise<PaginatedInventoryStock> {
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(options.pageSize) || 50)));
  const requestedPage = Math.max(1, Math.floor(Number(options.page) || 1));

  const summary = await db.get<InventoryStockSummary>(
    `SELECT
       COALESCE(SUM(CASE WHEN stock_qty > 0 THEN ${db.roundIntExpr('stock_qty * purchase_price_cents')} ELSE 0 END), 0) AS total_cost_valuation_cents,
       COALESCE(SUM(CASE WHEN stock_qty > 0 THEN ${db.roundIntExpr('stock_qty * unit_selling_price_cents')} ELSE 0 END), 0) AS total_retail_valuation_cents,
       COALESCE(SUM(CASE WHEN stock_qty <= min_stock_qty THEN 1 ELSE 0 END), 0) AS low_stock_count,
       COUNT(*) AS total_products
     FROM products`
  );

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options.alertsOnly) {
    clauses.push('p.stock_qty <= p.min_stock_qty');
  }

  const rawSearch = (options.search || '').trim().toLowerCase();
  if (rawSearch) {
    const likePattern = `%${escapeLikePattern(rawSearch)}%`;
    clauses.push(
      `(${db.ilikeExpr('p.name_fr')} OR ${db.ilikeExpr('p.name_ar')} OR ${db.ilikeExpr('p.unit_barcode')} OR ${db.ilikeExpr('p.pack_barcode')} OR EXISTS (SELECT 1 FROM product_barcodes pb WHERE pb.product_id = p.id AND ${db.ilikeExpr('pb.barcode')}))`
    );
    params.push(likePattern, likePattern, likePattern, likePattern, likePattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM products p ${whereSql}`,
    ...params
  );
  const total = Number(countRow?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const items = await db.all<InventoryStockItem>(
    `SELECT p.id, p.name_fr, p.name_ar, p.unit_barcode, p.pack_barcode,
            p.purchase_price_cents, p.unit_selling_price_cents, p.min_stock_qty,
            p.stock_qty, p.damaged_qty, p.allow_decimal, p.expiration_date
     FROM products p
     ${whereSql}
     ORDER BY p.id DESC
     LIMIT ? OFFSET ?`,
    ...params,
    pageSize,
    offset
  );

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

export async function listStockMovementsPage(
  db: DbClient,
  options: { productId?: number; search?: string; page?: number; pageSize?: number } = {}
): Promise<PaginatedStockMovements> {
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
      `(${db.ilikeExpr('p.name_fr')} OR ${db.ilikeExpr('p.name_ar')} OR ${db.ilikeExpr('sm.user_name_snapshot')} OR ${db.ilikeExpr('sm.notes')})`
    );
    params.push(likePattern, likePattern, likePattern, likePattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total
     FROM stock_movements sm
     JOIN products p ON p.id = sm.product_id
     ${whereSql}`,
    ...params
  );

  const total = Number(countRow?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const items = await db.all<StockMovement>(
    `SELECT sm.*, p.name_fr as product_name_fr, p.name_ar as product_name_ar
     FROM stock_movements sm
     JOIN products p ON p.id = sm.product_id
     ${whereSql}
     ORDER BY sm.id DESC
     LIMIT ? OFFSET ?`,
    ...params,
    pageSize,
    offset
  );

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
  return (
    s.opening_cash_cents +
    s.opening_float_cents +
    s.cash_sales_cents -
    s.cash_returns_cents -
    s.cash_expenses_cents -
    s.supplier_payments_cents
  );
}

export async function getActiveCashSession(
  db: DbClient,
  terminalId = DEFAULT_TERMINAL.terminalId
): Promise<CashSession | null> {
  const cleanId = normalizeTerminalContext({ terminalId }).terminalId;
  const row = await db.get<CashSession>(
    "SELECT * FROM cash_sessions WHERE status = 'open' AND terminal_id = ? ORDER BY id DESC LIMIT 1",
    cleanId
  );
  if (!row) return null;
  row.expected_cash_cents = computeExpectedCash(row);
  return row;
}

export async function listActiveCashSessions(db: DbClient): Promise<CashSession[]> {
  const rows = await db.all<CashSession>(
    "SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC"
  );
  return rows.map((row) => ({
    ...row,
    expected_cash_cents: computeExpectedCash(row),
  }));
}

export async function listCashSessions(db: DbClient, limit = 100): Promise<CashSession[]> {
  return db.all<CashSession>('SELECT * FROM cash_sessions ORDER BY id DESC LIMIT ?', limit);
}

export async function openCashSession(
  db: DbClient,
  actor: User,
  input: { opening_cash_cents: number; opening_float_cents?: number; notes?: string },
  terminalCtx?: Partial<TerminalContext>
): Promise<CashSession> {
  const openingCash = Math.round(Number(input.opening_cash_cents || 0));
  const openingFloat = Math.round(Number(input.opening_float_cents || 0));
  if (openingCash < 0 || openingFloat < 0) {
    throw new AppError(400, 'Opening balances cannot be negative');
  }

  const terminal = normalizeTerminalContext(terminalCtx);

  return db.transaction(async (tx) => {
    const active = await tx.get(
      "SELECT id FROM cash_sessions WHERE status = 'open' AND terminal_id = ?",
      terminal.terminalId
    );
    if (active) {
      throw new AppError(409, 'A cash register session is already open on this terminal', 'SESSION_ALREADY_OPEN');
    }

    await upsertTerminalActivity(tx, terminal, actor, terminal.ipAddress);

    const expected = openingCash + openingFloat;
    const sessionId = await tx.insertReturningId(
      `INSERT INTO cash_sessions (
        user_id, user_name_snapshot, terminal_id, terminal_name_snapshot,
        opening_cash_cents, opening_float_cents, expected_cash_cents, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      actor.id,
      actor.full_name,
      terminal.terminalId,
      terminal.terminalName,
      openingCash,
      openingFloat,
      expected,
      input.notes?.trim() || null
    );

    await tx.run(
      `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
       VALUES (?, 'opening', ?, 'cash_session', ?, ?, ?)`,
      sessionId,
      expected,
      sessionId,
      actor.id,
      input.notes?.trim() || 'Opening session'
    );

    await logAudit(tx, actor, 'OPEN_CASH_SESSION', 'cash_session', sessionId, {
      openingCash,
      openingFloat,
      terminalId: terminal.terminalId,
    });
    return (await tx.get<CashSession>('SELECT * FROM cash_sessions WHERE id = ?', sessionId))!;
  });
}

export async function closeCashSession(
  db: DbClient,
  actor: User,
  sessionId: number,
  input: { actual_cash_cents: number; notes?: string; destination_cash_box_id?: number | null }
): Promise<CashSession> {
  if (!hasUserPermission(actor, 'cash.close')) {
    throw new AppError(403, 'Only an administrator can close cash register sessions', 'FORBIDDEN');
  }
  const actualCash = Math.round(Number(input.actual_cash_cents));
  if (Number.isNaN(actualCash) || actualCash < 0) {
    throw new AppError(400, 'Actual counted cash must be zero or positive');
  }
  const destinationCashBoxId = parseOptionalCashBoxId(input.destination_cash_box_id);

  return db.transaction(async (tx) => {
    const sessionLock = tx.dialect === 'postgres' ? ' FOR UPDATE' : '';
    const session = await tx.get<CashSession>(
      `SELECT * FROM cash_sessions WHERE id = ?${sessionLock}`,
      sessionId
    );
    if (!session) throw new AppError(404, 'Cash session not found');
    if (session.status !== 'open') {
      throw new AppError(400, 'Cash session is already closed', 'SESSION_ALREADY_CLOSED');
    }

    let destinationBox: CashBox | null = null;
    if (destinationCashBoxId !== null) {
      const boxLock = tx.dialect === 'postgres' ? ' FOR UPDATE' : '';
      const box = await tx.get<CashBox>(
        `SELECT * FROM cash_boxes WHERE id = ?${boxLock}`,
        destinationCashBoxId
      );
      if (!box) {
        throw new AppError(404, 'Selected cash box not found', 'CASH_BOX_NOT_FOUND');
      }
      if (box.is_active !== 1) {
        throw new AppError(400, 'Selected cash box is inactive', 'CASH_BOX_INACTIVE');
      }
      const existingClosingTx = await tx.get<{ id: number }>(
        `SELECT id FROM cash_box_transactions
         WHERE tx_type = 'cashier_closing_deposit'
           AND source_type = 'cash_session'
           AND source_id = ?`,
        sessionId
      );
      if (existingClosingTx) {
        throw new AppError(
          409,
          'Closing funds for this session have already been transferred',
          'CLOSING_ALREADY_TRANSFERRED'
        );
      }
      destinationBox = box;
    }

    const expected = computeExpectedCash(session);
    const difference = actualCash - expected;

    await tx.run(
      `UPDATE cash_sessions SET
        expected_cash_cents = ?,
        actual_cash_cents = ?,
        difference_cents = ?,
        status = 'closed',
        closed_at = ${tx.nowExpr()},
        destination_cash_box_id = ?,
        destination_cash_box_name_snapshot = ?,
        notes = COALESCE(?, notes)
       WHERE id = ?`,
      expected,
      actualCash,
      difference,
      destinationBox?.id ?? null,
      destinationBox?.name ?? null,
      input.notes?.trim() || null,
      sessionId
    );

    await tx.run(
      `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
       VALUES (?, 'closing', ?, 'cash_session', ?, ?, ?)`,
      sessionId,
      actualCash,
      sessionId,
      actor.id,
      `Expected ${expected}, Actual ${actualCash}, Diff ${difference}`
    );

    if (destinationBox && actualCash > 0) {
      const sourceLabel = `#${sessionId} · ${session.terminal_name_snapshot || session.terminal_id}`;
      await recordCashBoxTransaction(tx, actor, {
        cashBoxId: destinationBox.id,
        txType: 'cashier_closing_deposit',
        direction: 'in',
        amountCents: actualCash,
        sourceType: 'cash_session',
        sourceId: sessionId,
        sourceLabel,
        notes:
          input.notes?.trim() ||
          `Cashier session #${sessionId} closing (${session.user_name_snapshot})`,
      });
    }

    await logAudit(tx, actor, 'CLOSE_CASH_SESSION', 'cash_session', sessionId, {
      expected,
      actualCash,
      difference,
      terminalId: session.terminal_id,
      destinationCashBoxId: destinationBox?.id ?? null,
      destinationCashBoxName: destinationBox?.name ?? null,
    });

    return (await tx.get<CashSession>('SELECT * FROM cash_sessions WHERE id = ?', sessionId))!;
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

export async function createSale(
  db: DbClient,
  actor: User,
  input: {
    items: SaleLineInput[];
    amount_received_cents: number;
    idempotency_key?: string;
    customer_id?: number | null;
    loyalty_points_to_redeem?: number;
    loyalty_reward_id?: number | null;
  },
  lang: 'fr' | 'ar' = 'fr',
  terminalCtx?: Partial<TerminalContext>
) {
  const idempotencyKey =
    typeof input.idempotency_key === 'string' ? input.idempotency_key.trim().slice(0, 128) : '';

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new AppError(400, 'Cart is empty');
  }

  const terminal = normalizeTerminalContext(terminalCtx);

  try {
    return await db.transaction(async (tx) => {
      if (idempotencyKey) {
        const existingSale = await tx.get<{ id: number; user_id: number }>(
          'SELECT id, user_id FROM sales WHERE idempotency_key = ?',
          idempotencyKey
        );
        if (existingSale) {
          if (existingSale.user_id !== actor.id && actor.role !== 'admin') {
            throw new AppError(409, 'Idempotency key belongs to another user', 'IDEMPOTENCY_CONFLICT');
          }
          const sale = await getSaleById(tx, existingSale.id);
          return { ...sale, deduplicated: true };
        }
      }

      const activeSession = await getActiveCashSession(tx, terminal.terminalId);
      if (!activeSession) {
        throw new AppError(400, 'Open a cash register session before completing sales', 'NO_OPEN_CASH_SESSION');
      }

      const settings = await getSettings(tx);
      const allowNegative = settings.allow_negative_stock === 'true';
      const prefix = settings.invoice_prefix || 'FAC';
      const loyaltySettings = parseLoyaltySettings(settings);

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
        loyaltyEnabled: number;
        discountId: number | null;
        originalUnitPriceCents: number | null;
        discountedQty: number;
        discountAmountCents: number;
        discountLabelSnapshot: string | null;
      }> = [];

      const nowMs = Date.now();
      const currency = settings.currency || 'DZD';
      let subtotalCents = 0;
      let promoDiscountCents = 0;
      let eligibleCents = 0;

      for (const item of input.items) {
        const qty = roundQty(Number(item.qty));
        if (Number.isNaN(qty) || qty <= 0) {
          throw new AppError(400, 'Quantity must be positive');
        }

        const product = await tx.get<Product>(
          'SELECT * FROM products WHERE id = ? AND is_active = 1',
          item.product_id
        );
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
        const baseUnits = item.is_pack ? roundQty(qty * Math.max(1, product.units_per_pack)) : qty;

        let unitPrice = product.unit_selling_price_cents;
        let lineTotal = 0;
        let discountId: number | null = null;
        let originalUnitPriceCents = unitPrice;
        let discountedQty = 0;
        let discountAmountCents = 0;
        let discountLabelSnapshot: string | null = null;

        if (item.is_pack) {
          const packUnits = Math.max(1, product.units_per_pack);
          unitPrice = Number(product.pack_selling_price_cents ?? product.unit_selling_price_cents * packUnits);
          originalUnitPriceCents = unitPrice;
          lineTotal = Math.round(qty * unitPrice);
        } else {
          const activeDiscount = await getActiveDiscountForProduct(tx, product.id, nowMs);
          let pricing = calculateEffectiveLinePricing(
            { ...product, active_discount: activeDiscount },
            qty,
            nowMs,
            currency
          );

          if (pricing.discountId && pricing.discountedQty > 0) {
            const consumeQty = roundQty(pricing.discountedQty);
            const upd = await tx.run(
              `UPDATE product_discounts
               SET used_quantity = used_quantity + ?, updated_at = ${tx.nowExpr()}
               WHERE id = ? AND is_active = 1
                 AND (max_quantity IS NULL OR max_quantity <= 0 OR used_quantity + ? <= max_quantity + 1e-9)`,
              consumeQty,
              pricing.discountId,
              consumeQty
            );
            if (upd.changes !== 1) {
              // Concurrent LAN race or quota exhausted: re-read inside tx and apply whatever remains
              const freshDiscount = await getActiveDiscountForProduct(tx, product.id, nowMs);
              pricing = calculateEffectiveLinePricing(
                { ...product, active_discount: freshDiscount },
                qty,
                nowMs,
                currency
              );
              if (pricing.discountId && pricing.discountedQty > 0) {
                const retryQty = roundQty(pricing.discountedQty);
                const retryUpd = await tx.run(
                  `UPDATE product_discounts
                   SET used_quantity = used_quantity + ?, updated_at = ${tx.nowExpr()}
                   WHERE id = ? AND is_active = 1
                     AND (max_quantity IS NULL OR max_quantity <= 0 OR used_quantity + ? <= max_quantity + 1e-9)`,
                  retryQty,
                  pricing.discountId,
                  retryQty
                );
                if (retryUpd.changes !== 1) {
                  pricing = calculateEffectiveLinePricing(
                    { ...product, active_discount: null },
                    qty,
                    nowMs,
                    currency
                  );
                }
              }
            }
          }

          unitPrice = pricing.hasActiveDiscount
            ? pricing.effectiveUnitPriceCents
            : pricing.unitPriceCents;
          lineTotal = pricing.lineTotalCents;
          if (pricing.hasActiveDiscount && pricing.discountId && pricing.discountAmountCents > 0) {
            discountId = pricing.discountId;
            originalUnitPriceCents = pricing.unitPriceCents;
            discountedQty = roundQty(pricing.discountedQty);
            discountAmountCents = pricing.discountAmountCents;
            discountLabelSnapshot = pricing.discountLabel;
            promoDiscountCents += discountAmountCents;
          }
        }

        const lineLoyaltyEnabled = product.loyalty_enabled === 0 ? 0 : 1;
        requiredByProduct.set(product.id, roundQty((requiredByProduct.get(product.id) || 0) + baseUnits));
        subtotalCents += lineTotal;
        if (lineLoyaltyEnabled === 1) {
          eligibleCents += lineTotal;
        }

        preparedLines.push({
          product,
          qty,
          isPack: !!item.is_pack,
          unitsPerPack: unitsPerPackSnapshot,
          baseUnitsDeducted: baseUnits,
          unitPriceCents: unitPrice,
          lineTotalCents: lineTotal,
          barcodeScanned: item.barcode_scanned ?? null,
          loyaltyEnabled: lineLoyaltyEnabled,
          discountId,
          originalUnitPriceCents,
          discountedQty,
          discountAmountCents,
          discountLabelSnapshot,
        });
      }

      if (!allowNegative) {
        for (const [productId, needed] of requiredByProduct.entries()) {
          const prod = (await tx.get<{ name_fr: string; stock_qty: number }>(
            'SELECT name_fr, stock_qty FROM products WHERE id = ?',
            productId
          ))!;
          if (roundQty(prod.stock_qty) < needed) {
            throw new AppError(
              400,
              `Insufficient stock for ${prod.name_fr}: available ${prod.stock_qty}, requested ${needed}`,
              'INSUFFICIENT_STOCK'
            );
          }
        }
      }

      // Loyalty customer & redemption / earning calculation
      const requestedCustomerId =
        input.customer_id !== undefined && input.customer_id !== null
          ? Number(input.customer_id)
          : null;
      const requestedPointsToRedeem = Math.max(0, Math.floor(Number(input.loyalty_points_to_redeem || 0)));
      const requestedRewardId =
        input.loyalty_reward_id !== undefined && input.loyalty_reward_id !== null
          ? Number(input.loyalty_reward_id)
          : null;

      if (!requestedCustomerId && (requestedPointsToRedeem > 0 || requestedRewardId)) {
        throw new AppError(400, 'Select a loyalty customer before redeeming points', 'LOYALTY_CUSTOMER_REQUIRED');
      }

      let customer: LoyaltyCustomer | undefined;
      let loyaltyReward: LoyaltyReward | undefined;
      let loyaltyPointsRedeemed = 0;
      let loyaltyDiscountCents = 0;
      let finalEligibleCents = 0;
      let loyaltyPointsEarned = 0;

      if (requestedCustomerId) {
        if (!Number.isInteger(requestedCustomerId) || requestedCustomerId <= 0) {
          throw new AppError(400, 'Invalid loyalty customer ID');
        }
        customer = await tx.get<LoyaltyCustomer>(
          'SELECT * FROM loyalty_customers WHERE id = ?',
          requestedCustomerId
        );
        if (!customer) {
          throw new AppError(404, 'Loyalty customer not found', 'LOYALTY_CUSTOMER_NOT_FOUND');
        }
        if (customer.is_active !== 1) {
          throw new AppError(400, 'Loyalty customer account is inactive', 'LOYALTY_CUSTOMER_INACTIVE');
        }

        if (requestedRewardId && requestedPointsToRedeem > 0) {
          throw new AppError(400, 'Cannot combine reward redemption and manual points redemption on the same invoice');
        }

        if (requestedRewardId) {
          if (!loyaltySettings.loyalty_enabled || !loyaltySettings.loyalty_allow_redeem) {
            throw new AppError(400, 'Points redemption is disabled in loyalty settings', 'LOYALTY_REDEEM_DISABLED');
          }
          loyaltyReward = await tx.get<LoyaltyReward>(
            'SELECT * FROM loyalty_rewards WHERE id = ? AND is_active = 1',
            requestedRewardId
          );
          if (!loyaltyReward) {
            throw new AppError(404, 'Loyalty reward not found or inactive', 'LOYALTY_REWARD_NOT_FOUND');
          }
          if (loyaltyReward.points_cost < loyaltySettings.loyalty_min_redeem_points) {
            throw new AppError(
              400,
              `Minimum points required for redemption is ${loyaltySettings.loyalty_min_redeem_points}`,
              'LOYALTY_MIN_REDEEM'
            );
          }
          if (Number(customer.points_balance) < Number(loyaltyReward.points_cost)) {
            throw new AppError(400, 'Insufficient loyalty points balance', 'LOYALTY_INSUFFICIENT_POINTS');
          }
          loyaltyPointsRedeemed = Number(loyaltyReward.points_cost);
          loyaltyDiscountCents = Math.min(subtotalCents, Number(loyaltyReward.discount_cents));
        } else if (requestedPointsToRedeem > 0) {
          if (!loyaltySettings.loyalty_enabled || !loyaltySettings.loyalty_allow_redeem) {
            throw new AppError(400, 'Points redemption is disabled in loyalty settings', 'LOYALTY_REDEEM_DISABLED');
          }
          if (loyaltySettings.loyalty_point_value_cents <= 0) {
            throw new AppError(
              400,
              'Point redemption value is not configured in loyalty settings',
              'LOYALTY_POINT_VALUE_NOT_SET'
            );
          }
          if (requestedPointsToRedeem < loyaltySettings.loyalty_min_redeem_points) {
            throw new AppError(
              400,
              `Minimum points required for redemption is ${loyaltySettings.loyalty_min_redeem_points}`,
              'LOYALTY_MIN_REDEEM'
            );
          }
          if (requestedPointsToRedeem > Number(customer.points_balance)) {
            throw new AppError(400, 'Insufficient loyalty points balance', 'LOYALTY_INSUFFICIENT_POINTS');
          }
          loyaltyPointsRedeemed = requestedPointsToRedeem;
          loyaltyDiscountCents = Math.min(
            subtotalCents,
            loyaltyPointsRedeemed * loyaltySettings.loyalty_point_value_cents
          );
        }

        finalEligibleCents =
          subtotalCents > 0
            ? Math.max(0, eligibleCents - Math.round(loyaltyDiscountCents * (eligibleCents / subtotalCents)))
            : 0;
        loyaltyPointsEarned =
          loyaltySettings.loyalty_enabled &&
          loyaltySettings.loyalty_allow_earn &&
          loyaltySettings.loyalty_earn_amount_dzd > 0
            ? Math.floor(finalEligibleCents / (loyaltySettings.loyalty_earn_amount_dzd * 100))
            : 0;
      }

      const totalCents = Math.max(0, subtotalCents - loyaltyDiscountCents);
      const amountReceived = Math.round(Number(input.amount_received_cents));
      if (Number.isNaN(amountReceived) || amountReceived < totalCents) {
        throw new AppError(400, 'Amount received is less than total', 'INSUFFICIENT_PAYMENT');
      }
      const changeCents = amountReceived - totalCents;

      const invoiceNumber = await nextSequenceNumber(tx, 'sales', 'invoice_number', prefix);
      const saleId = await tx.insertReturningId(
        `INSERT INTO sales (
          invoice_number, user_id, cashier_name_snapshot, cash_session_id,
          terminal_id, terminal_name_snapshot,
          customer_id, customer_name_snapshot, customer_card_number_snapshot,
          subtotal_cents, promo_discount_cents, loyalty_eligible_cents, loyalty_points_earned,
          loyalty_points_redeemed, loyalty_discount_cents, loyalty_points_balance_after,
          status, total_cents, amount_received_cents, change_cents, payment_method, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, 'cash', ?)`,
        invoiceNumber,
        actor.id,
        actor.full_name,
        activeSession.id,
        terminal.terminalId,
        terminal.terminalName,
        customer ? customer.id : null,
        customer ? customer.full_name : null,
        customer ? customer.card_number : null,
        subtotalCents,
        promoDiscountCents,
        customer ? finalEligibleCents : 0,
        loyaltyPointsEarned,
        loyaltyPointsRedeemed,
        loyaltyDiscountCents,
        customer ? Number(customer.points_balance) : null,
        totalCents,
        amountReceived,
        changeCents,
        idempotencyKey || null
      );

      const insertItemSql = `INSERT INTO sale_items (
        sale_id, product_id, product_name_snapshot, barcode_scanned, is_pack,
        units_per_pack_snapshot, qty, base_units_deducted, unit_price_cents,
        unit_cost_cents_snapshot, line_total_cents, loyalty_enabled_snapshot,
        discount_id, original_unit_price_cents, discounted_qty,
        discount_amount_cents, discount_label_snapshot
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

      const updateStockSql = `UPDATE products SET stock_qty = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`;

      const insertMoveSql = `INSERT INTO stock_movements (
        product_id, movement_type, quantity_delta, previous_stock, new_stock,
        reference_type, reference_id, user_id, user_name_snapshot, notes
      ) VALUES (?, 'sale', ?, ?, ?, 'sale', ?, ?, ?, ?)`;

      for (const line of preparedLines) {
        const currentRow = (await tx.get<{ stock_qty: number }>(
          'SELECT stock_qty FROM products WHERE id = ?',
          line.product.id
        ))!;
        const prevStock = roundQty(currentRow.stock_qty);
        const newStock = roundQty(prevStock - line.baseUnitsDeducted);

        const snapshotName = lang === 'ar' ? line.product.name_ar : line.product.name_fr;
        await tx.run(
          insertItemSql,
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
          line.lineTotalCents,
          line.loyaltyEnabled,
          line.discountId,
          line.originalUnitPriceCents,
          line.discountedQty,
          line.discountAmountCents,
          line.discountLabelSnapshot
        );

        await tx.run(updateStockSql, newStock, line.product.id);
        await tx.run(
          insertMoveSql,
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

      // Apply loyalty ledger entries atomically after sale confirmation
      if (customer) {
        let runningBalance = Number(customer.points_balance);
        let totalEarned = Number(customer.total_points_earned);
        let totalRedeemed = Number(customer.total_points_redeemed);

        if (loyaltyPointsRedeemed > 0) {
          const before = runningBalance;
          const after = before - loyaltyPointsRedeemed;
          if (after < 0) {
            throw new AppError(400, 'Loyalty points balance cannot become negative', 'LOYALTY_NEGATIVE_BALANCE');
          }
          await tx.run(
            `INSERT INTO loyalty_transactions (
              customer_id, tx_type, points_delta, balance_before, balance_after,
              eligible_amount_cents, discount_cents, sale_id, reward_id,
              reference_label, user_id, user_name_snapshot, notes
            ) VALUES (?, 'redeem', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            customer.id,
            -loyaltyPointsRedeemed,
            before,
            after,
            finalEligibleCents,
            loyaltyDiscountCents,
            saleId,
            loyaltyReward ? loyaltyReward.id : null,
            invoiceNumber,
            actor.id,
            actor.full_name,
            loyaltyReward
              ? `Reward: ${lang === 'ar' ? loyaltyReward.name_ar : loyaltyReward.name_fr}`
              : `Discount redemption on ${invoiceNumber}`
          );
          runningBalance = after;
          totalRedeemed += loyaltyPointsRedeemed;
        }

        if (loyaltyPointsEarned > 0) {
          const before = runningBalance;
          const after = before + loyaltyPointsEarned;
          await tx.run(
            `INSERT INTO loyalty_transactions (
              customer_id, tx_type, points_delta, balance_before, balance_after,
              eligible_amount_cents, discount_cents, sale_id,
              reference_label, user_id, user_name_snapshot, notes
            ) VALUES (?, 'earn', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
            customer.id,
            loyaltyPointsEarned,
            before,
            after,
            finalEligibleCents,
            saleId,
            invoiceNumber,
            actor.id,
            actor.full_name,
            `Points earned on ${invoiceNumber}`
          );
          runningBalance = after;
          totalEarned += loyaltyPointsEarned;
        }

        if (loyaltyPointsRedeemed > 0 || loyaltyPointsEarned > 0) {
          await tx.run(
            `UPDATE loyalty_customers
             SET points_balance = ?, total_points_earned = ?, total_points_redeemed = ?, updated_at = ${tx.nowExpr()}
             WHERE id = ?`,
            runningBalance,
            totalEarned,
            totalRedeemed,
            customer.id
          );
        }
        await tx.run(
          'UPDATE sales SET loyalty_points_balance_after = ? WHERE id = ?',
          runningBalance,
          saleId
        );
      }

      const nextSales = activeSession.cash_sales_cents + totalCents;
      const nextExpected = computeExpectedCash({
        ...activeSession,
        cash_sales_cents: nextSales,
      });
      await tx.run(
        'UPDATE cash_sessions SET cash_sales_cents = ?, expected_cash_cents = ? WHERE id = ?',
        nextSales,
        nextExpected,
        activeSession.id
      );

      await tx.run(
        `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
         VALUES (?, 'sale', ?, 'sale', ?, ?, ?)`,
        activeSession.id,
        totalCents,
        saleId,
        actor.id,
        invoiceNumber
      );

      await logAudit(tx, actor, 'CREATE_SALE', 'sale', saleId, {
        invoiceNumber,
        subtotalCents,
        loyaltyDiscountCents,
        totalCents,
        customerId: customer?.id ?? null,
        loyaltyPointsEarned,
        loyaltyPointsRedeemed,
        terminalId: terminal.terminalId,
      });

      const sale = await getSaleById(tx, saleId);
      return { ...sale, deduplicated: false };
    });
  } catch (err: unknown) {
    if (idempotencyKey) {
      const code = (err as { code?: string })?.code;
      const msg = err instanceof Error ? err.message : '';
      if (
        code === '23505' ||
        code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        msg.includes('idx_sales_idempotency_key') ||
        msg.includes('UNIQUE constraint failed: sales.idempotency_key')
      ) {
        const existing = await db.get<{ id: number; user_id: number }>(
          'SELECT id, user_id FROM sales WHERE idempotency_key = ?',
          idempotencyKey
        );
        if (existing && (existing.user_id === actor.id || actor.role === 'admin')) {
          const sale = await getSaleById(db, existing.id);
          return { ...sale, deduplicated: true };
        }
      }
    }
    throw err;
  }
}

export async function voidSale(
  db: DbClient,
  actor: User,
  saleId: number,
  reason?: string
) {
  return db.transaction(async (tx) => {
    const sale = await tx.get<{
      id: number;
      invoice_number: string;
      status?: string;
      cash_session_id: number | null;
      total_cents: number;
      customer_id: number | null;
      loyalty_points_earned: number;
      loyalty_points_redeemed: number;
    }>('SELECT * FROM sales WHERE id = ?', saleId);
    if (!sale) throw new AppError(404, 'Sale invoice not found');
    if (sale.status === 'voided') {
      throw new AppError(409, 'Sale invoice is already voided', 'SALE_ALREADY_VOIDED');
    }

    const cleanReason = reason?.trim().slice(0, 240) || null;
    await tx.run(
      `UPDATE sales
       SET status = 'voided',
           voided_at = ${tx.nowExpr()},
           voided_by_user_id = ?,
           voided_by_name_snapshot = ?,
           void_reason = ?
       WHERE id = ?`,
      actor.id,
      actor.full_name,
      cleanReason,
      saleId
    );

    const items = await tx.all<{
      product_id: number | null;
      base_units_deducted: number;
      product_name_snapshot: string;
      discount_id: number | null;
      discounted_qty: number | null;
    }>(
      'SELECT product_id, base_units_deducted, product_name_snapshot, discount_id, discounted_qty FROM sale_items WHERE sale_id = ?',
      saleId
    );

    for (const item of items) {
      if (item.discount_id && Number(item.discounted_qty) > 0) {
        const restoreDiscountQty = roundQty(Number(item.discounted_qty));
        await tx.run(
          `UPDATE product_discounts
           SET used_quantity = CASE WHEN used_quantity - ? < 0 THEN 0 ELSE used_quantity - ? END,
               updated_at = ${tx.nowExpr()}
           WHERE id = ?`,
          restoreDiscountQty,
          restoreDiscountQty,
          item.discount_id
        );
      }
      if (!item.product_id) continue;
      const product = await tx.get<{ stock_qty: number }>(
        'SELECT stock_qty FROM products WHERE id = ?',
        item.product_id
      );
      if (!product) continue;
      const prevStock = roundQty(product.stock_qty);
      const restoreQty = roundQty(Number(item.base_units_deducted));
      const newStock = roundQty(prevStock + restoreQty);
      await tx.run(
        `UPDATE products SET stock_qty = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
        newStock,
        item.product_id
      );
      await tx.run(
        `INSERT INTO stock_movements (
          product_id, movement_type, quantity_delta, previous_stock, new_stock,
          reference_type, reference_id, user_id, user_name_snapshot, notes
        ) VALUES (?, 'adjustment', ?, ?, ?, 'sale_void', ?, ?, ?, ?)`,
        item.product_id,
        restoreQty,
        prevStock,
        newStock,
        saleId,
        actor.id,
        actor.full_name,
        `Void ${sale.invoice_number}${cleanReason ? `: ${cleanReason}` : ''}`
      );
    }

    if (sale.cash_session_id) {
      const session = await tx.get<CashSession>(
        'SELECT * FROM cash_sessions WHERE id = ?',
        sale.cash_session_id
      );
      if (session && session.status === 'open') {
        const nextSales = Math.max(0, Number(session.cash_sales_cents) - Number(sale.total_cents));
        const nextExpected = computeExpectedCash({
          ...session,
          cash_sales_cents: nextSales,
        });
        await tx.run(
          'UPDATE cash_sessions SET cash_sales_cents = ?, expected_cash_cents = ? WHERE id = ?',
          nextSales,
          nextExpected,
          session.id
        );
        await tx.run(
          `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
           VALUES (?, 'sale', ?, 'sale_void', ?, ?, ?)`,
          session.id,
          -Number(sale.total_cents),
          saleId,
          actor.id,
          `Void ${sale.invoice_number}`
        );
      }
    }

    if (sale.customer_id) {
      const customer = await tx.get<LoyaltyCustomer>(
        'SELECT * FROM loyalty_customers WHERE id = ?',
        sale.customer_id
      );
      if (customer) {
        let runningBalance = Number(customer.points_balance);
        let totalEarned = Number(customer.total_points_earned);
        let totalRedeemed = Number(customer.total_points_redeemed);

        const earned = Number(sale.loyalty_points_earned || 0);
        if (earned > 0) {
          const reversal = Math.min(runningBalance, earned);
          const before = runningBalance;
          const after = before - reversal;
          await tx.run(
            `INSERT INTO loyalty_transactions (
              customer_id, tx_type, points_delta, balance_before, balance_after,
              eligible_amount_cents, discount_cents, sale_id,
              reference_label, user_id, user_name_snapshot, notes
            ) VALUES (?, 'sale_void_reversal', ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`,
            customer.id,
            -reversal,
            before,
            after,
            saleId,
            sale.invoice_number,
            actor.id,
            actor.full_name,
            reversal < earned
              ? `Void ${sale.invoice_number} (capped from -${earned} to -${reversal} to prevent negative balance)`
              : `Void ${sale.invoice_number}`
          );
          runningBalance = after;
          totalEarned = Math.max(0, totalEarned - reversal);
        }

        const redeemed = Number(sale.loyalty_points_redeemed || 0);
        if (redeemed > 0) {
          const before = runningBalance;
          const after = before + redeemed;
          await tx.run(
            `INSERT INTO loyalty_transactions (
              customer_id, tx_type, points_delta, balance_before, balance_after,
              eligible_amount_cents, discount_cents, sale_id,
              reference_label, user_id, user_name_snapshot, notes
            ) VALUES (?, 'sale_void_redeem_restore', ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`,
            customer.id,
            redeemed,
            before,
            after,
            saleId,
            sale.invoice_number,
            actor.id,
            actor.full_name,
            `Restore redeemed points from voided ${sale.invoice_number}`
          );
          runningBalance = after;
          totalRedeemed = Math.max(0, totalRedeemed - redeemed);
        }

        await tx.run(
          `UPDATE loyalty_customers
           SET points_balance = ?, total_points_earned = ?, total_points_redeemed = ?, updated_at = ${tx.nowExpr()}
           WHERE id = ?`,
          runningBalance,
          totalEarned,
          totalRedeemed,
          customer.id
        );
      }
    }

    await logAudit(tx, actor, 'VOID_SALE', 'sale', saleId, {
      invoiceNumber: sale.invoice_number,
      totalCents: sale.total_cents,
      reason: cleanReason,
    });

    return getSaleById(tx, saleId);
  });
}

export async function listSales(db: DbClient, limit = 150) {
  return db.all('SELECT * FROM sales ORDER BY id DESC LIMIT ?', limit);
}

export async function listSalesPage(
  db: DbClient,
  options: { search?: string; page?: number; pageSize?: number } = {}
): Promise<PaginatedSales> {
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(options.pageSize) || 20)));
  const requestedPage = Math.max(1, Math.floor(Number(options.page) || 1));

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  const rawSearch = (options.search || '').trim().toLowerCase();
  if (rawSearch) {
    const pattern = `%${escapeLikePattern(rawSearch)}%`;
    clauses.push(
      `(${db.ilikeExpr('invoice_number')} OR ${db.ilikeExpr('cashier_name_snapshot')} OR ${db.ilikeExpr('customer_name_snapshot')})`
    );
    params.push(pattern, pattern, pattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM sales ${whereSql}`,
    ...params
  );
  const total = Number(countRow?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const items = await db.all<SaleInvoice>(
    `SELECT * FROM sales ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`,
    ...params,
    pageSize,
    offset
  );

  return { items, total, page, pageSize, totalPages };
}

export async function getSaleById(db: DbClient, saleId: number) {
  const sale = await db.get<Record<string, unknown>>('SELECT * FROM sales WHERE id = ?', saleId);
  if (!sale) throw new AppError(404, 'Sale invoice not found');
  const items = await db.all('SELECT * FROM sale_items WHERE sale_id = ?', saleId);
  return { ...sale, items };
}

// ============================================================================
// RETURNS MANAGEMENT
// ============================================================================

export async function createReturn(
  db: DbClient,
  actor: User,
  input: {
    items: Array<{ product_id: number; qty: number; condition: 'sellable' | 'damaged' }>;
    notes?: string;
    customer_id?: number | null;
    sale_id?: number | null;
  },
  lang: 'fr' | 'ar' = 'fr',
  terminalCtx?: Partial<TerminalContext>
) {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new AppError(400, 'Return items list cannot be empty');
  }

  const terminal = normalizeTerminalContext(terminalCtx);

  return db.transaction(async (tx) => {
    const activeSession = await getActiveCashSession(tx, terminal.terminalId);
    if (!activeSession) {
      throw new AppError(400, 'Open a cash register session before processing returns', 'NO_OPEN_CASH_SESSION');
    }

    const settings = await getSettings(tx);
    const loyaltySettings = parseLoyaltySettings(settings);
    const prefix = settings.return_prefix || 'RET';
    const returnNumber = await nextSequenceNumber(tx, 'return_invoices', 'return_number', prefix);

    let linkedSale: { id: number; status?: string; customer_id: number | null } | undefined;
    const saleItemSnapshotMap = new Map<number, number>();
    if (input.sale_id !== undefined && input.sale_id !== null) {
      const saleIdNum = Number(input.sale_id);
      if (!Number.isInteger(saleIdNum) || saleIdNum <= 0) {
        throw new AppError(400, 'Invalid sale ID');
      }
      linkedSale = await tx.get<{ id: number; status?: string; customer_id: number | null }>(
        'SELECT id, status, customer_id FROM sales WHERE id = ?',
        saleIdNum
      );
      if (!linkedSale) throw new AppError(404, 'Linked sale invoice not found');
      if (linkedSale.status === 'voided') {
        throw new AppError(400, 'Cannot create return for a voided sale invoice', 'SALE_ALREADY_VOIDED');
      }
      const saleItems = await tx.all<{ product_id: number | null; loyalty_enabled_snapshot: number }>(
        'SELECT product_id, loyalty_enabled_snapshot FROM sale_items WHERE sale_id = ?',
        saleIdNum
      );
      for (const si of saleItems) {
        if (si.product_id) {
          saleItemSnapshotMap.set(si.product_id, si.loyalty_enabled_snapshot === 0 ? 0 : 1);
        }
      }
    }

    const resolvedCustomerId =
      input.customer_id !== undefined && input.customer_id !== null
        ? Number(input.customer_id)
        : (linkedSale?.customer_id ?? null);

    let customer: LoyaltyCustomer | undefined;
    if (resolvedCustomerId) {
      customer = await tx.get<LoyaltyCustomer>(
        'SELECT * FROM loyalty_customers WHERE id = ?',
        resolvedCustomerId
      );
      if (!customer) throw new AppError(404, 'Loyalty customer not found', 'LOYALTY_CUSTOMER_NOT_FOUND');
    }

    let totalCents = 0;
    let eligibleReturnCents = 0;
    const prepared: Array<{
      product: Product;
      qty: number;
      condition: 'sellable' | 'damaged';
      unitPriceCents: number;
      lineTotalCents: number;
      loyaltyEnabled: number;
    }> = [];

    for (const item of input.items) {
      const qty = roundQty(Number(item.qty));
      if (Number.isNaN(qty) || qty <= 0) throw new AppError(400, 'Return quantity must be positive');
      if (item.condition !== 'sellable' && item.condition !== 'damaged') {
        throw new AppError(400, 'Invalid return condition');
      }

      const product = await tx.get<Product>('SELECT * FROM products WHERE id = ?', item.product_id);
      if (!product) throw new AppError(404, `Product #${item.product_id} not found`);

      if (!product.allow_decimal && !Number.isInteger(qty)) {
        throw new AppError(400, `Product "${product.name_fr}" does not allow decimal quantities`);
      }

      const lineTotal = Math.round(qty * product.unit_selling_price_cents);
      const loyaltyEnabled = saleItemSnapshotMap.has(product.id)
        ? saleItemSnapshotMap.get(product.id)!
        : (product.loyalty_enabled === 0 ? 0 : 1);

      totalCents += lineTotal;
      if (loyaltyEnabled === 1) {
        eligibleReturnCents += lineTotal;
      }
      prepared.push({
        product,
        qty,
        condition: item.condition,
        unitPriceCents: product.unit_selling_price_cents,
        lineTotalCents: lineTotal,
        loyaltyEnabled,
      });
    }

    let pointsToReverse = 0;
    if (customer && loyaltySettings.loyalty_earn_amount_dzd > 0 && eligibleReturnCents > 0) {
      const rawPoints = Math.floor(eligibleReturnCents / (loyaltySettings.loyalty_earn_amount_dzd * 100));
      pointsToReverse = Math.min(Number(customer.points_balance), rawPoints);
    }

    const returnId = await tx.insertReturningId(
      `INSERT INTO return_invoices (
        return_number, user_id, user_name_snapshot, cash_session_id,
        terminal_id, terminal_name_snapshot,
        customer_id, customer_name_snapshot, sale_id, loyalty_points_reversed,
        total_cents, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      returnNumber,
      actor.id,
      actor.full_name,
      activeSession.id,
      terminal.terminalId,
      terminal.terminalName,
      customer ? customer.id : null,
      customer ? customer.full_name : null,
      linkedSale ? linkedSale.id : null,
      pointsToReverse,
      totalCents,
      input.notes?.trim() || null
    );

    const insertItemSql = `INSERT INTO return_items (
      return_invoice_id, product_id, product_name_snapshot, qty, unit_price_cents, line_total_cents, condition, loyalty_enabled_snapshot
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

    const insertMoveSql = `INSERT INTO stock_movements (
      product_id, movement_type, quantity_delta, previous_stock, new_stock,
      reference_type, reference_id, user_id, user_name_snapshot, notes
    ) VALUES (?, ?, ?, ?, ?, 'return', ?, ?, ?, ?)`;

    for (const line of prepared) {
      const currentRow = (await tx.get<{ stock_qty: number; damaged_qty: number }>(
        'SELECT stock_qty, damaged_qty FROM products WHERE id = ?',
        line.product.id
      ))!;
      const prevStock = roundQty(currentRow.stock_qty);
      const snapshotName = lang === 'ar' ? line.product.name_ar : line.product.name_fr;

      await tx.run(
        insertItemSql,
        returnId,
        line.product.id,
        snapshotName,
        line.qty,
        line.unitPriceCents,
        line.lineTotalCents,
        line.condition,
        line.loyaltyEnabled
      );

      if (line.condition === 'sellable') {
        const newStock = roundQty(prevStock + line.qty);
        await tx.run(
          `UPDATE products SET stock_qty = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
          newStock,
          line.product.id
        );
        await tx.run(
          insertMoveSql,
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
        await tx.run(
          `UPDATE products SET damaged_qty = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
          newDamaged,
          line.product.id
        );
        await tx.run(
          insertMoveSql,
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

    if (customer && pointsToReverse > 0) {
      const before = Number(customer.points_balance);
      const after = Math.max(0, before - pointsToReverse);
      await tx.run(
        `INSERT INTO loyalty_transactions (
          customer_id, tx_type, points_delta, balance_before, balance_after,
          eligible_amount_cents, discount_cents, sale_id, return_invoice_id,
          reference_label, user_id, user_name_snapshot, notes
        ) VALUES (?, 'return_reversal', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        customer.id,
        -(before - after),
        before,
        after,
        eligibleReturnCents,
        linkedSale ? linkedSale.id : null,
        returnId,
        returnNumber,
        actor.id,
        actor.full_name,
        `Return reversal for ${returnNumber}`
      );
      await tx.run(
        `UPDATE loyalty_customers
         SET points_balance = ?, total_points_earned = ?, updated_at = ${tx.nowExpr()}
         WHERE id = ?`,
        after,
        Math.max(0, Number(customer.total_points_earned) - (before - after)),
        customer.id
      );
    }

    const nextReturns = activeSession.cash_returns_cents + totalCents;
    const nextExpected = computeExpectedCash({
      ...activeSession,
      cash_returns_cents: nextReturns,
    });
    await tx.run(
      'UPDATE cash_sessions SET cash_returns_cents = ?, expected_cash_cents = ? WHERE id = ?',
      nextReturns,
      nextExpected,
      activeSession.id
    );

    await tx.run(
      `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
       VALUES (?, 'return', ?, 'return', ?, ?, ?)`,
      activeSession.id,
      -totalCents,
      returnId,
      actor.id,
      returnNumber
    );

    await logAudit(tx, actor, 'CREATE_RETURN', 'return', returnId, {
      returnNumber,
      totalCents,
      customerId: customer?.id ?? null,
      loyaltyPointsReversed: pointsToReverse,
      terminalId: terminal.terminalId,
    });
    return getReturnById(tx, returnId);
  });
}

export async function listReturns(db: DbClient, limit = 150) {
  return db.all('SELECT * FROM return_invoices ORDER BY id DESC LIMIT ?', limit);
}

export async function getReturnById(db: DbClient, id: number) {
  const ret = await db.get<Record<string, unknown>>('SELECT * FROM return_invoices WHERE id = ?', id);
  if (!ret) throw new AppError(404, 'Return invoice not found');
  const items = await db.all('SELECT * FROM return_items WHERE return_invoice_id = ?', id);
  return { ...ret, items };
}

// ============================================================================
// SUPPLIERS & PURCHASES
// ============================================================================

export async function listSuppliers(db: DbClient) {
  return db.all('SELECT * FROM suppliers ORDER BY id DESC');
}

export async function createSupplier(
  db: DbClient,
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
  if (typeof input.name !== 'string') {
    throw new AppError(400, 'Supplier name is required');
  }
  const name = input.name.trim();
  if (!name) throw new AppError(400, 'Supplier name is required');
  const opening = Math.round(Number(input.opening_balance_cents || 0));
  if (!Number.isFinite(opening)) {
    throw new AppError(400, 'Invalid opening balance');
  }
  const optTrim = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  return db.transaction(async (tx) => {
    const id = await tx.insertReturningId(
      `INSERT INTO suppliers (name, phone, address, email, notes, opening_balance_cents, current_balance_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      name,
      optTrim(input.phone),
      optTrim(input.address),
      optTrim(input.email),
      optTrim(input.notes),
      opening,
      opening
    );
    await logAudit(tx, actor, 'CREATE_SUPPLIER', 'supplier', id, { name });
    return tx.get('SELECT * FROM suppliers WHERE id = ?', id);
  });
}

export async function updateSupplier(
  db: DbClient,
  actor: User,
  supplierId: number,
  input: { name?: string; phone?: string; address?: string; email?: string; notes?: string; is_active?: number }
) {
  return db.transaction(async (tx) => {
    const existing = await tx.get<{
      name: string;
      phone: string | null;
      address: string | null;
      email: string | null;
      notes: string | null;
      is_active: number;
    }>('SELECT * FROM suppliers WHERE id = ?', supplierId);
    if (!existing) throw new AppError(404, 'Supplier not found');

    const name = input.name?.trim() || existing.name;
    await tx.run(
      `UPDATE suppliers SET name = ?, phone = ?, address = ?, email = ?, notes = ?, is_active = ? WHERE id = ?`,
      name,
      input.phone !== undefined ? input.phone?.trim() || null : existing.phone,
      input.address !== undefined ? input.address?.trim() || null : existing.address,
      input.email !== undefined ? input.email?.trim() || null : existing.email,
      input.notes !== undefined ? input.notes?.trim() || null : existing.notes,
      input.is_active !== undefined ? (input.is_active ? 1 : 0) : existing.is_active,
      supplierId
    );
    await logAudit(tx, actor, 'UPDATE_SUPPLIER', 'supplier', supplierId, { name });
    return tx.get('SELECT * FROM suppliers WHERE id = ?', supplierId);
  });
}

export async function getSupplierStatement(db: DbClient, supplierId: number) {
  const supplier = await db.get('SELECT * FROM suppliers WHERE id = ?', supplierId);
  if (!supplier) throw new AppError(404, 'Supplier not found');
  const invoices = await db.all(
    'SELECT * FROM purchase_invoices WHERE supplier_id = ? ORDER BY invoice_date DESC, id DESC',
    supplierId
  );
  const payments = await db.all(
    `SELECT sp.*, cb.name as cash_box_name
     FROM supplier_payments sp
     LEFT JOIN cash_boxes cb ON cb.id = sp.cash_box_id
     WHERE sp.supplier_id = ?
     ORDER BY sp.payment_date DESC, sp.id DESC`,
    supplierId
  );
  return { supplier, invoices, payments };
}

export async function createPurchaseInvoice(
  db: DbClient,
  actor: User,
  input: {
    supplier_id: number;
    supplier_ref?: string;
    invoice_date?: string;
    paid_cents: number;
    pay_from_cash_register?: boolean;
    cash_box_id?: number | null;
    notes?: string;
    items: Array<{ product_id: number; qty: number; unit_cost_cents: number }>;
  },
  terminalCtx?: Partial<TerminalContext>
) {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new AppError(400, 'Purchase invoice must contain at least one item');
  }

  const terminal = normalizeTerminalContext(terminalCtx);

  return db.transaction(async (tx) => {
    const supplier = await tx.get<{ id: number; name: string; current_balance_cents: number }>(
      'SELECT * FROM suppliers WHERE id = ?',
      input.supplier_id
    );
    if (!supplier) throw new AppError(404, 'Supplier not found');

    const supplierRef = input.supplier_ref?.trim() || null;
    if (supplierRef) {
      const dupRef = await tx.get(
        'SELECT id FROM purchase_invoices WHERE supplier_id = ? AND supplier_ref = ?',
        supplier.id,
        supplierRef
      );
      if (dupRef) {
        throw new AppError(409, 'Duplicate supplier invoice reference', 'DUPLICATE_PURCHASE_REF');
      }
    }

    const settings = await getSettings(tx);
    const prefix = settings.purchase_prefix || 'ACH';
    const costingPolicy = settings.costing_policy || 'last_cost';
    const invoiceNumber = await nextSequenceNumber(tx, 'purchase_invoices', 'invoice_number', prefix);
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

      const product = await tx.get<Product>('SELECT * FROM products WHERE id = ?', item.product_id);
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

    const cashBoxId = paidCents > 0 ? parseOptionalCashBoxId(input.cash_box_id) : null;
    const activeSession =
      paidCents > 0 && cashBoxId === null && input.pay_from_cash_register !== false
        ? await getActiveCashSession(tx, terminal.terminalId)
        : null;

    const purchaseId = await tx.insertReturningId(
      `INSERT INTO purchase_invoices (
        invoice_number, supplier_id, supplier_ref, user_id, total_cents,
        paid_cents, remaining_cents, costing_policy, status, invoice_date, cash_box_id, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      cashBoxId,
      input.notes?.trim() || null
    );

    const insertItemSql = `INSERT INTO purchase_items (
      purchase_invoice_id, product_id, product_name_snapshot, qty, unit_cost_cents, line_total_cents
    ) VALUES (?, ?, ?, ?, ?, ?)`;
    const insertMoveSql = `INSERT INTO stock_movements (
      product_id, movement_type, quantity_delta, previous_stock, new_stock,
      reference_type, reference_id, user_id, user_name_snapshot, notes
    ) VALUES (?, 'purchase', ?, ?, ?, 'purchase', ?, ?, ?, ?)`;

    for (const line of prepared) {
      const current = (await tx.get<{ stock_qty: number; purchase_price_cents: number }>(
        'SELECT stock_qty, purchase_price_cents FROM products WHERE id = ?',
        line.product.id
      ))!;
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

      await tx.run(
        insertItemSql,
        purchaseId,
        line.product.id,
        line.product.name_fr,
        line.qty,
        line.unitCostCents,
        line.lineTotalCents
      );
      await tx.run(
        `UPDATE products SET stock_qty = ?, purchase_price_cents = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
        newStock,
        nextCost,
        line.product.id
      );

      await tx.run(
        insertMoveSql,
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

    if (remainingCents > 0) {
      await tx.run(
        'UPDATE suppliers SET current_balance_cents = current_balance_cents + ? WHERE id = ?',
        remainingCents,
        supplier.id
      );
    }

    if (paidCents > 0) {
      const payId = await tx.insertReturningId(
        `INSERT INTO supplier_payments (
          supplier_id, purchase_invoice_id, user_id, cash_session_id, cash_box_id, amount_cents, payment_date, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        supplier.id,
        purchaseId,
        actor.id,
        activeSession?.id ?? null,
        cashBoxId,
        paidCents,
        invoiceDate,
        `Initial payment for ${invoiceNumber}`
      );

      if (cashBoxId !== null) {
        await recordCashBoxTransaction(tx, actor, {
          cashBoxId,
          txType: 'purchase_payment',
          direction: 'out',
          amountCents: paidCents,
          sourceType: 'purchase_invoice',
          sourceId: purchaseId,
          sourceLabel: `${invoiceNumber} · ${supplier.name}`,
          notes: input.notes?.trim() || `Purchase invoice ${invoiceNumber} (${supplier.name})`,
        });
      } else if (activeSession) {
        const nextSupPay = activeSession.supplier_payments_cents + paidCents;
        const nextExpected = computeExpectedCash({
          ...activeSession,
          supplier_payments_cents: nextSupPay,
        });
        await tx.run(
          'UPDATE cash_sessions SET supplier_payments_cents = ?, expected_cash_cents = ? WHERE id = ?',
          nextSupPay,
          nextExpected,
          activeSession.id
        );

        await tx.run(
          `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
           VALUES (?, 'supplier_payment', ?, 'supplier_payment', ?, ?, ?)`,
          activeSession.id,
          -paidCents,
          payId,
          actor.id,
          `${invoiceNumber} (${supplier.name})`
        );
      }
    }

    await logAudit(tx, actor, 'CREATE_PURCHASE', 'purchase_invoice', purchaseId, {
      invoiceNumber,
      supplierId: supplier.id,
      totalCents,
      paidCents,
      remainingCents,
      cashBoxId,
    });

    return getPurchaseById(tx, purchaseId);
  });
}

export async function listPurchases(db: DbClient, limit = 150) {
  return db.all(
    `SELECT pi.*, s.name as supplier_name, u.full_name as user_name, cb.name as cash_box_name
     FROM purchase_invoices pi
     JOIN suppliers s ON s.id = pi.supplier_id
     JOIN users u ON u.id = pi.user_id
     LEFT JOIN cash_boxes cb ON cb.id = pi.cash_box_id
     ORDER BY pi.id DESC LIMIT ?`,
    limit
  );
}

export async function listPurchasesPage(
  db: DbClient,
  options: { search?: string; status?: string; page?: number; pageSize?: number } = {}
): Promise<PaginatedPurchases> {
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(options.pageSize) || 20)));
  const requestedPage = Math.max(1, Math.floor(Number(options.page) || 1));

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options.status && ['paid', 'partial', 'unpaid'].includes(options.status)) {
    clauses.push('pi.status = ?');
    params.push(options.status);
  }

  const rawSearch = (options.search || '').trim().toLowerCase();
  if (rawSearch) {
    const pattern = `%${escapeLikePattern(rawSearch)}%`;
    clauses.push(
      `(${db.ilikeExpr('pi.invoice_number')} OR ${db.ilikeExpr('pi.supplier_ref')} OR ${db.ilikeExpr('s.name')} OR ${db.ilikeExpr('u.full_name')})`
    );
    params.push(pattern, pattern, pattern, pattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total
     FROM purchase_invoices pi
     JOIN suppliers s ON s.id = pi.supplier_id
     JOIN users u ON u.id = pi.user_id
     ${whereSql}`,
    ...params
  );
  const total = Number(countRow?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const items = await db.all<PurchaseInvoice>(
    `SELECT pi.*, s.name as supplier_name, u.full_name as user_name, cb.name as cash_box_name
     FROM purchase_invoices pi
     JOIN suppliers s ON s.id = pi.supplier_id
     JOIN users u ON u.id = pi.user_id
     LEFT JOIN cash_boxes cb ON cb.id = pi.cash_box_id
     ${whereSql}
     ORDER BY pi.id DESC
     LIMIT ? OFFSET ?`,
    ...params,
    pageSize,
    offset
  );

  return { items, total, page, pageSize, totalPages };
}

export async function getPurchaseById(db: DbClient, id: number) {
  const inv = await db.get<Record<string, unknown>>(
    `SELECT pi.*, s.name as supplier_name, u.full_name as user_name, cb.name as cash_box_name
     FROM purchase_invoices pi
     JOIN suppliers s ON s.id = pi.supplier_id
     JOIN users u ON u.id = pi.user_id
     LEFT JOIN cash_boxes cb ON cb.id = pi.cash_box_id
     WHERE pi.id = ?`,
    id
  );
  if (!inv) throw new AppError(404, 'Purchase invoice not found');
  const items = await db.all('SELECT * FROM purchase_items WHERE purchase_invoice_id = ?', id);
  return { ...inv, items };
}

export async function recordSupplierPayment(
  db: DbClient,
  actor: User,
  input: {
    supplier_id: number;
    purchase_invoice_id?: number | null;
    amount_cents: number;
    payment_date?: string;
    pay_from_cash_register?: boolean;
    cash_box_id?: number | null;
    notes?: string;
  },
  terminalCtx?: Partial<TerminalContext>
) {
  const amount = Math.round(Number(input.amount_cents));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'Payment amount must be positive');
  }

  const terminal = normalizeTerminalContext(terminalCtx);
  const cashBoxId = parseOptionalCashBoxId(input.cash_box_id);

  return db.transaction(async (tx) => {
    const supplier = await tx.get<{ id: number; name: string; current_balance_cents: number }>(
      'SELECT * FROM suppliers WHERE id = ?',
      input.supplier_id
    );
    if (!supplier) throw new AppError(404, 'Supplier not found');

    if (input.purchase_invoice_id) {
      const inv = await tx.get<{ id: number; paid_cents: number; remaining_cents: number; total_cents: number }>(
        'SELECT * FROM purchase_invoices WHERE id = ? AND supplier_id = ?',
        input.purchase_invoice_id,
        supplier.id
      );
      if (!inv) throw new AppError(404, 'Purchase invoice not found for this supplier');
      if (amount > inv.remaining_cents) {
        throw new AppError(400, 'Payment exceeds invoice remaining debt');
      }
      const nextPaid = inv.paid_cents + amount;
      const nextRem = inv.remaining_cents - amount;
      const nextStatus = nextRem === 0 ? 'paid' : 'partial';
      await tx.run(
        'UPDATE purchase_invoices SET paid_cents = ?, remaining_cents = ?, status = ? WHERE id = ?',
        nextPaid,
        nextRem,
        nextStatus,
        inv.id
      );
    } else if (amount > supplier.current_balance_cents) {
      throw new AppError(
        400,
        'Payment exceeds supplier current balance',
        'OVERPAYMENT_NOT_ALLOWED'
      );
    }

    const activeSession =
      cashBoxId === null && input.pay_from_cash_register !== false
        ? await getActiveCashSession(tx, terminal.terminalId)
        : null;
    const payDate = input.payment_date?.slice(0, 10) || todayISO();

    const paymentId = await tx.insertReturningId(
      `INSERT INTO supplier_payments (
        supplier_id, purchase_invoice_id, user_id, cash_session_id, cash_box_id, amount_cents, payment_date, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      supplier.id,
      input.purchase_invoice_id ?? null,
      actor.id,
      activeSession?.id ?? null,
      cashBoxId,
      amount,
      payDate,
      input.notes?.trim() || null
    );

    await tx.run(
      'UPDATE suppliers SET current_balance_cents = current_balance_cents - ? WHERE id = ?',
      amount,
      supplier.id
    );

    if (cashBoxId !== null) {
      await recordCashBoxTransaction(tx, actor, {
        cashBoxId,
        txType: 'purchase_payment',
        direction: 'out',
        amountCents: amount,
        sourceType: 'supplier_payment',
        sourceId: paymentId,
        sourceLabel: supplier.name,
        notes: input.notes?.trim() || `Supplier payment: ${supplier.name}`,
      });
    } else if (activeSession) {
      const nextSupPay = activeSession.supplier_payments_cents + amount;
      const nextExpected = computeExpectedCash({
        ...activeSession,
        supplier_payments_cents: nextSupPay,
      });
      await tx.run(
        'UPDATE cash_sessions SET supplier_payments_cents = ?, expected_cash_cents = ? WHERE id = ?',
        nextSupPay,
        nextExpected,
        activeSession.id
      );

      await tx.run(
        `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
         VALUES (?, 'supplier_payment', ?, 'supplier_payment', ?, ?, ?)`,
        activeSession.id,
        -amount,
        paymentId,
        actor.id,
        input.notes?.trim() || `Supplier ${supplier.name}`
      );
    }

    await logAudit(tx, actor, 'SUPPLIER_PAYMENT', 'supplier_payment', paymentId, {
      supplierId: supplier.id,
      amount,
      cashBoxId,
    });

    return tx.get(
      `SELECT sp.*, cb.name as cash_box_name
       FROM supplier_payments sp
       LEFT JOIN cash_boxes cb ON cb.id = sp.cash_box_id
       WHERE sp.id = ?`,
      paymentId
    );
  });
}

// ============================================================================
// EXPENSES
// ============================================================================

export async function listExpenses(
  db: DbClient,
  filters?: { startDate?: string; endDate?: string; category?: string }
) {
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
  return db.all(
    `SELECT e.*, u.full_name as user_name, cb.name as cash_box_name
     FROM expenses e
     JOIN users u ON u.id = e.user_id
     LEFT JOIN cash_boxes cb ON cb.id = e.cash_box_id
     ${where}
     ORDER BY e.expense_date DESC, e.id DESC`,
    ...params
  );
}

export async function createExpense(
  db: DbClient,
  actor: User,
  input: {
    category: ExpenseCategory;
    amount_cents: number;
    description: string;
    expense_date?: string;
    deduct_from_cash_register?: boolean;
    cash_box_id?: number | null;
    supplier_id?: number;
  },
  terminalCtx?: Partial<TerminalContext>
) {
  const amount = Math.round(Number(input.amount_cents));
  if (!Number.isFinite(amount) || amount <= 0) throw new AppError(400, 'Expense amount must be positive');
  if (typeof input.description !== 'string') throw new AppError(400, 'Expense description is required');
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

  const terminal = normalizeTerminalContext(terminalCtx);
  const cashBoxId = parseOptionalCashBoxId(input.cash_box_id);

  if (input.category === 'supplier_payment' && input.supplier_id) {
    const payment = (await recordSupplierPayment(
      db,
      actor,
      {
        supplier_id: input.supplier_id,
        amount_cents: amount,
        payment_date: input.expense_date,
        pay_from_cash_register: cashBoxId === null ? input.deduct_from_cash_register : false,
        cash_box_id: cashBoxId,
        notes: desc,
      },
      terminal
    )) as { id: number; cash_session_id: number | null; cash_box_id?: number | null };

    const expenseId = await db.insertReturningId(
      `INSERT INTO expenses (category, amount_cents, description, expense_date, user_id, cash_session_id, cash_box_id, supplier_payment_id)
       VALUES ('supplier_payment', ?, ?, ?, ?, ?, ?, ?)`,
      amount,
      desc,
      input.expense_date?.slice(0, 10) || todayISO(),
      actor.id,
      payment.cash_session_id,
      payment.cash_box_id ?? null,
      payment.id
    );
    return db.get(
      `SELECT e.*, u.full_name as user_name, cb.name as cash_box_name
       FROM expenses e
       JOIN users u ON u.id = e.user_id
       LEFT JOIN cash_boxes cb ON cb.id = e.cash_box_id
       WHERE e.id = ?`,
      expenseId
    );
  }

  return db.transaction(async (tx) => {
    const activeSession =
      cashBoxId === null && input.deduct_from_cash_register !== false
        ? await getActiveCashSession(tx, terminal.terminalId)
        : null;
    const expDate = input.expense_date?.slice(0, 10) || todayISO();

    const expenseId = await tx.insertReturningId(
      `INSERT INTO expenses (category, amount_cents, description, expense_date, user_id, cash_session_id, cash_box_id, supplier_payment_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      input.category,
      amount,
      desc,
      expDate,
      actor.id,
      activeSession?.id ?? null,
      cashBoxId
    );

    if (cashBoxId !== null) {
      await recordCashBoxTransaction(tx, actor, {
        cashBoxId,
        txType: 'expense_payment',
        direction: 'out',
        amountCents: amount,
        sourceType: 'expense',
        sourceId: expenseId,
        sourceLabel: `${input.category}: ${desc}`,
        notes: desc,
      });
    } else if (activeSession) {
      const nextExp = activeSession.cash_expenses_cents + amount;
      const nextExpected = computeExpectedCash({
        ...activeSession,
        cash_expenses_cents: nextExp,
      });
      await tx.run(
        'UPDATE cash_sessions SET cash_expenses_cents = ?, expected_cash_cents = ? WHERE id = ?',
        nextExp,
        nextExpected,
        activeSession.id
      );

      await tx.run(
        `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
         VALUES (?, 'expense', ?, 'expense', ?, ?, ?)`,
        activeSession.id,
        -amount,
        expenseId,
        actor.id,
        desc
      );
    }

    await logAudit(tx, actor, 'CREATE_EXPENSE', 'expense', expenseId, {
      category: input.category,
      amount,
      cashBoxId,
    });
    return tx.get(
      `SELECT e.*, u.full_name as user_name, cb.name as cash_box_name
       FROM expenses e
       JOIN users u ON u.id = e.user_id
       LEFT JOIN cash_boxes cb ON cb.id = e.cash_box_id
       WHERE e.id = ?`,
      expenseId
    );
  });
}

// ============================================================================
// DASHBOARD & REPORTS (100% CALCULATED FROM DATABASE)
// ============================================================================

export type DashboardMode = 'today' | 'session' | 'range';

export async function getDashboardMetrics(
  db: DbClient,
  startDate?: string,
  endDate?: string,
  mode?: DashboardMode,
  terminalId?: string,
  onlineTerminalIds?: Set<string>,
  sessionId?: number
) {
  const effectiveMode: DashboardMode = mode || (startDate || endDate ? 'range' : 'today');
  const start = effectiveMode === 'today' ? todayISO() : startDate || todayISO();
  const end = effectiveMode === 'today' ? todayISO() : endDate || todayISO();
  const startTs = `${start} 00:00:00`;
  const endTs = `${end} 23:59:59`;

  const settings = await getSettings(db);
  const expiryDays = Math.max(1, Number.parseInt(settings.expiry_alert_days || '30', 10) || 30);
  const allOpenSessions = await listActiveCashSessions(db);

  const validSessionId =
    typeof sessionId === 'number' && Number.isInteger(sessionId) && sessionId > 0 ? sessionId : null;
  const matchedSessionById =
    effectiveMode === 'session' && validSessionId !== null
      ? (allOpenSessions.find((s) => s.id === validSessionId) ?? null)
      : null;

  const rawTerminal = (terminalId || '').trim();
  const scopeTerminalId =
    matchedSessionById?.terminal_id ||
    rawTerminal ||
    (effectiveMode === 'session' ? DEFAULT_TERMINAL.terminalId : 'ALL');
  const isSingleTerminal = scopeTerminalId !== 'ALL';

  const activeCashSession =
    effectiveMode === 'session' && validSessionId !== null
      ? matchedSessionById
      : isSingleTerminal
        ? (allOpenSessions.find((s) => s.terminal_id === scopeTerminalId) ?? null)
        : (allOpenSessions.find((s) => s.terminal_id === DEFAULT_TERMINAL.terminalId) ??
          allOpenSessions[0] ??
          null);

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
    const scopedSessions =
      validSessionId !== null
        ? matchedSessionById
          ? [matchedSessionById]
          : []
        : isSingleTerminal
          ? activeCashSession
            ? [activeCashSession]
            : []
          : allOpenSessions;

    if (scopedSessions.length > 0) {
      const sessionIds = scopedSessions.map((s) => s.id);
      const placeholders = sessionIds.map(() => '?').join(', ');
      const earliestOpenedAt = scopedSessions.reduce(
        (min, s) => (s.opened_at < min ? s.opened_at : min),
        scopedSessions[0].opened_at
      );

      salesAgg = (await db.get<{ total_sales_cents: number; sales_count: number }>(
        `SELECT COALESCE(SUM(total_cents), 0) as total_sales_cents,
                COUNT(*) as sales_count
         FROM sales
         WHERE status != 'voided' AND cash_session_id IN (${placeholders})`,
        ...sessionIds
      )) ?? salesAgg;

      returnsAgg = (await db.get<{ total_returns_cents: number; returns_count: number }>(
        `SELECT COALESCE(SUM(total_cents), 0) as total_returns_cents,
                COUNT(*) as returns_count
         FROM return_invoices
         WHERE cash_session_id IN (${placeholders})`,
        ...sessionIds
      )) ?? returnsAgg;

      cogsSales = (await db.get<{ cogs_cents: number }>(
        `SELECT COALESCE(SUM(${db.roundIntExpr('si.base_units_deducted * si.unit_cost_cents_snapshot')}), 0) as cogs_cents
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         WHERE s.status != 'voided' AND s.cash_session_id IN (${placeholders})`,
        ...sessionIds
      )) ?? cogsSales;

      cogsReturns = (await db.get<{ returned_cost_cents: number }>(
        `SELECT COALESCE(SUM(${db.roundIntExpr('ri.qty * COALESCE(p.purchase_price_cents, 0)')}), 0) as returned_cost_cents
         FROM return_items ri
         JOIN return_invoices r ON r.id = ri.return_invoice_id
         LEFT JOIN products p ON p.id = ri.product_id
         WHERE ri.condition = 'sellable'
           AND r.cash_session_id IN (${placeholders})`,
        ...sessionIds
      )) ?? cogsReturns;

      purchasesAgg = (await db.get<{ total_purchases_cents: number }>(
        `SELECT COALESCE(SUM(total_cents), 0) as total_purchases_cents
         FROM purchase_invoices
         WHERE ${db.tsExpr('created_at')} >= ${db.tsParam()}`,
        earliestOpenedAt
      )) ?? purchasesAgg;

      supplierPaymentsAgg = (await db.get<{ paid_purchases_cents: number }>(
        isSingleTerminal
          ? `SELECT COALESCE(SUM(amount_cents), 0) as paid_purchases_cents
             FROM supplier_payments
             WHERE cash_session_id IN (${placeholders})
                OR (cash_session_id IS NULL AND ${db.tsExpr('created_at')} >= ${db.tsParam()})`
          : `SELECT COALESCE(SUM(amount_cents), 0) as paid_purchases_cents
             FROM supplier_payments
             WHERE cash_session_id IN (${placeholders})
                OR (cash_session_id IS NULL AND ${db.tsExpr('created_at')} >= ${db.tsParam()})`,
        ...sessionIds,
        earliestOpenedAt
      )) ?? supplierPaymentsAgg;

      expensesAgg = (await db.get<{ total_expenses_cents: number }>(
        `SELECT COALESCE(SUM(amount_cents), 0) as total_expenses_cents
         FROM expenses
         WHERE supplier_payment_id IS NULL
           AND (cash_session_id IN (${placeholders})
                OR (cash_session_id IS NULL AND ${db.tsExpr('created_at')} >= ${db.tsParam()}))`,
        ...sessionIds,
        earliestOpenedAt
      )) ?? expensesAgg;

      bestSelling = await db.all<Record<string, unknown>>(
        `SELECT COALESCE(MAX(si.product_id), -MIN(si.id)) as product_id,
                MAX(si.product_name_snapshot) as product_name,
                COALESCE(MAX(p.name_fr), MAX(si.product_name_snapshot)) as name_fr,
                COALESCE(MAX(p.name_ar), MAX(si.product_name_snapshot)) as name_ar,
                SUM(si.base_units_deducted) as total_units,
                SUM(si.line_total_cents) as total_revenue_cents
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         LEFT JOIN products p ON p.id = si.product_id
         WHERE s.status != 'voided' AND s.cash_session_id IN (${placeholders})
         GROUP BY COALESCE(CAST(si.product_id AS TEXT), 'deleted:' || si.product_name_snapshot)
         ORDER BY total_revenue_cents DESC LIMIT 8`,
        ...sessionIds
      );

      recentSales = await db.all<Record<string, unknown>>(
        `SELECT * FROM sales WHERE cash_session_id IN (${placeholders}) ORDER BY id DESC LIMIT 10`,
        ...sessionIds
      );
    }
  } else {
    const terminalSalesClause = isSingleTerminal ? ' AND terminal_id = ?' : '';
    const terminalSalesJoinClause = isSingleTerminal ? ' AND s.terminal_id = ?' : '';
    const terminalReturnsJoinClause = isSingleTerminal ? ' AND r.terminal_id = ?' : '';
    const terminalArgs = isSingleTerminal ? [scopeTerminalId] : [];

    salesAgg = (await db.get<{ total_sales_cents: number; sales_count: number }>(
      `SELECT COALESCE(SUM(total_cents), 0) as total_sales_cents,
              COUNT(*) as sales_count
       FROM sales
       WHERE status != 'voided' AND ${db.tsExpr('created_at')} >= ${db.tsParam()} AND ${db.tsExpr('created_at')} <= ${db.tsParam()}${terminalSalesClause}`,
      startTs,
      endTs,
      ...terminalArgs
    )) ?? salesAgg;

    returnsAgg = (await db.get<{ total_returns_cents: number; returns_count: number }>(
      `SELECT COALESCE(SUM(total_cents), 0) as total_returns_cents,
              COUNT(*) as returns_count
       FROM return_invoices
       WHERE ${db.tsExpr('created_at')} >= ${db.tsParam()} AND ${db.tsExpr('created_at')} <= ${db.tsParam()}${terminalSalesClause}`,
      startTs,
      endTs,
      ...terminalArgs
    )) ?? returnsAgg;

    cogsSales = (await db.get<{ cogs_cents: number }>(
      `SELECT COALESCE(SUM(${db.roundIntExpr('si.base_units_deducted * si.unit_cost_cents_snapshot')}), 0) as cogs_cents
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.status != 'voided' AND ${db.tsExpr('s.created_at')} >= ${db.tsParam()} AND ${db.tsExpr('s.created_at')} <= ${db.tsParam()}${terminalSalesJoinClause}`,
      startTs,
      endTs,
      ...terminalArgs
    )) ?? cogsSales;

    cogsReturns = (await db.get<{ returned_cost_cents: number }>(
      `SELECT COALESCE(SUM(${db.roundIntExpr('ri.qty * COALESCE(p.purchase_price_cents, 0)')}), 0) as returned_cost_cents
       FROM return_items ri
       JOIN return_invoices r ON r.id = ri.return_invoice_id
       LEFT JOIN products p ON p.id = ri.product_id
       WHERE ri.condition = 'sellable'
         AND ${db.tsExpr('r.created_at')} >= ${db.tsParam()} AND ${db.tsExpr('r.created_at')} <= ${db.tsParam()}${terminalReturnsJoinClause}`,
      startTs,
      endTs,
      ...terminalArgs
    )) ?? cogsReturns;

    purchasesAgg = (await db.get<{ total_purchases_cents: number }>(
      `SELECT COALESCE(SUM(total_cents), 0) as total_purchases_cents
       FROM purchase_invoices
       WHERE invoice_date >= ? AND invoice_date <= ?`,
      start,
      end
    )) ?? purchasesAgg;

    if (isSingleTerminal) {
      supplierPaymentsAgg = (await db.get<{ paid_purchases_cents: number }>(
        `SELECT COALESCE(SUM(sp.amount_cents), 0) as paid_purchases_cents
         FROM supplier_payments sp
         LEFT JOIN cash_sessions cs ON cs.id = sp.cash_session_id
         WHERE sp.payment_date >= ? AND sp.payment_date <= ?
           AND cs.terminal_id = ?`,
        start,
        end,
        scopeTerminalId
      )) ?? supplierPaymentsAgg;

      expensesAgg = (await db.get<{ total_expenses_cents: number }>(
        `SELECT COALESCE(SUM(e.amount_cents), 0) as total_expenses_cents
         FROM expenses e
         LEFT JOIN cash_sessions cs ON cs.id = e.cash_session_id
         WHERE e.supplier_payment_id IS NULL
           AND e.expense_date >= ? AND e.expense_date <= ?
           AND cs.terminal_id = ?`,
        start,
        end,
        scopeTerminalId
      )) ?? expensesAgg;
    } else {
      supplierPaymentsAgg = (await db.get<{ paid_purchases_cents: number }>(
        `SELECT COALESCE(SUM(amount_cents), 0) as paid_purchases_cents
         FROM supplier_payments
         WHERE payment_date >= ? AND payment_date <= ?`,
        start,
        end
      )) ?? supplierPaymentsAgg;

      expensesAgg = (await db.get<{ total_expenses_cents: number }>(
        `SELECT COALESCE(SUM(amount_cents), 0) as total_expenses_cents
         FROM expenses
         WHERE supplier_payment_id IS NULL
           AND expense_date >= ? AND expense_date <= ?`,
        start,
        end
      )) ?? expensesAgg;
    }

    bestSelling = await db.all<Record<string, unknown>>(
      `SELECT COALESCE(MAX(si.product_id), -MIN(si.id)) as product_id,
              MAX(si.product_name_snapshot) as product_name,
              COALESCE(MAX(p.name_fr), MAX(si.product_name_snapshot)) as name_fr,
              COALESCE(MAX(p.name_ar), MAX(si.product_name_snapshot)) as name_ar,
              SUM(si.base_units_deducted) as total_units,
              SUM(si.line_total_cents) as total_revenue_cents
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.product_id
       WHERE s.status != 'voided' AND ${db.tsExpr('s.created_at')} >= ${db.tsParam()} AND ${db.tsExpr('s.created_at')} <= ${db.tsParam()}${terminalSalesJoinClause}
       GROUP BY COALESCE(CAST(si.product_id AS TEXT), 'deleted:' || si.product_name_snapshot)
       ORDER BY total_revenue_cents DESC LIMIT 8`,
      startTs,
      endTs,
      ...terminalArgs
    );

    recentSales = await db.all<Record<string, unknown>>(
      `SELECT * FROM sales
       WHERE ${db.tsExpr('created_at')} >= ${db.tsParam()} AND ${db.tsExpr('created_at')} <= ${db.tsParam()}${terminalSalesClause}
       ORDER BY id DESC LIMIT 10`,
      startTs,
      endTs,
      ...terminalArgs
    );
  }

  const salesAfterReturns = Number(salesAgg.total_sales_cents) - Number(returnsAgg.total_returns_cents);
  const netSales = salesAfterReturns;
  const netCogs = Math.max(0, Number(cogsSales.cogs_cents) - Number(cogsReturns.returned_cost_cents));
  const grossProfit = salesAfterReturns - netCogs;

  const productStats = (await db.get<{
    total_products: number;
    out_of_stock_count: number;
    low_stock_count: number;
  }>(
    `SELECT COUNT(*) as total_products,
            COALESCE(SUM(CASE WHEN stock_qty <= 0 THEN 1 ELSE 0 END), 0) as out_of_stock_count,
            COALESCE(SUM(CASE WHEN stock_qty > 0 AND stock_qty <= min_stock_qty THEN 1 ELSE 0 END), 0) as low_stock_count
     FROM products WHERE is_active = 1`
  )) ?? { total_products: 0, out_of_stock_count: 0, low_stock_count: 0 };

  const lowStockProducts = await db.all(
    `SELECT id, name_fr, name_ar, stock_qty, min_stock_qty
     FROM products
     WHERE is_active = 1 AND stock_qty <= min_stock_qty
     ORDER BY stock_qty ASC LIMIT 12`
  );

  const cutoffDate = new Date(Date.now() + expiryDays * 86_400_000).toISOString().slice(0, 10);
  const expiringProducts = await db.all(
    `SELECT id, name_fr, name_ar, expiration_date, stock_qty
     FROM products
     WHERE is_active = 1 AND expiration_date IS NOT NULL AND expiration_date != ''
       AND SUBSTR(expiration_date, 1, 10) <= ?
     ORDER BY SUBSTR(expiration_date, 1, 10) ASC LIMIT 12`,
    cutoffDate
  );

  const chartTerminalClause = isSingleTerminal ? ' AND terminal_id = ?' : '';
  const chartTerminalArgs = isSingleTerminal ? [scopeTerminalId] : [];

  const dailySince = new Date(Date.now() - 13 * 86_400_000).toISOString().slice(0, 10) + ' 00:00:00';
  const dayExpr = db.dateTruncDay('created_at');
  const dailyChart = await db.all(
    `SELECT ${dayExpr} as day,
            SUM(total_cents) as sales_cents,
            COUNT(*) as invoice_count
     FROM sales
     WHERE status != 'voided' AND ${db.tsExpr('created_at')} >= ${db.tsParam()}${chartTerminalClause}
     GROUP BY ${dayExpr}
     ORDER BY day ASC`,
    dailySince,
    ...chartTerminalArgs
  );

  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  monthStart.setUTCMonth(monthStart.getUTCMonth() - 11);
  const monthlySince = monthStart.toISOString();
  const monthExpr = db.dateTruncMonth('created_at');
  const monthlyChart = await db.all(
    `SELECT ${monthExpr} as month,
            SUM(total_cents) as sales_cents
     FROM sales
     WHERE status != 'voided' AND ${db.tsExpr('created_at')} >= ${db.tsParam()}${chartTerminalClause}
     GROUP BY ${monthExpr}
     ORDER BY month ASC`,
    monthlySince,
    ...chartTerminalArgs
  );

  // Per-register full-day breakdown (each register individually + live session status)
  const todayDay = todayISO();
  const todayStartTs = `${todayDay} 00:00:00`;
  const todayEndTs = `${todayDay} 23:59:59`;

  const [
    registeredTerminals,
    salesByTerm,
    returnsByTerm,
    cogsSalesByTerm,
    cogsReturnsByTerm,
    expensesByTerm,
    supplierPaymentsByTerm,
    sessionsByTerm,
  ] = await Promise.all([
    db.all<{ terminal_code: string; name: string; is_active: number }>(
      'SELECT terminal_code, name, is_active FROM terminals ORDER BY id ASC'
    ),
    db.all<{
      terminal_id: string;
      terminal_name: string | null;
      total_sales_cents: number;
      sales_count: number;
    }>(
      `SELECT terminal_id, MAX(terminal_name_snapshot) as terminal_name,
              COALESCE(SUM(total_cents), 0) as total_sales_cents,
              COUNT(*) as sales_count
       FROM sales
       WHERE status != 'voided' AND ${db.tsExpr('created_at')} >= ${db.tsParam()} AND ${db.tsExpr('created_at')} <= ${db.tsParam()}
       GROUP BY terminal_id`,
      todayStartTs,
      todayEndTs
    ),
    db.all<{
      terminal_id: string;
      terminal_name: string | null;
      total_returns_cents: number;
      returns_count: number;
    }>(
      `SELECT terminal_id, MAX(terminal_name_snapshot) as terminal_name,
              COALESCE(SUM(total_cents), 0) as total_returns_cents,
              COUNT(*) as returns_count
       FROM return_invoices
       WHERE ${db.tsExpr('created_at')} >= ${db.tsParam()} AND ${db.tsExpr('created_at')} <= ${db.tsParam()}
       GROUP BY terminal_id`,
      todayStartTs,
      todayEndTs
    ),
    db.all<{ terminal_id: string; cogs_cents: number }>(
      `SELECT s.terminal_id,
              COALESCE(SUM(${db.roundIntExpr('si.base_units_deducted * si.unit_cost_cents_snapshot')}), 0) as cogs_cents
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.status != 'voided' AND ${db.tsExpr('s.created_at')} >= ${db.tsParam()} AND ${db.tsExpr('s.created_at')} <= ${db.tsParam()}
       GROUP BY s.terminal_id`,
      todayStartTs,
      todayEndTs
    ),
    db.all<{ terminal_id: string; returned_cost_cents: number }>(
      `SELECT r.terminal_id,
              COALESCE(SUM(${db.roundIntExpr('ri.qty * COALESCE(p.purchase_price_cents, 0)')}), 0) as returned_cost_cents
       FROM return_items ri
       JOIN return_invoices r ON r.id = ri.return_invoice_id
       LEFT JOIN products p ON p.id = ri.product_id
       WHERE ri.condition = 'sellable'
         AND ${db.tsExpr('r.created_at')} >= ${db.tsParam()} AND ${db.tsExpr('r.created_at')} <= ${db.tsParam()}
       GROUP BY r.terminal_id`,
      todayStartTs,
      todayEndTs
    ),
    db.all<{ terminal_id: string | null; total_expenses_cents: number }>(
      `SELECT cs.terminal_id as terminal_id,
              COALESCE(SUM(e.amount_cents), 0) as total_expenses_cents
       FROM expenses e
       LEFT JOIN cash_sessions cs ON cs.id = e.cash_session_id
       WHERE e.supplier_payment_id IS NULL
         AND e.expense_date >= ? AND e.expense_date <= ?
       GROUP BY cs.terminal_id`,
      todayDay,
      todayDay
    ),
    db.all<{ terminal_id: string | null; paid_purchases_cents: number }>(
      `SELECT cs.terminal_id as terminal_id,
              COALESCE(SUM(sp.amount_cents), 0) as paid_purchases_cents
       FROM supplier_payments sp
       LEFT JOIN cash_sessions cs ON cs.id = sp.cash_session_id
       WHERE sp.payment_date >= ? AND sp.payment_date <= ?
       GROUP BY cs.terminal_id`,
      todayDay,
      todayDay
    ),
    db.all<{ terminal_id: string; terminal_name: string | null; sessions_count: number }>(
      `SELECT terminal_id, MAX(terminal_name_snapshot) as terminal_name,
              COUNT(*) as sessions_count
       FROM cash_sessions
       WHERE (${db.tsExpr('opened_at')} >= ${db.tsParam()} AND ${db.tsExpr('opened_at')} <= ${db.tsParam()})
          OR status = 'open'
       GROUP BY terminal_id`,
      todayStartTs,
      todayEndTs
    ),
  ]);

  const terminalMetaMap = new Map<string, { name: string; is_active: number }>();
  for (const row of registeredTerminals) {
    terminalMetaMap.set(row.terminal_code, { name: row.name, is_active: Number(row.is_active) });
  }
  for (const s of allOpenSessions) {
    if (!terminalMetaMap.has(s.terminal_id)) {
      terminalMetaMap.set(s.terminal_id, {
        name: s.terminal_name_snapshot || s.terminal_id,
        is_active: 1,
      });
    }
  }
  for (const row of [...salesByTerm, ...returnsByTerm, ...sessionsByTerm]) {
    if (row.terminal_id && !terminalMetaMap.has(row.terminal_id)) {
      terminalMetaMap.set(row.terminal_id, {
        name: row.terminal_name || row.terminal_id,
        is_active: 1,
      });
    }
  }
  if (terminalMetaMap.size === 0) {
    terminalMetaMap.set(DEFAULT_TERMINAL.terminalId, {
      name: DEFAULT_TERMINAL.terminalName,
      is_active: 1,
    });
  }

  const salesTermMap = new Map(salesByTerm.map((r) => [r.terminal_id, r]));
  const returnsTermMap = new Map(returnsByTerm.map((r) => [r.terminal_id, r]));
  const cogsSalesTermMap = new Map(cogsSalesByTerm.map((r) => [r.terminal_id, Number(r.cogs_cents || 0)]));
  const cogsRetTermMap = new Map(
    cogsReturnsByTerm.map((r) => [r.terminal_id, Number(r.returned_cost_cents || 0)])
  );
  const expTermMap = new Map<string, number>();
  for (const r of expensesByTerm) {
    const key = r.terminal_id || DEFAULT_TERMINAL.terminalId;
    expTermMap.set(key, (expTermMap.get(key) ?? 0) + Number(r.total_expenses_cents || 0));
  }
  const supPayTermMap = new Map<string, number>();
  for (const r of supplierPaymentsByTerm) {
    const key = r.terminal_id || DEFAULT_TERMINAL.terminalId;
    supPayTermMap.set(key, (supPayTermMap.get(key) ?? 0) + Number(r.paid_purchases_cents || 0));
  }
  const sessCountTermMap = new Map(sessionsByTerm.map((r) => [r.terminal_id, Number(r.sessions_count || 0)]));
  const openSessTermMap = new Map(allOpenSessions.map((s) => [s.terminal_id, s]));

  const terminalStats: DashboardTerminalStat[] = Array.from(terminalMetaMap.entries()).map(
    ([code, meta]) => {
      const sRow = salesTermMap.get(code);
      const rRow = returnsTermMap.get(code);
      const tSales = Number(sRow?.total_sales_cents || 0);
      const tReturns = Number(rRow?.total_returns_cents || 0);
      const tSalesAfterReturns = tSales - tReturns;
      const tExpenses = expTermMap.get(code) ?? 0;
      const tPaidPurchases = supPayTermMap.get(code) ?? 0;
      const tNet = tSalesAfterReturns;
      const tCogs = Math.max(0, (cogsSalesTermMap.get(code) ?? 0) - (cogsRetTermMap.get(code) ?? 0));
      return {
        terminal_id: code,
        terminal_name: meta.name,
        is_active: meta.is_active,
        online: onlineTerminalIds ? onlineTerminalIds.has(code) : false,
        activeSession: openSessTermMap.get(code) ?? null,
        today: {
          total_sales_cents: tSales,
          total_returns_cents: tReturns,
          net_sales_cents: tNet,
          cogs_cents: tCogs,
          gross_profit_cents: tSalesAfterReturns - tCogs,
          total_expenses_cents: tExpenses,
          paid_purchase_cost_cents: tPaidPurchases,
          sales_count: Number(sRow?.sales_count || 0),
          returns_count: Number(rRow?.returns_count || 0),
          sessions_count: sessCountTermMap.get(code) ?? 0,
        },
      };
    }
  );

  const expectedCashTotalCents = allOpenSessions.reduce(
    (sum, s) => sum + Number(s.expected_cash_cents || 0),
    0
  );

  return {
    mode: effectiveMode,
    terminalId: scopeTerminalId,
    range: { start, end },
    kpis: {
      total_sales_cents: Number(salesAgg.total_sales_cents || 0),
      total_returns_cents: Number(returnsAgg.total_returns_cents || 0),
      net_sales_cents: netSales,
      total_purchase_cost_cents: Number(purchasesAgg.total_purchases_cents || 0),
      paid_purchase_cost_cents: Number(supplierPaymentsAgg.paid_purchases_cents || 0),
      cogs_cents: netCogs,
      gross_profit_cents: grossProfit,
      total_expenses_cents: Number(expensesAgg.total_expenses_cents || 0),
      sales_count: Number(salesAgg.sales_count || 0),
      returns_count: Number(returnsAgg.returns_count || 0),
      total_products: Number(productStats.total_products || 0),
      low_stock_count: Number(productStats.low_stock_count || 0),
      out_of_stock_count: Number(productStats.out_of_stock_count || 0),
      expiring_count: expiringProducts.length,
    },
    lowStockProducts,
    expiringProducts,
    bestSelling,
    recentSales,
    dailyChart,
    monthlyChart,
    activeCashSession,
    selectedSessionId: matchedSessionById ? matchedSessionById.id : null,
    openSessions: allOpenSessions,
    openSessionsCount: allOpenSessions.length,
    expectedCashTotalCents,
    terminalStats,
  };
}

export async function getReports(
  db: DbClient,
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

  const prodClauses = [
    "s.status != 'voided'",
    `${db.tsExpr('s.created_at')} >= ${db.tsParam()}`,
    `${db.tsExpr('s.created_at')} <= ${db.tsParam()}`,
  ];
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

  const salesByProductRows = await db.all<Record<string, unknown>>(
    `SELECT COALESCE(MAX(si.product_id), -MIN(si.id)) as product_id,
            COALESCE(MAX(p.name_fr), MAX(si.product_name_snapshot)) as name_fr,
            COALESCE(MAX(p.name_ar), MAX(si.product_name_snapshot)) as name_ar,
            MAX(c.name_fr) as category_fr, MAX(c.name_ar) as category_ar,
            COALESCE(NULLIF(MAX(p.unit_barcode), ''), NULLIF(MAX(si.barcode_scanned), '')) as barcode,
            MAX(p.unit_selling_price_cents) as catalog_sale_price_cents,
            MAX(p.purchase_price_cents) as catalog_purchase_price_cents,
            SUM(si.base_units_deducted) as units_sold,
            SUM(si.line_total_cents) as revenue_cents,
            SUM(${db.roundIntExpr('si.base_units_deducted * si.unit_cost_cents_snapshot')}) as cogs_cents,
            SUM(si.line_total_cents) - SUM(${db.roundIntExpr('si.base_units_deducted * si.unit_cost_cents_snapshot')}) as profit_cents
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     LEFT JOIN products p ON p.id = si.product_id
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE ${prodClauses.join(' AND ')}
     GROUP BY COALESCE(CAST(si.product_id AS TEXT), 'deleted:' || si.product_name_snapshot)
     ORDER BY revenue_cents DESC`,
    ...prodParams
  );

  const salesByProduct = salesByProductRows.map((row) => {
    const unitsSold = Number(row.units_sold ?? 0);
    const revenueCents = Number(row.revenue_cents ?? 0);
    const cogsCents = Number(row.cogs_cents ?? 0);
    const profitCents = Number(row.profit_cents ?? 0);
    const catalogSalePriceCents = Number(row.catalog_sale_price_cents ?? 0);
    const catalogPurchasePriceCents = Number(row.catalog_purchase_price_cents ?? 0);
    return {
      product_id: Number(row.product_id ?? 0),
      name_fr: String(row.name_fr ?? ''),
      name_ar: String(row.name_ar ?? ''),
      category_fr: (row.category_fr as string | null) ?? null,
      category_ar: (row.category_ar as string | null) ?? null,
      barcode: (row.barcode as string | null) || null,
      units_sold: unitsSold,
      sale_price_cents: unitsSold > 0 ? Math.round(revenueCents / unitsSold) : catalogSalePriceCents,
      purchase_price_cents:
        unitsSold > 0 ? Math.round(cogsCents / unitsSold) : catalogPurchasePriceCents,
      revenue_cents: revenueCents,
      cogs_cents: cogsCents,
      profit_cents: profitCents,
    };
  });

  const salesByCategory = await db.all(
    `SELECT COALESCE(c.id, 0) as category_id,
            COALESCE(MAX(c.name_fr), 'Sans catégorie') as category_fr,
            COALESCE(MAX(c.name_ar), 'بدون فئة') as category_ar,
            SUM(si.base_units_deducted) as units_sold,
            SUM(si.line_total_cents) as revenue_cents
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     LEFT JOIN products p ON p.id = si.product_id
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE ${prodClauses.join(' AND ')}
     GROUP BY COALESCE(c.id, 0)
     ORDER BY revenue_cents DESC`,
    ...prodParams
  );

  const cashierClauses = [
    "s.status != 'voided'",
    `${db.tsExpr('s.created_at')} >= ${db.tsParam()}`,
    `${db.tsExpr('s.created_at')} <= ${db.tsParam()}`,
  ];
  const cashierParams: Array<string | number> = [startTs, endTs];
  if (filters.userId) {
    cashierClauses.push('s.user_id = ?');
    cashierParams.push(filters.userId);
  }

  const salesByCashier = await db.all(
    `SELECT s.user_id, MAX(s.cashier_name_snapshot) as cashier_name,
            COUNT(*) as invoice_count,
            SUM(s.total_cents) as revenue_cents
     FROM sales s
     WHERE ${cashierClauses.join(' AND ')}
     GROUP BY s.user_id
     ORDER BY revenue_cents DESC`,
    ...cashierParams
  );

  const inventoryValuation = await db.all(
    `SELECT p.id, p.name_fr, p.name_ar, p.stock_qty, p.damaged_qty, p.min_stock_qty,
            p.purchase_price_cents, p.unit_selling_price_cents, p.expiration_date,
            ${db.roundIntExpr('p.stock_qty * p.purchase_price_cents')} as cost_value_cents,
            ${db.roundIntExpr('p.stock_qty * p.unit_selling_price_cents')} as retail_value_cents
     FROM products p
     WHERE p.is_active = 1
     ORDER BY cost_value_cents DESC`
  );

  const purClauses = ['pi.invoice_date >= ?', 'pi.invoice_date <= ?'];
  const purParams: Array<string | number> = [start, end];
  if (filters.supplierId) {
    purClauses.push('pi.supplier_id = ?');
    purParams.push(filters.supplierId);
  }

  const purchasesReport = await db.all(
    `SELECT pi.id, pi.invoice_number, pi.invoice_date, pi.supplier_ref,
            s.name as supplier_name, pi.total_cents, pi.paid_cents, pi.remaining_cents, pi.status
     FROM purchase_invoices pi
     JOIN suppliers s ON s.id = pi.supplier_id
     WHERE ${purClauses.join(' AND ')}
     ORDER BY pi.invoice_date DESC, pi.id DESC`,
    ...purParams
  );

  const supplierBalances = await db.all(
    'SELECT id, name, phone, opening_balance_cents, current_balance_cents FROM suppliers ORDER BY current_balance_cents DESC'
  );

  const rawCashSessions = await db.all<CashSession>(
    `SELECT * FROM cash_sessions
     WHERE (${db.tsExpr('opened_at')} >= ${db.tsParam()} AND ${db.tsExpr('opened_at')} <= ${db.tsParam()})
        OR (closed_at IS NOT NULL AND ${db.tsExpr('closed_at')} >= ${db.tsParam()} AND ${db.tsExpr('closed_at')} <= ${db.tsParam()})
     ORDER BY id DESC`,
    startTs,
    endTs,
    startTs,
    endTs
  );

  const salesCountMap = new Map<number, number>();
  for (const row of await db.all<{ cash_session_id: number; cnt: number }>(
    `SELECT cash_session_id, COUNT(*) as cnt
     FROM sales WHERE status != 'voided' AND cash_session_id IS NOT NULL
     GROUP BY cash_session_id`
  )) {
    salesCountMap.set(row.cash_session_id, Number(row.cnt));
  }

  const salesCogsMap = new Map<number, number>();
  for (const row of await db.all<{ cash_session_id: number; cogs_cents: number }>(
    `SELECT s.cash_session_id,
            COALESCE(SUM(${db.roundIntExpr('si.base_units_deducted * si.unit_cost_cents_snapshot')}), 0) as cogs_cents
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     WHERE s.status != 'voided' AND s.cash_session_id IS NOT NULL
     GROUP BY s.cash_session_id`
  )) {
    salesCogsMap.set(row.cash_session_id, Number(row.cogs_cents));
  }

  const returnsCountMap = new Map<number, number>();
  for (const row of await db.all<{ cash_session_id: number; cnt: number }>(
    `SELECT cash_session_id, COUNT(*) as cnt
     FROM return_invoices WHERE cash_session_id IS NOT NULL
     GROUP BY cash_session_id`
  )) {
    returnsCountMap.set(row.cash_session_id, Number(row.cnt));
  }

  const returnsCogsMap = new Map<number, number>();
  for (const row of await db.all<{ cash_session_id: number; returned_cost_cents: number }>(
    `SELECT r.cash_session_id,
            COALESCE(SUM(${db.roundIntExpr('ri.qty * COALESCE(p.purchase_price_cents, 0)')}), 0) as returned_cost_cents
     FROM return_items ri
     JOIN return_invoices r ON r.id = ri.return_invoice_id
     LEFT JOIN products p ON p.id = ri.product_id
     WHERE ri.condition = 'sellable' AND r.cash_session_id IS NOT NULL
     GROUP BY r.cash_session_id`
  )) {
    returnsCogsMap.set(row.cash_session_id, Number(row.returned_cost_cents));
  }

  const expensesCountMap = new Map<number, number>();
  for (const row of await db.all<{ cash_session_id: number; cnt: number }>(
    `SELECT cash_session_id, COUNT(*) as cnt
     FROM expenses
     WHERE cash_session_id IS NOT NULL AND supplier_payment_id IS NULL
     GROUP BY cash_session_id`
  )) {
    expensesCountMap.set(row.cash_session_id, Number(row.cnt));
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

  const expensesReport = await db.all(
    `SELECT e.id, e.category, e.amount_cents, e.description, e.expense_date, u.full_name as user_name
     FROM expenses e
     JOIN users u ON u.id = e.user_id
     WHERE ${expClauses.join(' AND ')}
     ORDER BY e.expense_date DESC, e.id DESC`,
    ...expParams
  );

  const expensesByCategory = await db.all(
    `SELECT e.category,
            COUNT(*) as expense_count,
            COALESCE(SUM(e.amount_cents), 0) as total_cents
     FROM expenses e
     WHERE ${expClauses.join(' AND ')}
     GROUP BY e.category
     ORDER BY total_cents DESC`,
    ...expParams
  );

  const spClauses = ['sp.payment_date >= ?', 'sp.payment_date <= ?'];
  const spParams: Array<string | number> = [start, end];
  if (filters.supplierId) {
    spClauses.push('sp.supplier_id = ?');
    spParams.push(filters.supplierId);
  }

  const supplierPaymentsReport = await db.all(
    `SELECT sp.id, sp.payment_date, sp.amount_cents, sp.notes, sp.purchase_invoice_id,
            s.name as supplier_name, u.full_name as user_name,
            pi.invoice_number as invoice_number
     FROM supplier_payments sp
     JOIN suppliers s ON s.id = sp.supplier_id
     JOIN users u ON u.id = sp.user_id
     LEFT JOIN purchase_invoices pi ON pi.id = sp.purchase_invoice_id
     WHERE ${spClauses.join(' AND ')}
     ORDER BY sp.payment_date DESC, sp.id DESC`,
    ...spParams
  );

  const dashboard = await getDashboardMetrics(db, start, end);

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

export async function listAuditLogs(db: DbClient, limit = 200) {
  return db.all('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?', limit);
}

export async function listBackups(db: DbClient) {
  return db.all('SELECT * FROM backup_history ORDER BY id DESC LIMIT 100');
}

interface PgJsonSnapshot {
  format: 'omnipos-pg-backup-v1';
  engine: 'postgres';
  createdAt: string;
  tables: Record<string, Array<Record<string, unknown>>>;
}

const REQUIRED_BACKUP_TABLES = ['users', 'products', 'sales', 'application_settings'] as const;

function normalizeSqliteBackupValue(val: unknown): string | number | Uint8Array | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'bigint') return Number(val);
  if (typeof val === 'string' || typeof val === 'number' || val instanceof Uint8Array) {
    return val;
  }
  return JSON.stringify(val);
}

function getSqliteTableColumns(sqliteDb: DatabaseSync, table: string): Set<string> {
  const rows = sqliteDb.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function populateSqliteFromTables(
  sqliteDb: DatabaseSync,
  tables: Record<string, Array<Record<string, unknown>>>
): void {
  for (const reqTable of REQUIRED_BACKUP_TABLES) {
    if (!Array.isArray(tables?.[reqTable])) {
      throw new AppError(400, `Invalid backup data: missing table "${reqTable}"`);
    }
  }

  sqliteDb.exec('BEGIN IMMEDIATE;');
  try {
    for (const table of [...OMNIPOS_TABLES_IN_ORDER].reverse()) {
      sqliteDb.exec(`DELETE FROM ${table};`);
    }

    for (const table of OMNIPOS_TABLES_IN_ORDER) {
      const rows = tables[table];
      if (!Array.isArray(rows) || rows.length === 0) continue;

      const validCols = getSqliteTableColumns(sqliteDb, table);
      const colSet = new Set<string>();
      for (const row of rows) {
        if (row && typeof row === 'object') {
          for (const key of Object.keys(row)) {
            if (validCols.has(key)) colSet.add(key);
          }
        }
      }
      const cols = Array.from(colSet);
      if (cols.length === 0) continue;

      const colList = cols.join(', ');
      const placeholders = cols.map(() => '?').join(', ');
      const stmt = sqliteDb.prepare(`INSERT INTO ${table} (${colList}) VALUES (${placeholders})`);

      for (const row of rows) {
        const values = cols.map((c) => normalizeSqliteBackupValue(row[c]));
        stmt.run(...values);
      }
    }

    sqliteDb.exec('COMMIT;');
  } catch (err) {
    try {
      sqliteDb.exec('ROLLBACK;');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}

function cleanupSqliteSidecars(filePath: string): void {
  for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
    try {
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
    } catch {
      // ignore cleanup failure
    }
  }
}

async function exportPostgresToSqliteFile(
  sourcePgDb: DbClient,
  backupDir: string,
  targetPath: string
): Promise<void> {
  const stagingName = `omnipos_pg_export_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.db`;
  const stagingPath = resolveSafeBackupPath(backupDir, stagingName);
  let stagingDb: DatabaseSync | null = null;

  try {
    const tables: Record<string, Array<Record<string, unknown>>> = {};
    for (const table of OMNIPOS_TABLES_IN_ORDER) {
      tables[table] = await sourcePgDb.all<Record<string, unknown>>(`SELECT * FROM ${table}`);
    }

    stagingDb = createRawSqliteDatabase(stagingPath);
    populateSqliteFromTables(stagingDb, tables);

    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    const escapedPath = targetPath.replace(/'/g, "''");
    stagingDb.exec(`VACUUM INTO '${escapedPath}';`);
    stagingDb.close();
    stagingDb = null;

    const checkDb = new DatabaseSync(targetPath);
    const ok = verifyDatabaseIntegrity(checkDb);
    checkDb.close();
    if (!ok) {
      cleanupSqliteSidecars(targetPath);
      throw new AppError(500, 'Backup integrity verification failed');
    }
  } finally {
    if (stagingDb) {
      try {
        stagingDb.close();
      } catch {
        // ignore
      }
    }
    cleanupSqliteSidecars(stagingPath);
  }
}

export async function createDatabaseBackup(
  db: DbClient,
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

  if (db.dialect === 'postgres') {
    await exportPostgresToSqliteFile(db, backupDir, targetPath);

    const stats = fs.statSync(targetPath);
    const id = await db.insertReturningId(
      `INSERT INTO backup_history (filename, file_path, size_bytes, created_by, status)
       VALUES (?, ?, ?, ?, 'verified')`,
      filename,
      targetPath,
      stats.size,
      actor.username
    );

    await logAudit(db, actor, 'CREATE_BACKUP', 'backup', id, {
      filename,
      size_bytes: stats.size,
      engine: 'postgres',
      format: 'sqlite-portable',
    });
    return db.get('SELECT * FROM backup_history WHERE id = ?', id);
  }

  const escapedPath = targetPath.replace(/'/g, "''");
  await db.exec(`VACUUM INTO '${escapedPath}';`);

  const checkDb = new DatabaseSync(targetPath);
  const ok = verifyDatabaseIntegrity(checkDb);
  checkDb.close();

  if (!ok) {
    fs.unlinkSync(targetPath);
    throw new AppError(500, 'Backup integrity verification failed');
  }

  const stats = fs.statSync(targetPath);
  const id = await db.insertReturningId(
    `INSERT INTO backup_history (filename, file_path, size_bytes, created_by, status)
     VALUES (?, ?, ?, ?, 'verified')`,
    filename,
    targetPath,
    stats.size,
    actor.username
  );

  await logAudit(db, actor, 'CREATE_BACKUP', 'backup', id, { filename, size_bytes: stats.size });
  return db.get('SELECT * FROM backup_history WHERE id = ?', id);
}

async function restorePgFromJsonSnapshot(targetPgDb: DbClient, snapshot: PgJsonSnapshot): Promise<void> {
  for (const reqTable of REQUIRED_BACKUP_TABLES) {
    if (!Array.isArray(snapshot.tables?.[reqTable])) {
      throw new AppError(400, `Invalid backup JSON: missing table "${reqTable}"`);
    }
  }

  await targetPgDb.transaction(async (tx) => {
    await tx.exec(
      `TRUNCATE TABLE ${[...OMNIPOS_TABLES_IN_ORDER].reverse().join(', ')} RESTART IDENTITY CASCADE`
    );

    for (const table of OMNIPOS_TABLES_IN_ORDER) {
      const rows = snapshot.tables[table];
      if (!Array.isArray(rows) || rows.length === 0) continue;

      const pgColsRes = await tx.all<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = ?`,
        table
      );
      const validCols = new Set(pgColsRes.map((r) => r.column_name));
      const colSet = new Set<string>();
      for (const row of rows) {
        if (row && typeof row === 'object') {
          for (const key of Object.keys(row)) {
            if (validCols.has(key)) colSet.add(key);
          }
        }
      }
      const cols = Array.from(colSet);
      if (cols.length === 0) continue;

      const colList = cols.join(', ');
      const placeholders = cols.map(() => '?').join(', ');
      const insertSql =
        table === 'application_settings'
          ? `INSERT INTO ${table} (${colList}) VALUES (${placeholders}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
          : `INSERT INTO ${table} (${colList}) VALUES (${placeholders})`;

      for (const row of rows) {
        const values = cols.map((c) =>
          TIMESTAMP_COLUMNS.has(c) ? normalizeTimestampValue(row[c]) : row[c]
        );
        await tx.run(insertSql, ...values);
      }
    }

    for (const table of SERIAL_TABLES) {
      await tx.exec(
        `SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE((SELECT MAX(id) FROM ${table}), 1), (SELECT COUNT(*) > 0 FROM ${table}))`
      );
    }
  });
}

function buildVerifiedSqliteFileFromJsonSnapshot(
  backupDir: string,
  snapshot: PgJsonSnapshot,
  outputPath: string
): void {
  const stagingName = `omnipos_json_stage_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.db`;
  const stagingPath = resolveSafeBackupPath(backupDir, stagingName);
  let stagingDb: DatabaseSync | null = null;

  try {
    stagingDb = createRawSqliteDatabase(stagingPath);
    populateSqliteFromTables(stagingDb, snapshot.tables);
    if (fs.existsSync(outputPath)) {
      fs.unlinkSync(outputPath);
    }
    const escapedOutput = outputPath.replace(/'/g, "''");
    stagingDb.exec(`VACUUM INTO '${escapedOutput}';`);
    stagingDb.close();
    stagingDb = null;

    const verifyDb = new DatabaseSync(outputPath);
    const ok = verifyDatabaseIntegrity(verifyDb);
    verifyDb.close();
    if (!ok) {
      cleanupSqliteSidecars(outputPath);
      throw new AppError(400, 'Converted backup failed integrity verification');
    }
  } finally {
    if (stagingDb) {
      try {
        stagingDb.close();
      } catch {
        // ignore
      }
    }
    cleanupSqliteSidecars(stagingPath);
  }
}

function parsePgJsonSnapshotString(rawText: string): PgJsonSnapshot {
  let parsed: PgJsonSnapshot;
  try {
    parsed = JSON.parse(rawText) as PgJsonSnapshot;
  } catch {
    throw new AppError(400, 'Selected backup file is not valid JSON');
  }
  if (parsed?.format !== 'omnipos-pg-backup-v1' || !parsed.tables) {
    throw new AppError(400, 'File is not a valid OmniPOS backup snapshot');
  }
  for (const reqTable of REQUIRED_BACKUP_TABLES) {
    if (!Array.isArray(parsed.tables?.[reqTable])) {
      throw new AppError(400, `Invalid backup JSON: missing table "${reqTable}"`);
    }
  }
  return parsed;
}

export async function restoreDatabaseFromBackup(
  currentDbRef: { db: DbClient; dbPath: string },
  backupDir: string,
  filename: string,
  actor: User
) {
  const targetBackup = resolveSafeBackupPath(backupDir, filename);
  if (!fs.existsSync(targetBackup)) {
    throw new AppError(404, 'Backup file not found');
  }

  const isJsonBackup = filename.toLowerCase().endsWith('.json');

  if (currentDbRef.db.dialect === 'postgres') {
    if (isJsonBackup) {
      const parsed = parsePgJsonSnapshotString(fs.readFileSync(targetBackup, 'utf8'));
      await createDatabaseBackup(currentDbRef.db, backupDir, actor, 'pre_restore');
      await restorePgFromJsonSnapshot(currentDbRef.db, parsed);
      await logAudit(currentDbRef.db, actor, 'RESTORE_BACKUP', 'backup', filename, {
        restored_from: filename,
        engine: 'postgres',
      });
      return { restored: true, filename };
    }

    // Restore SQLite .db backup directly into PostgreSQL
    const verifyDb = new DatabaseSync(targetBackup);
    try {
      if (!verifyDatabaseIntegrity(verifyDb)) {
        throw new AppError(400, 'Selected backup file failed integrity verification');
      }
      await createDatabaseBackup(currentDbRef.db, backupDir, actor, 'pre_restore');
      const sourceClient = createSqliteClient(verifyDb);
      await copyDatabaseContents(sourceClient, currentDbRef.db);
    } finally {
      try {
        verifyDb.close();
      } catch {
        // ignore
      }
    }
    await logAudit(currentDbRef.db, actor, 'RESTORE_BACKUP', 'backup', filename, {
      restored_from: filename,
      engine: 'postgres',
    });
    return { restored: true, filename };
  }

  // Active engine is SQLite: support restoring BOTH .db and .json backups
  if (isJsonBackup) {
    const parsed = parsePgJsonSnapshotString(fs.readFileSync(targetBackup, 'utf8'));
    const convertedPath = resolveSafeBackupPath(
      backupDir,
      `omnipos_json_restore_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.db`
    );
    try {
      buildVerifiedSqliteFileFromJsonSnapshot(backupDir, parsed, convertedPath);
      await createDatabaseBackup(currentDbRef.db, backupDir, actor, 'pre_restore');
      await currentDbRef.db.close();
      fs.copyFileSync(convertedPath, currentDbRef.dbPath);
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(currentDbRef.dbPath + suffix)) {
          fs.unlinkSync(currentDbRef.dbPath + suffix);
        }
      }
      currentDbRef.db = createDatabase(currentDbRef.dbPath);
      await logAudit(currentDbRef.db, actor, 'RESTORE_BACKUP', 'backup', filename, {
        restored_from: filename,
        format: 'json-to-sqlite',
      });
      return { restored: true, filename };
    } finally {
      cleanupSqliteSidecars(convertedPath);
    }
  }

  const verifyDb = new DatabaseSync(targetBackup);
  const isOk = verifyDatabaseIntegrity(verifyDb);
  verifyDb.close();
  if (!isOk) {
    throw new AppError(400, 'Selected backup file failed integrity verification');
  }

  await createDatabaseBackup(currentDbRef.db, backupDir, actor, 'pre_restore');

  await currentDbRef.db.close();
  fs.copyFileSync(targetBackup, currentDbRef.dbPath);
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(currentDbRef.dbPath + suffix)) {
      fs.unlinkSync(currentDbRef.dbPath + suffix);
    }
  }
  currentDbRef.db = createDatabase(currentDbRef.dbPath);
  await logAudit(currentDbRef.db, actor, 'RESTORE_BACKUP', 'backup', filename, { restored_from: filename });
  return { restored: true, filename };
}

const SQLITE_MAGIC_HEADER = 'SQLite format 3\0';

export async function importDatabaseFromBuffer(
  currentDbRef: { db: DbClient; dbPath: string },
  backupDir: string,
  fileBuffer: Buffer,
  originalFilename: string,
  actor: User
) {
  if (!Buffer.isBuffer(fileBuffer) || fileBuffer.length < 20) {
    throw new AppError(400, 'Backup file is empty or invalid');
  }

  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const isSqlite =
    fileBuffer.length >= 100 && fileBuffer.subarray(0, 16).toString('utf8') === SQLITE_MAGIC_HEADER;

  if (!isSqlite) {
    const parsed = parsePgJsonSnapshotString(fileBuffer.toString('utf8'));
    const safeOriginalName = path.basename(String(originalFilename || 'imported.json')).slice(0, 120);

    if (currentDbRef.db.dialect === 'postgres') {
      await createDatabaseBackup(currentDbRef.db, backupDir, actor, 'pre_restore');
      const storedName = `omnipos_imported_${ts}.json`;
      const storedPath = resolveSafeBackupPath(backupDir, storedName);
      fs.writeFileSync(storedPath, fileBuffer);

      await restorePgFromJsonSnapshot(currentDbRef.db, parsed);
      const stats = fs.statSync(storedPath);
      await dbInsertImportedBackupHistory(currentDbRef.db, storedName, storedPath, stats.size, actor, safeOriginalName);
      return { restored: true, filename: storedName };
    }

    // Active engine is SQLite: convert imported .json snapshot into a verified .db backup and restore
    const storedName = `omnipos_imported_${ts}.db`;
    const storedPath = resolveSafeBackupPath(backupDir, storedName);
    try {
      buildVerifiedSqliteFileFromJsonSnapshot(backupDir, parsed, storedPath);
    } catch (err) {
      cleanupSqliteSidecars(storedPath);
      throw err;
    }

    await createDatabaseBackup(currentDbRef.db, backupDir, actor, 'pre_restore');
    await currentDbRef.db.close();
    fs.copyFileSync(storedPath, currentDbRef.dbPath);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(currentDbRef.dbPath + suffix)) {
        fs.unlinkSync(currentDbRef.dbPath + suffix);
      }
    }
    currentDbRef.db = createDatabase(currentDbRef.dbPath);

    const stats = fs.statSync(storedPath);
    await dbInsertImportedBackupHistory(currentDbRef.db, storedName, storedPath, stats.size, actor, safeOriginalName);
    return { restored: true, filename: storedName };
  }

  const stagingName = `omnipos_staging_${ts}_${Math.random().toString(36).slice(2, 8)}.db`;
  const stagingPath = resolveSafeBackupPath(backupDir, stagingName);
  const storedName = `omnipos_imported_${ts}.db`;
  const storedPath = resolveSafeBackupPath(backupDir, storedName);

  const cleanupStaging = () => cleanupSqliteSidecars(stagingPath);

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

    await createDatabaseBackup(currentDbRef.db, backupDir, actor, 'pre_restore');

    fs.copyFileSync(stagingPath, storedPath);
    cleanupStaging();

    if (currentDbRef.db.dialect === 'postgres') {
      // Migrate imported SQLite backup directly into PostgreSQL!
      const sourceRaw = createDatabase(storedPath);
      try {
        await copyDatabaseContents(sourceRaw, currentDbRef.db);
      } finally {
        await sourceRaw.close();
        for (const suffix of ['-wal', '-shm']) {
          if (fs.existsSync(storedPath + suffix)) {
            fs.unlinkSync(storedPath + suffix);
          }
        }
      }
    } else {
      await currentDbRef.db.close();
      fs.copyFileSync(storedPath, currentDbRef.dbPath);
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(currentDbRef.dbPath + suffix)) {
          fs.unlinkSync(currentDbRef.dbPath + suffix);
        }
      }
      currentDbRef.db = createDatabase(currentDbRef.dbPath);
    }

    const safeOriginalName = path.basename(String(originalFilename || storedName)).slice(0, 120);
    const stats = fs.statSync(storedPath);
    await dbInsertImportedBackupHistory(currentDbRef.db, storedName, storedPath, stats.size, actor, safeOriginalName);
    return { restored: true, filename: storedName };
  } catch (err) {
    cleanupStaging();
    throw err;
  }
}

async function dbInsertImportedBackupHistory(
  db: DbClient,
  storedName: string,
  storedPath: string,
  sizeBytes: number,
  actor: User,
  safeOriginalName: string
) {
  await db.run(
    `INSERT INTO backup_history (filename, file_path, size_bytes, created_by, status)
     VALUES (?, ?, ?, ?, 'verified')`,
    storedName,
    storedPath,
    sizeBytes,
    actor.username
  );

  await logAudit(db, actor, 'IMPORT_BACKUP', 'backup', storedName, {
    original_filename: safeOriginalName,
    size_bytes: sizeBytes,
  });
}

export async function listPendingProductRequests(db: DbClient): Promise<ProductRequest[]> {
  return db.all<ProductRequest>(
    `SELECT id, product_name, notes, status, requested_by_user_id, requested_by_name,
            purchased_by_user_id, purchased_at, created_at
     FROM product_requests
     WHERE status = 'pending'
     ORDER BY id DESC`
  );
}

export async function createProductRequest(
  db: DbClient,
  actor: User,
  input: { product_name?: unknown; notes?: unknown }
): Promise<ProductRequest> {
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
  const insertedId = await db.insertReturningId(
    `INSERT INTO product_requests (
      product_name, notes, status, requested_by_user_id, requested_by_name
    ) VALUES (?, ?, 'pending', ?, ?)`,
    productName,
    cleanNotes,
    actor.id,
    requesterName
  );

  const created = (await db.get<ProductRequest>(
    `SELECT id, product_name, notes, status, requested_by_user_id, requested_by_name,
            purchased_by_user_id, purchased_at, created_at
     FROM product_requests
     WHERE id = ?`,
    insertedId
  ))!;

  await logAudit(db, actor, 'CREATE_PRODUCT_REQUEST', 'product_request', insertedId, {
    product_name: productName,
  });

  return created;
}

export async function markProductRequestPurchased(
  db: DbClient,
  actor: User,
  id: number
): Promise<{ purchased: true; id: number }> {
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(400, 'Invalid product request id');
  }

  const existing = await db.get<{ id: number; product_name: string; status: string }>(
    'SELECT id, product_name, status FROM product_requests WHERE id = ?',
    id
  );

  if (!existing || existing.status !== 'pending') {
    throw new AppError(404, 'Requested product not found');
  }

  await db.run(
    `UPDATE product_requests
     SET status = 'purchased',
         purchased_by_user_id = ?,
         purchased_at = ${db.nowExpr()}
     WHERE id = ? AND status = 'pending'`,
    actor.id,
    id
  );

  await logAudit(db, actor, 'MARK_PRODUCT_REQUEST_PURCHASED', 'product_request', id, {
    product_name: existing.product_name,
  });

  return { purchased: true, id };
}

// ============================================================================
// CASH BOXES MANAGEMENT (IMMUTABLE LEDGER)
// ============================================================================

const VALID_CASH_BOX_TX_TYPES = new Set<CashBoxTxType>([
  'opening_balance',
  'deposit',
  'withdrawal',
  'transfer_in',
  'transfer_out',
  'cashier_closing_deposit',
  'purchase_payment',
  'expense_payment',
]);

function assertCashBoxAdmin(actor: User): void {
  if (actor.role !== 'admin') {
    throw new AppError(403, 'Only an administrator can manage cash boxes', 'FORBIDDEN');
  }
}

export function parseOptionalCashBoxId(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError(400, 'Invalid cash box ID', 'INVALID_CASH_BOX_ID');
  }
  return parsed;
}

function normalizeCashBoxRow(row: CashBox): CashBox {
  return {
    ...row,
    opening_balance_cents: Number(row.opening_balance_cents || 0),
    current_balance_cents: Number(row.current_balance_cents || 0),
    is_active: Number(row.is_active ? 1 : 0),
  };
}

function normalizeCashBoxTxRow(row: CashBoxTransaction): CashBoxTransaction {
  return {
    ...row,
    amount_cents: Number(row.amount_cents || 0),
    balance_before_cents: Number(row.balance_before_cents || 0),
    balance_after_cents: Number(row.balance_after_cents || 0),
  };
}

/**
 * Single atomic entry point for modifying a cash box balance.
 * Every balance update ALWAYS writes a matching immutable ledger row in the same transaction.
 */
async function recordCashBoxTransaction(
  tx: DbClient,
  actor: User,
  params: {
    cashBoxId: number;
    txType: CashBoxTxType;
    direction: 'in' | 'out';
    amountCents: number;
    sourceType?: string | null;
    sourceId?: number | null;
    sourceLabel?: string | null;
    transferGroupId?: string | null;
    relatedCashBoxId?: number | null;
    notes?: string | null;
    requireActive?: boolean;
  }
): Promise<{ box: CashBox; transaction: CashBoxTransaction }> {
  const amount = Math.round(Number(params.amountCents));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'Transaction amount must be positive', 'INVALID_AMOUNT');
  }
  if (!VALID_CASH_BOX_TX_TYPES.has(params.txType)) {
    throw new AppError(400, 'Invalid cash box transaction type');
  }

  const lockSql = tx.dialect === 'postgres' ? ' FOR UPDATE' : '';
  const box = await tx.get<CashBox>(
    `SELECT * FROM cash_boxes WHERE id = ?${lockSql}`,
    params.cashBoxId
  );
  if (!box) {
    throw new AppError(404, 'Cash box not found', 'CASH_BOX_NOT_FOUND');
  }
  if (params.requireActive !== false && Number(box.is_active) !== 1) {
    throw new AppError(400, `Cash box "${box.name}" is inactive`, 'CASH_BOX_INACTIVE');
  }

  const balanceBefore = Number(box.current_balance_cents || 0);
  if (params.direction === 'out' && balanceBefore < amount) {
    throw new AppError(
      400,
      `Insufficient balance in cash box "${box.name}"`,
      'INSUFFICIENT_CASH_BOX_BALANCE'
    );
  }
  const balanceAfter =
    params.direction === 'in' ? balanceBefore + amount : balanceBefore - amount;

  const txId = await tx.insertReturningId(
    `INSERT INTO cash_box_transactions (
      cash_box_id, tx_type, direction, amount_cents,
      balance_before_cents, balance_after_cents,
      transfer_group_id, related_cash_box_id,
      source_type, source_id, source_label,
      user_id, user_name_snapshot, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    box.id,
    params.txType,
    params.direction,
    amount,
    balanceBefore,
    balanceAfter,
    params.transferGroupId ?? null,
    params.relatedCashBoxId ?? null,
    params.sourceType ?? null,
    params.sourceId ?? null,
    params.sourceLabel?.trim() || null,
    actor.id,
    actor.full_name || actor.username,
    params.notes?.trim() || null
  );

  await tx.run(
    `UPDATE cash_boxes SET current_balance_cents = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
    balanceAfter,
    box.id
  );

  const updatedBox = (await tx.get<CashBox>('SELECT * FROM cash_boxes WHERE id = ?', box.id))!;
  const insertedTx = (await tx.get<CashBoxTransaction>(
    `SELECT t.*, cb.name as cash_box_name, rcb.name as related_cash_box_name
     FROM cash_box_transactions t
     JOIN cash_boxes cb ON cb.id = t.cash_box_id
     LEFT JOIN cash_boxes rcb ON rcb.id = t.related_cash_box_id
     WHERE t.id = ?`,
    txId
  ))!;

  return {
    box: normalizeCashBoxRow(updatedBox),
    transaction: normalizeCashBoxTxRow(insertedTx),
  };
}

export async function listCashBoxes(db: DbClient): Promise<CashBox[]> {
  const rows = await db.all<CashBox>('SELECT * FROM cash_boxes ORDER BY is_active DESC, name ASC, id ASC');
  return rows.map(normalizeCashBoxRow);
}

export async function listActiveCashBoxes(db: DbClient): Promise<CashBox[]> {
  const rows = await db.all<CashBox>(
    'SELECT * FROM cash_boxes WHERE is_active = 1 ORDER BY name ASC, id ASC'
  );
  return rows.map(normalizeCashBoxRow);
}

export async function createCashBox(
  db: DbClient,
  actor: User,
  input: { name: string; description?: string | null; opening_balance_cents?: number }
): Promise<CashBox> {
  assertCashBoxAdmin(actor);
  const name = String(input.name || '').trim();
  if (!name) throw new AppError(400, 'Cash box name is required');
  if (name.length > 100) throw new AppError(400, 'Cash box name is too long (max 100 characters)');
  const description = input.description ? String(input.description).trim().slice(0, 400) : null;
  const openingBalance =
    input.opening_balance_cents === undefined || input.opening_balance_cents === null
      ? 0
      : Math.round(Number(input.opening_balance_cents));
  if (Number.isNaN(openingBalance) || openingBalance < 0) {
    throw new AppError(400, 'Opening balance must be zero or positive');
  }

  return db.transaction(async (tx) => {
    const dup = await tx.get<{ id: number }>(
      'SELECT id FROM cash_boxes WHERE LOWER(name) = LOWER(?)',
      name
    );
    if (dup) {
      throw new AppError(409, 'A cash box with this name already exists', 'DUPLICATE_CASH_BOX');
    }

    const boxId = await tx.insertReturningId(
      `INSERT INTO cash_boxes (
        name, description, opening_balance_cents, current_balance_cents, is_active, created_by_user_id
      ) VALUES (?, ?, ?, 0, 1, ?)`,
      name,
      description,
      openingBalance,
      actor.id
    );

    if (openingBalance > 0) {
      await recordCashBoxTransaction(tx, actor, {
        cashBoxId: boxId,
        txType: 'opening_balance',
        direction: 'in',
        amountCents: openingBalance,
        sourceType: 'opening_balance',
        sourceId: boxId,
        sourceLabel: name,
        notes: 'Opening balance',
        requireActive: false,
      });
    }

    await logAudit(tx, actor, 'CREATE_CASH_BOX', 'cash_box', boxId, {
      name,
      openingBalance,
    });

    const created = (await tx.get<CashBox>('SELECT * FROM cash_boxes WHERE id = ?', boxId))!;
    return normalizeCashBoxRow(created);
  });
}

export async function updateCashBox(
  db: DbClient,
  actor: User,
  cashBoxId: number,
  input: { name?: string; description?: string | null; is_active?: boolean | number }
): Promise<CashBox> {
  assertCashBoxAdmin(actor);
  if (!Number.isInteger(cashBoxId) || cashBoxId <= 0) {
    throw new AppError(400, 'Invalid cash box ID');
  }

  return db.transaction(async (tx) => {
    const existing = await tx.get<CashBox>('SELECT * FROM cash_boxes WHERE id = ?', cashBoxId);
    if (!existing) {
      throw new AppError(404, 'Cash box not found', 'CASH_BOX_NOT_FOUND');
    }

    const nextName = input.name !== undefined ? String(input.name).trim() : existing.name;
    if (!nextName) throw new AppError(400, 'Cash box name is required');
    if (nextName.length > 100) {
      throw new AppError(400, 'Cash box name is too long (max 100 characters)');
    }

    if (nextName.toLowerCase() !== existing.name.toLowerCase()) {
      const dup = await tx.get<{ id: number }>(
        'SELECT id FROM cash_boxes WHERE LOWER(name) = LOWER(?) AND id != ?',
        nextName,
        cashBoxId
      );
      if (dup) {
        throw new AppError(409, 'A cash box with this name already exists', 'DUPLICATE_CASH_BOX');
      }
    }

    const nextDesc =
      input.description !== undefined
        ? input.description
          ? String(input.description).trim().slice(0, 400)
          : null
        : existing.description;
    const nextActive =
      input.is_active !== undefined ? (input.is_active ? 1 : 0) : Number(existing.is_active ? 1 : 0);

    await tx.run(
      `UPDATE cash_boxes
       SET name = ?, description = ?, is_active = ?, updated_at = ${tx.nowExpr()}
       WHERE id = ?`,
      nextName,
      nextDesc,
      nextActive,
      cashBoxId
    );

    await logAudit(tx, actor, 'UPDATE_CASH_BOX', 'cash_box', cashBoxId, {
      name: nextName,
      description: nextDesc,
      is_active: nextActive,
    });

    const updated = (await tx.get<CashBox>('SELECT * FROM cash_boxes WHERE id = ?', cashBoxId))!;
    return normalizeCashBoxRow(updated);
  });
}

export async function depositToCashBox(
  db: DbClient,
  actor: User,
  cashBoxId: number,
  input: { amount_cents: number; notes?: string | null }
): Promise<{ box: CashBox; transaction: CashBoxTransaction }> {
  assertCashBoxAdmin(actor);
  if (!Number.isInteger(cashBoxId) || cashBoxId <= 0) {
    throw new AppError(400, 'Invalid cash box ID');
  }
  const amount = Math.round(Number(input.amount_cents));
  if (Number.isNaN(amount) || amount <= 0) {
    throw new AppError(400, 'Deposit amount must be positive');
  }

  return db.transaction(async (tx) => {
    const result = await recordCashBoxTransaction(tx, actor, {
      cashBoxId,
      txType: 'deposit',
      direction: 'in',
      amountCents: amount,
      sourceType: 'manual',
      sourceLabel: 'Manual deposit',
      notes: input.notes?.trim() || null,
    });
    await logAudit(tx, actor, 'CASH_BOX_DEPOSIT', 'cash_box', cashBoxId, {
      amount,
      txId: result.transaction.id,
      balanceAfter: result.box.current_balance_cents,
    });
    return result;
  });
}

export async function withdrawFromCashBox(
  db: DbClient,
  actor: User,
  cashBoxId: number,
  input: { amount_cents: number; notes?: string | null }
): Promise<{ box: CashBox; transaction: CashBoxTransaction }> {
  assertCashBoxAdmin(actor);
  if (!Number.isInteger(cashBoxId) || cashBoxId <= 0) {
    throw new AppError(400, 'Invalid cash box ID');
  }
  const amount = Math.round(Number(input.amount_cents));
  if (Number.isNaN(amount) || amount <= 0) {
    throw new AppError(400, 'Withdrawal amount must be positive');
  }

  return db.transaction(async (tx) => {
    const result = await recordCashBoxTransaction(tx, actor, {
      cashBoxId,
      txType: 'withdrawal',
      direction: 'out',
      amountCents: amount,
      sourceType: 'manual',
      sourceLabel: 'Manual withdrawal',
      notes: input.notes?.trim() || null,
    });
    await logAudit(tx, actor, 'CASH_BOX_WITHDRAWAL', 'cash_box', cashBoxId, {
      amount,
      txId: result.transaction.id,
      balanceAfter: result.box.current_balance_cents,
    });
    return result;
  });
}

export async function transferBetweenCashBoxes(
  db: DbClient,
  actor: User,
  input: {
    source_cash_box_id: number;
    destination_cash_box_id: number;
    amount_cents: number;
    notes?: string | null;
  }
): Promise<{
  transfer_group_id: string;
  source_box: CashBox;
  destination_box: CashBox;
  out_transaction: CashBoxTransaction;
  in_transaction: CashBoxTransaction;
}> {
  assertCashBoxAdmin(actor);
  const sourceId = Number(input.source_cash_box_id);
  const destinationId = Number(input.destination_cash_box_id);
  const amount = Math.round(Number(input.amount_cents));

  if (!Number.isInteger(sourceId) || sourceId <= 0) {
    throw new AppError(400, 'Invalid source cash box ID');
  }
  if (!Number.isInteger(destinationId) || destinationId <= 0) {
    throw new AppError(400, 'Invalid destination cash box ID');
  }
  if (sourceId === destinationId) {
    throw new AppError(400, 'Source and destination cash boxes must be different');
  }
  if (Number.isNaN(amount) || amount <= 0) {
    throw new AppError(400, 'Transfer amount must be positive');
  }

  const notes = input.notes?.trim() || null;

  return db.transaction(async (tx) => {
    // Lock in deterministic ID order on PostgreSQL to prevent deadlocks
    if (tx.dialect === 'postgres') {
      const [firstId, secondId] = sourceId < destinationId ? [sourceId, destinationId] : [destinationId, sourceId];
      await tx.get('SELECT id FROM cash_boxes WHERE id = ? FOR UPDATE', firstId);
      await tx.get('SELECT id FROM cash_boxes WHERE id = ? FOR UPDATE', secondId);
    }

    const sourceBox = await tx.get<CashBox>('SELECT * FROM cash_boxes WHERE id = ?', sourceId);
    if (!sourceBox) throw new AppError(404, 'Source cash box not found', 'CASH_BOX_NOT_FOUND');
    if (Number(sourceBox.is_active) !== 1) {
      throw new AppError(400, `Cash box "${sourceBox.name}" is inactive`, 'CASH_BOX_INACTIVE');
    }

    const destBox = await tx.get<CashBox>('SELECT * FROM cash_boxes WHERE id = ?', destinationId);
    if (!destBox) throw new AppError(404, 'Destination cash box not found', 'CASH_BOX_NOT_FOUND');
    if (Number(destBox.is_active) !== 1) {
      throw new AppError(400, `Cash box "${destBox.name}" is inactive`, 'CASH_BOX_INACTIVE');
    }

    const transferGroupId = crypto.randomUUID();

    const outRes = await recordCashBoxTransaction(tx, actor, {
      cashBoxId: sourceBox.id,
      txType: 'transfer_out',
      direction: 'out',
      amountCents: amount,
      transferGroupId,
      relatedCashBoxId: destBox.id,
      sourceType: 'transfer',
      sourceId: destBox.id,
      sourceLabel: destBox.name,
      notes,
    });

    const inRes = await recordCashBoxTransaction(tx, actor, {
      cashBoxId: destBox.id,
      txType: 'transfer_in',
      direction: 'in',
      amountCents: amount,
      transferGroupId,
      relatedCashBoxId: sourceBox.id,
      sourceType: 'transfer',
      sourceId: sourceBox.id,
      sourceLabel: sourceBox.name,
      notes,
    });

    await logAudit(tx, actor, 'CASH_BOX_TRANSFER', 'cash_box', transferGroupId, {
      sourceBoxId: sourceBox.id,
      sourceBoxName: sourceBox.name,
      destinationBoxId: destBox.id,
      destinationBoxName: destBox.name,
      amount,
      notes,
    });

    return {
      transfer_group_id: transferGroupId,
      source_box: outRes.box,
      destination_box: inRes.box,
      out_transaction: outRes.transaction,
      in_transaction: inRes.transaction,
    };
  });
}

export interface CashBoxFilterOptions {
  cashBoxId?: number | null;
  txType?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}

function buildCashBoxTxWhere(
  db: DbClient,
  filters?: CashBoxFilterOptions,
  alias = 't'
): { whereSql: string; params: Array<string | number> } {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.cashBoxId && Number.isInteger(filters.cashBoxId) && filters.cashBoxId > 0) {
    clauses.push(`${alias}.cash_box_id = ?`);
    params.push(filters.cashBoxId);
  }
  if (filters?.txType && filters.txType !== 'all') {
    if (filters.txType === 'transfers') {
      clauses.push(`${alias}.tx_type IN ('transfer_in', 'transfer_out')`);
    } else if (VALID_CASH_BOX_TX_TYPES.has(filters.txType as CashBoxTxType)) {
      clauses.push(`${alias}.tx_type = ?`);
      params.push(filters.txType);
    }
  }
  if (filters?.startDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.startDate)) {
    clauses.push(`${db.tsExpr(`${alias}.created_at`)} >= ${db.tsParam()}`);
    params.push(`${filters.startDate} 00:00:00`);
  }
  if (filters?.endDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.endDate)) {
    clauses.push(`${db.tsExpr(`${alias}.created_at`)} <= ${db.tsParam()}`);
    params.push(`${filters.endDate} 23:59:59`);
  }

  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

export async function getCashBoxesStats(
  db: DbClient,
  filters?: CashBoxFilterOptions
): Promise<CashBoxesStatsResponse> {
  const allBoxes = await listCashBoxes(db);
  const filteredBoxes =
    filters?.cashBoxId && Number.isInteger(filters.cashBoxId) && filters.cashBoxId > 0
      ? allBoxes.filter((b) => b.id === filters.cashBoxId)
      : allBoxes;

  const { whereSql, params } = buildCashBoxTxWhere(db, filters, 't');
  const aggRows = await db.all<{
    cash_box_id: number;
    total_inflows_cents: number;
    total_outflows_cents: number;
    deposits_count: number;
    withdrawals_count: number;
    transfers_in_count: number;
    transfers_out_count: number;
    closing_deposits_count: number;
    purchases_count: number;
    expenses_count: number;
    tx_count: number;
  }>(
    `SELECT
      t.cash_box_id,
      COALESCE(SUM(CASE WHEN t.direction = 'in' THEN t.amount_cents ELSE 0 END), 0) as total_inflows_cents,
      COALESCE(SUM(CASE WHEN t.direction = 'out' THEN t.amount_cents ELSE 0 END), 0) as total_outflows_cents,
      COALESCE(SUM(CASE WHEN t.tx_type = 'deposit' THEN 1 ELSE 0 END), 0) as deposits_count,
      COALESCE(SUM(CASE WHEN t.tx_type = 'withdrawal' THEN 1 ELSE 0 END), 0) as withdrawals_count,
      COALESCE(SUM(CASE WHEN t.tx_type = 'transfer_in' THEN 1 ELSE 0 END), 0) as transfers_in_count,
      COALESCE(SUM(CASE WHEN t.tx_type = 'transfer_out' THEN 1 ELSE 0 END), 0) as transfers_out_count,
      COALESCE(SUM(CASE WHEN t.tx_type = 'cashier_closing_deposit' THEN 1 ELSE 0 END), 0) as closing_deposits_count,
      COALESCE(SUM(CASE WHEN t.tx_type = 'purchase_payment' THEN 1 ELSE 0 END), 0) as purchases_count,
      COALESCE(SUM(CASE WHEN t.tx_type = 'expense_payment' THEN 1 ELSE 0 END), 0) as expenses_count,
      COUNT(*) as tx_count
     FROM cash_box_transactions t
     ${whereSql}
     GROUP BY t.cash_box_id`,
    ...params
  );

  const aggMap = new Map(aggRows.map((r) => [Number(r.cash_box_id), r]));

  const boxes: CashBoxPeriodStats[] = filteredBoxes.map((b) => {
    const a = aggMap.get(b.id);
    const transfersInCount = Number(a?.transfers_in_count || 0);
    const transfersOutCount = Number(a?.transfers_out_count || 0);
    return {
      cash_box_id: b.id,
      name: b.name,
      description: b.description,
      is_active: b.is_active,
      current_balance_cents: b.current_balance_cents,
      opening_balance_cents: b.opening_balance_cents,
      total_inflows_cents: Number(a?.total_inflows_cents || 0),
      total_outflows_cents: Number(a?.total_outflows_cents || 0),
      deposits_count: Number(a?.deposits_count || 0),
      withdrawals_count: Number(a?.withdrawals_count || 0),
      transfers_in_count: transfersInCount,
      transfers_out_count: transfersOutCount,
      transfers_count: transfersInCount + transfersOutCount,
      closing_deposits_count: Number(a?.closing_deposits_count || 0),
      purchases_count: Number(a?.purchases_count || 0),
      expenses_count: Number(a?.expenses_count || 0),
      tx_count: Number(a?.tx_count || 0),
    };
  });

  // Count distinct transfer operations in period for summary (each transfer writes 2 rows when unfiltered)
  const transferGroupsRow = await db.get<{ cnt: number }>(
    `SELECT COUNT(DISTINCT t.transfer_group_id) as cnt
     FROM cash_box_transactions t
     ${whereSql ? `${whereSql} AND` : 'WHERE'} t.transfer_group_id IS NOT NULL`,
    ...params
  );

  const summary = {
    total_current_balance_cents: boxes.reduce((s, b) => s + b.current_balance_cents, 0),
    active_boxes_count: allBoxes.filter((b) => b.is_active === 1).length,
    total_boxes_count: allBoxes.length,
    total_inflows_cents: boxes.reduce((s, b) => s + b.total_inflows_cents, 0),
    total_outflows_cents: boxes.reduce((s, b) => s + b.total_outflows_cents, 0),
    deposits_count: boxes.reduce((s, b) => s + b.deposits_count, 0),
    withdrawals_count: boxes.reduce((s, b) => s + b.withdrawals_count, 0),
    transfers_count: Number(transferGroupsRow?.cnt || 0),
    closing_deposits_count: boxes.reduce((s, b) => s + b.closing_deposits_count, 0),
    purchases_count: boxes.reduce((s, b) => s + b.purchases_count, 0),
    expenses_count: boxes.reduce((s, b) => s + b.expenses_count, 0),
    tx_count: boxes.reduce((s, b) => s + b.tx_count, 0),
  };

  return { summary, boxes };
}

export async function listCashBoxTransactions(
  db: DbClient,
  filters?: CashBoxFilterOptions & { page?: number; pageSize?: number }
): Promise<CashBoxTransactionsResponse> {
  const page = Math.max(1, Number.parseInt(String(filters?.page || 1), 10) || 1);
  const pageSize = Math.min(200, Math.max(1, Number.parseInt(String(filters?.pageSize || 50), 10) || 50));
  const offset = (page - 1) * pageSize;

  const { whereSql, params } = buildCashBoxTxWhere(db, filters, 't');

  const countRow = await db.get<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM cash_box_transactions t ${whereSql}`,
    ...params
  );
  const total = Number(countRow?.cnt || 0);

  const rows = await db.all<CashBoxTransaction>(
    `SELECT t.*, cb.name as cash_box_name, rcb.name as related_cash_box_name
     FROM cash_box_transactions t
     JOIN cash_boxes cb ON cb.id = t.cash_box_id
     LEFT JOIN cash_boxes rcb ON rcb.id = t.related_cash_box_id
     ${whereSql}
     ORDER BY t.id DESC
     LIMIT ? OFFSET ?`,
    ...params,
    pageSize,
    offset
  );

  return {
    items: rows.map(normalizeCashBoxTxRow),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

// ============================================================================
// LOYALTY CARD & POINTS SYSTEM (CARTE DE FIDÉLITÉ)
// ============================================================================

export function parseLoyaltySettings(settings: Partial<ApplicationSettings>): LoyaltySettingsPayload {
  const earnRaw = Number(settings.loyalty_earn_amount_dzd);
  const minRedeemRaw = Number(settings.loyalty_min_redeem_points);
  const pointValRaw = Number(settings.loyalty_point_value_cents);
  return {
    loyalty_enabled: settings.loyalty_enabled !== 'false',
    loyalty_earn_amount_dzd: Number.isFinite(earnRaw) && earnRaw >= 1 ? Math.floor(earnRaw) : 100,
    loyalty_min_redeem_points:
      Number.isFinite(minRedeemRaw) && minRedeemRaw >= 0 ? Math.floor(minRedeemRaw) : 0,
    loyalty_point_value_cents:
      Number.isFinite(pointValRaw) && pointValRaw >= 0 ? Math.floor(pointValRaw) : 0,
    loyalty_allow_earn: settings.loyalty_allow_earn !== 'false',
    loyalty_allow_redeem: settings.loyalty_allow_redeem !== 'false',
  };
}

export async function getLoyaltySettings(db: DbClient): Promise<LoyaltySettingsPayload> {
  const settings = await getSettings(db);
  return parseLoyaltySettings(settings);
}

export async function updateLoyaltySettings(
  db: DbClient,
  actor: User,
  input: Partial<LoyaltySettingsPayload>
): Promise<LoyaltySettingsPayload> {
  const updates: Partial<ApplicationSettings> = {};
  if (input.loyalty_enabled !== undefined) {
    updates.loyalty_enabled = input.loyalty_enabled ? 'true' : 'false';
  }
  if (input.loyalty_allow_earn !== undefined) {
    updates.loyalty_allow_earn = input.loyalty_allow_earn ? 'true' : 'false';
  }
  if (input.loyalty_allow_redeem !== undefined) {
    updates.loyalty_allow_redeem = input.loyalty_allow_redeem ? 'true' : 'false';
  }
  if (input.loyalty_earn_amount_dzd !== undefined) {
    const val = Math.floor(Number(input.loyalty_earn_amount_dzd));
    if (!Number.isFinite(val) || val < 1) {
      throw new AppError(400, 'Earn amount must be at least 1 DZD');
    }
    updates.loyalty_earn_amount_dzd = String(val);
  }
  if (input.loyalty_min_redeem_points !== undefined) {
    const val = Math.floor(Number(input.loyalty_min_redeem_points));
    if (!Number.isFinite(val) || val < 0) {
      throw new AppError(400, 'Minimum redeem points cannot be negative');
    }
    updates.loyalty_min_redeem_points = String(val);
  }
  if (input.loyalty_point_value_cents !== undefined) {
    const val = Math.floor(Number(input.loyalty_point_value_cents));
    if (!Number.isFinite(val) || val < 0) {
      throw new AppError(400, 'Point value cannot be negative');
    }
    updates.loyalty_point_value_cents = String(val);
  }
  const saved = await updateSettings(db, actor, updates);
  return parseLoyaltySettings(saved);
}

export function normalizeLoyaltyPhone(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[\s\-().]/g, '');
}

async function generateUniqueCardNumber(tx: DbClient): Promise<string> {
  for (let i = 0; i < 50; i += 1) {
    const code = `FID-${crypto.randomInt(100000, 1000000)}`;
    const exists = await tx.get('SELECT id FROM loyalty_customers WHERE card_number = ?', code);
    if (!exists) return code;
  }
  throw new AppError(500, 'Failed to generate unique loyalty card number');
}

async function generateUniqueCardBarcode(tx: DbClient): Promise<string> {
  for (let i = 0; i < 50; i += 1) {
    const barcode = `29${crypto.randomInt(1000000000, 9999999999)}`;
    const exists = await tx.get('SELECT id FROM loyalty_customers WHERE card_barcode = ?', barcode);
    if (!exists) return barcode;
  }
  throw new AppError(500, 'Failed to generate unique loyalty card barcode');
}

function normalizeCustomerRow(row: LoyaltyCustomer): LoyaltyCustomer {
  return {
    ...row,
    id: Number(row.id),
    points_balance: Number(row.points_balance || 0),
    total_points_earned: Number(row.total_points_earned || 0),
    total_points_redeemed: Number(row.total_points_redeemed || 0),
    is_active: Number(row.is_active),
  };
}

function normalizeLoyaltyTxRow(row: LoyaltyTransaction): LoyaltyTransaction {
  return {
    ...row,
    id: Number(row.id),
    customer_id: Number(row.customer_id),
    points_delta: Number(row.points_delta || 0),
    balance_before: Number(row.balance_before || 0),
    balance_after: Number(row.balance_after || 0),
    eligible_amount_cents: Number(row.eligible_amount_cents || 0),
    discount_cents: Number(row.discount_cents || 0),
    sale_id: row.sale_id !== null && row.sale_id !== undefined ? Number(row.sale_id) : null,
    return_invoice_id:
      row.return_invoice_id !== null && row.return_invoice_id !== undefined
        ? Number(row.return_invoice_id)
        : null,
    reward_id: row.reward_id !== null && row.reward_id !== undefined ? Number(row.reward_id) : null,
    user_id: row.user_id !== null && row.user_id !== undefined ? Number(row.user_id) : null,
  };
}

function normalizeRewardRow(row: LoyaltyReward): LoyaltyReward {
  return {
    ...row,
    id: Number(row.id),
    points_cost: Number(row.points_cost || 0),
    discount_cents: Number(row.discount_cents || 0),
    is_active: Number(row.is_active),
  };
}

export async function listLoyaltyCustomers(
  db: DbClient,
  search?: string,
  includeInactive = true
): Promise<LoyaltyCustomer[]> {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (!includeInactive) {
    clauses.push('is_active = 1');
  }
  const q = search?.trim();
  if (q) {
    const like = `%${q}%`;
    const normPhone = normalizeLoyaltyPhone(q);
    clauses.push('(full_name LIKE ? OR phone LIKE ? OR phone LIKE ? OR card_number LIKE ? OR card_barcode LIKE ?)');
    params.push(like, like, `%${normPhone}%`, like, like);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<LoyaltyCustomer>(
    `SELECT * FROM loyalty_customers ${whereSql} ORDER BY id DESC LIMIT 300`,
    ...params
  );
  return rows.map(normalizeCustomerRow);
}

export async function listLoyaltyCustomersPage(
  db: DbClient,
  options: { search?: string; includeInactive?: boolean; page?: number; pageSize?: number } = {}
): Promise<PaginatedLoyaltyCustomers> {
  const includeInactive = options.includeInactive !== false;
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(options.pageSize) || 20)));
  const requestedPage = Math.max(1, Math.floor(Number(options.page) || 1));

  const summaryRow = await db.get<{
    total_count: number;
    active_count: number;
    total_points: number;
    total_earned: number;
  }>(
    `SELECT
       COUNT(*) AS total_count,
       COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_count,
       COALESCE(SUM(points_balance), 0) AS total_points,
       COALESCE(SUM(total_points_earned), 0) AS total_earned
     FROM loyalty_customers`
  );
  const summary: LoyaltyCustomersSummary = {
    totalCount: Number(summaryRow?.total_count || 0),
    activeCount: Number(summaryRow?.active_count || 0),
    totalPoints: Number(summaryRow?.total_points || 0),
    totalEarned: Number(summaryRow?.total_earned || 0),
  };

  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (!includeInactive) {
    clauses.push('is_active = 1');
  }
  const q = options.search?.trim();
  if (q) {
    const escaped = escapeLikePattern(q.toLowerCase());
    const like = `%${escaped}%`;
    const normPhone = normalizeLoyaltyPhone(q);
    const normLike = `%${escapeLikePattern(normPhone.toLowerCase())}%`;
    clauses.push(
      `(${db.ilikeExpr('full_name')} OR ${db.ilikeExpr('phone')} OR ${db.ilikeExpr('phone')} OR ${db.ilikeExpr('card_number')} OR ${db.ilikeExpr('card_barcode')})`
    );
    params.push(like, like, normLike, like, like);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM loyalty_customers ${whereSql}`,
    ...params
  );
  const total = Number(countRow?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const rows = await db.all<LoyaltyCustomer>(
    `SELECT * FROM loyalty_customers ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`,
    ...params,
    pageSize,
    offset
  );
  return {
    summary,
    items: rows.map(normalizeCustomerRow),
    total,
    page,
    pageSize,
    totalPages,
  };
}

export async function lookupLoyaltyCustomer(
  db: DbClient,
  query: string
): Promise<LoyaltyCustomer | null> {
  const q = String(query || '').trim();
  if (!q) return null;
  const normPhone = normalizeLoyaltyPhone(q);
  const row = await db.get<LoyaltyCustomer>(
    `SELECT * FROM loyalty_customers
     WHERE card_barcode = ? OR LOWER(card_number) = LOWER(?) OR phone = ?
     LIMIT 1`,
    q,
    q,
    normPhone
  );
  return row ? normalizeCustomerRow(row) : null;
}

export async function getLoyaltyCustomerDetail(
  db: DbClient,
  customerId: number
): Promise<LoyaltyCustomerDetail> {
  const customer = await db.get<LoyaltyCustomer>(
    'SELECT * FROM loyalty_customers WHERE id = ?',
    customerId
  );
  if (!customer) throw new AppError(404, 'Loyalty customer not found', 'LOYALTY_CUSTOMER_NOT_FOUND');
  const txs = await db.all<LoyaltyTransaction>(
    'SELECT * FROM loyalty_transactions WHERE customer_id = ? ORDER BY id DESC LIMIT 500',
    customerId
  );
  return {
    customer: normalizeCustomerRow(customer),
    transactions: txs.map(normalizeLoyaltyTxRow),
  };
}

export async function createLoyaltyCustomer(
  db: DbClient,
  actor: User,
  input: {
    full_name: string;
    phone: string;
    address?: string | null;
    card_number?: string | null;
    card_barcode?: string | null;
    notes?: string | null;
    registered_at?: string | null;
  }
): Promise<LoyaltyCustomer> {
  const fullName = String(input.full_name || '').trim();
  if (!fullName) throw new AppError(400, 'Customer name is required');
  const phone = normalizeLoyaltyPhone(input.phone);
  if (!phone) throw new AppError(400, 'Customer phone number is required');

  return db.transaction(async (tx) => {
    const dupPhone = await tx.get<{ id: number }>(
      'SELECT id FROM loyalty_customers WHERE phone = ?',
      phone
    );
    if (dupPhone) {
      throw new AppError(409, 'A customer with this phone number already exists', 'DUPLICATE_PHONE');
    }

    const cardNumber = input.card_number?.trim()
      ? input.card_number.trim().toUpperCase()
      : await generateUniqueCardNumber(tx);
    const dupCard = await tx.get<{ id: number }>(
      'SELECT id FROM loyalty_customers WHERE LOWER(card_number) = LOWER(?)',
      cardNumber
    );
    if (dupCard) {
      throw new AppError(409, 'This loyalty card number is already in use', 'DUPLICATE_CARD_NUMBER');
    }

    const cardBarcode = input.card_barcode?.trim()
      ? input.card_barcode.trim()
      : await generateUniqueCardBarcode(tx);
    const dupBarcode = await tx.get<{ id: number }>(
      'SELECT id FROM loyalty_customers WHERE card_barcode = ?',
      cardBarcode
    );
    if (dupBarcode) {
      throw new AppError(409, 'This loyalty card barcode is already in use', 'DUPLICATE_CARD_BARCODE');
    }

    const registeredAt = input.registered_at?.trim() || null;
    const customerId = registeredAt
      ? await tx.insertReturningId(
          `INSERT INTO loyalty_customers (
            full_name, phone, address, card_number, card_barcode, notes, registered_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          fullName,
          phone,
          input.address?.trim() || null,
          cardNumber,
          cardBarcode,
          input.notes?.trim() || null,
          registeredAt
        )
      : await tx.insertReturningId(
          `INSERT INTO loyalty_customers (
            full_name, phone, address, card_number, card_barcode, notes
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          fullName,
          phone,
          input.address?.trim() || null,
          cardNumber,
          cardBarcode,
          input.notes?.trim() || null
        );

    await logAudit(tx, actor, 'CREATE_LOYALTY_CUSTOMER', 'loyalty_customer', customerId, {
      fullName,
      phone,
      cardNumber,
      cardBarcode,
    });
    const created = (await tx.get<LoyaltyCustomer>(
      'SELECT * FROM loyalty_customers WHERE id = ?',
      customerId
    ))!;
    return normalizeCustomerRow(created);
  });
}

export async function updateLoyaltyCustomer(
  db: DbClient,
  actor: User,
  customerId: number,
  input: {
    full_name?: string;
    phone?: string;
    address?: string | null;
    card_number?: string;
    notes?: string | null;
    is_active?: boolean | number;
  }
): Promise<LoyaltyCustomer> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<LoyaltyCustomer>(
      'SELECT * FROM loyalty_customers WHERE id = ?',
      customerId
    );
    if (!existing) throw new AppError(404, 'Loyalty customer not found', 'LOYALTY_CUSTOMER_NOT_FOUND');

    const fullName = input.full_name !== undefined ? String(input.full_name).trim() : existing.full_name;
    if (!fullName) throw new AppError(400, 'Customer name is required');

    const phone = input.phone !== undefined ? normalizeLoyaltyPhone(input.phone) : existing.phone;
    if (!phone) throw new AppError(400, 'Customer phone number is required');

    if (phone !== existing.phone) {
      const dupPhone = await tx.get<{ id: number }>(
        'SELECT id FROM loyalty_customers WHERE phone = ? AND id != ?',
        phone,
        customerId
      );
      if (dupPhone) {
        throw new AppError(409, 'A customer with this phone number already exists', 'DUPLICATE_PHONE');
      }
    }

    const cardNumber =
      input.card_number !== undefined ? String(input.card_number).trim().toUpperCase() : existing.card_number;
    if (!cardNumber) throw new AppError(400, 'Card number cannot be empty');
    if (cardNumber.toLowerCase() !== existing.card_number.toLowerCase()) {
      const dupCard = await tx.get<{ id: number }>(
        'SELECT id FROM loyalty_customers WHERE LOWER(card_number) = LOWER(?) AND id != ?',
        cardNumber,
        customerId
      );
      if (dupCard) {
        throw new AppError(409, 'This loyalty card number is already in use', 'DUPLICATE_CARD_NUMBER');
      }
    }

    const isActive =
      input.is_active !== undefined ? (input.is_active ? 1 : 0) : Number(existing.is_active);

    await tx.run(
      `UPDATE loyalty_customers
       SET full_name = ?, phone = ?, address = ?, card_number = ?, notes = ?, is_active = ?, updated_at = ${tx.nowExpr()}
       WHERE id = ?`,
      fullName,
      phone,
      input.address !== undefined ? input.address?.trim() || null : existing.address,
      cardNumber,
      input.notes !== undefined ? input.notes?.trim() || null : existing.notes,
      isActive,
      customerId
    );

    await logAudit(tx, actor, 'UPDATE_LOYALTY_CUSTOMER', 'loyalty_customer', customerId, {
      fullName,
      phone,
      cardNumber,
      isActive,
    });
    const updated = (await tx.get<LoyaltyCustomer>(
      'SELECT * FROM loyalty_customers WHERE id = ?',
      customerId
    ))!;
    return normalizeCustomerRow(updated);
  });
}

export async function reissueLoyaltyCard(
  db: DbClient,
  actor: User,
  customerId: number,
  reason?: string
): Promise<LoyaltyCustomer> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<LoyaltyCustomer>(
      'SELECT * FROM loyalty_customers WHERE id = ?',
      customerId
    );
    if (!existing) throw new AppError(404, 'Loyalty customer not found', 'LOYALTY_CUSTOMER_NOT_FOUND');

    const newCardNumber = await generateUniqueCardNumber(tx);
    const newCardBarcode = await generateUniqueCardBarcode(tx);
    const balance = Number(existing.points_balance || 0);

    await tx.run(
      `UPDATE loyalty_customers
       SET card_number = ?, card_barcode = ?, updated_at = ${tx.nowExpr()}
       WHERE id = ?`,
      newCardNumber,
      newCardBarcode,
      customerId
    );

    await tx.run(
      `INSERT INTO loyalty_transactions (
        customer_id, tx_type, points_delta, balance_before, balance_after,
        eligible_amount_cents, discount_cents, reference_label,
        user_id, user_name_snapshot, notes
      ) VALUES (?, 'card_reissue', 0, ?, ?, 0, 0, ?, ?, ?, ?)`,
      customerId,
      balance,
      balance,
      newCardNumber,
      actor.id,
      actor.full_name,
      `Reissued from ${existing.card_number} (${existing.card_barcode})${reason?.trim() ? ` - ${reason.trim()}` : ''}`
    );

    await logAudit(tx, actor, 'REISSUE_LOYALTY_CARD', 'loyalty_customer', customerId, {
      oldCardNumber: existing.card_number,
      newCardNumber,
      reason: reason?.trim() || null,
    });
    const updated = (await tx.get<LoyaltyCustomer>(
      'SELECT * FROM loyalty_customers WHERE id = ?',
      customerId
    ))!;
    return normalizeCustomerRow(updated);
  });
}

export async function adjustLoyaltyPoints(
  db: DbClient,
  actor: User,
  customerId: number,
  pointsDelta: number,
  notes: string
): Promise<LoyaltyCustomerDetail> {
  const delta = Math.trunc(Number(pointsDelta));
  if (!Number.isFinite(delta) || delta === 0) {
    throw new AppError(400, 'Points adjustment must be a non-zero integer');
  }
  const cleanNotes = String(notes || '').trim();
  if (!cleanNotes) {
    throw new AppError(400, 'Reason / notes are required for manual points adjustment');
  }

  return db.transaction(async (tx) => {
    const existing = await tx.get<LoyaltyCustomer>(
      'SELECT * FROM loyalty_customers WHERE id = ?',
      customerId
    );
    if (!existing) throw new AppError(404, 'Loyalty customer not found', 'LOYALTY_CUSTOMER_NOT_FOUND');

    const before = Number(existing.points_balance || 0);
    const after = before + delta;
    if (after < 0) {
      throw new AppError(
        400,
        `Cannot reduce balance below 0 (current balance: ${before})`,
        'LOYALTY_NEGATIVE_BALANCE'
      );
    }

    const totalEarned =
      delta > 0 ? Number(existing.total_points_earned || 0) + delta : Number(existing.total_points_earned || 0);
    const totalRedeemed = Number(existing.total_points_redeemed || 0);

    await tx.run(
      `UPDATE loyalty_customers
       SET points_balance = ?, total_points_earned = ?, total_points_redeemed = ?, updated_at = ${tx.nowExpr()}
       WHERE id = ?`,
      after,
      totalEarned,
      totalRedeemed,
      customerId
    );

    await tx.run(
      `INSERT INTO loyalty_transactions (
        customer_id, tx_type, points_delta, balance_before, balance_after,
        eligible_amount_cents, discount_cents, reference_label,
        user_id, user_name_snapshot, notes
      ) VALUES (?, 'manual_adjust', ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
      customerId,
      delta,
      before,
      after,
      delta > 0 ? `+${delta} pts` : `${delta} pts`,
      actor.id,
      actor.full_name,
      cleanNotes
    );

    await logAudit(tx, actor, 'ADJUST_LOYALTY_POINTS', 'loyalty_customer', customerId, {
      delta,
      before,
      after,
      notes: cleanNotes,
    });
    return getLoyaltyCustomerDetail(tx, customerId);
  });
}

export async function listLoyaltyRewards(
  db: DbClient,
  includeInactive = true
): Promise<LoyaltyReward[]> {
  const rows = includeInactive
    ? await db.all<LoyaltyReward>('SELECT * FROM loyalty_rewards ORDER BY points_cost ASC, id DESC')
    : await db.all<LoyaltyReward>(
        'SELECT * FROM loyalty_rewards WHERE is_active = 1 ORDER BY points_cost ASC, id DESC'
      );
  return rows.map(normalizeRewardRow);
}

export async function createLoyaltyReward(
  db: DbClient,
  actor: User,
  input: {
    name_fr: string;
    name_ar: string;
    description?: string | null;
    points_cost: number;
    discount_cents: number;
    is_active?: boolean | number;
  }
): Promise<LoyaltyReward> {
  const nameFr = String(input.name_fr || '').trim();
  const nameAr = String(input.name_ar || nameFr).trim();
  if (!nameFr) throw new AppError(400, 'Reward name is required');
  const pointsCost = Math.floor(Number(input.points_cost));
  if (!Number.isFinite(pointsCost) || pointsCost <= 0) {
    throw new AppError(400, 'Reward points cost must be positive');
  }
  const discountCents = Math.max(0, Math.round(Number(input.discount_cents || 0)));

  return db.transaction(async (tx) => {
    const id = await tx.insertReturningId(
      `INSERT INTO loyalty_rewards (name_fr, name_ar, description, points_cost, discount_cents, is_active)
       VALUES (?, ?, ?, ?, ?, ?)`,
      nameFr,
      nameAr,
      input.description?.trim() || null,
      pointsCost,
      discountCents,
      input.is_active === false || input.is_active === 0 ? 0 : 1
    );
    await logAudit(tx, actor, 'CREATE_LOYALTY_REWARD', 'loyalty_reward', id, {
      nameFr,
      pointsCost,
      discountCents,
    });
    const row = (await tx.get<LoyaltyReward>('SELECT * FROM loyalty_rewards WHERE id = ?', id))!;
    return normalizeRewardRow(row);
  });
}

export async function updateLoyaltyReward(
  db: DbClient,
  actor: User,
  rewardId: number,
  input: {
    name_fr?: string;
    name_ar?: string;
    description?: string | null;
    points_cost?: number;
    discount_cents?: number;
    is_active?: boolean | number;
  }
): Promise<LoyaltyReward> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<LoyaltyReward>(
      'SELECT * FROM loyalty_rewards WHERE id = ?',
      rewardId
    );
    if (!existing) throw new AppError(404, 'Loyalty reward not found');

    const nameFr = input.name_fr !== undefined ? String(input.name_fr).trim() : existing.name_fr;
    const nameAr = input.name_ar !== undefined ? String(input.name_ar).trim() : existing.name_ar;
    if (!nameFr) throw new AppError(400, 'Reward name is required');
    const pointsCost =
      input.points_cost !== undefined ? Math.floor(Number(input.points_cost)) : Number(existing.points_cost);
    if (!Number.isFinite(pointsCost) || pointsCost <= 0) {
      throw new AppError(400, 'Reward points cost must be positive');
    }
    const discountCents =
      input.discount_cents !== undefined
        ? Math.max(0, Math.round(Number(input.discount_cents)))
        : Number(existing.discount_cents);
    const isActive =
      input.is_active !== undefined ? (input.is_active ? 1 : 0) : Number(existing.is_active);

    await tx.run(
      `UPDATE loyalty_rewards
       SET name_fr = ?, name_ar = ?, description = ?, points_cost = ?, discount_cents = ?, is_active = ?, updated_at = ${tx.nowExpr()}
       WHERE id = ?`,
      nameFr,
      nameAr || nameFr,
      input.description !== undefined ? input.description?.trim() || null : existing.description,
      pointsCost,
      discountCents,
      isActive,
      rewardId
    );
    await logAudit(tx, actor, 'UPDATE_LOYALTY_REWARD', 'loyalty_reward', rewardId, {
      nameFr,
      pointsCost,
      discountCents,
      isActive,
    });
    const row = (await tx.get<LoyaltyReward>('SELECT * FROM loyalty_rewards WHERE id = ?', rewardId))!;
    return normalizeRewardRow(row);
  });
}

export async function deleteLoyaltyReward(
  db: DbClient,
  actor: User,
  rewardId: number
): Promise<{ deleted: true; id: number }> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<LoyaltyReward>(
      'SELECT * FROM loyalty_rewards WHERE id = ?',
      rewardId
    );
    if (!existing) throw new AppError(404, 'Loyalty reward not found');
    await tx.run('DELETE FROM loyalty_rewards WHERE id = ?', rewardId);
    await logAudit(tx, actor, 'DELETE_LOYALTY_REWARD', 'loyalty_reward', rewardId, {
      nameFr: existing.name_fr,
    });
    return { deleted: true, id: rewardId };
  });
}

// ============================================================================
// EMPLOYEE PAYROLL (GESTION DE LA PAIE DES EMPLOYÉS)
// ============================================================================

function parsePayrollSettings(settings: ApplicationSettings): PayrollSettingsPayload {
  const minuteRateRaw = Math.floor(Number(settings.payroll_default_minute_rate_cents ?? 0));
  const workHoursRaw = Number(settings.payroll_default_work_hours_per_day ?? 8);
  return {
    payroll_default_minute_rate_cents:
      Number.isFinite(minuteRateRaw) && minuteRateRaw >= 0 ? minuteRateRaw : 0,
    payroll_default_work_hours_per_day:
      Number.isFinite(workHoursRaw) && workHoursRaw > 0 && workHoursRaw <= 24 ? workHoursRaw : 8,
  };
}

function normalizePeriodMonth(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (/^\d{4}-\d{2}$/.test(trimmed)) return trimmed;
  return todayISO().slice(0, 7);
}

function normalizeIsoDate(raw?: string | null): string {
  const trimmed = String(raw || '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  return todayISO();
}

function normalizeLocalTimestamp(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }
  const normalized = trimmed.replace('T', ' ').replace(/Z$/i, '');
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(normalized)) {
    return `${normalized}:00`;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(normalized)) {
    return normalized.slice(0, 19);
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    throw new AppError(400, 'Invalid timestamp format', 'INVALID_TIMESTAMP');
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function parseTimestampMs(ts: string): number {
  const match = ts.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (match) {
    return new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6] || 0)
    ).getTime();
  }
  const parsed = new Date(ts).getTime();
  if (Number.isNaN(parsed)) {
    throw new AppError(400, 'Invalid timestamp value', 'INVALID_TIMESTAMP');
  }
  return parsed;
}

function computeWorkedMinutes(
  clockInAt: string,
  clockOutAt: string,
  breakMinutes = 0
): number {
  const startMs = parseTimestampMs(clockInAt);
  const endMs = parseTimestampMs(clockOutAt);
  if (endMs <= startMs) {
    throw new AppError(400, 'Clock-out time must be after clock-in time', 'INVALID_TIME_RANGE');
  }
  const rawMinutes = Math.floor((endMs - startMs) / 60000);
  const cleanBreak = Math.max(0, Math.floor(Number(breakMinutes || 0)));
  if (cleanBreak > rawMinutes) {
    throw new AppError(400, 'Break minutes cannot exceed shift duration', 'INVALID_BREAK_MINUTES');
  }
  return Math.max(0, rawMinutes - cleanBreak);
}

function normalizeAttendanceRow(row: EmployeeAttendanceRecord): EmployeeAttendanceRecord {
  return {
    ...row,
    break_minutes: Number(row.break_minutes || 0),
    worked_minutes: Number(row.worked_minutes || 0),
    minute_rate_cents_snapshot: Number(row.minute_rate_cents_snapshot || 0),
    earned_cents: Number(row.earned_cents || 0),
  };
}

function normalizeAdjustmentRow(row: EmployeePayrollAdjustment): EmployeePayrollAdjustment {
  return {
    ...row,
    amount_cents: Number(row.amount_cents || 0),
    absence_days: Number(row.absence_days || 0),
  };
}

function normalizePaymentRow(row: EmployeeSalaryPayment): EmployeeSalaryPayment {
  return {
    ...row,
    amount_cents: Number(row.amount_cents || 0),
  };
}

export async function getPayrollSettings(db: DbClient): Promise<PayrollSettingsPayload> {
  const settings = await getSettings(db);
  return parsePayrollSettings(settings);
}

export async function updatePayrollSettings(
  db: DbClient,
  actor: User,
  input: Partial<PayrollSettingsPayload>
): Promise<PayrollSettingsPayload> {
  const updates: Partial<ApplicationSettings> = {};
  if (input.payroll_default_minute_rate_cents !== undefined) {
    const val = Math.floor(Number(input.payroll_default_minute_rate_cents));
    if (!Number.isFinite(val) || val < 0) {
      throw new AppError(400, 'Default minute rate cannot be negative');
    }
    updates.payroll_default_minute_rate_cents = String(val);
  }
  if (input.payroll_default_work_hours_per_day !== undefined) {
    const val = Number(input.payroll_default_work_hours_per_day);
    if (!Number.isFinite(val) || val <= 0 || val > 24) {
      throw new AppError(400, 'Default work hours per day must be between 1 and 24');
    }
    updates.payroll_default_work_hours_per_day = String(val);
  }
  const saved = await updateSettings(db, actor, updates);
  return parsePayrollSettings(saved);
}

export async function getEmployeePayrollProfile(
  db: DbClient,
  userId: number
): Promise<EmployeePayrollProfile | null> {
  const row = await db.get<EmployeePayrollProfile>(
    'SELECT * FROM employee_payroll_profiles WHERE user_id = ?',
    userId
  );
  if (!row) return null;
  return {
    ...row,
    monthly_salary_cents: Number(row.monthly_salary_cents || 0),
    minute_rate_cents: row.minute_rate_cents === null || row.minute_rate_cents === undefined ? null : Number(row.minute_rate_cents),
    is_active: Number(row.is_active ? 1 : 0),
  };
}

export async function upsertEmployeePayrollProfile(
  db: DbClient,
  actor: User,
  userId: number,
  input: {
    pay_mode?: PayrollPayMode;
    monthly_salary_cents?: number;
    minute_rate_cents?: number | null;
    job_title?: string | null;
    is_active?: boolean | number;
    notes?: string | null;
  }
): Promise<EmployeePayrollProfile> {
  return db.transaction(async (tx) => {
    const targetUser = await tx.get<User>('SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?', userId);
    if (!targetUser) throw new AppError(404, 'Employee user account not found');

    const existing = await tx.get<EmployeePayrollProfile>(
      'SELECT * FROM employee_payroll_profiles WHERE user_id = ?',
      userId
    );
    const payMode: PayrollPayMode =
      input.pay_mode === 'per_minute' || input.pay_mode === 'monthly_fixed'
        ? input.pay_mode
        : existing?.pay_mode || 'monthly_fixed';

    const monthlySalary =
      input.monthly_salary_cents !== undefined
        ? Math.round(Number(input.monthly_salary_cents))
        : Number(existing?.monthly_salary_cents || 0);
    if (!Number.isFinite(monthlySalary) || monthlySalary < 0) {
      throw new AppError(400, 'Monthly salary cannot be negative');
    }

    let minuteRate: number | null =
      existing && existing.minute_rate_cents !== null && existing.minute_rate_cents !== undefined
        ? Number(existing.minute_rate_cents)
        : null;
    if (input.minute_rate_cents !== undefined) {
      if (input.minute_rate_cents === null || (input.minute_rate_cents as unknown) === '') {
        minuteRate = null;
      } else {
        const parsed = Math.round(Number(input.minute_rate_cents));
        if (!Number.isFinite(parsed) || parsed < 0) {
          throw new AppError(400, 'Minute rate cannot be negative');
        }
        minuteRate = parsed;
      }
    }

    const jobTitle =
      input.job_title !== undefined
        ? String(input.job_title || '').trim().slice(0, 120) || null
        : existing?.job_title ?? null;
    const notes =
      input.notes !== undefined
        ? String(input.notes || '').trim().slice(0, 500) || null
        : existing?.notes ?? null;
    const isActive =
      input.is_active !== undefined
        ? input.is_active === false || input.is_active === 0
          ? 0
          : 1
        : existing
        ? Number(existing.is_active ? 1 : 0)
        : 1;

    await tx.run(
      `INSERT INTO employee_payroll_profiles (
         user_id, pay_mode, monthly_salary_cents, minute_rate_cents, job_title, is_active, notes, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ${tx.nowExpr()})
       ON CONFLICT(user_id) DO UPDATE SET
         pay_mode = excluded.pay_mode,
         monthly_salary_cents = excluded.monthly_salary_cents,
         minute_rate_cents = excluded.minute_rate_cents,
         job_title = excluded.job_title,
         is_active = excluded.is_active,
         notes = excluded.notes,
         updated_at = ${tx.nowExpr()}`,
      userId,
      payMode,
      monthlySalary,
      minuteRate,
      jobTitle,
      isActive,
      notes
    );

    await logAudit(tx, actor, 'UPSERT_PAYROLL_PROFILE', 'employee_payroll_profile', userId, {
      username: targetUser.username,
      payMode,
      monthlySalary,
      minuteRate,
    });

    const saved = (await tx.get<EmployeePayrollProfile>(
      'SELECT * FROM employee_payroll_profiles WHERE user_id = ?',
      userId
    ))!;
    return {
      ...saved,
      monthly_salary_cents: Number(saved.monthly_salary_cents || 0),
      minute_rate_cents:
        saved.minute_rate_cents === null || saved.minute_rate_cents === undefined
          ? null
          : Number(saved.minute_rate_cents),
      is_active: Number(saved.is_active ? 1 : 0),
    };
  });
}

async function getEffectiveMinuteRateCents(
  tx: DbClient,
  userId: number
): Promise<number> {
  const [settings, profile] = await Promise.all([
    getPayrollSettings(tx),
    getEmployeePayrollProfile(tx, userId),
  ]);
  if (profile && profile.minute_rate_cents !== null && profile.minute_rate_cents !== undefined) {
    return Number(profile.minute_rate_cents);
  }
  return settings.payroll_default_minute_rate_cents;
}

export async function getMyOpenAttendance(
  db: DbClient,
  userId: number
): Promise<EmployeeAttendanceRecord | null> {
  const row = await db.get<EmployeeAttendanceRecord>(
    `SELECT a.*, u.full_name as user_name, u.username, u.role as user_role
     FROM employee_attendance a
     JOIN users u ON u.id = a.user_id
     WHERE a.user_id = ? AND a.status = 'open'`,
    userId
  );
  return row ? normalizeAttendanceRow(row) : null;
}

export async function clockInEmployee(
  db: DbClient,
  actor: User,
  input: {
    user_id?: number;
    clock_in_at?: string;
    work_date?: string;
    notes?: string | null;
  }
): Promise<EmployeeAttendanceRecord> {
  const targetUserId = input.user_id ?? actor.id;
  if (targetUserId !== actor.id && actor.role !== 'admin') {
    throw new AppError(403, 'Only administrators can clock in other employees', 'FORBIDDEN');
  }

  return db.transaction(async (tx) => {
    const targetUser = await tx.get<User>(
      'SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?',
      targetUserId
    );
    if (!targetUser) throw new AppError(404, 'Employee user account not found');

    const openShift = await tx.get<{ id: number }>(
      "SELECT id FROM employee_attendance WHERE user_id = ? AND status = 'open'",
      targetUserId
    );
    if (openShift) {
      throw new AppError(409, 'Employee already has an open shift', 'ALREADY_CLOCKED_IN');
    }

    const clockInAt = normalizeLocalTimestamp(input.clock_in_at);
    const workDate = normalizeIsoDate(input.work_date || clockInAt.slice(0, 10));
    const rateSnapshot = await getEffectiveMinuteRateCents(tx, targetUserId);

    const id = await tx.insertReturningId(
      `INSERT INTO employee_attendance (
        user_id, work_date, clock_in_at, clock_out_at, break_minutes,
        worked_minutes, minute_rate_cents_snapshot, earned_cents, status,
        notes, recorded_by_user_id, recorded_by_name_snapshot
      ) VALUES (?, ?, ?, NULL, 0, 0, ?, 0, 'open', ?, ?, ?)`,
      targetUserId,
      workDate,
      clockInAt,
      rateSnapshot,
      input.notes?.trim() || null,
      actor.id,
      actor.full_name || actor.username
    );

    await logAudit(tx, actor, 'PAYROLL_CLOCK_IN', 'employee_attendance', id, {
      employeeUserId: targetUserId,
      clockInAt,
      rateSnapshot,
    });

    const created = (await tx.get<EmployeeAttendanceRecord>(
      `SELECT a.*, u.full_name as user_name, u.username, u.role as user_role
       FROM employee_attendance a
       JOIN users u ON u.id = a.user_id
       WHERE a.id = ?`,
      id
    ))!;
    return normalizeAttendanceRow(created);
  });
}

export async function clockOutEmployee(
  db: DbClient,
  actor: User,
  attendanceId: number,
  input?: {
    clock_out_at?: string;
    break_minutes?: number;
    notes?: string | null;
  }
): Promise<EmployeeAttendanceRecord> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<EmployeeAttendanceRecord>(
      'SELECT * FROM employee_attendance WHERE id = ?',
      attendanceId
    );
    if (!existing) throw new AppError(404, 'Attendance record not found');
    if (existing.user_id !== actor.id && actor.role !== 'admin') {
      throw new AppError(403, 'Only administrators can clock out other employees', 'FORBIDDEN');
    }
    if (existing.status !== 'open') {
      throw new AppError(400, 'Attendance shift is already closed', 'SHIFT_ALREADY_CLOSED');
    }

    const clockOutAt = normalizeLocalTimestamp(input?.clock_out_at);
    const breakMinutes = Math.max(0, Math.floor(Number(input?.break_minutes ?? existing.break_minutes ?? 0)));
    const workedMinutes = computeWorkedMinutes(existing.clock_in_at, clockOutAt, breakMinutes);
    const rateSnapshot = Number(existing.minute_rate_cents_snapshot || 0);
    const earnedCents = Math.round(workedMinutes * rateSnapshot);
    const nextNotes =
      input?.notes !== undefined ? input.notes?.trim() || null : existing.notes ?? null;

    await tx.run(
      `UPDATE employee_attendance
       SET clock_out_at = ?, break_minutes = ?, worked_minutes = ?,
           earned_cents = ?, status = 'closed', notes = ?, updated_at = ${tx.nowExpr()}
       WHERE id = ?`,
      clockOutAt,
      breakMinutes,
      workedMinutes,
      earnedCents,
      nextNotes,
      attendanceId
    );

    await logAudit(tx, actor, 'PAYROLL_CLOCK_OUT', 'employee_attendance', attendanceId, {
      employeeUserId: existing.user_id,
      clockOutAt,
      workedMinutes,
      earnedCents,
    });

    const updated = (await tx.get<EmployeeAttendanceRecord>(
      `SELECT a.*, u.full_name as user_name, u.username, u.role as user_role
       FROM employee_attendance a
       JOIN users u ON u.id = a.user_id
       WHERE a.id = ?`,
      attendanceId
    ))!;
    return normalizeAttendanceRow(updated);
  });
}

export async function createManualAttendance(
  db: DbClient,
  actor: User,
  input: {
    user_id: number;
    work_date?: string;
    clock_in_at: string;
    clock_out_at: string;
    break_minutes?: number;
    minute_rate_cents?: number | null;
    notes?: string | null;
  }
): Promise<EmployeeAttendanceRecord> {
  return db.transaction(async (tx) => {
    const targetUser = await tx.get<User>(
      'SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?',
      input.user_id
    );
    if (!targetUser) throw new AppError(404, 'Employee user account not found');

    const clockInAt = normalizeLocalTimestamp(input.clock_in_at);
    const clockOutAt = normalizeLocalTimestamp(input.clock_out_at);
    const workDate = normalizeIsoDate(input.work_date || clockInAt.slice(0, 10));
    const breakMinutes = Math.max(0, Math.floor(Number(input.break_minutes || 0)));
    const workedMinutes = computeWorkedMinutes(clockInAt, clockOutAt, breakMinutes);

    const rateSnapshot =
      input.minute_rate_cents !== undefined && input.minute_rate_cents !== null
        ? Math.max(0, Math.round(Number(input.minute_rate_cents)))
        : await getEffectiveMinuteRateCents(tx, input.user_id);
    const earnedCents = Math.round(workedMinutes * rateSnapshot);

    const id = await tx.insertReturningId(
      `INSERT INTO employee_attendance (
        user_id, work_date, clock_in_at, clock_out_at, break_minutes,
        worked_minutes, minute_rate_cents_snapshot, earned_cents, status,
        notes, recorded_by_user_id, recorded_by_name_snapshot
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'closed', ?, ?, ?)`,
      input.user_id,
      workDate,
      clockInAt,
      clockOutAt,
      breakMinutes,
      workedMinutes,
      rateSnapshot,
      earnedCents,
      input.notes?.trim() || null,
      actor.id,
      actor.full_name || actor.username
    );

    await logAudit(tx, actor, 'PAYROLL_MANUAL_ATTENDANCE', 'employee_attendance', id, {
      employeeUserId: input.user_id,
      workDate,
      workedMinutes,
      earnedCents,
    });

    const created = (await tx.get<EmployeeAttendanceRecord>(
      `SELECT a.*, u.full_name as user_name, u.username, u.role as user_role
       FROM employee_attendance a
       JOIN users u ON u.id = a.user_id
       WHERE a.id = ?`,
      id
    ))!;
    return normalizeAttendanceRow(created);
  });
}

export async function updateAttendance(
  db: DbClient,
  actor: User,
  attendanceId: number,
  input: {
    work_date?: string;
    clock_in_at?: string;
    clock_out_at?: string | null;
    break_minutes?: number;
    minute_rate_cents?: number | null;
    notes?: string | null;
  }
): Promise<EmployeeAttendanceRecord> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<EmployeeAttendanceRecord>(
      'SELECT * FROM employee_attendance WHERE id = ?',
      attendanceId
    );
    if (!existing) throw new AppError(404, 'Attendance record not found');

    const clockInAt =
      input.clock_in_at !== undefined
        ? normalizeLocalTimestamp(input.clock_in_at)
        : existing.clock_in_at;
    const clockOutAt =
      input.clock_out_at === null
        ? null
        : input.clock_out_at !== undefined
        ? normalizeLocalTimestamp(input.clock_out_at)
        : existing.clock_out_at;
    const workDate =
      input.work_date !== undefined
        ? normalizeIsoDate(input.work_date)
        : clockInAt.slice(0, 10);
    const breakMinutes =
      input.break_minutes !== undefined
        ? Math.max(0, Math.floor(Number(input.break_minutes)))
        : Number(existing.break_minutes || 0);
    const rateSnapshot =
      input.minute_rate_cents !== undefined && input.minute_rate_cents !== null
        ? Math.max(0, Math.round(Number(input.minute_rate_cents)))
        : Number(existing.minute_rate_cents_snapshot || 0);

    let workedMinutes = 0;
    let earnedCents = 0;
    let status: 'open' | 'closed' = 'open';
    if (clockOutAt) {
      workedMinutes = computeWorkedMinutes(clockInAt, clockOutAt, breakMinutes);
      earnedCents = Math.round(workedMinutes * rateSnapshot);
      status = 'closed';
    }

    const nextNotes =
      input.notes !== undefined ? input.notes?.trim() || null : existing.notes ?? null;

    await tx.run(
      `UPDATE employee_attendance
       SET work_date = ?, clock_in_at = ?, clock_out_at = ?, break_minutes = ?,
           worked_minutes = ?, minute_rate_cents_snapshot = ?, earned_cents = ?,
           status = ?, notes = ?, updated_at = ${tx.nowExpr()}
       WHERE id = ?`,
      workDate,
      clockInAt,
      clockOutAt,
      breakMinutes,
      workedMinutes,
      rateSnapshot,
      earnedCents,
      status,
      nextNotes,
      attendanceId
    );

    await logAudit(tx, actor, 'PAYROLL_UPDATE_ATTENDANCE', 'employee_attendance', attendanceId, {
      workDate,
      workedMinutes,
      earnedCents,
    });

    const updated = (await tx.get<EmployeeAttendanceRecord>(
      `SELECT a.*, u.full_name as user_name, u.username, u.role as user_role
       FROM employee_attendance a
       JOIN users u ON u.id = a.user_id
       WHERE a.id = ?`,
      attendanceId
    ))!;
    return normalizeAttendanceRow(updated);
  });
}

export async function deleteAttendance(
  db: DbClient,
  actor: User,
  attendanceId: number
): Promise<{ deleted: true; id: number }> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<EmployeeAttendanceRecord>(
      'SELECT * FROM employee_attendance WHERE id = ?',
      attendanceId
    );
    if (!existing) throw new AppError(404, 'Attendance record not found');
    await tx.run('DELETE FROM employee_attendance WHERE id = ?', attendanceId);
    await logAudit(tx, actor, 'PAYROLL_DELETE_ATTENDANCE', 'employee_attendance', attendanceId, {
      employeeUserId: existing.user_id,
      workDate: existing.work_date,
    });
    return { deleted: true, id: attendanceId };
  });
}

export async function listAttendance(
  db: DbClient,
  filters?: { periodMonth?: string; userId?: number }
): Promise<EmployeeAttendanceRecord[]> {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (filters?.periodMonth) {
    conds.push('a.work_date LIKE ?');
    params.push(`${normalizePeriodMonth(filters.periodMonth)}%`);
  }
  if (filters?.userId) {
    conds.push('a.user_id = ?');
    params.push(filters.userId);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = await db.all<EmployeeAttendanceRecord>(
    `SELECT a.*, u.full_name as user_name, u.username, u.role as user_role
     FROM employee_attendance a
     JOIN users u ON u.id = a.user_id
     ${where}
     ORDER BY a.work_date DESC, a.id DESC`,
    ...params
  );
  return rows.map(normalizeAttendanceRow);
}

export async function listPayrollAdjustments(
  db: DbClient,
  filters?: { periodMonth?: string; userId?: number; entryType?: PayrollAdjustmentType }
): Promise<EmployeePayrollAdjustment[]> {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (filters?.periodMonth) {
    conds.push('adj.period_month = ?');
    params.push(normalizePeriodMonth(filters.periodMonth));
  }
  if (filters?.userId) {
    conds.push('adj.user_id = ?');
    params.push(filters.userId);
  }
  if (filters?.entryType) {
    conds.push('adj.entry_type = ?');
    params.push(filters.entryType);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = await db.all<EmployeePayrollAdjustment>(
    `SELECT adj.*, u.full_name as user_name, u.username, u.role as user_role, cb.name as cash_box_name
     FROM employee_payroll_adjustments adj
     JOIN users u ON u.id = adj.user_id
     LEFT JOIN cash_boxes cb ON cb.id = adj.cash_box_id
     ${where}
     ORDER BY adj.entry_date DESC, adj.id DESC`,
    ...params
  );
  return rows.map(normalizeAdjustmentRow);
}

export async function createPayrollAdjustment(
  db: DbClient,
  actor: User,
  input: {
    user_id: number;
    entry_type: PayrollAdjustmentType;
    entry_date?: string;
    period_month?: string;
    amount_cents?: number;
    absence_days?: number;
    cash_box_id?: number | null;
    deduct_from_cash_register?: boolean;
    notes?: string | null;
  },
  terminalCtx?: Partial<TerminalContext>
): Promise<{
  adjustment: EmployeePayrollAdjustment;
  expenseCreated: boolean;
  cashBoxUpdated: boolean;
  cashSessionUpdated: boolean;
}> {
  if (!['absence', 'advance', 'deduction'].includes(input.entry_type)) {
    throw new AppError(400, 'Invalid payroll adjustment type');
  }
  const entryDate = normalizeIsoDate(input.entry_date);
  const periodMonth = normalizePeriodMonth(input.period_month || entryDate.slice(0, 7));
  const amountCents = Math.max(0, Math.round(Number(input.amount_cents || 0)));
  const absenceDays =
    input.entry_type === 'absence'
      ? Math.max(0, Math.round(Number(input.absence_days || 1) * 100) / 100)
      : 0;

  if ((input.entry_type === 'advance' || input.entry_type === 'deduction') && amountCents <= 0) {
    throw new AppError(400, 'Amount must be greater than zero');
  }
  if (input.entry_type === 'absence' && absenceDays <= 0 && amountCents <= 0) {
    throw new AppError(400, 'Specify absence days or deduction amount');
  }

  const terminal = normalizeTerminalContext(terminalCtx);
  const cashBoxId = input.entry_type === 'advance' ? parseOptionalCashBoxId(input.cash_box_id) : null;
  const shouldDeductRegister =
    input.entry_type === 'advance' && cashBoxId === null && Boolean(input.deduct_from_cash_register);

  return db.transaction(async (tx) => {
    const targetUser = await tx.get<User>(
      'SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?',
      input.user_id
    );
    if (!targetUser) throw new AppError(404, 'Employee user account not found');

    let expenseId: number | null = null;
    let cashSessionId: number | null = null;
    let cashBoxUpdated = false;
    let cashSessionUpdated = false;

    if (input.entry_type === 'advance' && (cashBoxId !== null || shouldDeductRegister)) {
      const desc = `Avance salaire / سلفة راتب: ${targetUser.full_name} (${periodMonth})${input.notes?.trim() ? ` - ${input.notes.trim()}` : ''}`;

      if (cashBoxId !== null) {
        expenseId = await tx.insertReturningId(
          `INSERT INTO expenses (category, amount_cents, description, expense_date, user_id, cash_session_id, cash_box_id, supplier_payment_id)
           VALUES ('salaries', ?, ?, ?, ?, NULL, ?, NULL)`,
          amountCents,
          desc,
          entryDate,
          actor.id,
          cashBoxId
        );
        await recordCashBoxTransaction(tx, actor, {
          cashBoxId,
          txType: 'expense_payment',
          direction: 'out',
          amountCents,
          sourceType: 'expense',
          sourceId: expenseId,
          sourceLabel: desc,
          notes: input.notes?.trim() || desc,
        });
        cashBoxUpdated = true;
      } else {
        const activeSession = await getActiveCashSession(tx, terminal.terminalId);
        if (!activeSession) {
          throw new AppError(400, 'No open cash register session found on this terminal', 'NO_OPEN_CASH_SESSION');
        }
        cashSessionId = activeSession.id;
        expenseId = await tx.insertReturningId(
          `INSERT INTO expenses (category, amount_cents, description, expense_date, user_id, cash_session_id, cash_box_id, supplier_payment_id)
           VALUES ('salaries', ?, ?, ?, ?, ?, NULL, NULL)`,
          amountCents,
          desc,
          entryDate,
          actor.id,
          activeSession.id
        );
        const nextExp = activeSession.cash_expenses_cents + amountCents;
        const nextExpected = computeExpectedCash({
          ...activeSession,
          cash_expenses_cents: nextExp,
        });
        await tx.run(
          'UPDATE cash_sessions SET cash_expenses_cents = ?, expected_cash_cents = ? WHERE id = ?',
          nextExp,
          nextExpected,
          activeSession.id
        );
        await tx.run(
          `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
           VALUES (?, 'expense', ?, 'expense', ?, ?, ?)`,
          activeSession.id,
          -amountCents,
          expenseId,
          actor.id,
          desc
        );
        cashSessionUpdated = true;
      }
    }

    const adjId = await tx.insertReturningId(
      `INSERT INTO employee_payroll_adjustments (
        user_id, period_month, entry_type, entry_date, amount_cents, absence_days,
        cash_box_id, cash_session_id, expense_id, notes,
        recorded_by_user_id, recorded_by_name_snapshot
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.user_id,
      periodMonth,
      input.entry_type,
      entryDate,
      amountCents,
      absenceDays,
      cashBoxId,
      cashSessionId,
      expenseId,
      input.notes?.trim() || null,
      actor.id,
      actor.full_name || actor.username
    );

    await logAudit(tx, actor, 'PAYROLL_ADJUSTMENT', 'employee_payroll_adjustment', adjId, {
      employeeUserId: input.user_id,
      entryType: input.entry_type,
      periodMonth,
      amountCents,
      absenceDays,
      expenseId,
      cashBoxId,
    });

    const row = (await tx.get<EmployeePayrollAdjustment>(
      `SELECT adj.*, u.full_name as user_name, u.username, u.role as user_role, cb.name as cash_box_name
       FROM employee_payroll_adjustments adj
       JOIN users u ON u.id = adj.user_id
       LEFT JOIN cash_boxes cb ON cb.id = adj.cash_box_id
       WHERE adj.id = ?`,
      adjId
    ))!;
    return {
      adjustment: normalizeAdjustmentRow(row),
      expenseCreated: expenseId !== null,
      cashBoxUpdated,
      cashSessionUpdated,
    };
  });
}

export async function deletePayrollAdjustment(
  db: DbClient,
  actor: User,
  adjustmentId: number
): Promise<{ deleted: true; id: number }> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<EmployeePayrollAdjustment>(
      'SELECT * FROM employee_payroll_adjustments WHERE id = ?',
      adjustmentId
    );
    if (!existing) throw new AppError(404, 'Payroll adjustment not found');
    if (existing.expense_id) {
      throw new AppError(
        400,
        'Cannot delete an advance that has already been disbursed from a cash box or register',
        'LINKED_TO_EXPENSE'
      );
    }
    await tx.run('DELETE FROM employee_payroll_adjustments WHERE id = ?', adjustmentId);
    await logAudit(tx, actor, 'PAYROLL_DELETE_ADJUSTMENT', 'employee_payroll_adjustment', adjustmentId, {
      employeeUserId: existing.user_id,
      entryType: existing.entry_type,
      amountCents: existing.amount_cents,
    });
    return { deleted: true, id: adjustmentId };
  });
}

export async function listSalaryPayments(
  db: DbClient,
  filters?: { periodMonth?: string; userId?: number }
): Promise<EmployeeSalaryPayment[]> {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (filters?.periodMonth) {
    conds.push('p.period_month = ?');
    params.push(normalizePeriodMonth(filters.periodMonth));
  }
  if (filters?.userId) {
    conds.push('p.user_id = ?');
    params.push(filters.userId);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = await db.all<EmployeeSalaryPayment>(
    `SELECT p.*, u.username, u.role as user_role
     FROM employee_salary_payments p
     LEFT JOIN users u ON u.id = p.user_id
     ${where}
     ORDER BY p.payment_date DESC, p.id DESC`,
    ...params
  );
  return rows.map(normalizePaymentRow);
}

export async function recordSalaryPayment(
  db: DbClient,
  actor: User,
  input: {
    user_id: number;
    period_month?: string;
    payment_date?: string;
    amount_cents: number;
    payment_kind?: PayrollPaymentKind;
    payment_source?: PayrollPaymentSource;
    cash_box_id?: number | null;
    notes?: string | null;
  },
  terminalCtx?: Partial<TerminalContext>
): Promise<{
  payment: EmployeeSalaryPayment;
  expenseId: number;
  cashBoxUpdated: boolean;
  cashSessionUpdated: boolean;
}> {
  const amountCents = Math.round(Number(input.amount_cents));
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    throw new AppError(400, 'Payment amount must be greater than zero', 'INVALID_AMOUNT');
  }
  const paymentDate = normalizeIsoDate(input.payment_date);
  const periodMonth = normalizePeriodMonth(input.period_month || paymentDate.slice(0, 7));
  const cashBoxId = parseOptionalCashBoxId(input.cash_box_id);
  const paymentSource: PayrollPaymentSource =
    input.payment_source === 'cash_register' && cashBoxId === null ? 'cash_register' : 'cash_box';
  if (paymentSource === 'cash_box' && cashBoxId === null) {
    throw new AppError(400, 'Select a cash box to pay this salary from', 'CASH_BOX_REQUIRED');
  }

  const terminal = normalizeTerminalContext(terminalCtx);

  return db.transaction(async (tx) => {
    const targetUser = await tx.get<User>(
      'SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?',
      input.user_id
    );
    if (!targetUser) throw new AppError(404, 'Employee user account not found');

    const kind: PayrollPaymentKind =
      input.payment_kind === 'full' || input.payment_kind === 'partial'
        ? input.payment_kind
        : 'partial';
    const kindLabel = kind === 'full' ? 'Paiement complet / كامل' : 'Paiement partiel / جزئي';
    const desc = `Salaire / راتب: ${targetUser.full_name} (${periodMonth} · ${kindLabel})${input.notes?.trim() ? ` - ${input.notes.trim()}` : ''}`;

    let expenseId: number;
    let cashBoxNameSnapshot: string | null = null;
    let cashSessionId: number | null = null;
    let cashBoxUpdated = false;
    let cashSessionUpdated = false;

    if (paymentSource === 'cash_box' && cashBoxId !== null) {
      expenseId = await tx.insertReturningId(
        `INSERT INTO expenses (category, amount_cents, description, expense_date, user_id, cash_session_id, cash_box_id, supplier_payment_id)
         VALUES ('salaries', ?, ?, ?, ?, NULL, ?, NULL)`,
        amountCents,
        desc,
        paymentDate,
        actor.id,
        cashBoxId
      );
      const txRes = await recordCashBoxTransaction(tx, actor, {
        cashBoxId,
        txType: 'expense_payment',
        direction: 'out',
        amountCents,
        sourceType: 'expense',
        sourceId: expenseId,
        sourceLabel: desc,
        notes: input.notes?.trim() || desc,
      });
      cashBoxNameSnapshot = txRes.box.name;
      cashBoxUpdated = true;
    } else {
      const activeSession = await getActiveCashSession(tx, terminal.terminalId);
      if (!activeSession) {
        throw new AppError(400, 'No open cash register session found on this terminal', 'NO_OPEN_CASH_SESSION');
      }
      cashSessionId = activeSession.id;
      expenseId = await tx.insertReturningId(
        `INSERT INTO expenses (category, amount_cents, description, expense_date, user_id, cash_session_id, cash_box_id, supplier_payment_id)
         VALUES ('salaries', ?, ?, ?, ?, ?, NULL, NULL)`,
        amountCents,
        desc,
        paymentDate,
        actor.id,
        activeSession.id
      );
      const nextExp = activeSession.cash_expenses_cents + amountCents;
      const nextExpected = computeExpectedCash({
        ...activeSession,
        cash_expenses_cents: nextExp,
      });
      await tx.run(
        'UPDATE cash_sessions SET cash_expenses_cents = ?, expected_cash_cents = ? WHERE id = ?',
        nextExp,
        nextExpected,
        activeSession.id
      );
      await tx.run(
        `INSERT INTO cash_movements (cash_session_id, movement_type, amount_cents, reference_type, reference_id, user_id, notes)
         VALUES (?, 'expense', ?, 'expense', ?, ?, ?)`,
        activeSession.id,
        -amountCents,
        expenseId,
        actor.id,
        desc
      );
      cashSessionUpdated = true;
    }

    const paymentId = await tx.insertReturningId(
      `INSERT INTO employee_salary_payments (
        user_id, user_name_snapshot, period_month, payment_date, amount_cents,
        payment_kind, payment_source, cash_box_id, cash_box_name_snapshot,
        cash_session_id, expense_id, notes, paid_by_user_id, paid_by_name_snapshot
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.user_id,
      targetUser.full_name,
      periodMonth,
      paymentDate,
      amountCents,
      kind,
      paymentSource,
      cashBoxId,
      cashBoxNameSnapshot,
      cashSessionId,
      expenseId,
      input.notes?.trim() || null,
      actor.id,
      actor.full_name || actor.username
    );

    await logAudit(tx, actor, 'PAYROLL_SALARY_PAYMENT', 'employee_salary_payment', paymentId, {
      employeeUserId: input.user_id,
      periodMonth,
      amountCents,
      paymentKind: kind,
      paymentSource,
      cashBoxId,
      expenseId,
    });

    const row = (await tx.get<EmployeeSalaryPayment>(
      `SELECT p.*, u.username, u.role as user_role
       FROM employee_salary_payments p
       LEFT JOIN users u ON u.id = p.user_id
       WHERE p.id = ?`,
      paymentId
    ))!;

    return {
      payment: normalizePaymentRow(row),
      expenseId,
      cashBoxUpdated,
      cashSessionUpdated,
    };
  });
}

function buildEmployeeSummaryRow(
  u: User,
  profile: EmployeePayrollProfile | undefined,
  settings: PayrollSettingsPayload,
  periodMonth: string,
  attStats: { shifts_count: number; worked_minutes: number; earned_cents: number },
  openShift: EmployeeAttendanceRecord | null,
  adjStats: {
    absence_days: number;
    absence_deductions_cents: number;
    advances_cents: number;
    deductions_cents: number;
  },
  paidCents: number
): EmployeePayrollSummaryRow {
  const payMode: PayrollPayMode = profile?.pay_mode || 'monthly_fixed';
  const monthlySalaryCents = Number(profile?.monthly_salary_cents || 0);
  const minuteRateCents =
    profile && profile.minute_rate_cents !== null && profile.minute_rate_cents !== undefined
      ? Number(profile.minute_rate_cents)
      : null;
  const effectiveMinuteRateCents =
    minuteRateCents !== null ? minuteRateCents : settings.payroll_default_minute_rate_cents;

  const baseEarnedCents =
    payMode === 'per_minute' ? Number(attStats.earned_cents || 0) : monthlySalaryCents;
  const absenceDeductions = Number(adjStats.absence_deductions_cents || 0);
  const advances = Number(adjStats.advances_cents || 0);
  const deductions = Number(adjStats.deductions_cents || 0);
  const netSalaryCents = Math.max(0, baseEarnedCents - absenceDeductions - deductions);
  const netPayableCents = netSalaryCents - advances;
  const remainingDueCents = Math.max(0, netPayableCents - paidCents);
  const overpaidCents = Math.max(0, paidCents - Math.max(0, netPayableCents));

  return {
    user_id: u.id,
    username: u.username,
    full_name: u.full_name,
    role: u.role,
    user_is_active: Number(u.is_active ? 1 : 0),
    pay_mode: payMode,
    monthly_salary_cents: monthlySalaryCents,
    minute_rate_cents: minuteRateCents,
    effective_minute_rate_cents: effectiveMinuteRateCents,
    job_title: profile?.job_title ?? null,
    profile_is_active: profile ? Number(profile.is_active ? 1 : 0) : 1,
    notes: profile?.notes ?? null,
    period_month: periodMonth,
    shifts_count: Number(attStats.shifts_count || 0),
    open_shift: openShift,
    worked_minutes: Number(attStats.worked_minutes || 0),
    base_earned_cents: baseEarnedCents,
    absence_days: Number(adjStats.absence_days || 0),
    absence_deductions_cents: absenceDeductions,
    advances_cents: advances,
    deductions_cents: deductions,
    net_salary_cents: netSalaryCents,
    net_payable_cents: netPayableCents,
    paid_cents: paidCents,
    remaining_due_cents: remainingDueCents,
    overpaid_cents: overpaidCents,
  };
}

export async function getPayrollOverview(
  db: DbClient,
  rawPeriodMonth?: string
): Promise<PayrollOverviewResponse> {
  const periodMonth = normalizePeriodMonth(rawPeriodMonth);
  const [settings, users, profiles, closedAttRows, openAttRows, adjRows, payRows] =
    await Promise.all([
      getPayrollSettings(db),
      listUsers(db),
      db.all<EmployeePayrollProfile>('SELECT * FROM employee_payroll_profiles'),
      db.all<{
        user_id: number;
        shifts_count: number;
        worked_minutes: number;
        earned_cents: number;
      }>(
        `SELECT user_id,
                COUNT(*) as shifts_count,
                COALESCE(SUM(worked_minutes), 0) as worked_minutes,
                COALESCE(SUM(earned_cents), 0) as earned_cents
         FROM employee_attendance
         WHERE status = 'closed' AND work_date LIKE ?
         GROUP BY user_id`,
        `${periodMonth}%`
      ),
      db.all<EmployeeAttendanceRecord>(
        `SELECT a.*, u.full_name as user_name, u.username, u.role as user_role
         FROM employee_attendance a
         JOIN users u ON u.id = a.user_id
         WHERE a.status = 'open'`
      ),
      db.all<{
        user_id: number;
        entry_type: PayrollAdjustmentType;
        total_amount_cents: number;
        total_absence_days: number;
      }>(
        `SELECT user_id, entry_type,
                COALESCE(SUM(amount_cents), 0) as total_amount_cents,
                COALESCE(SUM(absence_days), 0) as total_absence_days
         FROM employee_payroll_adjustments
         WHERE period_month = ?
         GROUP BY user_id, entry_type`,
        periodMonth
      ),
      db.all<{ user_id: number; total_paid_cents: number }>(
        `SELECT user_id, COALESCE(SUM(amount_cents), 0) as total_paid_cents
         FROM employee_salary_payments
         WHERE period_month = ?
         GROUP BY user_id`,
        periodMonth
      ),
    ]);

  const profileMap = new Map<number, EmployeePayrollProfile>();
  for (const p of profiles) profileMap.set(p.user_id, p);

  const attMap = new Map<number, { shifts_count: number; worked_minutes: number; earned_cents: number }>();
  for (const a of closedAttRows) {
    attMap.set(a.user_id, {
      shifts_count: Number(a.shifts_count || 0),
      worked_minutes: Number(a.worked_minutes || 0),
      earned_cents: Number(a.earned_cents || 0),
    });
  }

  const openMap = new Map<number, EmployeeAttendanceRecord>();
  for (const o of openAttRows) openMap.set(o.user_id, normalizeAttendanceRow(o));

  const adjMap = new Map<
    number,
    {
      absence_days: number;
      absence_deductions_cents: number;
      advances_cents: number;
      deductions_cents: number;
    }
  >();
  for (const r of adjRows) {
    const cur = adjMap.get(r.user_id) || {
      absence_days: 0,
      absence_deductions_cents: 0,
      advances_cents: 0,
      deductions_cents: 0,
    };
    if (r.entry_type === 'absence') {
      cur.absence_days += Number(r.total_absence_days || 0);
      cur.absence_deductions_cents += Number(r.total_amount_cents || 0);
    } else if (r.entry_type === 'advance') {
      cur.advances_cents += Number(r.total_amount_cents || 0);
    } else if (r.entry_type === 'deduction') {
      cur.deductions_cents += Number(r.total_amount_cents || 0);
    }
    adjMap.set(r.user_id, cur);
  }

  const payMap = new Map<number, number>();
  for (const p of payRows) payMap.set(p.user_id, Number(p.total_paid_cents || 0));

  const employees = users.map((u) =>
    buildEmployeeSummaryRow(
      u,
      profileMap.get(u.id),
      settings,
      periodMonth,
      attMap.get(u.id) || { shifts_count: 0, worked_minutes: 0, earned_cents: 0 },
      openMap.get(u.id) || null,
      adjMap.get(u.id) || {
        absence_days: 0,
        absence_deductions_cents: 0,
        advances_cents: 0,
        deductions_cents: 0,
      },
      payMap.get(u.id) || 0
    )
  );

  const totals = {
    employees_count: employees.length,
    total_worked_minutes: employees.reduce((s, e) => s + e.worked_minutes, 0),
    total_base_earned_cents: employees.reduce((s, e) => s + e.base_earned_cents, 0),
    total_absence_days: employees.reduce((s, e) => s + e.absence_days, 0),
    total_absence_deductions_cents: employees.reduce((s, e) => s + e.absence_deductions_cents, 0),
    total_advances_cents: employees.reduce((s, e) => s + e.advances_cents, 0),
    total_deductions_cents: employees.reduce((s, e) => s + e.deductions_cents, 0),
    total_net_salary_cents: employees.reduce((s, e) => s + e.net_salary_cents, 0),
    total_paid_cents: employees.reduce((s, e) => s + e.paid_cents, 0),
    total_remaining_due_cents: employees.reduce((s, e) => s + e.remaining_due_cents, 0),
  };

  return { period_month: periodMonth, settings, totals, employees };
}

export async function getEmployeeMonthlyReport(
  db: DbClient,
  userId: number,
  rawPeriodMonth?: string
): Promise<EmployeeMonthlyReportResponse> {
  const periodMonth = normalizePeriodMonth(rawPeriodMonth);
  const overview = await getPayrollOverview(db, periodMonth);
  const summary = overview.employees.find((e) => e.user_id === userId);
  if (!summary) throw new AppError(404, 'Employee user account not found');

  const [attendance, adjustments, payments] = await Promise.all([
    listAttendance(db, { periodMonth, userId }),
    listPayrollAdjustments(db, { periodMonth, userId }),
    listSalaryPayments(db, { periodMonth, userId }),
  ]);

  return {
    period_month: periodMonth,
    settings: overview.settings,
    summary,
    attendance,
    adjustments,
    payments,
  };
}

// ============================================================================
// PRODUCT DISCOUNTS & PROMOTIONS
// ============================================================================

export interface ProductDiscountInput {
  product_id: number;
  name?: string | null;
  discount_type: DiscountType;
  discount_value: number;
  starts_at: string;
  ends_at?: string | null;
  max_quantity?: number | null;
  is_active?: boolean | number;
  notes?: string | null;
}

function normalizeDiscountTimestamp(raw: unknown, fieldName: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) throw new AppError(400, `${fieldName} is required`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s;
  }
  const normalized = s.replace(' ', 'T');
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(400, `Invalid ${fieldName} timestamp`);
  }
  // Keep local datetime-local format YYYY-MM-DDTHH:mm if given without timezone, or preserve ISO
  return normalized.length === 16 ? `${normalized}:00` : normalized;
}

function enrichDiscountRow(row: ProductDiscount, nowMs = Date.now()): ProductDiscount {
  const normalUnitPrice = Number(row.unit_selling_price_cents ?? 0);
  const discountType: DiscountType =
    row.discount_type === 'fixed_amount' ? 'fixed_amount' : 'percentage';
  const discountValue = Number(row.discount_value || 0);
  const maxQuantity =
    row.max_quantity !== null && row.max_quantity !== undefined && Number(row.max_quantity) > 0
      ? Number(row.max_quantity)
      : null;
  const usedQuantity = Math.max(0, Number(row.used_quantity || 0));
  const remainingQuantity =
    maxQuantity !== null ? Math.max(0, Math.round((maxQuantity - usedQuantity) * 1000) / 1000) : null;
  const normalized: ProductDiscount = {
    ...row,
    id: Number(row.id),
    product_id: Number(row.product_id),
    discount_type: discountType,
    discount_value: discountValue,
    max_quantity: maxQuantity,
    used_quantity: usedQuantity,
    remaining_quantity: remainingQuantity,
    is_active: Number(row.is_active) === 1 ? 1 : 0,
    unit_selling_price_cents: normalUnitPrice,
    stock_qty: row.stock_qty !== undefined ? Number(row.stock_qty) : undefined,
  };
  const { discountedUnitPriceCents } = computeDiscountedUnitPriceCents(normalUnitPrice, normalized);
  normalized.discounted_unit_price_cents = discountedUnitPriceCents;
  normalized.status = getProductDiscountStatus(normalized, nowMs) as DiscountStatus;
  return normalized;
}

async function getProductDiscountById(db: DbClient, id: number): Promise<ProductDiscount | null> {
  const row = await db.get<ProductDiscount>(
    `SELECT d.*, p.name_fr as product_name_fr, p.name_ar as product_name_ar,
            p.unit_barcode, p.unit_selling_price_cents, p.stock_qty
     FROM product_discounts d
     JOIN products p ON p.id = d.product_id
     WHERE d.id = ?`,
    id
  );
  return row ? enrichDiscountRow(row) : null;
}

export async function listProductDiscounts(
  db: DbClient,
  filters?: { search?: string; status?: DiscountStatus | 'all'; productId?: number }
): Promise<ProductDiscount[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters?.productId && Number.isInteger(filters.productId) && filters.productId > 0) {
    where.push('d.product_id = ?');
    params.push(filters.productId);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await db.all<ProductDiscount>(
    `SELECT d.*, p.name_fr as product_name_fr, p.name_ar as product_name_ar,
            p.unit_barcode, p.unit_selling_price_cents, p.stock_qty
     FROM product_discounts d
     JOIN products p ON p.id = d.product_id
     ${whereSql}
     ORDER BY d.id DESC`,
    ...params
  );
  const nowMs = Date.now();
  let enriched = rows.map((r) => enrichDiscountRow(r, nowMs));
  if (filters?.status && filters.status !== 'all') {
    enriched = enriched.filter((d) => d.status === filters.status);
  }
  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    enriched = enriched.filter((d) => {
      return (
        (d.name || '').toLowerCase().includes(q) ||
        (d.product_name_fr || '').toLowerCase().includes(q) ||
        (d.product_name_ar || '').toLowerCase().includes(q) ||
        (d.unit_barcode || '').toLowerCase().includes(q) ||
        (d.notes || '').toLowerCase().includes(q)
      );
    });
  }
  return enriched;
}

function validateDiscountFields(input: ProductDiscountInput, normalUnitPriceCents: number) {
  const discountType: DiscountType =
    input.discount_type === 'fixed_amount' ? 'fixed_amount' : input.discount_type === 'percentage' ? 'percentage' : (() => {
      throw new AppError(400, 'Discount type must be percentage or fixed_amount');
    })();
  const discountValue = Number(input.discount_value);
  if (!Number.isFinite(discountValue) || discountValue <= 0) {
    throw new AppError(400, 'Discount value must be greater than 0');
  }
  if (discountType === 'percentage' && discountValue > 100) {
    throw new AppError(400, 'Percentage discount cannot exceed 100%');
  }
  if (discountType === 'fixed_amount' && discountValue > normalUnitPriceCents) {
    throw new AppError(400, 'Fixed discount amount cannot exceed product unit selling price');
  }
  const startsAt = normalizeDiscountTimestamp(input.starts_at, 'Start date');
  const endsAt =
    input.ends_at !== undefined && input.ends_at !== null && String(input.ends_at).trim() !== ''
      ? normalizeDiscountTimestamp(input.ends_at, 'End date')
      : null;
  if (endsAt) {
    const sMs = new Date(startsAt.length === 10 ? `${startsAt}T00:00:00` : startsAt).getTime();
    const eMs = new Date(endsAt.length === 10 ? `${endsAt}T00:00:00` : endsAt).getTime();
    if (eMs <= sMs) {
      throw new AppError(400, 'End date must be after start date');
    }
  }
  let maxQuantity: number | null = null;
  if (input.max_quantity !== undefined && input.max_quantity !== null && String(input.max_quantity).trim() !== '') {
    const mq = Number(input.max_quantity);
    if (!Number.isFinite(mq) || mq < 0) {
      throw new AppError(400, 'Max quantity must be 0 (unlimited) or a positive number');
    }
    maxQuantity = mq > 0 ? roundQty(mq) : null;
  }
  const cleanName = input.name?.trim().slice(0, 120) || null;
  const cleanNotes = input.notes?.trim().slice(0, 400) || null;
  const isActive = input.is_active === undefined ? 1 : input.is_active ? 1 : 0;

  return {
    discountType,
    discountValue: discountType === 'fixed_amount' ? Math.round(discountValue) : Math.round(discountValue * 100) / 100,
    startsAt,
    endsAt,
    maxQuantity,
    cleanName,
    cleanNotes,
    isActive,
  };
}

function parseDiscountBoundaryMs(ts: string): number {
  return new Date(ts.length === 10 ? `${ts}T00:00:00` : ts).getTime();
}

function isDiscountExhausted(row: Pick<ProductDiscount, 'max_quantity' | 'used_quantity'>): boolean {
  return row.max_quantity !== null && row.max_quantity !== undefined && Number(row.used_quantity || 0) >= Number(row.max_quantity);
}

async function assertNoOverlappingActiveDiscount(
  db: DbClient,
  productId: number,
  startsAt: string,
  endsAt: string | null,
  excludeId?: number
): Promise<void> {
  const newStart = parseDiscountBoundaryMs(startsAt);
  const newEnd = endsAt ? parseDiscountBoundaryMs(endsAt) : Number.POSITIVE_INFINITY;
  const rows = await db.all<ProductDiscount>(
    `SELECT id, starts_at, ends_at, max_quantity, used_quantity, is_active
     FROM product_discounts
     WHERE product_id = ? AND is_active = 1${excludeId ? ' AND id != ?' : ''}`,
    ...(excludeId ? [productId, excludeId] : [productId])
  );
  for (const row of rows) {
    if (isDiscountExhausted(row)) continue;
    const existingStart = parseDiscountBoundaryMs(row.starts_at);
    const existingEnd = row.ends_at ? parseDiscountBoundaryMs(row.ends_at) : Number.POSITIVE_INFINITY;
    if (newStart < existingEnd && existingStart < newEnd) {
      throw new AppError(
        409,
        'An active overlapping discount already exists for this product',
        'DISCOUNT_OVERLAP'
      );
    }
  }
}

export async function createProductDiscount(
  db: DbClient,
  actor: User,
  input: ProductDiscountInput
): Promise<ProductDiscount> {
  const productId = Number(input.product_id);
  if (!Number.isInteger(productId) || productId <= 0) {
    throw new AppError(400, 'Valid product is required');
  }

  return db.transaction(async (tx) => {
    const product = await tx.get<Product>('SELECT * FROM products WHERE id = ?', productId);
    if (!product) {
      throw new AppError(404, 'Product not found');
    }
    const v = validateDiscountFields(input, Number(product.unit_selling_price_cents));

    if (v.isActive === 1) {
      await assertNoOverlappingActiveDiscount(tx, productId, v.startsAt, v.endsAt);
    }

    const id = await tx.insertReturningId(
      `INSERT INTO product_discounts (
        product_id, name, discount_type, discount_value, starts_at, ends_at,
        max_quantity, used_quantity, is_active, notes,
        created_by_user_id, created_by_name_snapshot
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      productId,
      v.cleanName,
      v.discountType,
      v.discountValue,
      v.startsAt,
      v.endsAt,
      v.maxQuantity,
      v.isActive,
      v.cleanNotes,
      actor.id,
      actor.full_name
    );

    await logAudit(tx, actor, 'CREATE_PRODUCT_DISCOUNT', 'product_discount', id, {
      productId,
      discountType: v.discountType,
      discountValue: v.discountValue,
      startsAt: v.startsAt,
      endsAt: v.endsAt,
      maxQuantity: v.maxQuantity,
    });

    return (await getProductDiscountById(tx, id))!;
  });
}

export async function updateProductDiscount(
  db: DbClient,
  actor: User,
  id: number,
  input: Partial<ProductDiscountInput> & { reset_used_quantity?: boolean }
): Promise<ProductDiscount> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<ProductDiscount>('SELECT * FROM product_discounts WHERE id = ?', id);
    if (!existing) throw new AppError(404, 'Discount not found');
    const productId = input.product_id !== undefined ? Number(input.product_id) : Number(existing.product_id);
    const product = await tx.get<Product>('SELECT * FROM products WHERE id = ?', productId);
    if (!product) throw new AppError(404, 'Product not found');

    const merged: ProductDiscountInput = {
      product_id: productId,
      name: input.name !== undefined ? input.name : existing.name,
      discount_type: input.discount_type ?? existing.discount_type,
      discount_value: input.discount_value !== undefined ? input.discount_value : existing.discount_value,
      starts_at: input.starts_at ?? existing.starts_at,
      ends_at: input.ends_at !== undefined ? input.ends_at : existing.ends_at,
      max_quantity: input.max_quantity !== undefined ? input.max_quantity : existing.max_quantity,
      is_active: input.is_active !== undefined ? input.is_active : existing.is_active,
      notes: input.notes !== undefined ? input.notes : existing.notes,
    };
    const v = validateDiscountFields(merged, Number(product.unit_selling_price_cents));
    const usedQty = input.reset_used_quantity ? 0 : Number(existing.used_quantity || 0);

    if (v.isActive === 1 && !isDiscountExhausted({ max_quantity: v.maxQuantity, used_quantity: usedQty })) {
      await assertNoOverlappingActiveDiscount(tx, productId, v.startsAt, v.endsAt, id);
    }

    await tx.run(
      `UPDATE product_discounts
       SET product_id = ?, name = ?, discount_type = ?, discount_value = ?,
           starts_at = ?, ends_at = ?, max_quantity = ?, used_quantity = ?,
           is_active = ?, notes = ?, updated_at = ${tx.nowExpr()}
       WHERE id = ?`,
      productId,
      v.cleanName,
      v.discountType,
      v.discountValue,
      v.startsAt,
      v.endsAt,
      v.maxQuantity,
      usedQty,
      v.isActive,
      v.cleanNotes,
      id
    );

    await logAudit(tx, actor, 'UPDATE_PRODUCT_DISCOUNT', 'product_discount', id, {
      productId,
      discountType: v.discountType,
      discountValue: v.discountValue,
      startsAt: v.startsAt,
      endsAt: v.endsAt,
      maxQuantity: v.maxQuantity,
      resetUsedQuantity: Boolean(input.reset_used_quantity),
    });

    return (await getProductDiscountById(tx, id))!;
  });
}

export async function toggleProductDiscount(
  db: DbClient,
  actor: User,
  id: number,
  isActive?: boolean
): Promise<ProductDiscount> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<ProductDiscount>('SELECT * FROM product_discounts WHERE id = ?', id);
    if (!existing) throw new AppError(404, 'Discount not found');
    const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : Number(existing.is_active) === 1 ? 0 : 1;
    if (nextActive === 1 && !isDiscountExhausted(existing)) {
      await assertNoOverlappingActiveDiscount(
        tx,
        Number(existing.product_id),
        existing.starts_at,
        existing.ends_at,
        id
      );
    }
    await tx.run(
      `UPDATE product_discounts SET is_active = ?, updated_at = ${tx.nowExpr()} WHERE id = ?`,
      nextActive,
      id
    );
    await logAudit(tx, actor, 'TOGGLE_PRODUCT_DISCOUNT', 'product_discount', id, {
      isActive: nextActive,
    });
    return (await getProductDiscountById(tx, id))!;
  });
}

export async function deleteProductDiscount(
  db: DbClient,
  actor: User,
  id: number
): Promise<{ deleted: true; id: number }> {
  const existing = await db.get<ProductDiscount>('SELECT * FROM product_discounts WHERE id = ?', id);
  if (!existing) throw new AppError(404, 'Discount not found');
  await db.run('DELETE FROM product_discounts WHERE id = ?', id);
  await logAudit(db, actor, 'DELETE_PRODUCT_DISCOUNT', 'product_discount', id, {
    productId: existing.product_id,
    name: existing.name,
  });
  return { deleted: true, id };
}
