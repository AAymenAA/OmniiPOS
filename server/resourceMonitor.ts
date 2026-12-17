import fs from 'node:fs';
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import type { PosCache } from './cache/posCache.ts';
import type { DbClient } from './dbClient.ts';
import { getLogger, type Logger } from './logger.ts';
import type { RealtimeHub } from './realtime.ts';
import { purgeExpiredRefreshTokens } from './services/posService.ts';

export interface ResourceSnapshot {
  timestamp: string;
  uptimeSeconds: number;
  memory: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    externalMb: number;
  };
  eventLoopLagMs: {
    mean: number;
    p95: number;
    max: number;
  };
  wsClients: number;
  cache: {
    backend: 'redis' | 'memory-fallback';
    memoryEntries: number;
    hits: number;
    misses: number;
  } | null;
  database: {
    dialect: 'sqlite' | 'postgres';
    pgPool?: {
      totalCount: number;
      idleCount: number;
      waitingCount: number;
    };
    sqliteBytes?: number;
    sqliteWalBytes?: number;
  };
  warnings: string[];
}

export interface MaintenanceSummary {
  expiredCachePruned: number;
  expiredRefreshTokensDeleted: number;
  sqliteWalCheckpointed: boolean;
  walBytesBefore: number;
  walBytesAfter: number;
}

export interface ResourceMonitor {
  collectSnapshot(): ResourceSnapshot;
  runMaintenance(options?: { forceWalCheckpoint?: boolean }): Promise<MaintenanceSummary>;
  stop(): void;
}

export interface ResourceMonitorOptions {
  getDb: () => DbClient;
  dbPath: string;
  cache?: PosCache;
  getRealtime?: () => RealtimeHub | undefined;
  logger?: Logger;
  intervalMs?: number;
  rssWarnMb?: number;
  heapWarnMb?: number;
  eventLoopWarnMs?: number;
  walCheckpointThresholdBytes?: number;
  enableInterval?: boolean;
}

const MB = 1024 * 1024;
const round2 = (n: number) => Math.round(n * 100) / 100;

