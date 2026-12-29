import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DbClient } from './dbClient.ts';
import {
  buildServerRegistrationCode,
  clearDeviceIdentityCache,
  computeDeviceKeyHash,
  computeDeviceKeyId,
  getEffectiveDpapiAdapter,
  getVerifiedDeviceIdentity,
  parseServerRegistrationCode,
  type DeviceCryptoAdapter,
  type DpapiSealAdapter,
  type VerifiedDeviceIdentity,
} from './deviceIdentity.ts';
import { EMBEDDED_LICENSE_PUBLIC_KEY_PEM } from './licensePublicKey.ts';
import { AppError } from './services/posService.ts';
import type {
  ActiveLicenseDetails,
  IssuedLicenseResponse,
  LicenseBlockReason,
  LicenseStatusResponse,
} from '../src/types/omnipos.ts';

export const TRIAL_DURATION_DAYS = 3;
export const TRIAL_DURATION_MINUTES = TRIAL_DURATION_DAYS * 24 * 60;
export const TRIAL_DURATION_MS = TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_DEVICES = 4;
export const CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1000; // 5 minutes NTP drift tolerance
const LICENSE_KEY_PREFIX = 'OMNI1';
const DB_ANCHOR_SETTING_KEY = 'omnipos_license_anchor';
const WIN_REGISTRY_KEY = 'HKCU\\Software\\OmniPOS\\SysState';
const WIN_REGISTRY_VALUE = 'StateBlob';
const INTERNAL_ANCHOR_PEPPER = 'omni-pos-v2-anchor-seal-8f3c91a4d7e02b61';

interface SignedLicensePayload {
  v: 1 | 2;
  id: string;
  type: 'permanent';
  fp: string;
  dpk?: string;
  dkid?: string;
  maxDev: number;
  cust: string;
  iat: string;
  notes?: string;
}

interface StoredLicenseAnchor {
  version: 1;
  installationId: string;
  serverFingerprint: string;
  deviceKeyId?: string;
  trialStartedAtMs: number;
  trialExpiresAtMs: number;
  lastSeenWallClockMs: number;
  accumulatedActiveMs: number;
  clockTampered: boolean;
  tamperReason: string | null;
  tamperDetectedAtMs: number | null;
  activatedKey: string | null;
  activatedLicense: ActiveLicenseDetails | null;
  updatedAt: string;
}

interface SignedAnchorEnvelope {
  data: StoredLicenseAnchor;
  hmac: string;
}

export interface RegistryAnchorAdapter {
  read: () => string | undefined;
  write: (serializedEnvelope: string) => void;
}

export interface LicenseRuntimeOptions {
  nowFn?: () => number;
  monotonicNowFn?: () => number;
  osAnchorPath?: string | null;
  /** Honored ONLY when process.env.NODE_TEST_CONTEXT is set */
  machineIdOverride?: string;
  /** Honored ONLY when process.env.NODE_TEST_CONTEXT is set */
  publicKeyPemOverride?: string;
  /** Optional Registry mock/override for tests */
  registryAdapter?: RegistryAnchorAdapter | null;
  /** Optional Device Cryptographic Identity (TPM/CNG) adapter for tests */
  deviceCryptoAdapter?: DeviceCryptoAdapter | null;
  /** Optional Windows DPAPI adapter for tests */
  dpapiAdapter?: DpapiSealAdapter | null;
  /** Optional local key directory override for tests */
  osKeyDir?: string | null;
}

const LICENSED_ANCHOR_CACHE_TTL_MS = 60 * 1000; // 60s full disk/registry re-audit for licensed installs
const TRIAL_ANCHOR_CACHE_TTL_MS = 10 * 1000; // 10s full disk/registry re-audit during trial
const TRIAL_CHECKPOINT_PERSIST_MS = 60 * 1000; // Checkpoint trial progress at most once per minute
const UNPROTECT_CACHE_MAX_ENTRIES = 64;

interface ReconciledAnchorState {
  anchor: StoredLicenseAnchor;
  identity: VerifiedDeviceIdentity;
  registrationCode: string;
  publicKeyPem: string;
  corrupted: boolean;
  syncedAtMs: number;
  syncedMonoMs: number;
}

const bootWallMs = Date.now();
const bootHrNs = process.hrtime.bigint();
const lastMonotonicSyncByDir = new Map<string, number>();
const lastWrittenRegistryHashByKey = new Map<string, string>();
const reconciledStateByDbPath = new Map<string, ReconciledAnchorState>();
const inflightReconcileByDbPath = new Map<string, Promise<ReconciledAnchorState>>();
const lastPersistMetaByDbPath = new Map<string, { wallMs: number; monoMs: number }>();
const dpapiUnprotectCache = new Map<string, string>();
let cachedHardwareFingerprint: string | null = null;

function isTestRuntime(): boolean {
  return Boolean(process.env.NODE_TEST_CONTEXT);
}

function canUseFastAnchorCache(options?: LicenseRuntimeOptions): boolean {
  return (
    !isTestRuntime() &&
    !options?.nowFn &&
    !options?.monotonicNowFn &&
    options?.osAnchorPath === undefined &&
    options?.osKeyDir === undefined &&
    !options?.machineIdOverride &&
    !options?.publicKeyPemOverride &&
    options?.registryAdapter === undefined &&
    !options?.deviceCryptoAdapter &&
    !options?.dpapiAdapter
  );
}

function getDbCacheKey(dbPath: string): string {
  return dbPath && dbPath !== ':memory:' ? path.resolve(dbPath) : ':memory:';
}

function defaultMonotonicMs(): number {
  const elapsedNs = process.hrtime.bigint() - bootHrNs;
  return Number(elapsedNs / 1_000_000n);
}

function isTransientFsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  return (
    code === 'EBUSY' ||
    code === 'EPERM' ||
    code === 'EACCES' ||
    code === 'EAGAIN' ||
    code === 'EMFILE' ||
    code === 'ENFILE'
  );
}

function tryExecTrim(cmd: string, args: string[], timeoutMs = 4000, retries = 0): string {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return execFileSync(cmd, args, {
        encoding: 'utf8',
        timeout: attempt === 0 ? timeoutMs : Math.max(timeoutMs, 12000),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      if (attempt === retries) return '';
    }
  }
  return '';
}

