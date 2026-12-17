import type { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { getLogger } from './logger.ts';

const { Pool, types } = pg;

export type DbDialect = 'sqlite' | 'postgres';

export interface DbRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface DbClient {
  readonly dialect: DbDialect;
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<DbRunResult>;
  insertReturningId(sql: string, ...params: unknown[]): Promise<number>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  getRawSqliteDb(): DatabaseSync | null;
  getRawPgPool(): pg.Pool | null;
  nowExpr(): string;
  tsExpr(colExpr: string): string;
  tsParam(): string;
  dateTruncDay(colExpr: string): string;
  dateTruncMonth(colExpr: string): string;
  roundIntExpr(expr: string): string;
  ilikeExpr(colExpr: string): string;
}

let pgParsersRegistered = false;

export function registerPgTypeParsers(): void {
  if (pgParsersRegistered) return;
  pgParsersRegistered = true;
  // OID 20 = INT8 / BIGINT (used by SUM, COUNT, *_cents)
  types.setTypeParser(20, (val: string) => Number(val));
  // OID 1700 = NUMERIC
  types.setTypeParser(1700, (val: string) => Number(val));
  // OID 1184 = TIMESTAMPTZ
  types.setTypeParser(1184, (val: string) => (val ? new Date(val).toISOString() : val));
  // OID 1114 = TIMESTAMP WITHOUT TIME ZONE
  types.setTypeParser(1114, (val: string) =>
    val ? new Date(val.includes('T') ? `${val}Z` : `${val.replace(' ', 'T')}Z`).toISOString() : val
  );
}

/**
 * Converts `?` positional SQLite-style placeholders to PostgreSQL `$1, $2, ...`
 * while skipping any `?` characters inside single- or double-quoted SQL literals.
 */
export function convertPlaceholdersToPg(sql: string): string {
  let out = '';
  let index = 1;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) {
      out += ch;
      if (inSingle && sql[i + 1] === "'") {
        out += "'";
        i += 1;
      } else {
        inSingle = !inSingle;
      }
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (ch === '?' && !inSingle && !inDouble) {
      out += `$${index++}`;
      continue;
    }
    out += ch;
  }

  return out;
}

function normalizePgParams(params: unknown[]): unknown[] {
  return params.map((p) => (p === undefined ? null : p));
}

function normalizeSqliteParams(params: unknown[]): Array<string | number | Uint8Array | null> {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (typeof p === 'string' || typeof p === 'number' || p instanceof Uint8Array) return p;
    return String(p);
  });
}

export function createSqliteClient(sqliteDb: DatabaseSync): DbClient {
  let closed = false;
  let txChain: Promise<void> = Promise.resolve();
  let insideTransaction = false;

  const ensureOpen = () => {
    if (closed) {
      throw new Error('Database connection is closed');
    }
  };

  const makeApi = (allowNestedTx: boolean): DbClient => ({
    dialect: 'sqlite',

    async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      ensureOpen();
      const row = sqliteDb.prepare(sql).get(...normalizeSqliteParams(params));
      return row as T | undefined;
    },

    async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
      ensureOpen();
      const rows = sqliteDb.prepare(sql).all(...normalizeSqliteParams(params));
      return rows as T[];
    },

    async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
      ensureOpen();
      const res = sqliteDb.prepare(sql).run(...normalizeSqliteParams(params));
      return {
        changes: Number(res.changes || 0),
        lastInsertRowid: Number(res.lastInsertRowid || 0),
      };
    },

    async insertReturningId(sql: string, ...params: unknown[]): Promise<number> {
      ensureOpen();
      const res = sqliteDb.prepare(sql).run(...normalizeSqliteParams(params));
      return Number(res.lastInsertRowid || 0);
    },

    async exec(sql: string): Promise<void> {
      ensureOpen();
      sqliteDb.exec(sql);
    },

    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      ensureOpen();
      if (allowNestedTx && insideTransaction) {
        return fn(makeApi(true));
      }

      let releaseLock!: () => void;
      const previous = txChain;
      txChain = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });

      await previous;
      ensureOpen();
      insideTransaction = true;
      sqliteDb.exec('BEGIN IMMEDIATE;');
      try {
        const result = await fn(makeApi(true));
        sqliteDb.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          sqliteDb.exec('ROLLBACK;');
        } catch {
          // ignore rollback error
        }
        throw err;
      } finally {
        insideTransaction = false;
        releaseLock();
      }
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        sqliteDb.close();
      } catch {
        // ignore already closed
      }
    },

    getRawSqliteDb(): DatabaseSync {
      return sqliteDb;
    },

    getRawPgPool(): null {
      return null;
    },

    nowExpr(): string {
      return "datetime('now')";
    },

    tsExpr(colExpr: string): string {
      return `datetime(${colExpr})`;
    },

    tsParam(): string {
      return 'datetime(?)';
    },

    dateTruncDay(colExpr: string): string {
      return `substr(${colExpr}, 1, 10)`;
    },

    dateTruncMonth(colExpr: string): string {
      return `substr(${colExpr}, 1, 7)`;
    },

    roundIntExpr(expr: string): string {
      return `ROUND(${expr})`;
    },

    ilikeExpr(colExpr: string): string {
      return `LOWER(COALESCE(${colExpr}, '')) LIKE ? ESCAPE '\\'`;
    },
  });

  return makeApi(false);
}

