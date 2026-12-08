import type { Language } from '../types/omnipos';
import { getApiBaseUrl, getTerminalHeaders } from '../utils/networkConfig';

let authTokenInMemory: string | null = null;
let currentLanguage: Language = 'ar';

export function setApiToken(token: string | null) {
  authTokenInMemory = token;
}

export function getApiToken(): string | null {
  return authTokenInMemory;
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

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Accept-Language': currentLanguage,
    ...getTerminalHeaders(),
    ...(options.headers as Record<string, string> | undefined),
  };

  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (authTokenInMemory) {
    headers['Authorization'] = `Bearer ${authTokenInMemory}`;
  }

  const baseUrl = getApiBaseUrl();
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let message = `Error ${response.status}`;
    let code: string | undefined;
    try {
      const data = await response.json();
      if (data?.error) message = data.error;
      if (typeof data?.code === 'string') code = data.code;
    } catch {
      // ignore json parse failure
    }
    throw new ApiError(response.status, message, code);
  }

  return response.json() as Promise<T>;
}

export async function downloadProtectedFile(path: string, filename: string): Promise<void> {
  const headers: Record<string, string> = {
    'Accept-Language': currentLanguage,
    ...getTerminalHeaders(),
  };
  if (authTokenInMemory) {
    headers['Authorization'] = `Bearer ${authTokenInMemory}`;
  }
  const baseUrl = getApiBaseUrl();
  const response = await fetch(`${baseUrl}/api${path}`, { headers });
  if (!response.ok) {
    let message = 'Download failed';
    try {
      const data = await response.json();
      if (data?.error) message = data.error;
    } catch {
      // ignore json parse failure
    }
    throw new Error(message);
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
  const headers: Record<string, string> = {
    'Accept-Language': currentLanguage,
    ...getTerminalHeaders(),
    'Content-Type': 'application/octet-stream',
    'X-Backup-Filename': encodeURIComponent(file.name),
  };
  if (authTokenInMemory) {
    headers['Authorization'] = `Bearer ${authTokenInMemory}`;
  }
  const baseUrl = getApiBaseUrl();
  const response = await fetch(`${baseUrl}/api/backups/import`, {
    method: 'POST',
    headers,
    body: file,
  });
  if (!response.ok) {
    let message = `Error ${response.status}`;
    let code: string | undefined;
    try {
      const data = await response.json();
      if (data?.error) message = data.error;
      if (typeof data?.code === 'string') code = data.code;
    } catch {
      // ignore json parse failure
    }
    throw new ApiError(response.status, message, code);
  }
  return response.json() as Promise<{ restored: boolean; filename: string }>;
}
