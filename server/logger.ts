import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';

export interface StructuredLoggerOptions {
  logDir?: string;
  fileName?: string;
  maxFileBytes?: number;
  maxFiles?: number;
  consoleEnabled?: boolean;
}

export interface Logger {
  info(scope: string, message: string, meta?: Record<string, unknown>): void;
  warn(scope: string, message: string, meta?: Record<string, unknown>): void;
  error(scope: string, message: string, meta?: Record<string, unknown>): void;
  getLogFilePath(): string | null;
}

const SENSITIVE_KEY_PATTERN =
  /pass(word|code|phrase)?|secret|token|authorization|cookie|connectionstring|api[_-]?key|jwt|session[_-]?key/i;

const URL_CREDENTIALS_PATTERN = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:/\s]+:)([^@/\s]+)(@)/g;
const BEARER_PATTERN = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;

export function sanitizeLogString(input: string): string {
  return input
    .replace(URL_CREDENTIALS_PATTERN, '$1[REDACTED]$3')
    .replace(BEARER_PATTERN, '$1[REDACTED]');
}

export function sanitizeLogMeta(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeLogString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeLogString(value.message),
      ...(value.stack ? { stack: sanitizeLogString(value.stack).split('\n').slice(0, 6).join('\n') } : {}),
    };
  }
  if (depth >= 4) return '[MaxDepth]';
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeLogMeta(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeLogMeta(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function resolveSafeLogPath(logDir: string, fileName: string): string {
  const baseDir = path.resolve(logDir);
  const safeBaseName = path.basename(fileName || 'omnipos.log').replace(/[^a-zA-Z0-9._-]/g, '_') || 'omnipos.log';
  const target = path.resolve(baseDir, safeBaseName);
  if (!target.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid log path');
  }
  return target;
}

export function createLogger(options: StructuredLoggerOptions = {}): Logger {
  const maxFileBytes = Math.max(64 * 1024, options.maxFileBytes ?? 5 * 1024 * 1024);
  const maxFiles = Math.max(1, Math.min(10, options.maxFiles ?? 4));
  const consoleEnabled = options.consoleEnabled !== false && !process.env.NODE_TEST_CONTEXT;

  let logFilePath: string | null = null;
  if (options.logDir) {
    try {
      const resolvedDir = path.resolve(options.logDir);
      fs.mkdirSync(resolvedDir, { recursive: true });
      logFilePath = resolveSafeLogPath(resolvedDir, options.fileName || 'omnipos.log');
    } catch {
      logFilePath = null;
    }
  }

  const rotateIfNeeded = (targetPath: string, incomingBytes: number) => {
    try {
      if (!fs.existsSync(targetPath)) return;
      const stat = fs.statSync(targetPath);
      if (stat.size + incomingBytes <= maxFileBytes) return;

      for (let idx = maxFiles - 1; idx >= 1; idx -= 1) {
        const src = idx === 1 ? targetPath : `${targetPath}.${idx - 1}`;
        const dest = `${targetPath}.${idx}`;
        if (fs.existsSync(src)) {
          try {
            if (fs.existsSync(dest)) fs.unlinkSync(dest);
            fs.renameSync(src, dest);
          } catch {
            // ignore rotation race
          }
        }
      }
    } catch {
      // ignore stat/rotation error so logging never crashes app
    }
  };

  const writeEntry = (level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>) => {
    const cleanMessage = sanitizeLogString(message);
    const cleanMeta = meta ? (sanitizeLogMeta(meta) as Record<string, unknown>) : undefined;
    const entry = {
      ts: new Date().toISOString(),
      level,
      scope,
      message: cleanMessage,
      ...(cleanMeta && Object.keys(cleanMeta).length > 0 ? { meta: cleanMeta } : {}),
    };
    const serialized = JSON.stringify(entry);

    if (consoleEnabled) {
      const line = `[OmniPOS ${scope}] ${cleanMessage}`;
      if (level === 'error') {
        console.error(line, cleanMeta || '');
      } else if (level === 'warn') {
        console.warn(line, cleanMeta || '');
      } else {
        console.log(line, cleanMeta || '');
      }
    }

    if (logFilePath) {
      try {
        const lineWithNewline = `${serialized}\n`;
        rotateIfNeeded(logFilePath, Buffer.byteLength(lineWithNewline, 'utf8'));
        fs.appendFileSync(logFilePath, lineWithNewline, 'utf8');
      } catch {
        // Never allow log write failure (e.g. full disk) to crash runtime
      }
    }
  };

  return {
    info: (scope, message, meta) => writeEntry('info', scope, message, meta),
    warn: (scope, message, meta) => writeEntry('warn', scope, message, meta),
    error: (scope, message, meta) => writeEntry('error', scope, message, meta),
    getLogFilePath: () => logFilePath,
  };
}

let activeLogger: Logger = createLogger();

export function initServerLogger(dbPath?: string, overrides: StructuredLoggerOptions = {}): Logger {
  const defaultLogDir =
    overrides.logDir ||
    process.env.OMNIPOS_LOG_DIR ||
    (dbPath && dbPath !== ':memory:' ? path.join(path.dirname(path.resolve(dbPath)), 'logs') : undefined);

  activeLogger = createLogger({
    ...overrides,
    logDir: defaultLogDir,
  });
  return activeLogger;
}

export function getLogger(): Logger {
  return activeLogger;
}
