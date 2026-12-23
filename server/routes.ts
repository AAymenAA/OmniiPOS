import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { PermissionKey, User } from '../src/types/omnipos.ts';
import { PosCache } from './cache/posCache.ts';
import { createDatabase } from './db.ts';
import type { DbClient, PostgresConnectionParams } from './dbClient.ts';
import {
  DEFAULT_POSTGRES_PARAMS,
  readStoredDbConfig,
  sanitizeDbConfigForApi,
  writeStoredDbConfig,
} from './dbConfig.ts';
import { copyDatabaseContents, openPostgresDatabase, testPostgresConnection } from './dbPostgres.ts';
import { getLogger, type Logger } from './logger.ts';
import type { RealtimeHub } from './realtime.ts';
import type { ResourceMonitor } from './resourceMonitor.ts';
import {
  authenticateCompanyAdmin,
  changeCompanyAdminPassword,
  claimCompanyAdmin,
  getCompanyAdminStatus,
  isCompanyAdminAccountValid,
} from './companyAdminAuth.ts';
import {
  ALL_PERMISSION_KEYS,
  BackupValidationError,
  createAuthToken,
  createCompanyAdminToken,
  hasUserPermission,
  LoginRateLimiter,
  parseCustomPermissions,
  resolveSafeBackupPath,
  resolveUserPermissions,
  ROLE_PERMISSIONS,
  verifyAuthToken,
  verifyCompanyAdminToken,
} from './security.ts';
import { readServerConfig, writeServerConfig } from './serverConfig.ts';
import * as svc from './services/posService.ts';
import { AppError, type TerminalContext } from './services/posService.ts';
import {
  applyGitHubUpdateInApp,
  checkGitHubUpdates,
  downloadGitHubUpdatePackage,
} from './services/updateService.ts';
import {
  activateLicenseKey,
  assertCanActivateNewDevice,
  assertLicenseAllowsOperation,
  getLicenseStatus,
  type LicenseRuntimeOptions,
} from './licenseService.ts';

export interface DbContext {
  db: DbClient;
  dbPath: string;
  backupDir: string;
  cache?: PosCache;
  fetchImpl?: typeof fetch;
  localCommitSha?: string | null;
  liveAppDir?: string;
  realtime?: RealtimeHub;
  logger?: Logger;
  monitor?: ResourceMonitor;
  port?: number;
  dbStartupError?: string | null;
  licenseOptions?: LicenseRuntimeOptions;
}

declare global {
  namespace Express {
    interface Request {
      currentUser?: User;
      companyAdminUser?: string;
      terminalContext?: TerminalContext;
    }
  }
}

function decodeHeaderValue(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return '';
  try {
    return decodeURIComponent(value.trim());
  } catch {
    return value.trim();
  }
}

export function parseTerminalFromRequest(req: express.Request): TerminalContext {
  const terminalId = decodeHeaderValue(req.headers['x-terminal-id']);
  const terminalName = decodeHeaderValue(req.headers['x-terminal-name']);
  const rawIp =
    decodeHeaderValue(req.headers['x-forwarded-for']).split(',')[0]?.trim() ||
    req.socket?.remoteAddress ||
    '';
  const cleanIp = rawIp.replace(/^::ffff:/, '');
  return svc.normalizeTerminalContext({
    terminalId: terminalId || undefined,
    terminalName: terminalName || undefined,
    ipAddress: cleanIp || null,
  });
}

const asyncHandler = (
  fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void> | void
): express.RequestHandler => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

