import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PosCache } from './server/cache/posCache.ts';
import { createDatabase } from './server/db.ts';
import type { DbClient } from './server/dbClient.ts';
import { readStoredDbConfig } from './server/dbConfig.ts';
import { openPostgresDatabase } from './server/dbPostgres.ts';
import { getLogger, initServerLogger } from './server/logger.ts';
import { createRealtimeHub } from './server/realtime.ts';
import { createResourceMonitor } from './server/resourceMonitor.ts';
import { createApiRouter, type DbContext } from './server/routes.ts';
import { initPersistentSessionSecret } from './server/security.ts';
import { getConfiguredOriginHosts } from './server/serverConfig.ts';
import { getLicenseStatus } from './server/licenseService.ts';
import { createDatabaseBackup, getSettings } from './server/services/posService.ts';

const appRoot =
  process.env.OMNIPOS_APP_ROOT ||
  (typeof import.meta !== 'undefined' && import.meta.url
    ? path.dirname(fileURLToPath(import.meta.url))
    : process.cwd());
const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.OMNIPOS_DB_PATH || path.resolve(appRoot, 'data', 'omnipos.db');
const BACKUP_DIR = process.env.OMNIPOS_BACKUP_DIR || path.resolve(appRoot, 'backups');

export function isAllowedLanOrigin(origin: string, extraAllowedHosts?: Set<string>): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'file:') return true;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (extraAllowedHosts && extraAllowedHosts.has(host)) return true;
    return host.endsWith('.local');
  } catch {
    return false;
  }
}

export function createLanCorsMiddleware(dbPath: string): express.RequestHandler {
  return (req, res, next) => {
    const origin = req.headers.origin;
    const configuredHosts = getConfiguredOriginHosts(dbPath);
    if (origin && isAllowedLanOrigin(origin, configuredHosts)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader(
        'Vary',
        'Origin, Access-Control-Request-Headers, Access-Control-Request-Private-Network'
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, Accept-Language, X-Terminal-Id, X-Terminal-Name, X-Backup-Filename, X-Idempotency-Key'
      );
      res.setHeader('Access-Control-Max-Age', '86400');
      if (req.headers['access-control-request-private-network'] === 'true') {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  };
}

async function openInitialDatabase(): Promise<{ db: DbClient; startupError: string | null }> {
  const logger = getLogger();
  const stored = readStoredDbConfig(DB_PATH);
  if (stored.engine === 'postgres') {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const pgDb = await openPostgresDatabase(stored.postgres, true);
        logger.info(
          'DB',
          `Connected to PostgreSQL at ${stored.postgres.host}:${stored.postgres.port}/${stored.postgres.database}`
        );
        return { db: pgDb, startupError: null };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 800));
        } else {
          logger.error(
            'DB',
            `PostgreSQL connection failed (${msg}). Falling back to local SQLite so app stays accessible.`
          );
          return { db: createDatabase(DB_PATH), startupError: msg };
        }
      }
    }
  }
  return { db: createDatabase(DB_PATH), startupError: null };
}

let processHandlersRegistered = false;

