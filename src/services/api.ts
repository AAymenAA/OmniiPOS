import type {
  ApplicationSettings,
  Language,
  PermissionKey,
  User,
} from '../types/omnipos';
import { getApiBaseUrl, getTerminalHeaders } from '../utils/networkConfig';

export interface RefreshedSessionPayload {
  user: User;
  token: string;
  refreshToken: string;
  permissions: PermissionKey[];
  settings: ApplicationSettings;
}

export interface ApiAuthHandlers {
  onSessionRefreshed?: (session: RefreshedSessionPayload) => void;
  onAuthExpired?: () => void;
}

let authTokenInMemory: string | null = null;
let refreshTokenInMemory: string | null = null;
let companyAdminTokenInMemory: string | null = null;
let currentLanguage: Language = 'ar';
let activeRefreshPromise: Promise<RefreshOutcome> | null = null;
let authHandlers: ApiAuthHandlers = {};
let companyAdminAuthExpiredHandler: (() => void) | null = null;

type RefreshOutcome =
  | { kind: 'ok'; session: RefreshedSessionPayload }
  | { kind: 'auth_expired'; message: string; code: string }
  | { kind: 'transient'; error: ApiError };

const DEFINITIVE_REFRESH_FAILURE_CODES = new Set([
  'REFRESH_TOKEN_INVALID',
  'REFRESH_TOKEN_REVOKED',
  'REFRESH_TOKEN_EXPIRED',
  'USER_INACTIVE',
]);

function decodeTokenUserId(token: string | null): number | null {
  if (!token) return null;
  try {
    const encoded = token.split('.')[0];
    if (!encoded) return null;
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    const parsed = JSON.parse(json) as { userId?: unknown };
    return typeof parsed?.userId === 'number' ? parsed.userId : null;
  } catch {
    return null;
  }
}

let authSyncChannel: BroadcastChannel | null = null;
if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  try {
    authSyncChannel = new BroadcastChannel('omnipos_auth_sync');
    authSyncChannel.onmessage = (event: MessageEvent<{ type?: string; session?: RefreshedSessionPayload }>) => {
      const msg = event?.data;
      if (msg?.type === 'session_refreshed' && msg.session && refreshTokenInMemory) {
        const localUserId = decodeTokenUserId(authTokenInMemory);
        if (localUserId !== null && msg.session.user?.id === localUserId) {
          authTokenInMemory = msg.session.token;
          refreshTokenInMemory = msg.session.refreshToken;
          authHandlers.onSessionRefreshed?.(msg.session);
        }
      }
    };
  } catch {
    authSyncChannel = null;
  }
}

const PUBLIC_STORE_PATHS = new Set([
  '/auth/login',
  '/auth/refresh',
  '/auth/logout',
  '/setup/bootstrap',
  '/setup/status',
  '/health',
  '/license/status',
  '/license/activate',
]);

const PUBLIC_COMPANY_ADMIN_PATHS = new Set(['/status', '/claim', '/login']);

function isPublicStoreAuthPath(path: string): boolean {
  const clean = path.split('?')[0];
  return PUBLIC_STORE_PATHS.has(clean);
}

function isPublicCompanyAdminPath(path: string): boolean {
  const clean = path.split('?')[0];
  return PUBLIC_COMPANY_ADMIN_PATHS.has(clean);
}

export function configureApiAuthHandlers(handlers: ApiAuthHandlers) {
  authHandlers = handlers;
}

export function setCompanyAdminAuthExpiredHandler(handler: (() => void) | null) {
  companyAdminAuthExpiredHandler = handler;
}

export function setApiToken(token: string | null) {
  authTokenInMemory = token;
}

export function getApiToken(): string | null {
  return authTokenInMemory;
}

export function setRefreshToken(token: string | null) {
  refreshTokenInMemory = token;
}

export function getRefreshToken(): string | null {
  return refreshTokenInMemory;
}

export function setSessionTokens(token: string | null, refreshToken: string | null) {
  authTokenInMemory = token;
  refreshTokenInMemory = refreshToken;
}

export function setCompanyAdminToken(token: string | null) {
  companyAdminTokenInMemory = token;
}

export function getCompanyAdminToken(): string | null {
  return companyAdminTokenInMemory;
}