export function createApiRouter(ctx: DbContext) {
  const router = express.Router();
  const cache = ctx.cache ?? new PosCache();
  const loginLimiter = new LoginRateLimiter({ maxAttempts: 10, windowMs: 5 * 60 * 1000 });
  const companyAdminLimiter = new LoginRateLimiter({ maxAttempts: 10, windowMs: 5 * 60 * 1000 });

  const getLoginLimitKey = (req: express.Request, username: string): string => {
    const ip = req.terminalContext?.ipAddress || req.socket?.remoteAddress || 'unknown';
    return `${ip}:${username.trim().toLowerCase()}`;
  };

  const attachTerminal: express.RequestHandler = (req, _res, next) => {
    req.terminalContext = parseTerminalFromRequest(req);
    next();
  };
  router.use(attachTerminal);

  const requireAuth: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    const payload = verifyAuthToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or expired session token', code: 'INVALID_TOKEN' });
      return;
    }
    const userRow = await ctx.db.get<Omit<User, 'custom_permissions'> & { custom_permissions?: string | null }>(
      'SELECT id, username, full_name, role, is_active, custom_permissions, created_at, updated_at FROM users WHERE id = ?',
      payload.userId
    );
    if (!userRow || !userRow.is_active) {
      res.status(401).json({ error: 'Account unavailable or deactivated', code: 'USER_INACTIVE' });
      return;
    }
    req.currentUser = {
      ...userRow,
      custom_permissions: parseCustomPermissions(userRow.custom_permissions),
    };
    const termCtx = req.terminalContext ?? svc.DEFAULT_TERMINAL;
    await assertLicenseAllowsOperation(ctx.db, ctx.dbPath, termCtx.terminalId, ctx.licenseOptions);
    const terminal = await svc.upsertTerminalActivity(ctx.db, termCtx, req.currentUser, termCtx.ipAddress);
    if (terminal.is_active === 0) {
      res.status(403).json({ error: 'This POS terminal is deactivated', code: 'TERMINAL_DISABLED' });
      return;
    }
    next();
  });

  // Allows configuring database either before initial store setup OR by an authenticated Admin
  const requireSetupOrAdmin: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const status = await svc.getSetupStatus(ctx.db);
    if (status.needsSetup) {
      next();
      return;
    }
    requireAuth(req, res, (authErr?: unknown) => {
      if (authErr) {
        next(authErr);
        return;
      }
      if (!req.currentUser || req.currentUser.role !== 'admin') {
        res.status(403).json({ error: 'Administrator access required', code: 'FORBIDDEN' });
        return;
      }
      next();
    });
  });

  const requirePermission = (perm: PermissionKey): express.RequestHandler => {
    return (req, res, next) => {
      if (!req.currentUser) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (!hasUserPermission(req.currentUser, perm)) {
        res.status(403).json({ error: 'Permission denied', code: 'FORBIDDEN', required: perm });
        return;
      }
      next();
    };
  };

  const requireAdmin: express.RequestHandler = (req, res, next) => {
    if (!req.currentUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.currentUser.role !== 'admin') {
      res.status(403).json({ error: 'Administrator access required', code: 'FORBIDDEN' });
      return;
    }
    next();
  };

  const requireCompanyAdmin: express.RequestHandler = (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Company Admin authentication required', code: 'COMPANY_ADMIN_UNAUTHORIZED' });
      return;
    }
    const payload = verifyCompanyAdminToken(token);
    if (!payload || !isCompanyAdminAccountValid(ctx.dbPath, payload.username)) {
      res.status(401).json({ error: 'Invalid or expired Company Admin session', code: 'COMPANY_ADMIN_INVALID_TOKEN' });
      return;
    }
    req.companyAdminUser = payload.username;
    next();
  };

  const getDatabaseConfigPayload = () => {
    const isPostgresEnvForced = Boolean(
      (process.env.OMNIPOS_DB_ENGINE || '').trim().toLowerCase() === 'postgres' ||
        (process.env.DATABASE_URL || '').trim() ||
        (process.env.PGHOST || '').trim()
    );
    const stored = readStoredDbConfig(ctx.dbPath);
    return {
      activeEngine: ctx.db.dialect,
      isPostgresEnvForced,
      dbStartupError: ctx.dbStartupError || null,
      config: sanitizeDbConfigForApi(stored),
    };
  };

  const runDatabaseTest = async (bodyInput: unknown) => {
    const body = (bodyInput || {}) as Partial<PostgresConnectionParams> & {
      createDatabaseIfMissing?: boolean;
    };
    const stored = readStoredDbConfig(ctx.dbPath);
    const host = String(body.host || stored.postgres.host || '127.0.0.1').trim();
    const port = Number(body.port || stored.postgres.port || 5432);
    const database = String(body.database || stored.postgres.database || 'omnipos').trim();
    const user = String(body.user || stored.postgres.user || 'postgres').trim();
    const password =
      typeof body.password === 'string' && body.password.length > 0
        ? body.password
        : stored.postgres.password || '';
    const ssl = Boolean(body.ssl);

    if (!host) throw new AppError(400, 'PostgreSQL host is required');
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new AppError(400, 'Invalid PostgreSQL port');
    }
    if (!database) throw new AppError(400, 'PostgreSQL database name is required');
    if (!user) throw new AppError(400, 'PostgreSQL username is required');

    return testPostgresConnection(
      { host, port, database, user, password, ssl },
      body.createDatabaseIfMissing !== false
    );
  };

  const runDatabaseConfigure = async (bodyInput: unknown, actorLabel: string, terminalId?: string) => {
    const isPostgresEnvForced = Boolean(
      (process.env.OMNIPOS_DB_ENGINE || '').trim().toLowerCase() === 'postgres' ||
        (process.env.DATABASE_URL || '').trim() ||
        (process.env.PGHOST || '').trim()
    );
    if (isPostgresEnvForced) {
      throw new AppError(
        400,
        'Database engine is locked by environment variables (OMNIPOS_DB_ENGINE / DATABASE_URL / PGHOST)'
      );
    }

    const body = (bodyInput || {}) as {
      engine?: 'sqlite' | 'postgres';
      migrateData?: boolean;
      postgres?: Partial<PostgresConnectionParams> & { createDatabaseIfMissing?: boolean };
    };

    const targetEngine = body.engine === 'postgres' ? 'postgres' : 'sqlite';
    const stored = readStoredDbConfig(ctx.dbPath);

    if (targetEngine === 'postgres') {
      const pgBody = body.postgres || {};
      const pgParams: PostgresConnectionParams = {
        host: String(pgBody.host || stored.postgres.host || DEFAULT_POSTGRES_PARAMS.host).trim(),
        port: Number(pgBody.port || stored.postgres.port || DEFAULT_POSTGRES_PARAMS.port),
        database: String(pgBody.database || stored.postgres.database || DEFAULT_POSTGRES_PARAMS.database).trim(),
        user: String(pgBody.user || stored.postgres.user || DEFAULT_POSTGRES_PARAMS.user).trim(),
        password:
          typeof pgBody.password === 'string' && pgBody.password.length > 0
            ? pgBody.password
            : stored.postgres.password || '',
        ssl: pgBody.ssl !== undefined ? Boolean(pgBody.ssl) : Boolean(stored.postgres.ssl),
      };

      if (!pgParams.host || !pgParams.database || !pgParams.user) {
        throw new AppError(400, 'PostgreSQL host, database name, and user are required');
      }

      const newPgDb = await openPostgresDatabase(pgParams, pgBody.createDatabaseIfMissing !== false);
      let migrationCounts: Record<string, number> | null = null;
      try {
        if (body.migrateData !== false && ctx.db.dialect === 'sqlite') {
          migrationCounts = await copyDatabaseContents(ctx.db, newPgDb);
        }
        writeStoredDbConfig(ctx.dbPath, {
          engine: 'postgres',
          postgres: pgParams,
        });
        const oldDb = ctx.db;
        ctx.db = newPgDb;
        ctx.dbStartupError = null;
        await oldDb.close().catch(() => {});
      } catch (err) {
        await newPgDb.close().catch(() => {});
        throw err;
      }

      await cache.invalidateAll();
      ctx.realtime?.broadcast('database:reconfigured', {
        terminalId,
        actorName: actorLabel,
      });

      return {
        activeEngine: 'postgres' as const,
        migrated: Boolean(migrationCounts),
        migrationCounts,
        config: sanitizeDbConfigForApi(readStoredDbConfig(ctx.dbPath)),
      };
    }

    const nextConfig = {
      engine: 'sqlite' as const,
      postgres: stored.postgres,
    };
    if (ctx.db.dialect !== 'sqlite') {
      const newSqliteDb = createDatabase(ctx.dbPath);
      writeStoredDbConfig(ctx.dbPath, nextConfig);
      const oldDb = ctx.db;
      ctx.db = newSqliteDb;
      ctx.dbStartupError = null;
      await oldDb.close().catch(() => {});
    } else {
      writeStoredDbConfig(ctx.dbPath, nextConfig);
    }

    await cache.invalidateAll();
    ctx.realtime?.broadcast('database:reconfigured', {
      terminalId,
      actorName: actorLabel,
    });

    return {
      activeEngine: 'sqlite' as const,
      migrated: false,
      migrationCounts: null,
      config: sanitizeDbConfigForApi(readStoredDbConfig(ctx.dbPath)),
    };
  };

  // Public minimal liveness check (no internal IPs, memory, cache, or terminal telemetry)
  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      app: 'OmniPOS',
      timestamp: new Date().toISOString(),
      dbEngine: ctx.db.dialect,
    });
  });

  // Admin-only detailed system diagnostics
  router.get('/system/health', requireAuth, requireAdmin, (req, res) => {
    const serverConfig = readServerConfig(ctx.dbPath);
    const snapshot = ctx.monitor?.collectSnapshot();
    res.json({
      ok: true,
      app: 'OmniPOS',
      timestamp: new Date().toISOString(),
      dbEngine: ctx.db.dialect,
      dbStartupError: ctx.dbStartupError || null,
      nodeRole: serverConfig.nodeRole,
      publicServerIp: serverConfig.publicServerIp || null,
      cache: cache.getStats(),
      terminal: req.terminalContext ?? svc.DEFAULT_TERMINAL,
      onlineTerminals: Array.from(ctx.realtime?.getOnlineTerminalIds() ?? []),
      wsClients: ctx.realtime?.getClientCount() ?? 0,
      ...(snapshot
        ? {
            resources: {
              uptimeSeconds: snapshot.uptimeSeconds,
              memory: snapshot.memory,
              eventLoopLagMs: snapshot.eventLoopLagMs,
              database: snapshot.database,
              warnings: snapshot.warnings,
            },
          }
        : {}),
    });
  });

  // Public License Status & Offline Activation (for Store Login / Trial Gate)
  router.get(
    '/license/status',
    asyncHandler(async (req, res) => {
      const terminalId = req.terminalContext?.terminalId ?? 'POS-MAIN';
      res.json(await getLicenseStatus(ctx.db, ctx.dbPath, terminalId, ctx.licenseOptions));
    })
  );

  router.post(
    '/license/activate',
    asyncHandler(async (req, res) => {
      const { activationKey } = (req.body || {}) as { activationKey?: unknown };
      if (typeof activationKey !== 'string' || !activationKey.trim()) {
        throw new AppError(400, 'Activation key is required', 'INVALID_LICENSE_KEY');
      }
      const terminalId = req.terminalContext?.terminalId ?? 'POS-MAIN';
      const status = await activateLicenseKey(ctx.db, ctx.dbPath, activationKey, terminalId, ctx.licenseOptions);
      await svc.logAudit(
        ctx.db,
        { id: null, username: `terminal:${terminalId}` },
        'ACTIVATE_LICENSE',
        'license',
        status.license?.licenseId ?? null,
        {
          customerName: status.license?.customerName,
          maxDevices: status.maxDevices,
          serverFingerprint: status.serverFingerprint,
        }
      );
      await cache.invalidateAll();
      ctx.realtime?.broadcast('settings:changed', { terminalId });
      ctx.realtime?.broadcast('terminals:updated', { terminalId });
      res.json(status);
    })
  );

  // ============================================================================
  // COMPANY ADMIN CONSOLE API (Separated from Store POS Accounts)
  // ============================================================================
  router.get('/company-admin/status', (_req, res) => {
    res.json(getCompanyAdminStatus(ctx.dbPath));
  });

  router.post(
    '/company-admin/claim',
    asyncHandler(async (req, res) => {
      const { username, password } = (req.body || {}) as { username?: unknown; password?: unknown };
      if (typeof username !== 'string' || typeof password !== 'string') {
        throw new AppError(400, 'Username and password are required');
      }
      try {
        const claimed = claimCompanyAdmin(ctx.dbPath, username, password);
        const token = createCompanyAdminToken(claimed.username);
        res.status(201).json({
          token,
          admin: {
            username: claimed.username,
            role: 'company_admin',
            envManaged: false,
          },
        });
      } catch (err) {
        const code = err instanceof Error ? err.message : '';
        if (code === 'ALREADY_CLAIMED' || code === 'COMPANY_ADMIN_ENV_MANAGED') {
          throw new AppError(409, 'Company Admin credentials are already configured', code);
        }
        if (code === 'INVALID_USERNAME') {
          throw new AppError(400, 'Company Admin username must be at least 3 characters', code);
        }
        if (code === 'WEAK_PASSWORD') {
          throw new AppError(400, 'Company Admin password must be at least 8 characters', code);
        }
        throw err;
      }
    })
  );

  router.post(
    '/company-admin/login',
    asyncHandler(async (req, res) => {
      const status = getCompanyAdminStatus(ctx.dbPath);
      if (status.needsClaim) {
        throw new AppError(409, 'Company Admin account must be initialized first', 'COMPANY_ADMIN_NEEDS_CLAIM');
      }
      const { username, password } = (req.body || {}) as { username?: unknown; password?: unknown };
      if (typeof username !== 'string' || typeof password !== 'string') {
        throw new AppError(400, 'Username and password are required');
      }
      const limitKey = getLoginLimitKey(req, username);
      const limitCheck = companyAdminLimiter.check(limitKey);
      if (!limitCheck.allowed) {
        res.setHeader('Retry-After', String(limitCheck.retryAfterSec));
        throw new AppError(429, 'Too many failed login attempts. Please try again later.', 'RATE_LIMITED');
      }
      const authed = authenticateCompanyAdmin(ctx.dbPath, username, password);
      if (!authed) {
        companyAdminLimiter.recordFailure(limitKey);
        throw new AppError(401, 'Invalid Company Admin credentials', 'INVALID_CREDENTIALS');
      }
      companyAdminLimiter.reset(limitKey);
      const token = createCompanyAdminToken(authed.username);
      res.json({
        token,
        admin: {
          username: authed.username,
          role: 'company_admin',
          envManaged: authed.envManaged,
        },
      });
    })
  );

  router.get('/company-admin/me', requireCompanyAdmin, (req, res) => {
    const status = getCompanyAdminStatus(ctx.dbPath);
    res.json({
      admin: {
        username: req.companyAdminUser!,
        role: 'company_admin',
        envManaged: status.envManaged,
      },
    });
  });

  router.post(
    '/company-admin/change-password',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      const { currentPassword, newPassword } = (req.body || {}) as {
        currentPassword?: unknown;
        newPassword?: unknown;
      };
      if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
        throw new AppError(400, 'Current password and new password are required');
      }
      try {
        const result = changeCompanyAdminPassword(ctx.dbPath, currentPassword, newPassword);
        res.json({ updated: true, username: result.username });
      } catch (err) {
        const code = err instanceof Error ? err.message : '';
        if (code === 'COMPANY_ADMIN_ENV_MANAGED') {
          throw new AppError(400, 'Password is managed by environment variables (.env)', code);
        }
        if (code === 'INVALID_CURRENT_PASSWORD') {
          throw new AppError(401, 'Current password is incorrect', code);
        }
        if (code === 'WEAK_PASSWORD') {
          throw new AppError(400, 'New password must be at least 8 characters', code);
        }
        throw err;
      }
    })
  );

  router.get(
    '/company-admin/overview',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      const serverConfig = readServerConfig(ctx.dbPath);
      const effectivePort = serverConfig.port || ctx.port || Number(process.env.PORT) || 3000;
      const lan = svc.getLanNetworkAddresses(effectivePort);
      const onlineIds = ctx.realtime?.getOnlineTerminalIds();
      const terminals = await svc.listTerminals(ctx.db, onlineIds);
      const onlineClients = ctx.realtime?.getOnlineClientsDetails() ?? [];
      const storeAdmins = await svc.listStoreAdminUsers(ctx.db);
      const license = await getLicenseStatus(
        ctx.db,
        ctx.dbPath,
        req.terminalContext?.terminalId ?? 'POS-MAIN',
        ctx.licenseOptions
      );
      res.json({
        serverConfig,
        networkInfo: {
          port: ctx.port || Number(process.env.PORT) || 3000,
          configuredPort: effectivePort,
          hostname: lan.hostname,
          urls: lan.urls,
          onlineTerminals: Array.from(onlineIds ?? []),
        },
        database: getDatabaseConfigPayload(),
        terminals,
        onlineClients,
        wsClients: ctx.realtime?.getClientCount() ?? 0,
        storeAdmins,
        license,
      });
    })
  );

  router.get(
    '/company-admin/license',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      res.json(
        await getLicenseStatus(
          ctx.db,
          ctx.dbPath,
          req.terminalContext?.terminalId ?? 'POS-MAIN',
          ctx.licenseOptions
        )
      );
    })
  );

  router.post(
    '/company-admin/license/issue',
    requireCompanyAdmin,
    asyncHandler(async () => {
      throw new AppError(
        403,
        'License key issuance is disabled in client builds. Use the standalone vendor license CLI.',
        'LICENSE_ISSUER_DISABLED'
      );
    })
  );

  router.post(
    '/company-admin/license/activate',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      const { activationKey } = (req.body || {}) as { activationKey?: unknown };
      if (typeof activationKey !== 'string' || !activationKey.trim()) {
        throw new AppError(400, 'Activation key is required', 'INVALID_LICENSE_KEY');
      }
      const terminalId = req.terminalContext?.terminalId ?? 'POS-MAIN';
      const licenseStatus = await activateLicenseKey(ctx.db, ctx.dbPath, activationKey, terminalId, ctx.licenseOptions);
      await svc.logAudit(
        ctx.db,
        { id: null, username: `company_admin:${req.companyAdminUser}` },
        'ACTIVATE_LICENSE_COMPANY_ADMIN',
        'license',
        licenseStatus.license?.licenseId ?? null,
        {
          customerName: licenseStatus.license?.customerName,
          maxDevices: licenseStatus.maxDevices,
        }
      );
      await cache.invalidateAll();
      ctx.realtime?.broadcast('settings:changed', {
        terminalId,
        actorName: `company_admin:${req.companyAdminUser}`,
      });
      ctx.realtime?.broadcast('terminals:updated', {
        terminalId,
        actorName: `company_admin:${req.companyAdminUser}`,
      });
      res.json(licenseStatus);
    })
  );

  router.put(
    '/company-admin/server-config',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      try {
        const updated = writeServerConfig(ctx.dbPath, (req.body || {}) as Record<string, unknown>);
        ctx.realtime?.broadcast('terminals:updated', {
          actorName: `company_admin:${req.companyAdminUser}`,
        });
        res.json(updated);
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError(400, err instanceof Error ? err.message : 'Invalid server configuration');
      }
    })
  );

  router.get(
    '/company-admin/terminals',
    requireCompanyAdmin,
    asyncHandler(async (_req, res) => {
      const online = ctx.realtime?.getOnlineTerminalIds();
      res.json(await svc.listTerminals(ctx.db, online));
    })
  );

  router.post(
    '/company-admin/terminals',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      const body = (req.body || {}) as {
        terminal_code?: string;
        is_active?: number | boolean;
      };
      const willBeActive = body.is_active !== false && body.is_active !== 0;
      const cleanCode = String(body.terminal_code || '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 40);
      if (willBeActive && cleanCode) {
        await assertCanActivateNewDevice(ctx.db, ctx.dbPath, cleanCode, ctx.licenseOptions);
      }
      const created = await svc.createManagedTerminal(
        ctx.db,
        { id: null, username: `company_admin:${req.companyAdminUser}` },
        req.body || {}
      );
      await cache.onCashSessionChanged();
      ctx.realtime?.broadcast('terminals:updated', {
        terminalId: created.terminal_code,
        actorName: `company_admin:${req.companyAdminUser}`,
        entityId: created.id,
      });
      res.status(201).json(created);
    })
  );

  router.put(
    '/company-admin/terminals/:id',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid terminal ID');
      const body = (req.body || {}) as { is_active?: number | boolean };
      if (body.is_active) {
        const existing = await ctx.db.get<{ terminal_code: string; is_active: number }>(
          'SELECT terminal_code, is_active FROM terminals WHERE id = ?',
          id
        );
        if (existing && Number(existing.is_active) === 0) {
          await assertCanActivateNewDevice(ctx.db, ctx.dbPath, existing.terminal_code, ctx.licenseOptions);
        }
      }
      const updated = await svc.updateTerminal(
        ctx.db,
        { id: null, username: `company_admin:${req.companyAdminUser}` },
        id,
        req.body || {}
      );
      if (updated.is_active === 0) {
        ctx.realtime?.disconnectTerminal(updated.terminal_code);
      }
      await cache.onCashSessionChanged();
      ctx.realtime?.broadcast('terminals:updated', {
        terminalId: updated.terminal_code,
        actorName: `company_admin:${req.companyAdminUser}`,
        entityId: updated.id,
      });
      res.json(updated);
    })
  );

  router.post(
    '/company-admin/terminals/:id/disconnect',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid terminal ID');
      const list = await svc.listTerminals(ctx.db, ctx.realtime?.getOnlineTerminalIds());
      const target = list.find((t) => t.id === id);
      if (!target) throw new AppError(404, 'Terminal not found');
      const disconnectedCount = ctx.realtime?.disconnectTerminal(target.terminal_code) ?? 0;
      res.json({ disconnected: disconnectedCount, terminal_code: target.terminal_code });
    })
  );

  router.delete(
    '/company-admin/terminals/:id',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid terminal ID');
      const result = await svc.deleteManagedTerminal(
        ctx.db,
        { id: null, username: `company_admin:${req.companyAdminUser}` },
        id
      );
      ctx.realtime?.disconnectTerminal(result.terminal_code);
      await cache.onCashSessionChanged();
      ctx.realtime?.broadcast('terminals:updated', {
        terminalId: result.terminal_code,
        actorName: `company_admin:${req.companyAdminUser}`,
        entityId: id,
      });
      res.json(result);
    })
  );

  router.get(
    '/company-admin/database/config',
    requireCompanyAdmin,
    asyncHandler(async (_req, res) => {
      res.json(getDatabaseConfigPayload());
    })
  );

  router.post(
    '/company-admin/database/test',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      res.json(await runDatabaseTest(req.body));
    })
  );

  router.post(
    '/company-admin/database/configure',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      res.json(
        await runDatabaseConfigure(
          req.body,
          `company_admin:${req.companyAdminUser}`,
          req.terminalContext?.terminalId
        )
      );
    })
  );

  router.get(
    '/company-admin/store-admins',
    requireCompanyAdmin,
    asyncHandler(async (_req, res) => {
      res.json(await svc.listStoreAdminUsers(ctx.db));
    })
  );

  router.post(
    '/company-admin/store-admins/:id/reset-password',
    requireCompanyAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, 'Invalid store admin user ID');
      }
      const { newPassword, reactivate } = (req.body || {}) as {
        newPassword?: unknown;
        reactivate?: unknown;
      };
      if (typeof newPassword !== 'string') {
        throw new AppError(400, 'New password is required');
      }
      const updated = await svc.resetStoreAdminPasswordByCompanyAdmin(
        ctx.db,
        { id: null, username: `company_admin:${req.companyAdminUser}` },
        id,
        newPassword,
        Boolean(reactivate)
      );
      res.json({ user: updated });
    })
  );

  // Network & Terminals (Store POS)
  router.get(
    '/network/info',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const port = ctx.port || Number(process.env.PORT) || 3000;
      const info = svc.getLanNetworkAddresses(port);
      res.json({
        port,
        hostname: info.hostname,
        urls: info.urls,
        onlineTerminals: Array.from(ctx.realtime?.getOnlineTerminalIds() ?? []),
      });
    })
  );

  router.get(
    '/terminals',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const online = ctx.realtime?.getOnlineTerminalIds();
      res.json(await svc.listTerminals(ctx.db, online));
    })
  );

  router.put(
    '/terminals/:id',
    requireAuth,
    requirePermission('settings.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid terminal ID');
      const body = (req.body || {}) as { is_active?: number | boolean };
      if (body.is_active) {
        const existing = await ctx.db.get<{ terminal_code: string; is_active: number }>(
          'SELECT terminal_code, is_active FROM terminals WHERE id = ?',
          id
        );
        if (existing && Number(existing.is_active) === 0) {
          await assertCanActivateNewDevice(ctx.db, ctx.dbPath, existing.terminal_code, ctx.licenseOptions);
        }
      }
      const updated = await svc.updateTerminal(ctx.db, req.currentUser!, id, req.body || {});
      await cache.onCashSessionChanged();
      ctx.realtime?.broadcast('terminals:updated', {
        terminalId: updated.terminal_code,
        actorName: req.currentUser!.full_name,
        entityId: updated.id,
      });
      res.json(updated);
    })
  );

  // Database Engine Configuration (Local SQLite vs Local PostgreSQL Server)
  router.get(
    '/database/config',
    requireSetupOrAdmin,
    asyncHandler(async (_req, res) => {
      res.json(getDatabaseConfigPayload());
    })
  );

  router.post(
    '/database/test',
    requireSetupOrAdmin,
    asyncHandler(async (req, res) => {
      res.json(await runDatabaseTest(req.body));
    })
  );

  router.post(
    '/database/configure',
    requireSetupOrAdmin,
    asyncHandler(async (req, res) => {
      res.json(
        await runDatabaseConfigure(
          req.body,
          req.currentUser?.full_name || 'Setup',
          req.terminalContext?.terminalId
        )
      );
    })
  );

  // Setup & Auth
  router.get(
    '/setup/status',
    asyncHandler(async (_req, res) => {
      res.json(await cache.getSetupStatus(() => svc.getSetupStatus(ctx.db)));
    })
  );

  router.post(
    '/setup/bootstrap',
    asyncHandler(async (req, res) => {
      const termCtx = req.terminalContext ?? svc.DEFAULT_TERMINAL;
      await assertLicenseAllowsOperation(ctx.db, ctx.dbPath, termCtx.terminalId, ctx.licenseOptions);
      const admin = await svc.bootstrapAdmin(ctx.db, req.body || {});
      await svc.upsertTerminalActivity(ctx.db, termCtx, admin, termCtx.ipAddress);
      await cache.invalidateAll();
      const token = createAuthToken(admin);
      const { refreshToken } = await svc.issueRefreshToken(ctx.db, admin.id, termCtx.terminalId);
      res.status(201).json({
        user: admin,
        token,
        refreshToken,
        permissions: resolveUserPermissions(admin),
        settings: await cache.getSettings(() => svc.getSettings(ctx.db)),
      });
    })
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const { username, password } = req.body || {};
      if (typeof username !== 'string' || typeof password !== 'string') {
        throw new AppError(400, 'Username and password are required');
      }
      const limitKey = getLoginLimitKey(req, username);
      const limitCheck = loginLimiter.check(limitKey);
      if (!limitCheck.allowed) {
        res.setHeader('Retry-After', String(limitCheck.retryAfterSec));
        throw new AppError(429, 'Too many failed login attempts. Please try again later.', 'RATE_LIMITED');
      }
      const termCtx = req.terminalContext ?? svc.DEFAULT_TERMINAL;
      await assertLicenseAllowsOperation(ctx.db, ctx.dbPath, termCtx.terminalId, ctx.licenseOptions);
      let user: User;
      try {
        user = await svc.authenticateUser(ctx.db, username, password);
      } catch (err) {
        if (err instanceof AppError && err.code === 'INVALID_CREDENTIALS') {
          loginLimiter.recordFailure(limitKey);
        }
        throw err;
      }
      loginLimiter.reset(limitKey);
      const terminal = await svc.upsertTerminalActivity(ctx.db, termCtx, user, termCtx.ipAddress);
      if (terminal.is_active === 0) {
        throw new AppError(403, 'This POS terminal is deactivated', 'TERMINAL_DISABLED');
      }
      const token = createAuthToken(user);
      const { refreshToken } = await svc.issueRefreshToken(ctx.db, user.id, termCtx.terminalId);
      ctx.realtime?.broadcast('terminals:updated', {
        terminalId: termCtx.terminalId,
        actorName: user.full_name,
      });
      res.json({
        user,
        token,
        refreshToken,
        permissions: resolveUserPermissions(user),
        settings: await cache.getSettings(() => svc.getSettings(ctx.db)),
      });
    })
  );

  router.post(
    '/auth/refresh',
    asyncHandler(async (req, res) => {
      const { refreshToken } = (req.body || {}) as { refreshToken?: unknown };
      if (typeof refreshToken !== 'string' || !refreshToken.trim()) {
        throw new AppError(401, 'Refresh token is required', 'REFRESH_TOKEN_INVALID');
      }
      const termCtx = req.terminalContext ?? svc.DEFAULT_TERMINAL;
      await assertLicenseAllowsOperation(ctx.db, ctx.dbPath, termCtx.terminalId, ctx.licenseOptions);
      const rotated = await svc.rotateRefreshToken(ctx.db, refreshToken, req.terminalContext);
      const token = createAuthToken(rotated.user);
      res.json({
        user: rotated.user,
        token,
        refreshToken: rotated.refreshToken,
        permissions: resolveUserPermissions(rotated.user),
        settings: await cache.getSettings(() => svc.getSettings(ctx.db)),
      });
    })
  );

  router.post(
    '/auth/logout',
    asyncHandler(async (req, res) => {
      const { refreshToken } = (req.body || {}) as { refreshToken?: unknown };
      if (typeof refreshToken === 'string' && refreshToken.trim()) {
        await svc.revokeRefreshToken(ctx.db, refreshToken);
      }
      res.json({ ok: true });
    })
  );

  router.get(
    '/auth/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.currentUser!;
      res.json({
        user,
        permissions: resolveUserPermissions(user),
        settings: await cache.getSettings(() => svc.getSettings(ctx.db)),
      });
    })
  );

  // Settings
  router.get(
    '/settings',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json(await cache.getSettings(() => svc.getSettings(ctx.db)));
    })
  );

  router.put(
    '/settings',
    requireAuth,
    requirePermission('settings.manage'),
    asyncHandler(async (req, res) => {
      const updated = await svc.updateSettings(ctx.db, req.currentUser!, req.body || {});
      await cache.onSettingsUpdated(updated);
      ctx.realtime?.broadcast('settings:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.json(updated);
    })
  );

  // Admin-only Data Management
  router.post(
    '/data-management/delete-all-products',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = await svc.deleteAllProducts(ctx.db, req.currentUser!);
      await cache.invalidateAll();
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.json(result);
    })
  );

  router.post(
    '/data-management/reset-all-stock',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = await svc.resetAllStockToZero(ctx.db, req.currentUser!);
      await cache.onStockAdjusted();
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.json(result);
    })
  );

  router.post(
    '/data-management/reset-negative-stock',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = await svc.resetNegativeStockToZero(ctx.db, req.currentUser!);
      await cache.onStockAdjusted();
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.json(result);
    })
  );

  // Users & Roles
  router.get(
    '/users',
    requireAuth,
    requirePermission('users.manage'),
    asyncHandler(async (_req, res) => {
      res.json({
        users: await svc.listUsers(ctx.db),
        rolePermissions: ROLE_PERMISSIONS,
        allPermissions: ALL_PERMISSION_KEYS,
      });
    })
  );

  router.post(
    '/users',
    requireAuth,
    requirePermission('users.manage'),
    asyncHandler(async (req, res) => {
      const created = await svc.createUser(ctx.db, req.currentUser!, req.body || {});
      res.status(201).json(created);
    })
  );

  router.put(
    '/users/:id',
    requireAuth,
    requirePermission('users.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid user ID');
      res.json(await svc.updateUser(ctx.db, req.currentUser!, id, req.body || {}));
    })
  );

  // Categories
  router.get(
    '/categories',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (_req, res) => {
      res.json(await cache.getCategories(() => svc.listCategories(ctx.db)));
    })
  );

  router.post(
    '/categories',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const created = await svc.createCategory(ctx.db, req.currentUser!, req.body || {});
      await cache.onCategoryChanged();
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.status(201).json(created);
    })
  );

  router.delete(
    '/categories/:id',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid category ID');
      const result = await svc.deleteCategory(ctx.db, req.currentUser!, id);
      await cache.onCategoryChanged();
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.json(result);
    })
  );

  // Products
  router.get(
    '/products',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (req, res) => {
      const activeOnly = req.query.active === 'true';
      if (req.query.paginated === 'true') {
        const search = String(req.query.search || '').trim();
        const barcode = String(req.query.barcode || '').trim();
        const favoritesOnly = req.query.favoritesOnly === 'true';
        const rawCategoryId = req.query.categoryId ? Number.parseInt(String(req.query.categoryId), 10) : NaN;
        const categoryId = Number.isFinite(rawCategoryId) && rawCategoryId > 0 ? rawCategoryId : null;
        const page = req.query.page ? Number.parseInt(String(req.query.page), 10) || 1 : 1;
        const pageSize = req.query.pageSize ? Number.parseInt(String(req.query.pageSize), 10) || 20 : 20;
        const data = await cache.getProductsPage(
          { activeOnly, search, barcode, categoryId, favoritesOnly, page, pageSize },
          () =>
            svc.listProductsPage(ctx.db, {
              includeInactive: !activeOnly,
              search,
              barcode,
              categoryId,
              favoritesOnly,
              page,
              pageSize,
            })
        );
        res.json(data);
        return;
      }
      const products = await cache.getProducts(activeOnly, () => svc.listProducts(ctx.db, !activeOnly));
      res.json(products);
    })
  );

  router.get(
    '/products/barcode/:code',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (req, res) => {
      const code = String(req.params.code || '');
      const match = await cache.getProductByBarcode(code, () => svc.findProductByBarcode(ctx.db, code));
      if (!match) {
        res.status(404).json({ error: 'Barcode not found', code: 'BARCODE_NOT_FOUND' });
        return;
      }
      res.json(match);
    })
  );

  router.post(
    '/products',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const created = await svc.createProduct(ctx.db, req.currentUser!, req.body || {});
      await cache.onProductCreated(created);
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: created.id,
      });
      res.status(201).json(created);
    })
  );

  router.post(
    '/products/import-csv',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const canEditPrice = hasUserPermission(req.currentUser!, 'products.edit_price');
      const result = await svc.importProductsFromCsv(ctx.db, req.currentUser!, req.body || {}, canEditPrice);
      await cache.onProductsBulkImported();
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.status(201).json(result);
    })
  );

  router.put(
    '/products/:id',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid product ID');
      const canEditPrice = hasUserPermission(req.currentUser!, 'products.edit_price');
      const updated = await svc.updateProduct(ctx.db, req.currentUser!, id, req.body || {}, canEditPrice);
      await cache.onProductUpdated(updated);
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: updated.id,
      });
      res.json(updated);
    })
  );

  router.delete(
    '/products/:id',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid product ID');
      const result = await svc.deleteProduct(ctx.db, req.currentUser!, id);
      await cache.onProductDeleted();
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(result);
    })
  );

  // Product Discounts & Promotions
  router.get(
    '/discounts',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (req, res) => {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const status = typeof req.query.status === 'string' ? (req.query.status as 'all' | 'active' | 'scheduled' | 'expired' | 'exhausted' | 'paused') : undefined;
      const productId = req.query.productId ? Number.parseInt(String(req.query.productId), 10) : undefined;
      res.json(
        await svc.listProductDiscounts(ctx.db, {
          search,
          status,
          productId: productId && Number.isInteger(productId) ? productId : undefined,
        })
      );
    })
  );

  router.post(
    '/discounts',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const created = await svc.createProductDiscount(ctx.db, req.currentUser!, req.body || {});
      await cache.onProductDeleted();
      ctx.realtime?.broadcast('discount:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: created.id,
      });
      res.status(201).json(created);
    })
  );

  router.put(
    '/discounts/:id',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid discount ID');
      const updated = await svc.updateProductDiscount(ctx.db, req.currentUser!, id, req.body || {});
      await cache.onProductDeleted();
      ctx.realtime?.broadcast('discount:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: updated.id,
      });
      res.json(updated);
    })
  );

  router.patch(
    '/discounts/:id/toggle',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid discount ID');
      const isActive =
        req.body && typeof req.body.is_active === 'boolean' ? req.body.is_active : undefined;
      const updated = await svc.toggleProductDiscount(ctx.db, req.currentUser!, id, isActive);
      await cache.onProductDeleted();
      ctx.realtime?.broadcast('discount:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: updated.id,
      });
      res.json(updated);
    })
  );

  router.delete(
    '/discounts/:id',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid discount ID');
      const result = await svc.deleteProductDiscount(ctx.db, req.currentUser!, id);
      await cache.onProductDeleted();
      ctx.realtime?.broadcast('discount:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(result);
    })
  );

  // Inventory
  router.get(
    '/inventory/stock',
    requireAuth,
    requirePermission('inventory.view'),
    asyncHandler(async (req, res) => {
      const search = String(req.query.search || '').trim();
      const alertsOnly = req.query.alertsOnly === 'true';
      const page = req.query.page ? Number.parseInt(String(req.query.page), 10) || 1 : 1;
      const pageSize = req.query.pageSize ? Number.parseInt(String(req.query.pageSize), 10) || 50 : 50;
      const data = await cache.getInventoryStock(
        { search, alertsOnly, page, pageSize },
        () => svc.listInventoryStock(ctx.db, { search, alertsOnly, page, pageSize })
      );
      res.json(data);
    })
  );

  router.get(
    '/inventory/movements',
    requireAuth,
    requirePermission('inventory.view'),
    asyncHandler(async (req, res) => {
      const productId = req.query.productId ? Number.parseInt(String(req.query.productId), 10) : undefined;
      if (req.query.paginated === 'true') {
        const search = String(req.query.search || '').trim();
        const page = req.query.page ? Number.parseInt(String(req.query.page), 10) || 1 : 1;
        const pageSize = req.query.pageSize ? Number.parseInt(String(req.query.pageSize), 10) || 50 : 50;
        const data = await cache.getInventoryMovementsPage(
          { productId, search, page, pageSize },
          () => svc.listStockMovementsPage(ctx.db, { productId, search, page, pageSize })
        );
        res.json(data);
        return;
      }
      res.json(await svc.listStockMovements(ctx.db, productId));
    })
  );

  router.post(
    '/inventory/adjust',
    requireAuth,
    requirePermission('inventory.adjust'),
    asyncHandler(async (req, res) => {
      const adjusted = await svc.adjustStock(ctx.db, req.currentUser!, req.body || {});
      const updatedProduct = await svc.getProductById(ctx.db, adjusted.product_id);
      await cache.onStockAdjusted(updatedProduct);
      ctx.realtime?.broadcast('product:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: adjusted.product_id,
      });
      res.status(201).json(adjusted);
    })
  );

  // Cash Register Sessions (per-terminal)
  router.get(
    '/cash-sessions/active',
    requireAuth,
    asyncHandler(async (req, res) => {
      const terminalId = req.query.terminalId
        ? String(req.query.terminalId)
        : (req.terminalContext?.terminalId || svc.DEFAULT_TERMINAL.terminalId);
      res.json({
        session: await cache.getActiveCashSession(terminalId, () =>
          svc.getActiveCashSession(ctx.db, terminalId)
        ),
      });
    })
  );

  router.get(
    '/cash-sessions/active-all',
    requireAuth,
    requirePermission('cash.history'),
    asyncHandler(async (_req, res) => {
      res.json(await svc.listActiveCashSessions(ctx.db));
    })
  );

  router.get(
    '/cash-sessions',
    requireAuth,
    requirePermission('cash.history'),
    asyncHandler(async (_req, res) => {
      res.json(await cache.getCashSessions(() => svc.listCashSessions(ctx.db)));
    })
  );

  router.post(
    '/cash-sessions/open',
    requireAuth,
    requirePermission('cash.manage'),
    asyncHandler(async (req, res) => {
      const session = await svc.openCashSession(ctx.db, req.currentUser!, req.body || {}, req.terminalContext);
      await cache.onCashSessionChanged();
      ctx.realtime?.broadcast('cash:changed', {
        terminalId: session.terminal_id,
        actorName: req.currentUser!.full_name,
        entityId: session.id,
      });
      res.status(201).json(session);
    })
  );

  router.post(
    '/cash-sessions/:id/close',
    requireAuth,
    requirePermission('cash.close'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid cash session ID');
      const session = await svc.closeCashSession(ctx.db, req.currentUser!, id, req.body || {});
      await cache.onCashSessionChanged();
      ctx.realtime?.broadcast('cash:changed', {
        terminalId: session.terminal_id,
        actorName: req.currentUser!.full_name,
        entityId: session.id,
      });
      if (session.destination_cash_box_id) {
        ctx.realtime?.broadcast('cash_box:changed', {
          terminalId: session.terminal_id,
          actorName: req.currentUser!.full_name,
          entityId: session.destination_cash_box_id,
        });
      }
      res.json(session);
    })
  );

  // Cash Boxes Management (Immutable Ledger)
  router.get(
    '/cash-boxes/active',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json(await svc.listActiveCashBoxes(ctx.db));
    })
  );

  router.get(
    '/cash-boxes/stats',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const cashBoxId = req.query.cashBoxId ? Number.parseInt(String(req.query.cashBoxId), 10) : null;
      res.json(
        await svc.getCashBoxesStats(ctx.db, {
          cashBoxId: cashBoxId && Number.isInteger(cashBoxId) && cashBoxId > 0 ? cashBoxId : null,
          txType: req.query.txType ? String(req.query.txType) : null,
          startDate: req.query.startDate ? String(req.query.startDate) : null,
          endDate: req.query.endDate ? String(req.query.endDate) : null,
        })
      );
    })
  );

  router.get(
    '/cash-boxes/transactions',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const cashBoxId = req.query.cashBoxId ? Number.parseInt(String(req.query.cashBoxId), 10) : null;
      res.json(
        await svc.listCashBoxTransactions(ctx.db, {
          cashBoxId: cashBoxId && Number.isInteger(cashBoxId) && cashBoxId > 0 ? cashBoxId : null,
          txType: req.query.txType ? String(req.query.txType) : null,
          startDate: req.query.startDate ? String(req.query.startDate) : null,
          endDate: req.query.endDate ? String(req.query.endDate) : null,
          page: req.query.page ? Number(req.query.page) : 1,
          pageSize: req.query.pageSize ? Number(req.query.pageSize) : 50,
        })
      );
    })
  );

  router.post(
    '/cash-boxes/transfer',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = await svc.transferBetweenCashBoxes(ctx.db, req.currentUser!, req.body || {});
      ctx.realtime?.broadcast('cash_box:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: result.transfer_group_id,
      });
      res.status(201).json(result);
    })
  );

  router.get(
    '/cash-boxes',
    requireAuth,
    requireAdmin,
    asyncHandler(async (_req, res) => {
      res.json(await svc.listCashBoxes(ctx.db));
    })
  );

  router.post(
    '/cash-boxes',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const created = await svc.createCashBox(ctx.db, req.currentUser!, req.body || {});
      ctx.realtime?.broadcast('cash_box:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: created.id,
      });
      res.status(201).json(created);
    })
  );

  const handleUpdateCashBox = asyncHandler(async (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw new AppError(400, 'Invalid cash box ID');
    const updated = await svc.updateCashBox(ctx.db, req.currentUser!, id, req.body || {});
    ctx.realtime?.broadcast('cash_box:changed', {
      terminalId: req.terminalContext?.terminalId,
      actorName: req.currentUser!.full_name,
      entityId: updated.id,
    });
    res.json(updated);
  });

  router.put('/cash-boxes/:id', requireAuth, requireAdmin, handleUpdateCashBox);
  router.patch('/cash-boxes/:id', requireAuth, requireAdmin, handleUpdateCashBox);

  router.post(
    '/cash-boxes/:id/deposit',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid cash box ID');
      const result = await svc.depositToCashBox(ctx.db, req.currentUser!, id, req.body || {});
      ctx.realtime?.broadcast('cash_box:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.status(201).json(result);
    })
  );

  router.post(
    '/cash-boxes/:id/withdraw',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid cash box ID');
      const result = await svc.withdrawFromCashBox(ctx.db, req.currentUser!, id, req.body || {});
      ctx.realtime?.broadcast('cash_box:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.status(201).json(result);
    })
  );

  // Sales & POS
  router.get(
    '/sales',
    requireAuth,
    requirePermission('invoices.view'),
    asyncHandler(async (req, res) => {
      if (req.query.paginated === 'true') {
        const search = typeof req.query.search === 'string' ? req.query.search : undefined;
        const page = req.query.page ? Number.parseInt(String(req.query.page), 10) || 1 : 1;
        const pageSize = req.query.pageSize ? Number.parseInt(String(req.query.pageSize), 10) || 20 : 20;
        res.json(await svc.listSalesPage(ctx.db, { search, page, pageSize }));
        return;
      }
      res.json(await svc.listSales(ctx.db));
    })
  );

  router.get(
    '/sales/:id',
    requireAuth,
    requirePermission('invoices.view'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid sale ID');
      res.json(await svc.getSaleById(ctx.db, id));
    })
  );

  router.post(
    '/sales',
    requireAuth,
    requirePermission('pos.sell'),
    asyncHandler(async (req, res) => {
      const lang = req.headers['accept-language'] === 'ar' ? 'ar' : 'fr';
      const headerKey = decodeHeaderValue(req.headers['x-idempotency-key']);
      const bodyObj = (req.body || {}) as Record<string, unknown>;
      const idempotencyKey =
        headerKey ||
        (typeof bodyObj.idempotency_key === 'string' ? bodyObj.idempotency_key.trim() : '');
      const sale = await svc.createSale(
        ctx.db,
        req.currentUser!,
        {
          items: bodyObj.items as svc.SaleLineInput[],
          amount_received_cents: bodyObj.amount_received_cents as number,
          idempotency_key: idempotencyKey || undefined,
          customer_id:
            bodyObj.customer_id !== undefined && bodyObj.customer_id !== null
              ? Number(bodyObj.customer_id)
              : null,
          loyalty_points_to_redeem:
            bodyObj.loyalty_points_to_redeem !== undefined
              ? Number(bodyObj.loyalty_points_to_redeem)
              : undefined,
          loyalty_reward_id:
            bodyObj.loyalty_reward_id !== undefined && bodyObj.loyalty_reward_id !== null
              ? Number(bodyObj.loyalty_reward_id)
              : null,
        },
        lang,
        req.terminalContext
      );
      const isDeduplicated = Boolean((sale as { deduplicated?: boolean }).deduplicated);
      if (!isDeduplicated) {
        await cache.onSaleCreated();
        ctx.realtime?.broadcast('sale:created', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
          entityId: (sale as { id?: number }).id,
        });
        if ((sale as { customer_id?: number | null }).customer_id) {
          ctx.realtime?.broadcast('loyalty:changed', {
            terminalId: req.terminalContext?.terminalId,
            actorName: req.currentUser!.full_name,
            entityId: (sale as { customer_id?: number }).customer_id,
          });
        }
        if (Number((sale as { promo_discount_cents?: number }).promo_discount_cents || 0) > 0) {
          await cache.onProductDeleted();
          ctx.realtime?.broadcast('discount:changed', {
            terminalId: req.terminalContext?.terminalId,
            actorName: req.currentUser!.full_name,
            entityId: (sale as { id?: number }).id,
          });
        }
      }
      res.status(isDeduplicated ? 200 : 201).json(sale);
    })
  );

  router.post(
    '/sales/:id/void',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (req.currentUser!.role !== 'admin' && req.currentUser!.role !== 'manager') {
        throw new AppError(403, 'Only admin or manager can void sales', 'FORBIDDEN');
      }
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid sale ID');
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const voided = await svc.voidSale(ctx.db, req.currentUser!, id, reason);
      await cache.onSaleCreated();
      ctx.realtime?.broadcast('sale:voided', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      if ((voided as { customer_id?: number | null }).customer_id) {
        ctx.realtime?.broadcast('loyalty:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
          entityId: (voided as { customer_id?: number }).customer_id,
        });
      }
      if (Number((voided as { promo_discount_cents?: number }).promo_discount_cents || 0) > 0) {
        await cache.onProductDeleted();
        ctx.realtime?.broadcast('discount:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
          entityId: id,
        });
      }
      res.json(voided);
    })
  );

  // Returns
  router.get(
    '/returns',
    requireAuth,
    requirePermission('returns.view'),
    asyncHandler(async (_req, res) => {
      res.json(await svc.listReturns(ctx.db));
    })
  );

  router.get(
    '/returns/:id',
    requireAuth,
    requirePermission('returns.view'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid return ID');
      res.json(await svc.getReturnById(ctx.db, id));
    })
  );

  router.post(
    '/returns',
    requireAuth,
    requirePermission('returns.create'),
    asyncHandler(async (req, res) => {
      const lang = req.headers['accept-language'] === 'ar' ? 'ar' : 'fr';
      const ret = await svc.createReturn(ctx.db, req.currentUser!, req.body || {}, lang, req.terminalContext);
      await cache.onReturnCreated();
      ctx.realtime?.broadcast('return:created', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: (ret as { id?: number }).id,
      });
      if ((ret as { customer_id?: number | null }).customer_id) {
        ctx.realtime?.broadcast('loyalty:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
          entityId: (ret as { customer_id?: number }).customer_id,
        });
      }
      res.status(201).json(ret);
    })
  );

  // Suppliers
  router.get(
    '/suppliers',
    requireAuth,
    requirePermission('suppliers.view'),
    asyncHandler(async (_req, res) => {
      res.json(await cache.getSuppliers(() => svc.listSuppliers(ctx.db)));
    })
  );

  router.post(
    '/suppliers',
    requireAuth,
    requirePermission('suppliers.manage'),
    asyncHandler(async (req, res) => {
      const created = await svc.createSupplier(ctx.db, req.currentUser!, req.body || {});
      await cache.onSupplierChanged();
      ctx.realtime?.broadcast('supplier:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.status(201).json(created);
    })
  );

  router.put(
    '/suppliers/:id',
    requireAuth,
    requirePermission('suppliers.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid supplier ID');
      const updated = await svc.updateSupplier(ctx.db, req.currentUser!, id, req.body || {});
      await cache.onSupplierChanged(id);
      ctx.realtime?.broadcast('supplier:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(updated);
    })
  );

  router.get(
    '/suppliers/:id/statement',
    requireAuth,
    requirePermission('suppliers.view'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid supplier ID');
      res.json(await cache.getSupplierStatement(id, () => svc.getSupplierStatement(ctx.db, id)));
    })
  );

  router.post(
    '/suppliers/:id/payments',
    requireAuth,
    requirePermission('suppliers.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid supplier ID');
      const payment = await svc.recordSupplierPayment(
        ctx.db,
        req.currentUser!,
        { ...req.body, supplier_id: id },
        req.terminalContext
      );
      await cache.onSupplierChanged(id);
      ctx.realtime?.broadcast('supplier:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      if ((payment as { cash_box_id?: number | null })?.cash_box_id) {
        ctx.realtime?.broadcast('cash_box:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
          entityId: (payment as { cash_box_id?: number | null }).cash_box_id!,
        });
      }
      res.status(201).json(payment);
    })
  );

  // Purchases
  router.get(
    '/purchases',
    requireAuth,
    requirePermission('purchases.view'),
    asyncHandler(async (req, res) => {
      if (req.query.paginated === 'true') {
        const search = typeof req.query.search === 'string' ? req.query.search : undefined;
        const status = typeof req.query.status === 'string' ? req.query.status : undefined;
        const page = req.query.page ? Number.parseInt(String(req.query.page), 10) || 1 : 1;
        const pageSize = req.query.pageSize ? Number.parseInt(String(req.query.pageSize), 10) || 20 : 20;
        res.json(await svc.listPurchasesPage(ctx.db, { search, status, page, pageSize }));
        return;
      }
      res.json(await svc.listPurchases(ctx.db));
    })
  );

  router.get(
    '/purchases/:id',
    requireAuth,
    requirePermission('purchases.view'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid purchase ID');
      res.json(await svc.getPurchaseById(ctx.db, id));
    })
  );

  router.post(
    '/purchases',
    requireAuth,
    requirePermission('purchases.create'),
    asyncHandler(async (req, res) => {
      const purchase = await svc.createPurchaseInvoice(
        ctx.db,
        req.currentUser!,
        req.body || {},
        req.terminalContext
      );
      const supplierId = Number(req.body?.supplier_id);
      await cache.onPurchaseCreated(Number.isFinite(supplierId) ? supplierId : undefined);
      ctx.realtime?.broadcast('purchase:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: (purchase as { id?: number }).id,
      });
      if ((purchase as { cash_box_id?: number | null })?.cash_box_id) {
        ctx.realtime?.broadcast('cash_box:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
          entityId: (purchase as { cash_box_id?: number | null }).cash_box_id!,
        });
      }
      res.status(201).json(purchase);
    })
  );

  // Expenses
  router.get(
    '/expenses',
    requireAuth,
    requirePermission('expenses.view'),
    asyncHandler(async (req, res) => {
      res.json(
        await svc.listExpenses(ctx.db, {
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
          category: req.query.category ? String(req.query.category) : undefined,
        })
      );
    })
  );

  router.post(
    '/expenses',
    requireAuth,
    requirePermission('expenses.manage'),
    asyncHandler(async (req, res) => {
      const created = await svc.createExpense(ctx.db, req.currentUser!, req.body || {}, req.terminalContext);
      const supplierId = Number(req.body?.supplier_id);
      await cache.onExpenseChanged(Number.isFinite(supplierId) ? supplierId : undefined);
      ctx.realtime?.broadcast('expense:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      if ((created as { cash_box_id?: number | null })?.cash_box_id) {
        ctx.realtime?.broadcast('cash_box:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
          entityId: (created as { cash_box_id?: number | null }).cash_box_id!,
        });
      }
      res.status(201).json(created);
    })
  );

  // Dashboard & Reports
  router.get(
    '/dashboard',
    requireAuth,
    requirePermission('dashboard.view'),
    asyncHandler(async (req, res) => {
      const rawMode = req.query.mode ? String(req.query.mode) : undefined;
      const mode = rawMode === 'session' ? 'session' : rawMode === 'today' ? 'today' : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const effectiveMode = mode || (startDate || endDate ? 'range' : 'today');
      const requestedTerminalId =
        typeof req.query.terminalId === 'string' && req.query.terminalId.trim()
          ? req.query.terminalId.trim()
          : undefined;
      const parsedSessionId =
        typeof req.query.sessionId === 'string' && req.query.sessionId.trim()
          ? Number.parseInt(req.query.sessionId.trim(), 10)
          : undefined;
      const requestedSessionId =
        parsedSessionId && Number.isInteger(parsedSessionId) && parsedSessionId > 0
          ? parsedSessionId
          : undefined;
      const scopeTerminalId =
        requestedTerminalId ||
        (effectiveMode === 'session'
          ? req.terminalContext?.terminalId || svc.DEFAULT_TERMINAL.terminalId
          : 'ALL');
      const onlineIds = ctx.realtime?.getOnlineTerminalIds();
      res.json(
        await cache.getDashboard(
          startDate,
          endDate,
          () =>
            svc.getDashboardMetrics(
              ctx.db,
              startDate,
              endDate,
              effectiveMode,
              scopeTerminalId,
              onlineIds,
              requestedSessionId
            ),
          effectiveMode,
          scopeTerminalId,
          requestedSessionId
        )
      );
    })
  );

  router.get(
    '/reports',
    requireAuth,
    requirePermission('reports.view'),
    asyncHandler(async (req, res) => {
      const filters = {
        startDate: req.query.startDate ? String(req.query.startDate) : undefined,
        endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        categoryId: req.query.categoryId ? Number(req.query.categoryId) : undefined,
        productId: req.query.productId ? Number(req.query.productId) : undefined,
        supplierId: req.query.supplierId ? Number(req.query.supplierId) : undefined,
        userId: req.query.userId ? Number(req.query.userId) : undefined,
      };
      res.json(await cache.getReports(filters, () => svc.getReports(ctx.db, filters)));
    })
  );

  // Audit & Backups
  router.get(
    '/audit-logs',
    requireAuth,
    requirePermission('audit.view'),
    asyncHandler(async (_req, res) => {
      res.json(await svc.listAuditLogs(ctx.db));
    })
  );

  router.get(
    '/backups',
    requireAuth,
    requirePermission('backup.manage'),
    asyncHandler(async (_req, res) => {
      res.json(await svc.listBackups(ctx.db));
    })
  );

  router.post(
    '/backups',
    requireAuth,
    requirePermission('backup.manage'),
    asyncHandler(async (req, res) => {
      res.status(201).json(await svc.createDatabaseBackup(ctx.db, ctx.backupDir, req.currentUser!, 'manual'));
    })
  );

  router.post(
    '/backups/restore',
    requireAuth,
    requirePermission('backup.manage'),
    asyncHandler(async (req, res) => {
      const { filename } = req.body || {};
      if (typeof filename !== 'string') throw new AppError(400, 'Backup filename is required');
      const result = await svc.restoreDatabaseFromBackup(ctx, ctx.backupDir, filename, req.currentUser!);
      svc.invalidateTerminalActivityCache(ctx.db);
      await cache.invalidateAll();
      ctx.realtime?.broadcast('database:restored', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.json(result);
    })
  );

  router.post(
    '/backups/import',
    requireAuth,
    requirePermission('backup.manage'),
    express.raw({ type: 'application/octet-stream', limit: '200mb' }),
    asyncHandler(async (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        throw new AppError(400, 'Backup file is required');
      }
      let originalFilename = 'imported_backup.db';
      const rawHeader = req.headers['x-backup-filename'];
      if (typeof rawHeader === 'string' && rawHeader.trim()) {
        try {
          originalFilename = decodeURIComponent(rawHeader.trim());
        } catch {
          originalFilename = rawHeader.trim();
        }
      }
      const result = await svc.importDatabaseFromBuffer(
        ctx,
        ctx.backupDir,
        req.body,
        originalFilename,
        req.currentUser!
      );
      svc.invalidateTerminalActivityCache(ctx.db);
      await cache.invalidateAll();
      ctx.realtime?.broadcast('database:restored', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.json(result);
    })
  );

  router.get('/backups/download/:filename', requireAuth, requirePermission('backup.manage'), (req, res) => {
    const safePath = resolveSafeBackupPath(ctx.backupDir, req.params.filename);
    if (!fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Backup file not found' });
      return;
    }
    res.download(safePath);
  });

  // Customer-Requested Missing Products
  router.get(
    '/product-requests',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (_req, res) => {
      res.json(await svc.listPendingProductRequests(ctx.db));
    })
  );

  router.post(
    '/product-requests',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (req, res) => {
      const { product_name, notes } = (req.body || {}) as {
        product_name?: unknown;
        notes?: unknown;
      };
      const created = await svc.createProductRequest(ctx.db, req.currentUser!, {
        product_name,
        notes,
      });
      ctx.realtime?.broadcast('product_request:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: created.id,
      });
      res.status(201).json(created);
    })
  );

  router.post(
    '/product-requests/:id/purchased',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, 'Invalid product request id');
      }
      const result = await svc.markProductRequestPurchased(ctx.db, req.currentUser!, id);
      ctx.realtime?.broadcast('product_request:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(result);
    })
  );

  // Loyalty Card & Points System (Carte de fidélité)
  router.get(
    '/loyalty/settings',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json(await svc.getLoyaltySettings(ctx.db));
    })
  );

  router.put(
    '/loyalty/settings',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const updated = await svc.updateLoyaltySettings(ctx.db, req.currentUser!, req.body || {});
      await cache.onSettingsUpdated(await svc.getSettings(ctx.db));
      ctx.realtime?.broadcast('loyalty:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.json(updated);
    })
  );

  router.get(
    '/loyalty/customers',
    requireAuth,
    asyncHandler(async (req, res) => {
      const search = typeof req.query.q === 'string' ? req.query.q : undefined;
      const includeInactive = req.query.activeOnly !== 'true';
      if (req.query.paginated === 'true') {
        const page = req.query.page ? Number.parseInt(String(req.query.page), 10) || 1 : 1;
        const pageSize = req.query.pageSize ? Number.parseInt(String(req.query.pageSize), 10) || 20 : 20;
        res.json(
          await svc.listLoyaltyCustomersPage(ctx.db, {
            search,
            includeInactive,
            page,
            pageSize,
          })
        );
        return;
      }
      res.json(await svc.listLoyaltyCustomers(ctx.db, search, includeInactive));
    })
  );

  router.get(
    '/loyalty/customers/lookup',
    requireAuth,
    asyncHandler(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const customer = await svc.lookupLoyaltyCustomer(ctx.db, q);
      if (!customer) {
        throw new AppError(404, 'Loyalty customer not found', 'LOYALTY_CUSTOMER_NOT_FOUND');
      }
      res.json(customer);
    })
  );

  router.post(
    '/loyalty/customers',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (
        !hasUserPermission(req.currentUser!, 'pos.sell') &&
        req.currentUser!.role !== 'admin' &&
        req.currentUser!.role !== 'manager'
      ) {
        throw new AppError(403, 'Insufficient permissions to create loyalty customer', 'FORBIDDEN');
      }
      const created = await svc.createLoyaltyCustomer(ctx.db, req.currentUser!, req.body || {});
      ctx.realtime?.broadcast('loyalty:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: created.id,
      });
      res.status(201).json(created);
    })
  );

  router.get(
    '/loyalty/customers/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid loyalty customer ID');
      res.json(await svc.getLoyaltyCustomerDetail(ctx.db, id));
    })
  );

  router.put(
    '/loyalty/customers/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (req.currentUser!.role !== 'admin' && req.currentUser!.role !== 'manager') {
        throw new AppError(403, 'Only admin or manager can update loyalty customers', 'FORBIDDEN');
      }
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid loyalty customer ID');
      const updated = await svc.updateLoyaltyCustomer(ctx.db, req.currentUser!, id, req.body || {});
      ctx.realtime?.broadcast('loyalty:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(updated);
    })
  );

  router.post(
    '/loyalty/customers/:id/reissue',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (req.currentUser!.role !== 'admin' && req.currentUser!.role !== 'manager') {
        throw new AppError(403, 'Only admin or manager can reissue loyalty cards', 'FORBIDDEN');
      }
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid loyalty customer ID');
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const updated = await svc.reissueLoyaltyCard(ctx.db, req.currentUser!, id, reason);
      ctx.realtime?.broadcast('loyalty:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(updated);
    })
  );

  router.post(
    '/loyalty/customers/:id/adjust',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid loyalty customer ID');
      const delta = Number(req.body?.points_delta);
      const notes = String(req.body?.notes || '');
      const detail = await svc.adjustLoyaltyPoints(ctx.db, req.currentUser!, id, delta, notes);
      ctx.realtime?.broadcast('loyalty:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(detail);
    })
  );

  router.get(
    '/loyalty/rewards',
    requireAuth,
    asyncHandler(async (req, res) => {
      const includeInactive = req.query.activeOnly !== 'true';
      res.json(await svc.listLoyaltyRewards(ctx.db, includeInactive));
    })
  );

  router.post(
    '/loyalty/rewards',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const created = await svc.createLoyaltyReward(ctx.db, req.currentUser!, req.body || {});
      ctx.realtime?.broadcast('loyalty:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: created.id,
      });
      res.status(201).json(created);
    })
  );

  router.put(
    '/loyalty/rewards/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid reward ID');
      const updated = await svc.updateLoyaltyReward(ctx.db, req.currentUser!, id, req.body || {});
      ctx.realtime?.broadcast('loyalty:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(updated);
    })
  );

  router.delete(
    '/loyalty/rewards/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid reward ID');
      const deleted = await svc.deleteLoyaltyReward(ctx.db, req.currentUser!, id);
      ctx.realtime?.broadcast('loyalty:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(deleted);
    })
  );

  // Employee Payroll (Gestion de la paie des employés)
  router.get(
    '/payroll/my-status',
    requireAuth,
    asyncHandler(async (req, res) => {
      const openShift = await svc.getMyOpenAttendance(ctx.db, req.currentUser!.id);
      res.json({ openShift });
    })
  );

  router.post(
    '/payroll/clock-in',
    requireAuth,
    asyncHandler(async (req, res) => {
      const created = await svc.clockInEmployee(ctx.db, req.currentUser!, {
        user_id: req.body?.user_id !== undefined ? Number(req.body.user_id) : undefined,
        clock_in_at: typeof req.body?.clock_in_at === 'string' ? req.body.clock_in_at : undefined,
        work_date: typeof req.body?.work_date === 'string' ? req.body.work_date : undefined,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: created.id,
      });
      res.status(201).json(created);
    })
  );

  router.post(
    '/payroll/attendance/:id/clock-out',
    requireAuth,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid attendance ID');
      const updated = await svc.clockOutEmployee(ctx.db, req.currentUser!, id, {
        clock_out_at: typeof req.body?.clock_out_at === 'string' ? req.body.clock_out_at : undefined,
        break_minutes: req.body?.break_minutes !== undefined ? Number(req.body.break_minutes) : undefined,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: updated.id,
      });
      res.json(updated);
    })
  );

  router.get(
    '/payroll/settings',
    requireAuth,
    requireAdmin,
    asyncHandler(async (_req, res) => {
      res.json(await svc.getPayrollSettings(ctx.db));
    })
  );

  router.put(
    '/payroll/settings',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const updated = await svc.updatePayrollSettings(ctx.db, req.currentUser!, req.body || {});
      await cache.onSettingsUpdated(await svc.getSettings(ctx.db));
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      ctx.realtime?.broadcast('settings:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
      });
      res.json(updated);
    })
  );

  router.get(
    '/payroll/overview',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const period = typeof req.query.period === 'string' ? req.query.period : undefined;
      res.json(await svc.getPayrollOverview(ctx.db, period));
    })
  );

  router.put(
    '/payroll/profiles/:userId',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const userId = Number.parseInt(req.params.userId, 10);
      if (Number.isNaN(userId)) throw new AppError(400, 'Invalid employee ID');
      const profile = await svc.upsertEmployeePayrollProfile(ctx.db, req.currentUser!, userId, req.body || {});
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: userId,
      });
      res.json(profile);
    })
  );

  router.get(
    '/payroll/attendance',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const periodMonth = typeof req.query.period === 'string' ? req.query.period : undefined;
      const userId = req.query.userId ? Number(req.query.userId) : undefined;
      res.json(
        await svc.listAttendance(ctx.db, {
          periodMonth,
          userId: userId && Number.isInteger(userId) ? userId : undefined,
        })
      );
    })
  );

  router.post(
    '/payroll/attendance',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const created = await svc.createManualAttendance(ctx.db, req.currentUser!, req.body || {});
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: created.id,
      });
      res.status(201).json(created);
    })
  );

  router.put(
    '/payroll/attendance/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid attendance ID');
      const updated = await svc.updateAttendance(ctx.db, req.currentUser!, id, req.body || {});
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(updated);
    })
  );

  router.delete(
    '/payroll/attendance/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid attendance ID');
      const deleted = await svc.deleteAttendance(ctx.db, req.currentUser!, id);
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(deleted);
    })
  );

  router.get(
    '/payroll/adjustments',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const periodMonth = typeof req.query.period === 'string' ? req.query.period : undefined;
      const userId = req.query.userId ? Number(req.query.userId) : undefined;
      const entryType =
        req.query.entryType === 'absence' ||
        req.query.entryType === 'advance' ||
        req.query.entryType === 'deduction'
          ? req.query.entryType
          : undefined;
      res.json(
        await svc.listPayrollAdjustments(ctx.db, {
          periodMonth,
          userId: userId && Number.isInteger(userId) ? userId : undefined,
          entryType,
        })
      );
    })
  );

  router.post(
    '/payroll/adjustments',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = await svc.createPayrollAdjustment(
        ctx.db,
        req.currentUser!,
        req.body || {},
        req.terminalContext
      );
      if (result.expenseCreated) {
        await cache.onExpenseChanged();
        ctx.realtime?.broadcast('expense:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
        });
      }
      if (result.cashBoxUpdated) {
        ctx.realtime?.broadcast('cash_box:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
        });
      }
      if (result.cashSessionUpdated) {
        ctx.realtime?.broadcast('cash:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
        });
      }
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: result.adjustment.id,
      });
      res.status(201).json(result.adjustment);
    })
  );

  router.delete(
    '/payroll/adjustments/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid adjustment ID');
      const deleted = await svc.deletePayrollAdjustment(ctx.db, req.currentUser!, id);
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: id,
      });
      res.json(deleted);
    })
  );

  router.get(
    '/payroll/payments',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const periodMonth = typeof req.query.period === 'string' ? req.query.period : undefined;
      const userId = req.query.userId ? Number(req.query.userId) : undefined;
      res.json(
        await svc.listSalaryPayments(ctx.db, {
          periodMonth,
          userId: userId && Number.isInteger(userId) ? userId : undefined,
        })
      );
    })
  );

  router.post(
    '/payroll/payments',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = await svc.recordSalaryPayment(
        ctx.db,
        req.currentUser!,
        req.body || {},
        req.terminalContext
      );
      await cache.onExpenseChanged();
      ctx.realtime?.broadcast('expense:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: result.expenseId,
      });
      if (result.cashBoxUpdated) {
        ctx.realtime?.broadcast('cash_box:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
        });
      }
      if (result.cashSessionUpdated) {
        ctx.realtime?.broadcast('cash:changed', {
          terminalId: req.terminalContext?.terminalId,
          actorName: req.currentUser!.full_name,
        });
      }
      ctx.realtime?.broadcast('payroll:changed', {
        terminalId: req.terminalContext?.terminalId,
        actorName: req.currentUser!.full_name,
        entityId: result.payment.id,
      });
      res.status(201).json(result.payment);
    })
  );

  router.get(
    '/payroll/reports/:userId',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const userId = Number.parseInt(req.params.userId, 10);
      if (Number.isNaN(userId)) throw new AppError(400, 'Invalid employee ID');
      const period = typeof req.query.period === 'string' ? req.query.period : undefined;
      res.json(await svc.getEmployeeMonthlyReport(ctx.db, userId, period));
    })
  );

  // GitHub Updates
  router.post(
    '/updates/check',
    requireAuth,
    requirePermission('settings.manage'),
    asyncHandler(async (req, res) => {
      const { repo, branch } = (req.body || {}) as { repo?: string; branch?: string };
      const result = await checkGitHubUpdates(ctx.db, req.currentUser!, {
        repo: typeof repo === 'string' ? repo : undefined,
        branch: typeof branch === 'string' ? branch : undefined,
        fetchImpl: ctx.fetchImpl,
        localCommitSha: ctx.localCommitSha,
        liveAppDir: ctx.liveAppDir,
      });
      await cache.onSettingsUpdated(await svc.getSettings(ctx.db));
      res.json(result);
    })
  );

  router.post(
    '/updates/apply',
    requireAuth,
    requirePermission('settings.manage'),
    asyncHandler(async (req, res) => {
      const { repo, branch } = (req.body || {}) as { repo?: string; branch?: string };
      const applied = await applyGitHubUpdateInApp(ctx.db, req.currentUser!, {
        repo: typeof repo === 'string' ? repo : undefined,
        branch: typeof branch === 'string' ? branch : undefined,
        fetchImpl: ctx.fetchImpl,
        liveAppDir: ctx.liveAppDir,
      });
      await cache.onSettingsUpdated(await svc.getSettings(ctx.db));
      res.json(applied);
    })
  );

  router.get(
    '/updates/download',
    requireAuth,
    requirePermission('settings.manage'),
    asyncHandler(async (req, res) => {
      const repo = req.query.repo ? String(req.query.repo) : undefined;
      const branch = req.query.branch ? String(req.query.branch) : undefined;
      const pkg = await downloadGitHubUpdatePackage(ctx.db, req.currentUser!, {
        repo,
        branch,
        fetchImpl: ctx.fetchImpl,
      });
      const safeName =
        path.basename(pkg.filename).replace(/[^a-zA-Z0-9._-]/g, '_') || 'omnipos-update.zip';
      res.setHeader('Content-Type', pkg.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('Content-Length', String(pkg.buffer.length));
      res.send(pkg.buffer);
    })
  );

  // JSON 404 catch-all for unknown /api/* routes
  router.use((req, res) => {
    res.status(404).json({
      error: `API endpoint not found: ${req.method} ${req.path}`,
      code: 'NOT_FOUND',
    });
  });

  // Centralized error handler
  router.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof AppError || err instanceof BackupValidationError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    const logger = ctx.logger ?? getLogger();
    logger.error('API', 'Unhandled API request error', {
      method: req.method,
      path: req.path,
      terminalId: req.terminalContext?.terminalId,
      error: err,
    });
    res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
  });

  return router;
}