export async function startServer() {
  const logger = initServerLogger(DB_PATH);
  initPersistentSessionSecret(DB_PATH);
  const app = express();
  const httpServer = http.createServer(app);
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  httpServer.on('error', (err) => {
    logger.error('HTTPServer', 'HTTP server socket/listen error', { error: err });
  });

  // Allow Electron client terminals and LAN browsers to call this local server
  app.use('/api', createLanCorsMiddleware(DB_PATH));

  app.use(express.json({ limit: '25mb' }));

  const { db, startupError } = await openInitialDatabase();
  const cache = new PosCache();
  const ctx: DbContext = {
    db,
    dbPath: DB_PATH,
    backupDir: BACKUP_DIR,
    cache,
    logger,
    port: PORT,
    dbStartupError: startupError,
  };
  const realtime = createRealtimeHub(httpServer, ctx);
  ctx.realtime = realtime;

  const monitor = createResourceMonitor({
    getDb: () => ctx.db,
    dbPath: DB_PATH,
    cache,
    getRealtime: () => ctx.realtime,
    logger,
  });
  ctx.monitor = monitor;

  app.use('/api', createApiRouter(ctx));

  // Initialize license/trial anchor on boot & track monotonic wall-clock heartbeat every 5 minutes
  void getLicenseStatus(ctx.db, DB_PATH).catch((err) => {
    logger.warn('License', 'Initial license anchor sync warning', { error: err });
  });
  const licenseHeartbeatInterval = setInterval(() => {
    void getLicenseStatus(ctx.db, DB_PATH).catch(() => {});
  }, 5 * 60 * 1000);
  licenseHeartbeatInterval.unref?.();

  // Scheduled automatic backup check every hour
  const backupInterval = setInterval(() => {
    void (async () => {
      try {
        const settings = await getSettings(ctx.db);
        if (settings.auto_backup_enabled !== 'true') return;
        const hours = Math.max(1, Number.parseInt(settings.auto_backup_interval_hours || '24', 10) || 24);
        const last = await ctx.db.get<{ created_at?: string }>(
          'SELECT created_at FROM backup_history ORDER BY id DESC LIMIT 1'
        );
        const rawTs = last?.created_at || '';
        const lastTime = rawTs
          ? new Date(rawTs.includes('T') ? rawTs : `${rawTs.replace(' ', 'T')}Z`).getTime()
          : 0;
        if (Date.now() - lastTime >= hours * 3600 * 1000) {
          await createDatabaseBackup(
            ctx.db,
            ctx.backupDir,
            {
              id: 0,
              username: 'system',
              full_name: 'AutoBackup',
              role: 'admin',
              is_active: 1,
              created_at: '',
              updated_at: '',
            },
            'auto'
          );
          logger.info('AutoBackup', 'Scheduled automatic backup created');
        }
      } catch (err) {
        logger.error('AutoBackup', 'Scheduled automatic backup failed', { error: err });
      }
    })();
  }, 60 * 60 * 1000);
  backupInterval.unref?.();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true' ? { server: httpServer } : false,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = process.env.OMNIPOS_DIST_DIR || path.resolve(appRoot, 'dist');
    const setNoStoreHeaders = (res: express.Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    };
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith('.html') ||
            filePath.endsWith('sw.js') ||
            filePath.endsWith('registerSW.js') ||
            filePath.endsWith('manifest.webmanifest')
          ) {
            setNoStoreHeaders(res);
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      setNoStoreHeaders(res);
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = httpServer.listen(PORT, '0.0.0.0', () => {
    logger.info('Server', `OmniPOS server listening on http://0.0.0.0:${PORT}`, {
      dbEngine: ctx.db.dialect,
      logFile: logger.getLogFilePath(),
    });
  });

  let closingPromise: Promise<void> | null = null;
  const closeResources = async () => {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      clearInterval(backupInterval);
      clearInterval(licenseHeartbeatInterval);
      monitor.stop();
      try {
        await realtime.close();
      } catch {
        // ignore
      }
      await new Promise<void>((resolve) => {
        try {
          server.closeAllConnections?.();
        } catch {
          // ignore
        }
        server.close(async () => {
          try {
            await cache.close();
          } catch {
            // ignore
          }
          try {
            await ctx.db.close();
          } catch {
            // ignore
          }
          resolve();
        });
      });
    })();
    return closingPromise;
  };

  (globalThis as Record<string, unknown>).__omniposStopServer = closeResources;

  if (!processHandlersRegistered) {
    processHandlersRegistered = true;

    const shutdown = (signal: string) => {
      logger.info('Process', `Received ${signal}, shutting down cleanly`);
      const forceTimer = setTimeout(() => process.exit(0), 5000);
      forceTimer.unref?.();
      void closeResources().finally(() => {
        clearTimeout(forceTimer);
        process.exit(0);
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));

    process.on('unhandledRejection', (reason) => {
      logger.error('Process', 'Unhandled promise rejection', { error: reason });
    });

    let handlingUncaught = false;
    process.on('uncaughtException', (err) => {
      if (handlingUncaught) {
        process.exit(1);
      }
      handlingUncaught = true;
      logger.error('Process', 'Uncaught exception — initiating graceful shutdown', { error: err });
      const forceTimer = setTimeout(() => process.exit(1), 5000);
      forceTimer.unref?.();
      void closeResources().finally(() => {
        clearTimeout(forceTimer);
        process.exit(1);
      });
    });
  }
}

if (!process.env.NODE_TEST_CONTEXT && !process.env.OMNIPOS_NO_LISTEN) {
  void startServer();
}