export function setApiLanguage(lang: Language) {
  currentLanguage = lang;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseErrorResponse(
  response: Response,
  fallbackMessage: string
): Promise<{ message: string; code?: string }> {
  let message = fallbackMessage;
  let code: string | undefined;
  try {
    const data = await response.clone().json();
    if (data?.error) message = String(data.error);
    if (typeof data?.code === 'string') code = data.code;
  } catch {
    // ignore json parse failure
  }
  return { message, code };
}

function buildNetworkError(baseUrl: string, err: unknown): unknown {
  if (
    err instanceof TypeError ||
    (err instanceof Error && /failed to fetch|networkerror|load failed/i.test(err.message))
  ) {
    const target = baseUrl || (typeof window !== 'undefined' ? window.location.origin : 'server');
    const message =
      currentLanguage === 'ar'
        ? `تعذر الاتصال بجهاز السيرفر (${target}). تأكد من تشغيل برنامج OmniPOS على السيرفر، وصحة عنوان IP والمنفذ، والسماح بالمنفذ في جدار الحماية (Windows Firewall).`
        : `Impossible de joindre le serveur (${target}). Vérifiez qu’OmniPOS est lancé sur le serveur, que l’adresse IP/port est correcte et que le pare-feu Windows autorise le port.`;
    return new ApiError(0, message, 'NETWORK_ERROR');
  }
  return err;
}

function refreshSessionWithOutcome(): Promise<RefreshOutcome> {
  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }

  activeRefreshPromise = (async (): Promise<RefreshOutcome> => {
    const currentRefresh = refreshTokenInMemory;
    if (!currentRefresh) {
      authTokenInMemory = null;
      refreshTokenInMemory = null;
      authHandlers.onAuthExpired?.();
      return { kind: 'auth_expired', message: 'Session expired', code: 'SESSION_EXPIRED' };
    }

    const baseUrl = getApiBaseUrl();
    try {
      const response = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': currentLanguage,
          ...getTerminalHeaders(),
        },
        body: JSON.stringify({ refreshToken: currentRefresh }),
      });

      if (!response.ok) {
        const parsed = await parseErrorResponse(response, 'Session expired');
        const isDefinitiveAuthFailure =
          response.status === 401 ||
          (parsed.code !== undefined && DEFINITIVE_REFRESH_FAILURE_CODES.has(parsed.code)) ||
          (response.status === 403 && parsed.code === 'TERMINAL_DISABLED');

        if (isDefinitiveAuthFailure) {
          authTokenInMemory = null;
          refreshTokenInMemory = null;
          authHandlers.onAuthExpired?.();
          return {
            kind: 'auth_expired',
            message: parsed.message,
            code: parsed.code || 'SESSION_EXPIRED',
          };
        }

        // Transient server error (5xx / 429): keep session tokens intact for retry
        return {
          kind: 'transient',
          error: new ApiError(response.status, parsed.message, parsed.code || 'REFRESH_TEMPORARY_ERROR'),
        };
      }

      const data = (await response.json()) as Partial<RefreshedSessionPayload>;
      if (
        !data ||
        typeof data.token !== 'string' ||
        !data.token ||
        typeof data.refreshToken !== 'string' ||
        !data.refreshToken ||
        !data.user
      ) {
        return {
          kind: 'transient',
          error: new ApiError(502, 'Invalid refresh response from server', 'REFRESH_INVALID_RESPONSE'),
        };
      }

      const validSession: RefreshedSessionPayload = {
        user: data.user,
        token: data.token,
        refreshToken: data.refreshToken,
        permissions: Array.isArray(data.permissions) ? data.permissions : [],
        settings: data.settings as ApplicationSettings,
      };

      // Persist rotated tokens in memory BEFORE notifying or resolving waiters
      authTokenInMemory = validSession.token;
      refreshTokenInMemory = validSession.refreshToken;
      authHandlers.onSessionRefreshed?.(validSession);
      try {
        authSyncChannel?.postMessage({ type: 'session_refreshed', session: validSession });
      } catch {
        // ignore BroadcastChannel failures
      }
      return { kind: 'ok', session: validSession };
    } catch (err) {
      // Network interruption / server restarting: keep tokens intact instead of logging the user out
      const netErr = buildNetworkError(baseUrl, err);
      const apiErr =
        netErr instanceof ApiError
          ? netErr
          : new ApiError(0, 'Network error while refreshing session', 'NETWORK_ERROR');
      return { kind: 'transient', error: apiErr };
    }
  })().finally(() => {
    activeRefreshPromise = null;
  });

  return activeRefreshPromise;
}

export async function refreshSessionSingleFlight(): Promise<RefreshedSessionPayload | null> {
  const outcome = await refreshSessionWithOutcome();
  return outcome.kind === 'ok' ? outcome.session : null;
}

export async function ensureValidSessionToken(): Promise<boolean> {
  if (!refreshTokenInMemory) return false;
  const refreshed = await refreshSessionSingleFlight();
  return Boolean(refreshed?.token);
}

export async function revokeCurrentRefreshToken(): Promise<void> {
  const tokenToRevoke = refreshTokenInMemory;
  authTokenInMemory = null;
  refreshTokenInMemory = null;
  if (!tokenToRevoke) return;
  try {
    const baseUrl = getApiBaseUrl();
    await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept-Language': currentLanguage,
        ...getTerminalHeaders(),
      },
      body: JSON.stringify({ refreshToken: tokenToRevoke }),
    });
  } catch {
    // ignore network failure during client logout
  }
}

