import type { NetworkConfig } from '../types/omnipos';

export const NETWORK_CONFIG_STORAGE_KEY = 'omnipos:network-config';

export const DEFAULT_NETWORK_CONFIG: NetworkConfig = {
  mode: 'server',
  serverUrl: '',
  terminalId: 'POS-MAIN',
  terminalName: 'Caisse Principale',
};

let memoryNetworkConfig: NetworkConfig = loadFromLocalStorage();

export function sanitizeTerminalId(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40);
  return cleaned || DEFAULT_NETWORK_CONFIG.terminalId;
}

export function sanitizeTerminalName(raw: unknown): string {
  const cleaned = String(raw ?? '').trim().slice(0, 60);
  return cleaned || DEFAULT_NETWORK_CONFIG.terminalName;
}

export function normalizeServerUrl(raw: unknown): string {
  let value = String(raw ?? '').trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) {
    value = `http://${value}`;
  }
  value = value.split('#')[0].split('?')[0].replace(/\/+$/, '');
  if (value.toLowerCase().endsWith('/api')) {
    value = value.slice(0, -4);
  }
  return value.replace(/\/+$/, '');
}

export function sanitizeNetworkConfig(input?: Partial<NetworkConfig> | null): NetworkConfig {
  const mode = input?.mode === 'client' ? 'client' : 'server';
  const serverUrl = mode === 'client' ? normalizeServerUrl(input?.serverUrl) : '';
  return {
    mode,
    serverUrl,
    terminalId: sanitizeTerminalId(input?.terminalId),
    terminalName: sanitizeTerminalName(input?.terminalName),
  };
}

function loadFromLocalStorage(): NetworkConfig {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_NETWORK_CONFIG };
    }
    const raw = window.localStorage.getItem(NETWORK_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_NETWORK_CONFIG };
    return sanitizeNetworkConfig(JSON.parse(raw) as Partial<NetworkConfig>);
  } catch {
    return { ...DEFAULT_NETWORK_CONFIG };
  }
}

function saveToLocalStorage(config: NetworkConfig): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(NETWORK_CONFIG_STORAGE_KEY, JSON.stringify(config));
    }
  } catch {
    // ignore storage quota failures
  }
}

export function getNetworkConfig(): NetworkConfig {
  return memoryNetworkConfig;
}

export async function loadInitialNetworkConfig(): Promise<NetworkConfig> {
  try {
    if (typeof window !== 'undefined' && window.omniposDesktop?.getNetworkConfig) {
      const desktopCfg = await window.omniposDesktop.getNetworkConfig();
      const sanitized = sanitizeNetworkConfig(desktopCfg);
      memoryNetworkConfig = sanitized;
      saveToLocalStorage(sanitized);
      return sanitized;
    }
  } catch {
    // fallback to localStorage
  }
  const localCfg = loadFromLocalStorage();
  memoryNetworkConfig = localCfg;
  return localCfg;
}

export async function persistNetworkConfig(next: Partial<NetworkConfig>): Promise<NetworkConfig> {
  const sanitized = sanitizeNetworkConfig({ ...memoryNetworkConfig, ...next });
  memoryNetworkConfig = sanitized;
  saveToLocalStorage(sanitized);
  try {
    if (typeof window !== 'undefined' && window.omniposDesktop?.saveNetworkConfig) {
      const saved = await window.omniposDesktop.saveNetworkConfig(sanitized);
      memoryNetworkConfig = sanitizeNetworkConfig(saved);
      saveToLocalStorage(memoryNetworkConfig);
    }
  } catch {
    // ignore Electron IPC errors in browser mode
  }
  return memoryNetworkConfig;
}

export function getApiBaseUrl(config: NetworkConfig = memoryNetworkConfig): string {
  if (config.mode === 'client' && config.serverUrl) {
    return normalizeServerUrl(config.serverUrl);
  }
  return '';
}

export function getWebSocketUrl(token: string, config: NetworkConfig = memoryNetworkConfig): string {
  const params = new URLSearchParams({
    token,
    terminalId: sanitizeTerminalId(config.terminalId),
    terminalName: sanitizeTerminalName(config.terminalName),
  });

  if (config.mode === 'client' && config.serverUrl) {
    const parsed = new URL(normalizeServerUrl(config.serverUrl));
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${parsed.host}/ws?${params.toString()}`;
  }

  if (typeof window !== 'undefined') {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${window.location.host}/ws?${params.toString()}`;
  }

  return `ws://127.0.0.1:3000/ws?${params.toString()}`;
}

export function getTerminalHeaders(config: NetworkConfig = memoryNetworkConfig): Record<string, string> {
  return {
    'X-Terminal-Id': sanitizeTerminalId(config.terminalId),
    'X-Terminal-Name': encodeURIComponent(sanitizeTerminalName(config.terminalName)),
  };
}
