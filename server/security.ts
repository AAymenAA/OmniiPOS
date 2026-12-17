import crypto from 'node:crypto';
import path from 'node:path';
import type { PermissionKey, User, UserRole } from '../src/types/omnipos.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  return EPHEMERAL_SECRET;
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

export function hasPermission(role: UserRole, permission: PermissionKey): boolean {
  const perms = ROLE_PERMISSIONS[role];
  return Array.isArray(perms) && perms.includes(permission);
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
    throw new Error('Invalid backup filename');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, cleanName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path traversal rejected');
  }
  return resolvedTarget;
}