function readWindowsHardwareSignals(): string[] {
  const signals: string[] = [];

  // 1) Windows Installation MachineGuid (persists across app reinstalls)
  const regOut = tryExecTrim(
    'reg',
    ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
    4000,
    1
  );
  const guidMatch = regOut.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
  if (guidMatch?.[1]?.trim()) {
    signals.push(`win-guid:${guidMatch[1].trim().toLowerCase()}`);
  }

  // 2) Motherboard / BIOS System UUID (give PowerShell/CIM generous timeout + retry so it never drops out on cold boot)
  const psUuid = tryExecTrim(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance -ClassName Win32_ComputerSystemProduct).UUID',
    ],
    10000,
    1
  );
  const cleanUuid = psUuid.replace(/\s+/g, '').toUpperCase();
  if (cleanUuid && cleanUuid !== 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF') {
    signals.push(`win-uuid:${cleanUuid}`);
  }

  return signals;
}

function readLinuxHardwareSignals(): string[] {
  const signals: string[] = [];
  for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id', '/sys/class/dmi/id/product_uuid']) {
    try {
      if (fs.existsSync(p)) {
        const val = fs.readFileSync(p, 'utf8').trim().toLowerCase();
        if (val) signals.push(`${p}:${val}`);
      }
    } catch {
      // ignore permission errors on product_uuid
    }
  }
  return signals;
}

function readDarwinHardwareSignals(): string[] {
  const out = tryExecTrim('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
  const match = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/i);
  return match?.[1]?.trim() ? [`mac-uuid:${match[1].trim().toLowerCase()}`] : [];
}

export function getServerFingerprint(machineIdOverride?: string): string {
  // OMNIPOS_MACHINE_ID / machineIdOverride is strictly ignored in production so users cannot spoof fingerprints
  if (isTestRuntime()) {
    const override = (machineIdOverride ?? process.env.OMNIPOS_MACHINE_ID ?? '').trim();
    if (override) {
      const digest = crypto.createHash('sha256').update(`override:${override}`).digest('hex').toUpperCase();
      return `OMNI-SRV-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}`;
    }
  }

  if (cachedHardwareFingerprint) {
    return cachedHardwareFingerprint;
  }

  const parts: string[] = [
    os.platform(),
    os.arch(),
    os.cpus()?.[0]?.model || '',
    String(os.cpus()?.length || 0),
    String(os.totalmem()),
  ];

  let hwSignals: string[] = [];
  if (process.platform === 'win32') {
    hwSignals = readWindowsHardwareSignals();
  } else if (process.platform === 'darwin') {
    hwSignals = readDarwinHardwareSignals();
  } else {
    hwSignals = readLinuxHardwareSignals();
  }

  if (hwSignals.length > 0) {
    parts.push(...hwSignals);
  } else {
    parts.push(`host:${os.hostname()}`);
  }

  // Include sorted non-internal MAC addresses
  try {
    const ifaces = os.networkInterfaces();
    const macs = Object.values(ifaces)
      .flat()
      .filter(
        (item): item is os.NetworkInterfaceInfo =>
          Boolean(item && !item.internal && item.mac && item.mac !== '00:00:00:00:00:00')
      )
      .map((item) => item.mac.toLowerCase())
      .sort();
    if (macs.length > 0) {
      parts.push(`mac:${macs[0]}`);
    }
  } catch {
    // ignore
  }

  const raw = parts.join('|');
  const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex').toUpperCase();
  cachedHardwareFingerprint = `OMNI-SRV-${hash.slice(0, 4)}-${hash.slice(4, 8)}-${hash.slice(8, 12)}`;
  return cachedHardwareFingerprint;
}

export function getLicenseDir(dbPath: string): string {
  const envDir = isTestRuntime() ? (process.env.OMNIPOS_LICENSE_DIR || '').trim() : '';
  if (envDir) return path.resolve(envDir);
  if (dbPath && dbPath !== ':memory:') {
    return path.dirname(path.resolve(dbPath));
  }
  return process.cwd();
}

export function getAppLicenseAnchorPath(dbPath: string): string {
  return path.join(getLicenseDir(dbPath), 'omnipos-license-state.lic');
}

export function getOsPersistentLicensePath(options?: LicenseRuntimeOptions): string | null {
  if (options?.osAnchorPath !== undefined) {
    return options.osAnchorPath;
  }
  if (isTestRuntime()) {
    return null;
  }
  if (process.platform === 'win32') {
    const base = process.env.ProgramData || process.env.LOCALAPPDATA || os.homedir();
    return path.join(base, 'OmniPOS-License', 'omnipos-license-state.lic');
  }
  return path.join(os.homedir(), '.omnipos-system', 'omnipos-license-state.lic');
}

function getDeviceIdentityForRuntime(
  fingerprint: string,
  options?: LicenseRuntimeOptions
): VerifiedDeviceIdentity {
  const osKeyDir =
    options?.osKeyDir !== undefined
      ? options.osKeyDir
      : options?.osAnchorPath
        ? path.dirname(options.osAnchorPath)
        : undefined;
  return getVerifiedDeviceIdentity(fingerprint, {
    deviceCryptoAdapter: options?.deviceCryptoAdapter,
    dpapiAdapter: options?.dpapiAdapter,
    osKeyDir,
  });
}

function getVerificationPublicKeyPem(options?: LicenseRuntimeOptions): string {
  if (isTestRuntime() && options?.publicKeyPemOverride) {
    return options.publicKeyPemOverride;
  }
  return EMBEDDED_LICENSE_PUBLIC_KEY_PEM;
}

function deriveAnchorHmacSecret(
  publicKeyPem: string,
  fingerprint: string,
  deviceKeyId: string
): Buffer {
  return crypto
    .createHash('sha256')
    .update(
      `OMNIPOS-ANCHOR-V3:${publicKeyPem.trim()}:${fingerprint}:${deviceKeyId}:${INTERNAL_ANCHOR_PEPPER}`,
      'utf8'
    )
    .digest();
}

function computeAnchorHmac(
  data: StoredLicenseAnchor,
  publicKeyPem: string,
  fingerprint: string,
  deviceKeyId: string
): string {
  const key = deriveAnchorHmacSecret(publicKeyPem, fingerprint, deviceKeyId);
  return crypto.createHmac('sha256', key).update(JSON.stringify(data)).digest('hex');
}

function buildDpapiEntropy(fingerprint: string, deviceKeyId: string): string {
  return `OMNIPOS-DPAPI-V1:${fingerprint}:${deviceKeyId}`;
}

