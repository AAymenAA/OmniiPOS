import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PosCache } from './server/cache/posCache.ts';
import { createDatabase } from './server/db.ts';
import { createApiRouter, type DbContext } from './server/routes.ts';
import { createDatabaseBackup, getSettings } from './server/services/posService.ts';

const appRoot =
  process.env.OMNIPOS_APP_ROOT ||
  (typeof import.meta !== 'undefined' && import.meta.url
    ? path.dirname(fileURLToPath(import.meta.url))
    : process.cwd());
const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.OMNIPOS_DB_PATH || path.resolve(appRoot, 'data', 'omnipos.db');
const BACKUP_DIR = process.env.OMNIPOS_BACKUP_DIR || path.resolve(appRoot, 'backups');

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '25mb' }));

  const cache = new PosCache();
  const ctx: DbContext = {
    db: createDatabase(DB_PATH),
    dbPath: DB_PATH,
    backupDir: BACKUP_DIR,
    cache,
  };

  app.use('/api', createApiRouter(ctx));

  // Scheduled automatic backup check every hour
  const backupInterval = setInterval(() => {
    try {
      const settings = getSettings(ctx.db);
      if (settings.auto_backup_enabled !== 'true') return;
      const hours = Math.max(1, Number.parseInt(settings.auto_backup_interval_hours || '24', 10) || 24);
      const last = ctx.db
        .prepare('SELECT created_at FROM backup_history ORDER BY id DESC LIMIT 1')
        .get() as { created_at?: string } | undefined;
      const lastTime = last?.created_at ? new Date(last.created_at + 'Z').getTime() : 0;
      if (Date.now() - lastTime >= hours * 3600 * 1000) {
        createDatabaseBackup(
          ctx.db,
          ctx.backupDir,
          { id: 0, username: 'system', full_name: 'AutoBackup', role: 'admin', is_active: 1, created_at: '', updated_at: '' },
          'auto'
        );
      }
    } catch (err) {
      console.error('[AutoBackup]', err);
    }
  }, 60 * 60 * 1000);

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
    console.log(`OmniPOS server listening on http://localhost:${PORT}`);
  });

  const closeResources = async () => {
    clearInterval(backupInterval);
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
          ctx.db.close();
        } catch {
          // ignore
        }
        resolve();
      });
    });
  };

  (globalThis as Record<string, unknown>).__omniposStopServer = closeResources;

  const shutdown = () => {
    void closeResources().finally(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer();
