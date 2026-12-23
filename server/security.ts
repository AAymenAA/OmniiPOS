import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PermissionKey, User, UserRole } from '../src/types/omnipos.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
let persistedSecret: string | null = null;

export function initPersistentSessionSecret(dbPath: string): void {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    persistedSecret = envSecret;
    return;
  }
  if (!dbPath || dbPath === ':memory:') {
    return;
  }
  try {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
    const secretPath = path.join(dir, 'session-secret.key');
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) {
        persistedSecret = existing;
        return;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600 });
    persistedSecret = generated;
  } catch {
    // Fall back to ephemeral in-memory secret if filesystem is not writable
  }
}

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  return persistedSecret || EPHEMERAL_SECRET;
}

export const ROLE_PERMISSIONS: Record<UserRole, PermissionKey[]> = {
  admin: [
    'dashboard.view',
    'pos.sell',
    'invoices.view',
    'invoices.reprint',
    'products.view',
    'products.manage',
    'products.edit_price',
    'inventory.view',
    'inventory.adjust',
    'returns.create',
    'returns.view',
    'suppliers.view',
    'suppliers.manage',
    'purchases.view',
    'purchases.create',
    'expenses.view',
    'expenses.manage',
    'cash.manage',
    'cash.close',
    'cash.history',
    'reports.view',
    'reports.export',
    'users.manage',
    'settings.manage',
    'backup.manage',
    'audit.view',
  ],
  manager: [
    'pos.sell',
    'invoices.view',
    'invoices.reprint',
    'products.view',
    'products.manage',
    'products.edit_price',
    'inventory.view',
    'inventory.adjust',
    'returns.create',
    'returns.view',
    'suppliers.view',
    'suppliers.manage',
    'purchases.view',
    'purchases.create',
    'expenses.view',
    'expenses.manage',
    'cash.manage',
    'reports.view',
    'reports.export',
    'audit.view',
  ],
  cashier: [
    'pos.sell',
    'invoices.view',
    'invoices.reprint',
    'products.view',
    'returns.create',
    'returns.view',
    'cash.manage',
  ],
  inventory_manager: [
    'products.view',
    'products.manage',
    'products.edit_price',
    'inventory.view',
    'inventory.adjust',
    'suppliers.view',
    'suppliers.manage',
    'purchases.view',
    'purchases.create',
    'reports.view',
    'reports.export',
  ],
};

export const ALL_PERMISSION_KEYS: readonly PermissionKey[] = ROLE_PERMISSIONS.admin;
const VALID_PERMISSION_SET = new Set<string>(ALL_PERMISSION_KEYS);

export function parseCustomPermissions(raw: unknown): PermissionKey[] | null {
  if (raw === null || raw === undefined || raw === '') return null;
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const dedup = new Set<PermissionKey>();
  for (const item of list) {
    if (typeof item === 'string' && VALID_PERMISSION_SET.has(item)) {
      dedup.add(item as PermissionKey);
    }
  }
  return Array.from(dedup);
}

export function sanitizeCustomPermissions(input: unknown): PermissionKey[] | null {
  if (input === null || input === undefined) return null;
  if (!Array.isArray(input)) {
    throw new BackupValidationError('Custom permissions must be an array', 'INVALID_PERMISSIONS');
  }
  const dedup = new Set<PermissionKey>();
  for (const item of input) {
    if (typeof item !== 'string' || !VALID_PERMISSION_SET.has(item)) {
      throw new BackupValidationError(`Unknown permission key: ${String(item)}`, 'INVALID_PERMISSIONS');
    }
    dedup.add(item as PermissionKey);
  }
  return Array.from(dedup);
}

export function resolveUserPermissions(
  userOrRole: Pick<User, 'role' | 'custom_permissions'> | UserRole
): PermissionKey[] {
  if (typeof userOrRole === 'string') {
    return [...(ROLE_PERMISSIONS[userOrRole] || [])];
  }
  if (Array.isArray(userOrRole.custom_permissions)) {
    const dedup = new Set<PermissionKey>();
    for (const p of userOrRole.custom_permissions) {
      if (VALID_PERMISSION_SET.has(p)) dedup.add(p);
    }
    return Array.from(dedup);
  }
  return [...(ROLE_PERMISSIONS[userOrRole.role] || [])];
}

export function hasUserPermission(
  user: Pick<User, 'role' | 'custom_permissions'>,
  permission: PermissionKey
): boolean {
  return resolveUserPermissions(user).includes(permission);
}