function readAnchorFile(
  filePath: string,
  publicKeyPem: string,
  fingerprint: string,
  deviceKeyId: string,
  dpapi: DpapiSealAdapter,
  allowUnprotectCache = true
): { anchor: StoredLicenseAnchor | null; corrupted: boolean; present: boolean; transientError: boolean } {
  try {
    if (!fs.existsSync(filePath)) {
      return { anchor: null, corrupted: false, present: false, transientError: false };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = parseAnchorJson(raw, publicKeyPem, fingerprint, deviceKeyId, dpapi, allowUnprotectCache);
    return { ...parsed, present: Boolean(raw && raw.trim()) };
  } catch (err) {
    if (isTransientFsError(err)) {
      return { anchor: null, corrupted: false, present: true, transientError: true };
    }
    return { anchor: null, corrupted: true, present: true, transientError: false };
  }
}

function unprotectWithMemo(
  dpapi: DpapiSealAdapter,
  jsonText: string,
  entropy: string,
  allowUnprotectCache: boolean
): { value: string | null; transientError: boolean } {
  const invokeUnprotect = () =>
    dpapi.unprotectWithStatus
      ? dpapi.unprotectWithStatus(jsonText, entropy)
      : { value: dpapi.unprotect(jsonText, entropy), transientError: false };

  if (!allowUnprotectCache) {
    return invokeUnprotect();
  }
  const key = crypto.createHash('sha256').update(jsonText).update('|').update(entropy).digest('hex');
  const cached = dpapiUnprotectCache.get(key);
  if (cached !== undefined) {
    return { value: cached, transientError: false };
  }
  const result = invokeUnprotect();
  if (result.value !== null) {
    if (dpapiUnprotectCache.size >= UNPROTECT_CACHE_MAX_ENTRIES) {
      const oldestKey = dpapiUnprotectCache.keys().next().value;
      if (oldestKey !== undefined) {
        dpapiUnprotectCache.delete(oldestKey);
      }
    }
    dpapiUnprotectCache.set(key, result.value);
  }
  return result;
}

function parseAnchorJson(
  rawJson: string | undefined,
  publicKeyPem: string,
  fingerprint: string,
  deviceKeyId: string,
  dpapi: DpapiSealAdapter,
  allowUnprotectCache = true
): { anchor: StoredLicenseAnchor | null; corrupted: boolean; transientError: boolean } {
  if (!rawJson || !rawJson.trim()) {
    return { anchor: null, corrupted: false, transientError: false };
  }
  try {
    let jsonText = rawJson.trim();
    if (!jsonText.startsWith('{')) {
      jsonText = Buffer.from(jsonText, 'base64url').toString('utf8');
    }

    const firstPass = JSON.parse(jsonText) as {
      mech?: string;
      hmac?: string;
      data?: unknown;
    };

    // Unseal DPAPI / AES-GCM protected anchor container
    let envelopeObj: Partial<SignedAnchorEnvelope>;
    const isPlainEnvelope =
      firstPass &&
      typeof firstPass.hmac === 'string' &&
      firstPass.data &&
      typeof firstPass.data === 'object';
    if (
      firstPass &&
      (firstPass.mech === 'windows-dpapi' || firstPass.mech === 'aes-gcm' || !isPlainEnvelope)
    ) {
      const entropy = buildDpapiEntropy(fingerprint, deviceKeyId);
      const unwrapped = unprotectWithMemo(dpapi, jsonText, entropy, allowUnprotectCache);
      if (unwrapped.value === null) {
        return {
          anchor: null,
          corrupted: !unwrapped.transientError,
          transientError: unwrapped.transientError,
        };
      }
      envelopeObj = JSON.parse(unwrapped.value) as Partial<SignedAnchorEnvelope>;
    } else {
      envelopeObj = firstPass as Partial<SignedAnchorEnvelope>;
    }

    if (
      !envelopeObj ||
      typeof envelopeObj.hmac !== 'string' ||
      !envelopeObj.data ||
      typeof envelopeObj.data !== 'object'
    ) {
      return { anchor: null, corrupted: true, transientError: false };
    }
    const expected = computeAnchorHmac(
      envelopeObj.data as StoredLicenseAnchor,
      publicKeyPem,
      fingerprint,
      deviceKeyId
    );
    const a = Buffer.from(envelopeObj.hmac, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length || a.length === 0 || !crypto.timingSafeEqual(a, b)) {
      return { anchor: null, corrupted: true, transientError: false };
    }
    return { anchor: envelopeObj.data as StoredLicenseAnchor, corrupted: false, transientError: false };
  } catch {
    return { anchor: null, corrupted: true, transientError: false };
  }
}

function writeAnchorFile(filePath: string, sealedContent: string): void {
  const tmp = `${filePath}.tmp.${process.pid}`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tmp, sealedContent, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.renameSync(tmp, filePath);
    } catch (renameErr) {
      if (isTransientFsError(renameErr)) {
        fs.renameSync(tmp, filePath);
      } else {
        throw renameErr;
      }
    }
  } catch {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    // ignore secondary/readonly filesystem errors
  }
}

function getWindowsRegistryAdapter(options?: LicenseRuntimeOptions): RegistryAnchorAdapter | null {
  if (options?.registryAdapter !== undefined) {
    return options.registryAdapter;
  }
  if (isTestRuntime() || process.platform !== 'win32') {
    return null;
  }
  return {
    read: () => {
      const out = tryExecTrim('reg', ['query', WIN_REGISTRY_KEY, '/v', WIN_REGISTRY_VALUE], 4000, 1);
      const match = out.match(new RegExp(`${WIN_REGISTRY_VALUE}\\s+REG_SZ\\s+([^\\r\\n]+)`, 'i'));
      return match?.[1]?.trim() || undefined;
    },
    write: (serializedEnvelope: string) => {
      const encoded = Buffer.from(serializedEnvelope, 'utf8').toString('base64url');
      const regHash = crypto.createHash('sha256').update(encoded).digest('hex');
      if (lastWrittenRegistryHashByKey.get(WIN_REGISTRY_KEY) === regHash) {
        return;
      }
      const out = tryExecTrim(
        'reg',
        [
          'add',
          WIN_REGISTRY_KEY,
          '/v',
          WIN_REGISTRY_VALUE,
          '/t',
          'REG_SZ',
          '/d',
          encoded,
          '/f',
        ],
        4000,
        1
      );
      if (out) {
        lastWrittenRegistryHashByKey.set(WIN_REGISTRY_KEY, regHash);
      }
    },
  };
}

async function readDbAnchorSetting(db: DbClient): Promise<string | undefined> {
  try {
    const row = await db.get<{ value: string }>(
      'SELECT value FROM application_settings WHERE key = ?',
      DB_ANCHOR_SETTING_KEY
    );
    return row?.value;
  } catch {
    return undefined;
  }
}

