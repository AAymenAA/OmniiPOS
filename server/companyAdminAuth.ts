import fs from 'node:fs';
import path from 'node:path';
import { hashPassword, timingSafeEqualStrings, verifyPassword } from './security.ts';

interface StoredCompanyAdminRecord {
  username: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyAdminStatus {
  needsClaim: boolean;
  envManaged: boolean;
}

export function getCompanyAdminFilePath(dbPath: string): string {
  const dir = dbPath && dbPath !== ':memory:' ? path.dirname(dbPath) : process.cwd();
  return path.join(dir, 'omnipos-company-admin.json');
}

function getEnvCredentials(): { username: string; password: string } | null {
  const password = (process.env.OMNIPOS_COMPANY_ADMIN_PASSWORD || '').trim();
  if (!password) return null;
  const username = (process.env.OMNIPOS_COMPANY_ADMIN_USER || 'companyadmin').trim() || 'companyadmin';
  return { username, password };
}

function readStoredCompanyAdmin(dbPath: string): StoredCompanyAdminRecord | null {
  try {
    const filePath = getCompanyAdminFilePath(dbPath);
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<StoredCompanyAdminRecord>;
    if (
      typeof parsed.username === 'string' &&
      parsed.username.trim().length >= 3 &&
      typeof parsed.passwordHash === 'string' &&
      parsed.passwordHash.includes(':')
    ) {
      return {
        username: parsed.username.trim(),
        passwordHash: parsed.passwordHash,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function getCompanyAdminStatus(dbPath: string): CompanyAdminStatus {
  const envCreds = getEnvCredentials();
  if (envCreds) {
    return {
      needsClaim: false,
      envManaged: true,
    };
  }
  const stored = readStoredCompanyAdmin(dbPath);
  return {
    needsClaim: !stored,
    envManaged: false,
  };
}

export function claimCompanyAdmin(
  dbPath: string,
  usernameInput: string,
  passwordInput: string
): { username: string } {
  const envCreds = getEnvCredentials();
  if (envCreds) {
    throw new Error('COMPANY_ADMIN_ENV_MANAGED');
  }

  const username = usernameInput.trim();
  if (username.length < 3 || username.length > 64) {
    throw new Error('INVALID_USERNAME');
  }
  if (passwordInput.length < 8) {
    throw new Error('WEAK_PASSWORD');
  }

  const filePath = getCompanyAdminFilePath(dbPath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const now = new Date().toISOString();
  const record: StoredCompanyAdminRecord = {
    username,
    passwordHash: hashPassword(passwordInput),
    createdAt: now,
    updatedAt: now,
  };

  try {
    // Atomic exclusive creation prevents race-condition double claims
    const fd = fs.openSync(filePath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(record, null, 2), 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === 'EEXIST') {
      throw new Error('ALREADY_CLAIMED');
    }
    throw err;
  }

  return { username: record.username };
}

export function authenticateCompanyAdmin(
  dbPath: string,
  usernameInput: string,
  passwordInput: string
): { username: string; envManaged: boolean } | null {
  const username = usernameInput.trim();
  if (!username || !passwordInput) return null;

  const envCreds = getEnvCredentials();
  if (envCreds) {
    const userOk = timingSafeEqualStrings(username.toLowerCase(), envCreds.username.toLowerCase());
    const passOk = timingSafeEqualStrings(passwordInput, envCreds.password);
    if (userOk && passOk) {
      return { username: envCreds.username, envManaged: true };
    }
    return null;
  }

  const stored = readStoredCompanyAdmin(dbPath);
  if (!stored) return null;

  const userOk = timingSafeEqualStrings(username.toLowerCase(), stored.username.toLowerCase());
  const passOk = verifyPassword(passwordInput, stored.passwordHash);
  if (userOk && passOk) {
    return { username: stored.username, envManaged: false };
  }
  return null;
}

export function isCompanyAdminAccountValid(dbPath: string, username: string): boolean {
  const envCreds = getEnvCredentials();
  if (envCreds) {
    return timingSafeEqualStrings(username.toLowerCase(), envCreds.username.toLowerCase());
  }
  const stored = readStoredCompanyAdmin(dbPath);
  if (!stored) return false;
  return timingSafeEqualStrings(username.toLowerCase(), stored.username.toLowerCase());
}

export function changeCompanyAdminPassword(
  dbPath: string,
  currentPassword: string,
  newPassword: string
): { username: string } {
  const envCreds = getEnvCredentials();
  if (envCreds) {
    throw new Error('COMPANY_ADMIN_ENV_MANAGED');
  }
  const stored = readStoredCompanyAdmin(dbPath);
  if (!stored) {
    throw new Error('NOT_CLAIMED');
  }
  if (!verifyPassword(currentPassword, stored.passwordHash)) {
    throw new Error('INVALID_CURRENT_PASSWORD');
  }
  if (newPassword.length < 8) {
    throw new Error('WEAK_PASSWORD');
  }

  const filePath = getCompanyAdminFilePath(dbPath);
  const tmpPath = `${filePath}.tmp`;
  const updated: StoredCompanyAdminRecord = {
    ...stored,
    passwordHash: hashPassword(newPassword),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
  return { username: updated.username };
}