interface PgQueryable {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<pg.QueryResult<R>>;
}

function makePgClientOnQueryable(
  queryable: PgQueryable,
  pool: pg.Pool,
  inTransaction: boolean
): DbClient {
  return {
    dialect: 'postgres',

    async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      const res = await queryable.query(convertPlaceholdersToPg(sql), normalizePgParams(params));
      return res.rows[0] as T | undefined;
    },

    async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
      const res = await queryable.query(convertPlaceholdersToPg(sql), normalizePgParams(params));
      return res.rows as T[];
    },

    async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
      const res = await queryable.query(convertPlaceholdersToPg(sql), normalizePgParams(params));
      const firstRow = res.rows?.[0] as { id?: number } | undefined;
      return {
        changes: Number(res.rowCount || 0),
        lastInsertRowid: firstRow?.id !== undefined ? Number(firstRow.id) : 0,
      };
    },

    async insertReturningId(sql: string, ...params: unknown[]): Promise<number> {
      const trimmed = sql.trim().replace(/;$/, '');
      const withReturning = /\bRETURNING\b/i.test(trimmed) ? trimmed : `${trimmed} RETURNING id`;
      const res = await queryable.query(convertPlaceholdersToPg(withReturning), normalizePgParams(params));
      const id = (res.rows[0] as { id?: number } | undefined)?.id;
      return Number(id || 0);
    },

    async exec(sql: string): Promise<void> {
      await queryable.query(sql);
    },

    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      if (inTransaction) {
        return fn(makePgClientOnQueryable(queryable, pool, true));
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const txClient = makePgClientOnQueryable(client, pool, true);
        const result = await fn(txClient);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      } finally {
        client.release();
      }
    },

    async close(): Promise<void> {
      await pool.end();
    },

    getRawSqliteDb(): null {
      return null;
    },

    getRawPgPool(): pg.Pool {
      return pool;
    },

    nowExpr(): string {
      return 'NOW()';
    },

    tsExpr(colExpr: string): string {
      return `(${colExpr})::timestamptz`;
    },

    tsParam(): string {
      return '(?)::timestamptz';
    },

    dateTruncDay(colExpr: string): string {
      return `TO_CHAR((${colExpr})::timestamptz, 'YYYY-MM-DD')`;
    },

    dateTruncMonth(colExpr: string): string {
      return `TO_CHAR((${colExpr})::timestamptz, 'YYYY-MM')`;
    },

    roundIntExpr(expr: string): string {
      return `ROUND((${expr})::numeric)`;
    },

    ilikeExpr(colExpr: string): string {
      return `COALESCE(${colExpr}, '') ILIKE ? ESCAPE '\\'`;
    },
  };
}

export function attachPoolErrorHandler(pool: pg.Pool): pg.Pool {
  if (typeof pool.listenerCount === 'function' && pool.listenerCount('error') === 0) {
    pool.on('error', (err) => {
      getLogger().error('PostgreSQLPool', 'Idle PostgreSQL client error', { error: err });
    });
  }
  return pool;
}

export function createPostgresClient(pool: pg.Pool): DbClient {
  registerPgTypeParsers();
  attachPoolErrorHandler(pool);
  return makePgClientOnQueryable(pool, pool, false);
}

export interface PostgresConnectionParams {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl?: boolean;
  connectionString?: string;
}

export function createPgPoolFromParams(params: PostgresConnectionParams, max = 16): pg.Pool {
  registerPgTypeParsers();
  const baseConfig: pg.PoolConfig = {
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 8_000,
    query_timeout: 45_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    ssl: params.ssl ? { rejectUnauthorized: false } : undefined,
  };
  try {
    const pool =
      params.connectionString && params.connectionString.trim()
        ? new Pool({
            ...baseConfig,
            connectionString: params.connectionString.trim(),
          })
        : new Pool({
            ...baseConfig,
            host: params.host || '127.0.0.1',
            port: Number(params.port) || 5432,
            database: params.database || 'omnipos',
            user: params.user || 'postgres',
            password: params.password ?? '',
          });

    return attachPoolErrorHandler(pool);
  } catch {
    console.warn('[AI Studio] PostgreSQL Pool unavailable — mock active');
    return {
      query: async () => ({ rows: [], rowCount: 0 }),
      connect: async () => ({
        query: async () => ({ rows: [], rowCount: 0 }),
        release: () => {},
      }),
      end: async () => {},
      on: () => {},
      listenerCount: () => 0,
    } as unknown as pg.Pool;
  }
}
