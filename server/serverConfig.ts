import fs from 'node:fs';
import path from 'node:path';

export type ServerNodeRole = 'server' | 'client';

export interface ServerNodeConfig {
  nodeRole: ServerNodeRole;
  publicServerIp: string;
  bindHost: string;
  port: number;
  targetServerUrl: string;
  notes: string;
  updatedAt: string;
}

export const DEFAULT_SERVER_NODE_CONFIG: ServerNodeConfig = {
  nodeRole: 'server',
  publicServerIp: '',
  bindHost: '0.0.0.0',
  port: Number(process.env.PORT) || 3000,
  targetServerUrl: '',
  notes: '',
  updatedAt: '',
};

export function getServerConfigPath(dbPath: string): string {
  const dir = dbPath && dbPath !== ':memory:' ? path.dirname(dbPath) : process.cwd();
  return path.join(dir, 'omnipos-server-config.json');
}

export function isValidLanHostOrIp(raw: string): boolean {
  const val = raw.trim();
  if (!val) return true;
  if (val.length > 253) return false;
  if (/^[a-zA-Z0-9.:_-]+$/.test(val) && !val.includes('..') && !val.startsWith('-') && !val.endsWith('-')) {
    return true;
  }
  return false;
}

export function normalizeTargetServerUrl(raw: unknown): string {
  let value = String(raw ?? '').trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) {
    value = `http://${value}`;
  }
  value = value.replace(/\/+$/, '');
  if (value.toLowerCase().endsWith('/api')) {
    value = value.slice(0, -4);
  }
  const parsed = new URL(value);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Server URL must use http:// or https://');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function sanitizeServerConfigInput(
  current: ServerNodeConfig,
  input: Partial<ServerNodeConfig>
): ServerNodeConfig {
  const nodeRole: ServerNodeRole =
    input.nodeRole === 'client' ? 'client' : input.nodeRole === 'server' ? 'server' : current.nodeRole;

  let publicServerIp = current.publicServerIp;
  if (input.publicServerIp !== undefined) {
    const cleanIp = String(input.publicServerIp).trim().slice(0, 253);
    if (!isValidLanHostOrIp(cleanIp)) {
      throw new Error('Invalid Server IP or hostname');
    }
    publicServerIp = cleanIp;
  }

  let bindHost = current.bindHost;
  if (input.bindHost !== undefined) {
    const cleanBind = String(input.bindHost).trim().slice(0, 253) || '0.0.0.0';
    if (!isValidLanHostOrIp(cleanBind)) {
      throw new Error('Invalid bind host address');
    }
    bindHost = cleanBind;
  }

  let port = current.port;
  if (input.port !== undefined) {
    const parsedPort = Number(input.port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      throw new Error('Port must be an integer between 1 and 65535');
    }
    port = parsedPort;
  }

  let targetServerUrl = current.targetServerUrl;
  if (input.targetServerUrl !== undefined) {
    try {
      targetServerUrl = normalizeTargetServerUrl(input.targetServerUrl);
    } catch {
      throw new Error('Invalid target Server URL');
    }
  }

  const notes =
    input.notes !== undefined ? String(input.notes).trim().slice(0, 500) : current.notes;

  return {
    nodeRole,
    publicServerIp,
    bindHost,
    port,
    targetServerUrl,
    notes,
    updatedAt: new Date().toISOString(),
  };
}

export function readServerConfig(dbPath: string): ServerNodeConfig {
  const fallback: ServerNodeConfig = {
    ...DEFAULT_SERVER_NODE_CONFIG,
    port: Number(process.env.PORT) || 3000,
  };
  try {
    const cfgPath = getServerConfigPath(dbPath);
    if (!fs.existsSync(cfgPath)) {
      return fallback;
    }
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<ServerNodeConfig>;
    return {
      nodeRole: parsed.nodeRole === 'client' ? 'client' : 'server',
      publicServerIp:
        typeof parsed.publicServerIp === 'string' && isValidLanHostOrIp(parsed.publicServerIp)
          ? parsed.publicServerIp.trim()
          : '',
      bindHost:
        typeof parsed.bindHost === 'string' && parsed.bindHost.trim() && isValidLanHostOrIp(parsed.bindHost)
          ? parsed.bindHost.trim()
          : '0.0.0.0',
      port:
        typeof parsed.port === 'number' && Number.isInteger(parsed.port) && parsed.port >= 1 && parsed.port <= 65535
          ? parsed.port
          : fallback.port,
      targetServerUrl: typeof parsed.targetServerUrl === 'string' ? parsed.targetServerUrl.trim() : '',
      notes: typeof parsed.notes === 'string' ? parsed.notes.slice(0, 500) : '',
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return fallback;
  }
}

export function writeServerConfig(
  dbPath: string,
  input: Partial<ServerNodeConfig>
): ServerNodeConfig {
  const current = readServerConfig(dbPath);
  const next = sanitizeServerConfigInput(current, input);
  const cfgPath = getServerConfigPath(dbPath);
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const tmpPath = `${cfgPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmpPath, cfgPath);
  return next;
}

export function getConfiguredOriginHosts(dbPath: string): Set<string> {
  const hosts = new Set<string>();
  const cfg = readServerConfig(dbPath);
  if (cfg.publicServerIp) {
    hosts.add(cfg.publicServerIp.toLowerCase());
  }
  if (cfg.targetServerUrl) {
    try {
      hosts.add(new URL(cfg.targetServerUrl).hostname.toLowerCase());
    } catch {
      // ignore invalid stored url
    }
  }
  return hosts;
}
