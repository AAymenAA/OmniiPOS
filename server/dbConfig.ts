import fs from 'node:fs';
import path from 'node:path';
import type { PostgresConnectionParams } from './dbClient.ts';

export type StoredDbEngine = 'sqlite' | 'postgres';

export interface StoredDbConfig {
  engine: StoredDbEngine;
  postgres: PostgresConnectionParams;
}

export const DEFAULT_POSTGRES_PARAMS: PostgresConnectionParams = {
  host: '127.0.0.1',
  port: 5432,
  database: 'omnipos',
  user: 'postgres',
  password: '',
  ssl: false,
};

export function getDbConfigPath(dbPath: string): string {
  const dir = dbPath && dbPath !== ':memory:' ? path.dirname(dbPath) : process.cwd();
  return path.join(dir, 'omnipos-db-config.json');
}

export function readStoredDbConfig(dbPath: string): StoredDbConfig {
  const envEngine = (process.env.OMNIPOS_DB_ENGINE || '').trim().toLowerCase();
  const envUrl = (process.env.DATABASE_URL || '').trim();
  const envPgHost = (process.env.PGHOST || '').trim();

  if (envEngine === 'postgres' || envUrl || envPgHost) {
    return {
      engine: 'postgres',
      postgres: {
        host: envPgHost || '127.0.0.1',
        port: Number.parseInt(process.env.PGPORT || '5432', 10) || 5432,
        database: (process.env.PGDATABASE || 'omnipos').trim() || 'omnipos',
        user: (process.env.PGUSER || 'postgres').trim() || 'postgres',
        password: process.env.PGPASSWORD ?? '',
        ssl: process.env.PGSSL === 'true',
        connectionString: envUrl || undefined,
      },
    };
  }

  try {
    const cfgPath = getDbConfigPath(dbPath);
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<StoredDbConfig>;
      const engine: StoredDbEngine = parsed.engine === 'postgres' ? 'postgres' : 'sqlite';
      return {
        engine,
        postgres: {
          host: String(parsed.postgres?.host || DEFAULT_POSTGRES_PARAMS.host).trim() || '127.0.0.1',
          port: Number(parsed.postgres?.port) || 5432,
          database: String(parsed.postgres?.database || DEFAULT_POSTGRES_PARAMS.database).trim() || 'omnipos',
          user: String(parsed.postgres?.user || DEFAULT_POSTGRES_PARAMS.user).trim() || 'postgres',
          password: typeof parsed.postgres?.password === 'string' ? parsed.postgres.password : '',
          ssl: Boolean(parsed.postgres?.ssl),
          connectionString: parsed.postgres?.connectionString || undefined,
        },
      };
    }
  } catch {
    // ignore corrupt config and fall back to sqlite
  }

  return {
    engine: 'sqlite',
    postgres: { ...DEFAULT_POSTGRES_PARAMS },
  };
}

export function writeStoredDbConfig(dbPath: string, config: StoredDbConfig): void {
  const cfgPath = getDbConfigPath(dbPath);
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const tmpPath = `${cfgPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2), 'utf8');
  fs.renameSync(tmpPath, cfgPath);
}

export function sanitizeDbConfigForApi(config: StoredDbConfig) {
  return {
    engine: config.engine,
    postgres: {
      host: config.postgres.host,
      port: config.postgres.port,
      database: config.postgres.database,
      user: config.postgres.user,
      hasPassword: Boolean(config.postgres.password || config.postgres.connectionString),
      ssl: Boolean(config.postgres.ssl),
    },
  };
}