async function executeAuthenticatedFetch(
  path: string,
  buildRequest: (bearerToken: string | null) => { url: string; init: RequestInit }
): Promise<Response> {
  const allowRefresh = !isPublicStoreAuthPath(path);

  if (allowRefresh && activeRefreshPromise) {
    await activeRefreshPromise;
  }

  const tokenUsed = authTokenInMemory;
  const initialReq = buildRequest(tokenUsed);
  const targetBase = getApiBaseUrl();
  let response: Response;
  try {
    response = await fetch(initialReq.url, initialReq.init);
  } catch (err) {
    throw buildNetworkError(targetBase, err);
  }

  if (response.status === 401 && allowRefresh) {
    if (authTokenInMemory && tokenUsed && authTokenInMemory !== tokenUsed) {
      const retryReq = buildRequest(authTokenInMemory);
      try {
        response = await fetch(retryReq.url, retryReq.init);
      } catch (err) {
        throw buildNetworkError(targetBase, err);
      }
      return response;
    }

    const outcome = await refreshSessionWithOutcome();
    if (outcome.kind === 'transient') {
      throw outcome.error;
    }
    if (outcome.kind === 'auth_expired') {
      const parsed = await parseErrorResponse(response, outcome.message || 'Session expired');
      throw new ApiError(401, parsed.message, 'SESSION_EXPIRED');
    }

    const retryReq = buildRequest(outcome.session.token);
    try {
      response = await fetch(retryReq.url, retryReq.init);
    } catch (err) {
      throw buildNetworkError(targetBase, err);
    }
  }

  return response;
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await executeAuthenticatedFetch(path, (bearerToken) => {
    const headers: Record<string, string> = {
      'Accept-Language': currentLanguage,
      ...getTerminalHeaders(),
      ...(options.headers as Record<string, string> | undefined),
    };

    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (bearerToken) {
      headers['Authorization'] = `Bearer ${bearerToken}`;
    }

    const baseUrl = getApiBaseUrl();
    return {
      url: `${baseUrl}/api${path}`,
      init: {
        ...options,
        headers,
      },
    };
  });

  if (!response.ok) {
    const { message, code } = await parseErrorResponse(response, `Error ${response.status}`);
    throw new ApiError(response.status, message, code);
  }

  return response.json() as Promise<T>;
}

export async function companyAdminRequest<T>(
  path: string,
  options: RequestInit = {},
  explicitBaseUrl?: string
): Promise<T> {
  const headers: Record<string, string> = {
    'Accept-Language': currentLanguage,
    ...(options.headers as Record<string, string> | undefined),
  };

  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (companyAdminTokenInMemory) {
    headers['Authorization'] = `Bearer ${companyAdminTokenInMemory}`;
  }

  const baseUrl = explicitBaseUrl !== undefined ? explicitBaseUrl : getApiBaseUrl();
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/company-admin${path}`, {
      ...options,
      headers,
    });
  } catch (err) {
    throw buildNetworkError(baseUrl, err);
  }

  if (!response.ok) {
    if (response.status === 401 && !isPublicCompanyAdminPath(path)) {
      companyAdminTokenInMemory = null;
      companyAdminAuthExpiredHandler?.();
    }
    const { message, code } = await parseErrorResponse(response, `Error ${response.status}`);
    throw new ApiError(response.status, message, code);
  }

  return response.json() as Promise<T>;
}

export async function downloadProtectedFile(path: string, filename: string): Promise<void> {
  const response = await executeAuthenticatedFetch(path, (bearerToken) => {
    const headers: Record<string, string> = {
      'Accept-Language': currentLanguage,
      ...getTerminalHeaders(),
    };
    if (bearerToken) {
      headers['Authorization'] = `Bearer ${bearerToken}`;
    }
    const baseUrl = getApiBaseUrl();
    return {
      url: `${baseUrl}/api${path}`,
      init: { headers },
    };
  });

  if (!response.ok) {
    const { message, code } = await parseErrorResponse(response, 'Download failed');
    throw new ApiError(response.status, message, code);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function uploadBackupFile(
  file: File
): Promise<{ restored: boolean; filename: string }> {
  const response = await executeAuthenticatedFetch('/backups/import', (bearerToken) => {
    const headers: Record<string, string> = {
      'Accept-Language': currentLanguage,
      ...getTerminalHeaders(),
      'Content-Type': 'application/octet-stream',
      'X-Backup-Filename': encodeURIComponent(file.name),
    };
    if (bearerToken) {
      headers['Authorization'] = `Bearer ${bearerToken}`;
    }
    const baseUrl = getApiBaseUrl();
    return {
      url: `${baseUrl}/api/backups/import`,
      init: {
        method: 'POST',
        headers,
        body: file,
      },
    };
  });

  if (!response.ok) {
    const { message, code } = await parseErrorResponse(response, `Error ${response.status}`);
    throw new ApiError(response.status, message, code);
  }
  return response.json() as Promise<{ restored: boolean; filename: string }>;
}