async function writeDbAnchorSetting(db: DbClient, sealedContent: string): Promise<void> {
  try {
    await db.run(
      'INSERT INTO application_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      DB_ANCHOR_SETTING_KEY,
      sealedContent
    );
  } catch {
    // ignore if table not ready
  }
}

export function normalizeLicenseKeyInput(rawKey: string): string {
  return String(rawKey || '')
    .trim()
    .replace(/\s+/g, '');
}

/**
 * Helper used ONLY by automated tests or standalone vendor scripts when provided an explicit private key.
 * Client application builds never hold any signing private key.
 */
export function signPermanentLicenseKey(
  privateKeyPem: string,
  input: {
    serverFingerprint?: string;
    serverRegistrationCode?: string;
    devicePublicKeySpkiB64?: string;
    devicePublicKeyHash?: string;
    maxDevices: number;
    customerName?: string;
    notes?: string;
  },
  nowMs = Date.now()
): IssuedLicenseResponse {
  const rawIdentifier = input.serverRegistrationCode || input.serverFingerprint || '';
  const parsedReg = parseServerRegistrationCode(rawIdentifier);
  const targetFp = (parsedReg?.serverFingerprint || String(rawIdentifier))
    .trim()
    .toUpperCase();
  if (!targetFp || targetFp.length < 8) {
    throw new AppError(400, 'Valid server hardware fingerprint is required', 'INVALID_FINGERPRINT');
  }
  const maxDevices = Number(input.maxDevices);
  if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 500) {
    throw new AppError(400, 'Max allowed devices must be an integer between 1 and 500', 'INVALID_MAX_DEVICES');
  }

  const resolvedSpki = input.devicePublicKeySpkiB64?.trim() || parsedReg?.devicePublicKeySpkiB64 || undefined;
  const resolvedDpk =
    input.devicePublicKeyHash?.trim() ||
    (resolvedSpki ? computeDeviceKeyHash(resolvedSpki) : parsedReg?.devicePublicKeyHash || undefined);
  const resolvedDkid = resolvedSpki ? computeDeviceKeyId(resolvedSpki) : undefined;

  const customerName = String(input.customerName || 'OmniPOS Client').trim().slice(0, 80) || 'OmniPOS Client';
  const notes = String(input.notes || '').trim().slice(0, 200);
  const issuedAt = new Date(nowMs).toISOString();
  const licenseId = `LIC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  const payload: SignedLicensePayload = {
    v: resolvedDpk ? 2 : 1,
    id: licenseId,
    type: 'permanent',
    fp: targetFp,
    ...(resolvedDpk ? { dpk: resolvedDpk } : {}),
    ...(resolvedDkid ? { dkid: resolvedDkid } : {}),
    maxDev: maxDevices,
    cust: customerName,
    iat: issuedAt,
    ...(notes ? { notes } : {}),
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .sign(null, Buffer.from(encodedPayload, 'utf8'), privateKeyPem)
    .toString('base64url');

  return {
    activationKey: `${LICENSE_KEY_PREFIX}-${encodedPayload}.${signature}`,
    payload: {
      licenseId,
      customerName,
      serverFingerprint: targetFp,
      ...(resolvedDkid ? { deviceKeyId: resolvedDkid } : {}),
      ...(resolvedDpk ? { devicePublicKeyHash: resolvedDpk } : {}),
      maxDevices,
      issuedAt,
      ...(notes ? { notes } : {}),
    },
  };
}

export function verifyPermanentLicenseKey(
  rawKey: string,
  options?: LicenseRuntimeOptions,
  precomputedIdentity?: VerifiedDeviceIdentity
):
  | {
      valid: true;
      payload: SignedLicensePayload;
      normalizedKey: string;
    }
  | {
      valid: false;
      reason:
        | 'INVALID_FORMAT'
        | 'INVALID_SIGNATURE'
        | 'FINGERPRINT_MISMATCH'
        | 'DEVICE_IDENTITY_MISMATCH'
        | 'INVALID_PAYLOAD';
    } {
  const normalizedKey = normalizeLicenseKeyInput(rawKey);
  if (!normalizedKey.startsWith(`${LICENSE_KEY_PREFIX}-`)) {
    return { valid: false, reason: 'INVALID_FORMAT' };
  }
  const body = normalizedKey.slice(LICENSE_KEY_PREFIX.length + 1);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= body.length - 1 || body.indexOf('.', dotIdx + 1) !== -1) {
    return { valid: false, reason: 'INVALID_FORMAT' };
  }
  const encodedPayload = body.slice(0, dotIdx);
  const signatureB64 = body.slice(dotIdx + 1);

  const publicKeyPem = getVerificationPublicKeyPem(options);
  let verified = false;
  try {
    verified = crypto.verify(
      null,
      Buffer.from(encodedPayload, 'utf8'),
      publicKeyPem,
      Buffer.from(signatureB64, 'base64url')
    );
  } catch {
    verified = false;
  }

  if (!verified) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  let payload: SignedLicensePayload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as SignedLicensePayload;
  } catch {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }

  if (
    !payload ||
    (payload.v !== 1 && payload.v !== 2) ||
    payload.type !== 'permanent' ||
    typeof payload.id !== 'string' ||
    typeof payload.fp !== 'string' ||
    !Number.isInteger(payload.maxDev) ||
    payload.maxDev < 1
  ) {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }

  const currentFp = getServerFingerprint(options?.machineIdOverride);
  if (payload.fp.toUpperCase() !== currentFp.toUpperCase()) {
    return { valid: false, reason: 'FINGERPRINT_MISMATCH' };
  }

  const identity = precomputedIdentity ?? getDeviceIdentityForRuntime(currentFp, options);
  if (!identity.identityVerified) {
    return { valid: false, reason: 'DEVICE_IDENTITY_MISMATCH' };
  }

  if (payload.dpk && payload.dpk !== identity.devicePublicKeyHash) {
    return { valid: false, reason: 'DEVICE_IDENTITY_MISMATCH' };
  }

  return { valid: true, payload, normalizedKey };
}

async function loadAndReconcileAnchor(
  db: DbClient,
  dbPath: string,
  options?: LicenseRuntimeOptions,
  forceRefresh = false
): Promise<ReconciledAnchorState> {
  const dbCacheKey = getDbCacheKey(dbPath);
  const useFastCache = canUseFastAnchorCache(options);
  const nowMs = (options?.nowFn ?? Date.now)();
  const monoMs = (options?.monotonicNowFn ?? defaultMonotonicMs)();

  if (useFastCache && !forceRefresh) {
    const cached = reconciledStateByDbPath.get(dbCacheKey);
    if (cached) {
      const isValidLicensed =
        Boolean(cached.anchor.activatedLicense) &&
        !cached.anchor.clockTampered &&
        cached.identity.identityVerified;
      const ttlMs = isValidLicensed ? LICENSED_ANCHOR_CACHE_TTL_MS : TRIAL_ANCHOR_CACHE_TTL_MS;
      const monoAgeMs = Math.max(0, monoMs - cached.syncedMonoMs);
      const wallRollbackDetected =
        !cached.anchor.activatedLicense &&
        (nowMs + CLOCK_ROLLBACK_TOLERANCE_MS < cached.anchor.lastSeenWallClockMs ||
          nowMs + CLOCK_ROLLBACK_TOLERANCE_MS < cached.anchor.trialStartedAtMs);
      const effectiveNowMs = Math.max(
        nowMs,
        cached.anchor.lastSeenWallClockMs,
        cached.anchor.trialStartedAtMs + cached.anchor.accumulatedActiveMs + monoAgeMs
      );
      const trialJustExpired =
        !cached.anchor.activatedLicense &&
        !cached.anchor.clockTampered &&
        effectiveNowMs >= cached.anchor.trialExpiresAtMs;

      if (monoAgeMs < ttlMs && !wallRollbackDetected && !trialJustExpired) {
        return {
          ...cached,
          anchor: {
            ...cached.anchor,
            lastSeenWallClockMs: Math.max(cached.anchor.lastSeenWallClockMs, nowMs),
            accumulatedActiveMs: cached.anchor.accumulatedActiveMs + monoAgeMs,
          },
        };
      }
    }

    const existingInflight = inflightReconcileByDbPath.get(dbCacheKey);
    if (existingInflight) {
      return existingInflight;
    }
  }

  const runReconcile = async (): Promise<ReconciledAnchorState> => {
    const publicKeyPem = getVerificationPublicKeyPem(options);
    const fingerprint = getServerFingerprint(options?.machineIdOverride);
    const identity = getDeviceIdentityForRuntime(fingerprint, options);
    const { adapter: dpapi } = getEffectiveDpapiAdapter(fingerprint, options);
    const allowUnprotectCache = !options?.dpapiAdapter;
    const registrationCode = identity.devicePublicKeySpkiB64
      ? buildServerRegistrationCode(fingerprint, identity.devicePublicKeySpkiB64)
      : fingerprint;
    const reconcileNowMs = (options?.nowFn ?? Date.now)();
    const reconcileMonoMs = (options?.monotonicNowFn ?? defaultMonotonicMs)();

    const appPath = getAppLicenseAnchorPath(dbPath);
    const osPath = getOsPersistentLicensePath(options);
    const dbRaw = await readDbAnchorSetting(db);
    const regAdapter = getWindowsRegistryAdapter(options);
    const regRaw = regAdapter ? regAdapter.read() : undefined;

    const appCandidate = readAnchorFile(
      appPath,
      publicKeyPem,
      fingerprint,
      identity.deviceKeyId,
      dpapi,
      allowUnprotectCache
    );
    const dbCandidate = parseAnchorJson(
      dbRaw,
      publicKeyPem,
      fingerprint,
      identity.deviceKeyId,
      dpapi,
      allowUnprotectCache
    );
    const osCandidate = osPath
      ? readAnchorFile(osPath, publicKeyPem, fingerprint, identity.deviceKeyId, dpapi, allowUnprotectCache)
      : null;
    const regCandidate = regAdapter
      ? parseAnchorJson(regRaw, publicKeyPem, fingerprint, identity.deviceKeyId, dpapi, allowUnprotectCache)
      : null;

    const candidates: Array<{ anchor: StoredLicenseAnchor | null; corrupted: boolean; transientError: boolean }> = [
      appCandidate,
      dbCandidate,
    ];
    if (osCandidate) candidates.push(osCandidate);
    if (regCandidate) candidates.push(regCandidate);

    const anyAnchorMissing =
      !appCandidate.present ||
      !(dbRaw && dbRaw.trim()) ||
      Boolean(osPath && osCandidate && !osCandidate.present) ||
      Boolean(regAdapter && !(regRaw && regRaw.trim()));

    const validAnchors = candidates
      .map((c) => c.anchor)
      .filter((a): a is StoredLicenseAnchor => Boolean(a));
    const anyCorrupted = candidates.some((c) => c.corrupted);
    const anyTransient = candidates.some((c) => c.transientError);

    const dirKey = getLicenseDir(dbPath);
    const prevMono = lastMonotonicSyncByDir.get(dirKey);
    const monoStepMs = prevMono !== undefined ? Math.max(0, reconcileMonoMs - prevMono) : 0;
    lastMonotonicSyncByDir.set(dirKey, reconcileMonoMs);

    let anchor: StoredLicenseAnchor;
    let stateChanged = false;
    let blockUnsafeOverwrite = false;

    if (validAnchors.length === 0) {
      // If existing anchors could NOT be read because of corruption, fingerprint drift, DPAPI timeout,
      // or CNG failure, NEVER overwrite them on disk/DB/Registry — keep them intact for recovery!
      if (anyCorrupted || anyTransient || !identity.identityVerified) {
        blockUnsafeOverwrite = true;
      } else {
        stateChanged = true;
      }
      anchor = {
        version: 1,
        installationId: crypto.randomUUID(),
        serverFingerprint: fingerprint,
        deviceKeyId: identity.deviceKeyId,
        trialStartedAtMs: reconcileNowMs,
        trialExpiresAtMs: reconcileNowMs + TRIAL_DURATION_MS,
        lastSeenWallClockMs: reconcileNowMs,
        accumulatedActiveMs: 0,
        clockTampered: anyCorrupted || anyTransient || !identity.identityVerified,
        tamperReason: !identity.identityVerified
          ? 'DEVICE_IDENTITY_MISMATCH'
          : anyCorrupted || anyTransient
            ? 'LICENSE_FILE_TAMPERED'
            : null,
        tamperDetectedAtMs: anyCorrupted || anyTransient || !identity.identityVerified ? reconcileNowMs : null,
        activatedKey: null,
        activatedLicense: null,
        updatedAt: new Date(reconcileNowMs).toISOString(),
      };
    } else {
      const refAnchor = validAnchors[0];
      const earliestTrialStart = Math.min(...validAnchors.map((a) => a.trialStartedAtMs));
      const highestLastSeen = Math.max(...validAnchors.map((a) => a.lastSeenWallClockMs));
      const highestAccumulated = Math.max(...validAnchors.map((a) => a.accumulatedActiveMs)) + monoStepMs;
      const tamperedAnchor = validAnchors.find((a) => a.clockTampered);
      const licensedAnchor = validAnchors.find((a) => a.activatedKey && a.activatedLicense);

      anchor = {
        version: 1,
        installationId: refAnchor.installationId,
        serverFingerprint: fingerprint,
        deviceKeyId: identity.deviceKeyId,
        trialStartedAtMs: earliestTrialStart,
        trialExpiresAtMs: earliestTrialStart + TRIAL_DURATION_MS,
        lastSeenWallClockMs: highestLastSeen,
        accumulatedActiveMs: highestAccumulated,
        clockTampered: Boolean(tamperedAnchor || anyCorrupted || !identity.identityVerified),
        tamperReason: !identity.identityVerified
          ? 'DEVICE_IDENTITY_MISMATCH'
          : tamperedAnchor?.tamperReason || (anyCorrupted ? 'LICENSE_FILE_TAMPERED' : null),
        tamperDetectedAtMs:
          !identity.identityVerified
            ? reconcileNowMs
            : tamperedAnchor?.tamperDetectedAtMs || (anyCorrupted ? reconcileNowMs : null),
        activatedKey: licensedAnchor?.activatedKey ?? null,
        activatedLicense: licensedAnchor?.activatedLicense ?? null,
        updatedAt: refAnchor.updatedAt,
      };

      // Re-verify stored activatedKey signature, hardware fingerprint, AND live TPM/CNG Device Public Key proof.
      // IMPORTANT: Never destructively wipe activatedKey or persist DK-UNVERIFIED when identity verification
      // failed transiently — block this check only and preserve the stored anchors.
      if (anchor.activatedKey) {
        if (!identity.identityVerified) {
          blockUnsafeOverwrite = true;
          anchor.clockTampered = true;
          anchor.tamperReason = 'DEVICE_IDENTITY_MISMATCH';
          anchor.tamperDetectedAtMs = anchor.tamperDetectedAtMs || reconcileNowMs;
        } else {
          const check = verifyPermanentLicenseKey(anchor.activatedKey, options, identity);
          if (!check.valid) {
            if (check.reason === 'FINGERPRINT_MISMATCH' || check.reason === 'DEVICE_IDENTITY_MISMATCH') {
              // Do not wipe stored anchors automatically on mismatch; refuse activation for this check only.
              blockUnsafeOverwrite = true;
            } else {
              stateChanged = true;
            }
            anchor.activatedKey = null;
            anchor.activatedLicense = null;
            if (check.reason === 'DEVICE_IDENTITY_MISMATCH') {
              anchor.clockTampered = true;
              anchor.tamperReason = 'DEVICE_IDENTITY_MISMATCH';
              anchor.tamperDetectedAtMs = anchor.tamperDetectedAtMs || reconcileNowMs;
            }
          } else {
          const nextActivatedLicense: ActiveLicenseDetails = {
            licenseId: check.payload.id,
            customerName: check.payload.cust,
            serverFingerprint: check.payload.fp,
            ...(check.payload.dkid ? { deviceKeyId: check.payload.dkid } : { deviceKeyId: identity.deviceKeyId }),
            ...(check.payload.dpk ? { devicePublicKeyHash: check.payload.dpk } : {}),
            maxDevices: check.payload.maxDev,
            issuedAt: check.payload.iat,
            activatedAt: anchor.activatedLicense?.activatedAt || new Date(reconcileNowMs).toISOString(),
            ...(check.payload.notes ? { notes: check.payload.notes } : {}),
          };
          if (
            !refAnchor.activatedLicense ||
            refAnchor.activatedLicense.licenseId !== nextActivatedLicense.licenseId ||
            refAnchor.activatedLicense.maxDevices !== nextActivatedLicense.maxDevices ||
            refAnchor.activatedLicense.deviceKeyId !== nextActivatedLicense.deviceKeyId
          ) {
            stateChanged = true;
          }
          anchor.activatedLicense = nextActivatedLicense;
          // If a valid Ed25519 + live-device-key permanent license is verified, heal transient secondary errors
          // instead of flagging the installation as tampered.
          if (!anyCorrupted && !tamperedAnchor) {
            anchor.clockTampered = false;
            anchor.tamperReason = null;
            anchor.tamperDetectedAtMs = null;
          }
        }
      }
      }

      // Anti-clock-rollback check for unlicensed/trial installations
      if (!anchor.activatedLicense) {
        const rollbackDetected =
          reconcileNowMs + CLOCK_ROLLBACK_TOLERANCE_MS < anchor.lastSeenWallClockMs ||
          reconcileNowMs + CLOCK_ROLLBACK_TOLERANCE_MS < anchor.trialStartedAtMs;
        if (rollbackDetected) {
          anchor.clockTampered = true;
          anchor.tamperReason = anchor.tamperReason || 'CLOCK_ROLLBACK';
          anchor.tamperDetectedAtMs = anchor.tamperDetectedAtMs || reconcileNowMs;
        }
      }

      if (
        refAnchor.clockTampered !== anchor.clockTampered ||
        refAnchor.tamperReason !== anchor.tamperReason ||
        refAnchor.activatedKey !== anchor.activatedKey ||
        refAnchor.trialStartedAtMs !== anchor.trialStartedAtMs ||
        refAnchor.deviceKeyId !== anchor.deviceKeyId
      ) {
        stateChanged = true;
      }

      if (reconcileNowMs > anchor.lastSeenWallClockMs) {
        anchor.lastSeenWallClockMs = reconcileNowMs;
      }
    }

    if (!identity.identityVerified) {
      blockUnsafeOverwrite = true;
    }

    const lastPersist = lastPersistMetaByDbPath.get(dbCacheKey);
    const needTrialCheckpoint =
      !anchor.activatedLicense &&
      !anchor.clockTampered &&
      (!lastPersist ||
        reconcileMonoMs - lastPersist.monoMs >= TRIAL_CHECKPOINT_PERSIST_MS ||
        reconcileNowMs - lastPersist.wallMs >= TRIAL_CHECKPOINT_PERSIST_MS);

    const shouldPersist =
      !blockUnsafeOverwrite &&
      (forceRefresh || stateChanged || anyAnchorMissing || anyCorrupted || needTrialCheckpoint);
    if (shouldPersist) {
      anchor.updatedAt = new Date(reconcileNowMs).toISOString();
      await persistAnchor(db, dbPath, anchor, publicKeyPem, identity.deviceKeyId, dpapi, options);
      lastPersistMetaByDbPath.set(dbCacheKey, { wallMs: reconcileNowMs, monoMs: reconcileMonoMs });
    }

    const nextState: ReconciledAnchorState = {
      anchor,
      identity,
      registrationCode,
      publicKeyPem,
      corrupted: anyCorrupted,
      syncedAtMs: reconcileNowMs,
      syncedMonoMs: reconcileMonoMs,
    };
    if (useFastCache && !anyTransient && identity.identityVerified && !blockUnsafeOverwrite) {
      reconciledStateByDbPath.set(dbCacheKey, nextState);
    }
    return nextState;
  };

  if (useFastCache && !forceRefresh) {
    const promise = runReconcile().finally(() => {
      inflightReconcileByDbPath.delete(dbCacheKey);
    });
    inflightReconcileByDbPath.set(dbCacheKey, promise);
    return promise;
  }

  return runReconcile();
}

async function persistAnchor(
  db: DbClient,
  dbPath: string,
  anchor: StoredLicenseAnchor,
  publicKeyPem: string,
  deviceKeyId: string,
  dpapi: DpapiSealAdapter,
  options?: LicenseRuntimeOptions
): Promise<void> {
  const envelope: SignedAnchorEnvelope = {
    data: anchor,
    hmac: computeAnchorHmac(anchor, publicKeyPem, anchor.serverFingerprint, deviceKeyId),
  };
  const sealed = dpapi.protect(
    JSON.stringify(envelope),
    buildDpapiEntropy(anchor.serverFingerprint, deviceKeyId)
  );
  writeAnchorFile(getAppLicenseAnchorPath(dbPath), sealed);
  const osPath = getOsPersistentLicensePath(options);
  if (osPath) {
    writeAnchorFile(osPath, sealed);
  }
  const regAdapter = getWindowsRegistryAdapter(options);
  if (regAdapter) {
    regAdapter.write(sealed);
  }
  await writeDbAnchorSetting(db, sealed);
}

export async function getActiveDeviceCount(db: DbClient): Promise<number> {
  const row = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM terminals WHERE is_active = 1');
  return Number(row?.cnt || 0);
}

export async function isTerminalCurrentlyActive(db: DbClient, terminalCode: string): Promise<boolean> {
  const row = await db.get<{ is_active: number }>(
    'SELECT is_active FROM terminals WHERE terminal_code = ?',
    terminalCode
  );
  return Boolean(row && Number(row.is_active) === 1);
}

export async function getLicenseStatus(
  db: DbClient,
  dbPath: string,
  terminalId = 'POS-MAIN',
  options?: LicenseRuntimeOptions
): Promise<LicenseStatusResponse> {
  const { anchor, identity, registrationCode } = await loadAndReconcileAnchor(db, dbPath, options);
  const nowMs = (options?.nowFn ?? Date.now)();

  const isLicensed = Boolean(anchor.activatedLicense) && identity.identityVerified;
  const maxDevices = anchor.activatedLicense?.maxDevices ?? DEFAULT_MAX_DEVICES;
  const usedDevices = await getActiveDeviceCount(db);
  const remainingDevices = Math.max(0, maxDevices - usedDevices);
  const terminalActive = await isTerminalCurrentlyActive(db, terminalId);
  const currentTerminalAllowed = terminalActive || usedDevices < maxDevices;

  if (isLicensed && anchor.activatedLicense) {
    return {
      mode: 'licensed',
      isTrial: false,
      isLicensed: true,
      isBlocked: !currentTerminalAllowed,
      blockReason: !currentTerminalAllowed ? 'DEVICE_LIMIT_REACHED' : null,
      trialMinutesTotal: TRIAL_DURATION_MINUTES,
      trialMinutesRemaining: 0,
      trialDaysTotal: TRIAL_DURATION_DAYS,
      trialDaysRemaining: 0,
      trialHoursRemaining: 0,
      trialStartedAt: new Date(anchor.trialStartedAtMs).toISOString(),
      trialExpiresAt: new Date(anchor.trialExpiresAtMs).toISOString(),
      clockTampered: false,
      tamperReason: null,
      serverFingerprint: anchor.serverFingerprint,
      serverRegistrationCode: registrationCode,
      deviceKeyId: identity.deviceKeyId,
      deviceKeyBackend: identity.backend,
      tpmHardwareBacked: identity.tpmHardwareBacked,
      dpapiProtected: identity.dpapiProtected,
      deviceIdentityVerified: identity.identityVerified,
      maxDevices,
      usedDevices,
      remainingDevices,
      currentTerminalId: terminalId,
      currentTerminalAllowed,
      license: anchor.activatedLicense,
      lastCheckedAt: new Date(nowMs).toISOString(),
    };
  }

  const effectiveNowMs = Math.max(
    nowMs,
    anchor.lastSeenWallClockMs,
    anchor.trialStartedAtMs + anchor.accumulatedActiveMs
  );
  const remainingMs = Math.max(0, anchor.trialExpiresAtMs - effectiveNowMs);
  const trialExpired = remainingMs <= 0;
  const tampered = anchor.clockTampered || !identity.identityVerified;

  let blockReason: LicenseBlockReason = null;
  if (tampered) {
    if (!identity.identityVerified || anchor.tamperReason === 'DEVICE_IDENTITY_MISMATCH') {
      blockReason = 'DEVICE_IDENTITY_MISMATCH';
    } else if (anchor.tamperReason === 'LICENSE_FILE_TAMPERED') {
      blockReason = 'LICENSE_FILE_TAMPERED';
    } else {
      blockReason = 'CLOCK_TAMPERED';
    }
  } else if (trialExpired) {
    blockReason = 'TRIAL_EXPIRED';
  } else if (!currentTerminalAllowed) {
    blockReason = 'DEVICE_LIMIT_REACHED';
  }

  const mode = tampered ? 'tampered' : trialExpired ? 'expired' : 'trial';
  const trialMinutesRemaining = tampered || trialExpired ? 0 : Math.ceil(remainingMs / (60 * 1000));
  const trialHoursRemaining = tampered || trialExpired ? 0 : Math.ceil(remainingMs / (60 * 60 * 1000));
  const trialDaysRemaining = tampered || trialExpired ? 0 : Math.ceil(remainingMs / (24 * 60 * 60 * 1000));

  return {
    mode,
    isTrial: !tampered && !trialExpired,
    isLicensed: false,
    isBlocked: Boolean(blockReason),
    blockReason,
    trialMinutesTotal: TRIAL_DURATION_MINUTES,
    trialMinutesRemaining,
    trialDaysTotal: TRIAL_DURATION_DAYS,
    trialDaysRemaining,
    trialHoursRemaining,
    trialStartedAt: new Date(anchor.trialStartedAtMs).toISOString(),
    trialExpiresAt: new Date(anchor.trialExpiresAtMs).toISOString(),
    clockTampered: tampered,
    tamperReason: anchor.tamperReason,
    serverFingerprint: anchor.serverFingerprint,
    serverRegistrationCode: registrationCode,
    deviceKeyId: identity.deviceKeyId,
    deviceKeyBackend: identity.backend,
    tpmHardwareBacked: identity.tpmHardwareBacked,
    dpapiProtected: identity.dpapiProtected,
    deviceIdentityVerified: identity.identityVerified,
    maxDevices,
    usedDevices,
    remainingDevices,
    currentTerminalId: terminalId,
    currentTerminalAllowed,
    license: null,
    lastCheckedAt: new Date(nowMs).toISOString(),
  };
}

export async function activateLicenseKey(
  db: DbClient,
  dbPath: string,
  rawKey: string,
  terminalId = 'POS-MAIN',
  options?: LicenseRuntimeOptions
): Promise<LicenseStatusResponse> {
  const { anchor, identity, publicKeyPem } = await loadAndReconcileAnchor(db, dbPath, options, true);
  const { adapter: dpapi } = getEffectiveDpapiAdapter(anchor.serverFingerprint, options);

  const check = verifyPermanentLicenseKey(rawKey, options, identity);
  if (!check.valid) {
    if (check.reason === 'FINGERPRINT_MISMATCH') {
      throw new AppError(
        403,
        'This activation key belongs to a different server machine',
        'LICENSE_FINGERPRINT_MISMATCH'
      );
    }
    if (check.reason === 'DEVICE_IDENTITY_MISMATCH') {
      const detail =
        !identity.identityVerified && identity.verificationError
          ? ` (${identity.verificationError})`
          : '';
      throw new AppError(
        403,
        `Device cryptographic identity (TPM/CNG) verification failed or does not match this license key${detail}`,
        'DEVICE_IDENTITY_MISMATCH'
      );
    }
    throw new AppError(400, 'Invalid activation key', 'INVALID_LICENSE_KEY');
  }

  const nowMs = (options?.nowFn ?? Date.now)();
  const monoMs = (options?.monotonicNowFn ?? defaultMonotonicMs)();
  const nowIso = new Date(nowMs).toISOString();

  anchor.activatedKey = check.normalizedKey;
  anchor.activatedLicense = {
    licenseId: check.payload.id,
    customerName: check.payload.cust,
    serverFingerprint: check.payload.fp,
    deviceKeyId: check.payload.dkid || identity.deviceKeyId,
    ...(check.payload.dpk ? { devicePublicKeyHash: check.payload.dpk } : {}),
    maxDevices: check.payload.maxDev,
    issuedAt: check.payload.iat,
    activatedAt: nowIso,
    ...(check.payload.notes ? { notes: check.payload.notes } : {}),
  };
  anchor.clockTampered = false;
  anchor.tamperReason = null;
  anchor.tamperDetectedAtMs = null;
  anchor.updatedAt = nowIso;

  await persistAnchor(db, dbPath, anchor, publicKeyPem, identity.deviceKeyId, dpapi, options);
  const dbCacheKey = getDbCacheKey(dbPath);
  lastPersistMetaByDbPath.set(dbCacheKey, { wallMs: nowMs, monoMs });
  reconciledStateByDbPath.delete(dbCacheKey);

  return getLicenseStatus(db, dbPath, terminalId, options);
}

export async function assertLicenseAllowsOperation(
  db: DbClient,
  dbPath: string,
  terminalId: string,
  options?: LicenseRuntimeOptions
): Promise<LicenseStatusResponse> {
  const status = await getLicenseStatus(db, dbPath, terminalId, options);
  if (!status.isLicensed && (status.mode === 'expired' || status.mode === 'tampered')) {
    const msg =
      status.blockReason === 'DEVICE_IDENTITY_MISMATCH'
        ? 'Device cryptographic identity verification failed (TPM/CNG key mismatch). License activation is bound to the original hardware identity.'
        : status.blockReason === 'CLOCK_TAMPERED'
          ? 'System date tampering detected. Please enter a valid Activation Key to unlock OmniPOS.'
          : status.blockReason === 'LICENSE_FILE_TAMPERED'
            ? 'License integrity check failed. Please enter a valid Activation Key.'
            : 'Your 3-day free trial has expired. Please enter an Activation Key to continue.';
    throw new AppError(403, msg, status.blockReason || 'TRIAL_EXPIRED');
  }

  if (!status.currentTerminalAllowed) {
    throw new AppError(
      403,
      `Maximum number of allowed devices reached (${status.usedDevices}/${status.maxDevices}). Remove an old device from Company Admin to free a seat.`,
      'DEVICE_LIMIT_REACHED'
    );
  }

  return status;
}

export async function assertCanActivateNewDevice(
  db: DbClient,
  dbPath: string,
  terminalCode: string,
  options?: LicenseRuntimeOptions
): Promise<LicenseStatusResponse> {
  const status = await getLicenseStatus(db, dbPath, terminalCode, options);
  const alreadyActive = await isTerminalCurrentlyActive(db, terminalCode);
  if (!alreadyActive && status.usedDevices >= status.maxDevices) {
    throw new AppError(
      403,
      `Maximum number of allowed devices reached (${status.usedDevices}/${status.maxDevices}). Remove an old device from Company Admin to free a seat.`,
      'DEVICE_LIMIT_REACHED'
    );
  }
  return status;
}

export function clearLicenseMemoryCache(): void {
  lastMonotonicSyncByDir.clear();
  lastWrittenRegistryHashByKey.clear();
  reconciledStateByDbPath.clear();
  inflightReconcileByDbPath.clear();
  lastPersistMetaByDbPath.clear();
  dpapiUnprotectCache.clear();
  cachedHardwareFingerprint = null;
  clearDeviceIdentityCache();
}

export function getBootWallMs(): number {
  return bootWallMs;
}