function safeFileSize(filePath: string): number {
  try {
    return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

export function createResourceMonitor(options: ResourceMonitorOptions): ResourceMonitor {
  const logger = options.logger ?? getLogger();
  const rssWarnMb = options.rssWarnMb ?? 450;
  const heapWarnMb = options.heapWarnMb ?? 320;
  const eventLoopWarnMs = options.eventLoopWarnMs ?? 200;
  const walThresholdBytes = options.walCheckpointThresholdBytes ?? 8 * MB;
  const intervalMs = Math.max(10_000, options.intervalMs ?? 5 * 60 * 1000);

  let loopMonitor: IntervalHistogram | null = null;
  try {
    loopMonitor = monitorEventLoopDelay({ resolution: 20 });
    loopMonitor.enable();
  } catch {
    loopMonitor = null;
  }

  let maintenanceRunning = false;
  let lastWarningLoggedAt = 0;

  const collectSnapshot = (): ResourceSnapshot => {
    const mem = process.memoryUsage();
    const rssMb = round2(mem.rss / MB);
    const heapUsedMb = round2(mem.heapUsed / MB);
    const heapTotalMb = round2(mem.heapTotal / MB);
    const externalMb = round2(mem.external / MB);

    const nsToMs = (ns: number) => (Number.isFinite(ns) && ns > 0 ? round2(ns / 1_000_000) : 0);
    const eventLoopLagMs = loopMonitor
      ? {
          mean: nsToMs(loopMonitor.mean),
          p95: nsToMs(loopMonitor.percentile(95)),
          max: nsToMs(loopMonitor.max),
        }
      : { mean: 0, p95: 0, max: 0 };

    if (loopMonitor) {
      try {
        loopMonitor.reset();
      } catch {
        // ignore
      }
    }

    const db = options.getDb();
    const cacheStats = options.cache ? options.cache.getStats() : null;
    const warnings: string[] = [];

    if (rssMb >= rssWarnMb) warnings.push(`HIGH_RSS_MEMORY:${rssMb}MB`);
    if (heapUsedMb >= heapWarnMb) warnings.push(`HIGH_HEAP_MEMORY:${heapUsedMb}MB`);
    if (eventLoopLagMs.p95 >= eventLoopWarnMs) warnings.push(`EVENT_LOOP_LAG:${eventLoopLagMs.p95}ms`);

    const dbInfo: ResourceSnapshot['database'] = { dialect: db.dialect };
    if (db.dialect === 'postgres') {
      const pool = db.getRawPgPool();
      if (pool) {
        dbInfo.pgPool = {
          totalCount: pool.totalCount,
          idleCount: pool.idleCount,
          waitingCount: pool.waitingCount,
        };
        if (pool.waitingCount > 0) {
          warnings.push(`PG_POOL_WAITING:${pool.waitingCount}`);
        }
      }
    } else if (options.dbPath && options.dbPath !== ':memory:') {
      dbInfo.sqliteBytes = safeFileSize(options.dbPath);
      dbInfo.sqliteWalBytes = safeFileSize(`${options.dbPath}-wal`);
      if ((dbInfo.sqliteWalBytes || 0) >= walThresholdBytes * 2) {
        warnings.push(`LARGE_SQLITE_WAL:${round2((dbInfo.sqliteWalBytes || 0) / MB)}MB`);
      }
    }

    return {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      memory: { rssMb, heapUsedMb, heapTotalMb, externalMb },
      eventLoopLagMs,
      wsClients: options.getRealtime?.()?.getClientCount() ?? 0,
      cache: cacheStats
        ? {
            backend: cacheStats.backend,
            memoryEntries: cacheStats.memoryEntries,
            hits: cacheStats.hits,
            misses: cacheStats.misses,
          }
        : null,
      database: dbInfo,
      warnings,
    };
  };

  const runMaintenance = async (
    runOpts: { forceWalCheckpoint?: boolean } = {}
  ): Promise<MaintenanceSummary> => {
    const expiredCachePruned = options.cache ? options.cache.pruneExpired() : 0;
    let expiredRefreshTokensDeleted = 0;
    let sqliteWalCheckpointed = false;
    const isFileSqlite =
      options.getDb().dialect === 'sqlite' && Boolean(options.dbPath) && options.dbPath !== ':memory:';
    const walPath = `${options.dbPath}-wal`;
    const walBytesBefore = isFileSqlite ? safeFileSize(walPath) : 0;
    let walBytesAfter = walBytesBefore;

    if (maintenanceRunning) {
      return {
        expiredCachePruned,
        expiredRefreshTokensDeleted,
        sqliteWalCheckpointed,
        walBytesBefore,
        walBytesAfter,
      };
    }

    maintenanceRunning = true;
    try {
      const db = options.getDb();
      try {
        expiredRefreshTokensDeleted = await purgeExpiredRefreshTokens(db);
      } catch (err) {
        logger.warn('Maintenance', 'Failed to purge expired refresh tokens', {
          error: err instanceof Error ? err.message : String(err),
        });
      }

      if (db.dialect === 'sqlite' && options.dbPath && options.dbPath !== ':memory:') {
        if (runOpts.forceWalCheckpoint || walBytesBefore >= walThresholdBytes) {
          try {
            await db.exec('PRAGMA wal_checkpoint(PASSIVE);');
            sqliteWalCheckpointed = true;
            walBytesAfter = safeFileSize(walPath);
          } catch (err) {
            logger.warn('Maintenance', 'SQLite WAL checkpoint deferred', {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
    } finally {
      maintenanceRunning = false;
    }

    return {
      expiredCachePruned,
      expiredRefreshTokensDeleted,
      sqliteWalCheckpointed,
      walBytesBefore,
      walBytesAfter,
    };
  };

  let timer: NodeJS.Timeout | null = null;
  if (options.enableInterval !== false && !process.env.NODE_TEST_CONTEXT) {
    timer = setInterval(() => {
      void (async () => {
        const maint = await runMaintenance();
        const snap = collectSnapshot();
        if (snap.warnings.length > 0) {
          const now = Date.now();
          if (now - lastWarningLoggedAt >= 60_000) {
            lastWarningLoggedAt = now;
            logger.warn('ResourceMonitor', 'Resource threshold warning', {
              warnings: snap.warnings,
              memory: snap.memory,
              eventLoopLagMs: snap.eventLoopLagMs,
              wsClients: snap.wsClients,
              database: snap.database,
              maintenance: maint,
            });
          }
        } else {
          logger.info('ResourceMonitor', 'Periodic health sample', {
            uptimeSeconds: snap.uptimeSeconds,
            rssMb: snap.memory.rssMb,
            heapUsedMb: snap.memory.heapUsedMb,
            p95LagMs: snap.eventLoopLagMs.p95,
            wsClients: snap.wsClients,
            cacheEntries: snap.cache?.memoryEntries ?? 0,
            maint,
          });
        }
      })();
    }, intervalMs);
    timer.unref?.();
  }

  return {
    collectSnapshot,
    runMaintenance,
    stop: () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (loopMonitor) {
        try {
          loopMonitor.disable();
        } catch {
          // ignore
        }
        loopMonitor = null;
      }
    },
  };
}