export function hasPermission(role: UserRole, permission: PermissionKey): boolean {
  const perms = ROLE_PERMISSIONS[role];
  return Array.isArray(perms) && perms.includes(permission);
}

export class BackupValidationError extends Error {
  status: number;
  code: string;
  constructor(message: string, code = 'INVALID_BACKUP_FILENAME', status = 400) {
    super(message);
    this.name = 'BackupValidationError';
    this.status = status;
    this.code = code;
  }
}

export class LoginRateLimiter {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(options?: { maxAttempts?: number; windowMs?: number; maxEntries?: number }) {
    this.maxAttempts = options?.maxAttempts ?? 10;
    this.windowMs = options?.windowMs ?? 5 * 60 * 1000;
    this.maxEntries = options?.maxEntries ?? 2000;
  }

  private prune(now: number): void {
    if (this.buckets.size < this.maxEntries) return;
    for (const [k, v] of this.buckets.entries()) {
      if (v.resetAt <= now) {
        this.buckets.delete(k);
      }
    }
    if (this.buckets.size >= this.maxEntries) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) this.buckets.delete(oldestKey);
    }
  }

  check(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (bucket) this.buckets.delete(key);
      return { allowed: true, retryAfterSec: 0 };
    }
    if (bucket.count >= this.maxAttempts) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(key: string): void {
    const now = Date.now();
    this.prune(now);
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
    } else {
      existing.count += 1;
    }
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export interface TokenPayload {
  scope?: 'store_user';
  userId: number;
  username: string;
  role: UserRole;
  exp: number;
}

export interface CompanyAdminTokenPayload {
  scope: 'company_admin';
  username: string;
  exp: number;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export const DEFAULT_ACCESS_TOKEN_TTL_MS = 1000 * 60 * 15; // 15 minutes
export const DEFAULT_REFRESH_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function getAccessTokenTtlMs(): number {
  const raw = Number(process.env.OMNIPOS_ACCESS_TOKEN_TTL_MS);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return DEFAULT_ACCESS_TOKEN_TTL_MS;
}

export function getRefreshTokenTtlMs(): number {
  const raw = Number(process.env.OMNIPOS_REFRESH_TOKEN_TTL_MS);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return DEFAULT_REFRESH_TOKEN_TTL_MS;
}

export function createAuthToken(
  user: Pick<User, 'id' | 'username' | 'role'>,
  ttlMsOverride?: number
): string {
  const ttl =
    typeof ttlMsOverride === 'number' && Number.isFinite(ttlMsOverride) && ttlMsOverride > 0
      ? Math.floor(ttlMsOverride)
      : getAccessTokenTtlMs();
  const payload: TokenPayload = {
    scope: 'store_user',
    userId: user.id,
    username: user.username,
    role: user.role,
    exp: Date.now() + ttl,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifyAuthToken(token: string): TokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encodedPayload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(encodedPayload)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as TokenPayload & {
      scope?: string;
    };
    if (
      !payload ||
      (payload.scope && payload.scope !== 'store_user') ||
      typeof payload.userId !== 'number' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= Date.now()
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function generateOpaqueRefreshToken(): string {
  return crypto.randomBytes(48).toString('base64url');
}

export function hashRefreshToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export interface RefreshTokenRow {
  id: number;
  user_id: number;
  token_hash: string;
  terminal_id: string;
  expires_at: string | Date;
  revoked_at: string | Date | null;
}

export function createCompanyAdminToken(username: string): string {
  const payload: CompanyAdminTokenPayload = {
    scope: 'company_admin',
    username,
    exp: Date.now() + 1000 * 60 * 60 * 8, // 8h company admin session
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifyCompanyAdminToken(token: string): CompanyAdminTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encodedPayload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(encodedPayload)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as CompanyAdminTokenPayload;
    if (
      !payload ||
      payload.scope !== 'company_admin' ||
      typeof payload.username !== 'string' ||
      !payload.username.trim() ||
      payload.exp < Date.now()
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function resolveSafeBackupPath(baseDir: string, filename: string): string {
  const cleanName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '');
  const lower = cleanName.toLowerCase();
  const isAllowedExt =
    (lower.endsWith('.db') && cleanName.length > 3) ||
    (lower.endsWith('.json') && cleanName.length > 5);
  if (!cleanName || !isAllowedExt) {
    throw new BackupValidationError('Invalid backup filename', 'INVALID_BACKUP_FILENAME', 400);
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, cleanName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new BackupValidationError('Path traversal rejected', 'INVALID_BACKUP_FILENAME', 400);
  }
  return resolvedTarget;
}
