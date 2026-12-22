import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type DeviceKeyStorageBackend =
  | 'windows-cng-tpm'
  | 'windows-cng-software'
  | 'local-sealed-ecdsa'
  | 'custom-adapter';

export interface DeviceCryptoAdapter {
  getIdentityWithProof: (challengeBytes: Buffer) => {
    devicePublicKeySpkiB64: string;
    signatureIeeeP1363: Buffer;
    backend: DeviceKeyStorageBackend;
    tpmHardwareBacked: boolean;
  };
}

export interface DpapiUnprotectResult {
  value: string | null;
  transientError: boolean;
}

export interface DpapiSealAdapter {
  protect: (plainUtf8: string, entropy: string) => string;
  unprotect: (sealedEnvelopeJson: string, entropy: string) => string | null;
  unprotectWithStatus?: (sealedEnvelopeJson: string, entropy: string) => DpapiUnprotectResult;
}

export interface VerifiedDeviceIdentity {
  deviceKeyId: string;
  devicePublicKeySpkiB64: string;
  devicePublicKeyHash: string;
  backend: DeviceKeyStorageBackend;
  tpmHardwareBacked: boolean;
  dpapiProtected: boolean;
  identityVerified: boolean;
  verificationError: string | null;
}

export interface DeviceIdentityRuntimeOptions {
  deviceCryptoAdapter?: DeviceCryptoAdapter | null;
  dpapiAdapter?: DpapiSealAdapter | null;
  osKeyDir?: string | null;
}

const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex');
const WIN_CNG_KEY_NAME = 'OmniPOS-DeviceIdentity-v1';
const LOCAL_SEAL_PEPPER = 'omni-dpapi-fallback-seal-9c71e402a5d83b1f';
const REG_CODE_PREFIX = 'OMNI-ID';

let cachedDefaultVerifiedIdentity: VerifiedDeviceIdentity | null = null;

function isTestRuntime(): boolean {
  return Boolean(process.env.NODE_TEST_CONTEXT);
}

export function computeDeviceKeyHash(devicePublicKeySpkiB64: string): string {
  return crypto.createHash('sha256').update(devicePublicKeySpkiB64.trim(), 'utf8').digest('base64url');
}

export function computeDeviceKeyId(devicePublicKeySpkiB64: string): string {
  const hex = crypto
    .createHash('sha256')
    .update(devicePublicKeySpkiB64.trim(), 'utf8')
    .digest('hex')
    .toUpperCase();
  return `DK-${hex.slice(0, 12)}`;
}

export function normalizeEccPublicBlobToSpkiB64(eccPublicBlob: Buffer): string {
  // BCRYPT_ECCKEY_BLOB for P-256: 4-byte magic ('ECK1'), 4-byte cbKey (32), 32-byte X, 32-byte Y => 72 bytes
  if (eccPublicBlob.length >= 72) {
    const xy = eccPublicBlob.subarray(8, 72);
    const spkiDer = Buffer.concat([P256_SPKI_PREFIX, xy]);
    return spkiDer.toString('base64url');
  }
  throw new Error('Invalid BCRYPT_ECCKEY_BLOB length from Windows CNG');
}

export function createEcPublicKeyObject(spkiB64: string): crypto.KeyObject {
  const der = Buffer.from(spkiB64, 'base64url');
  return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
}

export function verifyChallengeSignature(
  spkiB64: string,
  challengeBytes: Buffer,
  signatureIeeeP1363: Buffer
): boolean {
  try {
    const pubKey = createEcPublicKeyObject(spkiB64);
    return crypto.verify(
      'sha256',
      challengeBytes,
      { key: pubKey, dsaEncoding: 'ieee-p1363' },
      signatureIeeeP1363
    );
  } catch {
    return false;
  }
}

export function buildServerRegistrationCode(
  serverFingerprint: string,
  devicePublicKeySpkiB64: string
): string {
  const payload = JSON.stringify({
    v: 2,
    fp: serverFingerprint.trim().toUpperCase(),
    pk: devicePublicKeySpkiB64.trim(),
  });
  return `${REG_CODE_PREFIX}-${Buffer.from(payload, 'utf8').toString('base64url')}`;
}

export function parseServerRegistrationCode(input: string): {
  serverFingerprint: string;
  devicePublicKeySpkiB64: string | null;
  devicePublicKeyHash: string | null;
} | null {
  const cleaned = String(input || '')
    .trim()
    .replace(/\s+/g, '');
  if (!cleaned) return null;

  if (cleaned.toUpperCase().startsWith(`${REG_CODE_PREFIX}-`)) {
    const body = cleaned.slice(REG_CODE_PREFIX.length + 1);
    try {
      const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
        v?: number;
        fp?: string;
        pk?: string;
      };
      if (parsed && typeof parsed.fp === 'string' && typeof parsed.pk === 'string' && parsed.pk.length >= 40) {
        // Validate SPKI parses as a real ECDSA public key
        createEcPublicKeyObject(parsed.pk);
        return {
          serverFingerprint: parsed.fp.trim().toUpperCase(),
          devicePublicKeySpkiB64: parsed.pk.trim(),
          devicePublicKeyHash: computeDeviceKeyHash(parsed.pk.trim()),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  const upper = cleaned.toUpperCase();
  if (/^OMNI-SRV-[A-Z0-9-]{6,}$/.test(upper)) {
    return {
      serverFingerprint: upper,
      devicePublicKeySpkiB64: null,
      devicePublicKeyHash: null,
    };
  }

  return null;
}

function isTransientProcessError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; signal?: string | null; killed?: boolean; stderr?: string; message?: string };
  if (e.killed || e.signal === 'SIGTERM' || e.signal === 'SIGKILL') return true;
  if (
    e.code === 'ETIMEDOUT' ||
    e.code === 'EAGAIN' ||
    e.code === 'EBUSY' ||
    e.code === 'EMFILE' ||
    e.code === 'ENFILE'
  ) {
    return true;
  }
  const msg = `${e.stderr || ''}\n${e.message || ''}`;
  if (/CryptographicException|Bad Data|Key not valid for use in specified state|padding is invalid|invalid/i.test(msg)) {
    return false;
  }
  return /timed out|ETIMEDOUT|spawn .* EAGAIN|busy|temporarily unavailable/i.test(msg);
}

function runWindowsPowershell(script: string, extraEnv: Record<string, string>, timeoutMs = 15000): string {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        {
          encoding: 'utf8',
          timeout: attempt === 0 ? timeoutMs : Math.max(timeoutMs, 20000),
          windowsHide: true,
          env: { ...process.env, ...extraEnv },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      ).trim();
    } catch (err) {
      lastErr = err;
      if (attempt === 0 && isTransientProcessError(err)) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function createWindowsCngAdapter(): DeviceCryptoAdapter {
  return {
    getIdentityWithProof: (challengeBytes: Buffer) => {
      const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Core
$keyName = '${WIN_CNG_KEY_NAME}'
$tpmProvider = [System.Security.Cryptography.CngProvider]::new('Microsoft Platform Crypto Provider')
$swProvider  = [System.Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider

function Test-KeyExistsSafe([System.Security.Cryptography.CngProvider]$prov) {
  try {
    return [System.Security.Cryptography.CngKey]::Exists($keyName, $prov)
  } catch {
    return $null
  }
}

function Create-DeviceKey([System.Security.Cryptography.CngProvider]$prov) {
  $p = [System.Security.Cryptography.CngKeyCreationParameters]::new()
  $p.Provider = $prov
  $p.ExportPolicy = [System.Security.Cryptography.CngExportPolicies]::None
  $p.KeyUsage = [System.Security.Cryptography.CngKeyUsages]::Signing
  return [System.Security.Cryptography.CngKey]::Create([System.Security.Cryptography.CngAlgorithm]::ECDsaP256, $keyName, $p)
}

$backend = $null
$tpm = '0'
$cngKey = $null

# 1) Always prefer an ALREADY-EXISTING key in TPM or software storage so transient provider glitches
#    never silently create a competing identity key that invalidates the saved license.
$tpmExists = Test-KeyExistsSafe $tpmProvider
if ($tpmExists -eq $true) {
  $cngKey = [System.Security.Cryptography.CngKey]::Open($keyName, $tpmProvider)
  $backend = 'windows-cng-tpm'
  $tpm = '1'
} else {
  $swExists = Test-KeyExistsSafe $swProvider
  if ($swExists -eq $true) {
    $cngKey = [System.Security.Cryptography.CngKey]::Open($keyName, $swProvider)
    $backend = 'windows-cng-software'
    $tpm = '0'
  } elseif ($tpmExists -eq $null) {
    # TPM probe failed transiently and no software key exists: throw so caller treats it as transient.
    throw 'TPM_PROVIDER_TEMPORARILY_UNAVAILABLE'
  } else {
    # 2) Key exists in neither provider: create once (prefer TPM, fall back to software KSP).
    try {
      $cngKey = Create-DeviceKey $tpmProvider
      $backend = 'windows-cng-tpm'
      $tpm = '1'
    } catch {
      $cngKey = Create-DeviceKey $swProvider
      $backend = 'windows-cng-software'
      $tpm = '0'
    }
  }
}

$eccBlob = $cngKey.Export([System.Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)
$pubB64 = [Convert]::ToBase64String($eccBlob)
$ecdsa = [System.Security.Cryptography.ECDsaCng]::new($cngKey)
$ecdsa.HashAlgorithm = [System.Security.Cryptography.CngAlgorithm]::Sha256
$challenge = [Convert]::FromBase64String($env:OMNIPOS_CHALLENGE_B64)
$sigBytes = $ecdsa.SignData($challenge)
$sigB64 = [Convert]::ToBase64String($sigBytes)
$ecdsa.Dispose()
$cngKey.Dispose()
Write-Output "$backend|$tpm|$pubB64|$sigB64"
`;
      const out = runWindowsPowershell(psScript, {
        OMNIPOS_CHALLENGE_B64: challengeBytes.toString('base64'),
      });
      const line = out.split(/\r?\n/).filter(Boolean).pop() || '';
      const [backendRaw, tpmRaw, eccPubB64, sigB64] = line.split('|');
      if (!eccPubB64 || !sigB64) {
        throw new Error('Windows CNG failed to export device identity or sign challenge');
      }
      const spkiB64 = normalizeEccPublicBlobToSpkiB64(Buffer.from(eccPubB64, 'base64'));
      return {
        devicePublicKeySpkiB64: spkiB64,
        signatureIeeeP1363: Buffer.from(sigB64, 'base64'),
        backend:
          backendRaw === 'windows-cng-tpm' ? 'windows-cng-tpm' : 'windows-cng-software',
        tpmHardwareBacked: tpmRaw === '1',
      };
    },
  };
}

function getDefaultLocalKeyFilePath(hardwareFingerprint: string, osKeyDir?: string | null): string {
  if (osKeyDir) {
    return path.join(osKeyDir, 'omnipos-device-identity.sealed');
  }
  if (isTestRuntime()) {
    const tag = crypto.createHash('sha256').update(hardwareFingerprint).digest('hex').slice(0, 16);
    return path.join(os.tmpdir(), 'omnipos-test-device-keys', `identity-${tag}.sealed`);
  }
  const base =
    process.platform === 'win32'
      ? process.env.ProgramData || process.env.LOCALAPPDATA || os.homedir()
      : path.join(os.homedir(), '.omnipos-system');
  return path.join(base, 'omnipos-device-identity.sealed');
}

function deriveAesLocalKey(saltMaterial: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(`OMNI-LOCAL-SEAL:${saltMaterial}:${LOCAL_SEAL_PEPPER}`, 'utf8')
    .digest();
}

function aesGcmProtect(plainUtf8: string, saltMaterial: string): string {
  const key = deriveAesLocalKey(saltMaterial);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plainUtf8, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    mech: 'aes-gcm',
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    data: enc.toString('base64url'),
  });
}

function aesGcmUnprotect(sealedJson: string, saltMaterial: string): string | null {
  try {
    const parsed = JSON.parse(sealedJson) as {
      v?: number;
      mech?: string;
      iv?: string;
      tag?: string;
      data?: string;
    };
    if (
      !parsed ||
      parsed.v !== 1 ||
      parsed.mech !== 'aes-gcm' ||
      !parsed.iv ||
      !parsed.tag ||
      !parsed.data
    ) {
      return null;
    }
    const key = deriveAesLocalKey(saltMaterial);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(parsed.iv, 'base64url')
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64url'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'base64url')),
      decipher.final(),
    ]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}

function createLocalSealedEcdsaAdapter(
  hardwareFingerprint: string,
  osKeyDir?: string | null
): DeviceCryptoAdapter {
  const keyPath = getDefaultLocalKeyFilePath(hardwareFingerprint, osKeyDir);
  const sealSecret = `${hardwareFingerprint}:${os.hostname()}:${os.platform()}`;

  return {
    getIdentityWithProof: (challengeBytes: Buffer) => {
      let privPem: string | null = null;
      let spkiB64: string | null = null;

      if (fs.existsSync(keyPath)) {
        const raw = fs.readFileSync(keyPath, 'utf8');
        const unwrapped = aesGcmUnprotect(raw, sealSecret);
        if (!unwrapped) {
          throw new Error('Device cryptographic identity file failed machine seal verification');
        }
        const parsed = JSON.parse(unwrapped) as { privPem: string; spkiB64: string };
        privPem = parsed.privPem;
        spkiB64 = parsed.spkiB64;
      } else {
        const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
          namedCurve: 'prime256v1',
          publicKeyEncoding: { type: 'spki', format: 'der' },
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
        spkiB64 = (publicKey as Buffer).toString('base64url');
        privPem = privateKey as string;
        fs.mkdirSync(path.dirname(keyPath), { recursive: true });
        const tmp = `${keyPath}.tmp.${process.pid}`;
        fs.writeFileSync(tmp, aesGcmProtect(JSON.stringify({ privPem, spkiB64 }), sealSecret), {
          encoding: 'utf8',
          mode: 0o600,
        });
        fs.renameSync(tmp, keyPath);
      }

      const signature = crypto.sign('sha256', challengeBytes, {
        key: privPem,
        dsaEncoding: 'ieee-p1363',
      });
      return {
        devicePublicKeySpkiB64: spkiB64,
        signatureIeeeP1363: signature,
        backend: 'local-sealed-ecdsa',
        tpmHardwareBacked: false,
      };
    },
  };
}

export function createWindowsDpapiAdapter(): DpapiSealAdapter {
  const unprotectWithStatus = (sealedEnvelopeJson: string, entropy: string): DpapiUnprotectResult => {
    let parsed: { v?: number; mech?: string; data?: string };
    try {
      parsed = JSON.parse(sealedEnvelopeJson) as {
        v?: number;
        mech?: string;
        data?: string;
      };
    } catch {
      return { value: null, transientError: false };
    }
    if (!parsed || parsed.v !== 1 || parsed.mech !== 'windows-dpapi' || !parsed.data) {
      return { value: null, transientError: false };
    }
    try {
      const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$protectedBytes = [Convert]::FromBase64String($env:OMNIPOS_DPAPI_DATA)
$entropyBytes = [Text.Encoding]::UTF8.GetBytes($env:OMNIPOS_DPAPI_ENTROPY)
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect(
  $protectedBytes,
  $entropyBytes,
  [System.Security.Cryptography.DataProtectionScope]::LocalMachine
)
Write-Output ([Convert]::ToBase64String($plain))
`;
      const out = runWindowsPowershell(psScript, {
        OMNIPOS_DPAPI_DATA: parsed.data,
        OMNIPOS_DPAPI_ENTROPY: entropy,
      });
      return out
        ? { value: Buffer.from(out, 'base64').toString('utf8'), transientError: false }
        : { value: null, transientError: true };
    } catch (err) {
      return { value: null, transientError: isTransientProcessError(err) };
    }
  };

  return {
    protect: (plainUtf8: string, entropy: string) => {
      const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$plainBytes = [Convert]::FromBase64String($env:OMNIPOS_DPAPI_DATA)
$entropyBytes = [Text.Encoding]::UTF8.GetBytes($env:OMNIPOS_DPAPI_ENTROPY)
$protected = [System.Security.Cryptography.ProtectedData]::Protect(
  $plainBytes,
  $entropyBytes,
  [System.Security.Cryptography.DataProtectionScope]::LocalMachine
)
Write-Output ([Convert]::ToBase64String($protected))
`;
      const out = runWindowsPowershell(psScript, {
        OMNIPOS_DPAPI_DATA: Buffer.from(plainUtf8, 'utf8').toString('base64'),
        OMNIPOS_DPAPI_ENTROPY: entropy,
      });
      if (!out) {
        throw new Error('Windows DPAPI Protect returned empty output');
      }
      return JSON.stringify({ v: 1, mech: 'windows-dpapi', data: out });
    },
    unprotect: (sealedEnvelopeJson: string, entropy: string) =>
      unprotectWithStatus(sealedEnvelopeJson, entropy).value,
    unprotectWithStatus,
  };
}

export function getEffectiveDpapiAdapter(
  hardwareFingerprint: string,
  options?: DeviceIdentityRuntimeOptions
): { adapter: DpapiSealAdapter; dpapiProtected: boolean } {
  if (options?.dpapiAdapter) {
    return { adapter: options.dpapiAdapter, dpapiProtected: true };
  }
  if (process.platform === 'win32' && !isTestRuntime()) {
    return { adapter: createWindowsDpapiAdapter(), dpapiProtected: true };
  }
  return {
    adapter: {
      protect: (plain, entropy) => aesGcmProtect(plain, `${hardwareFingerprint}:${entropy}`),
      unprotect: (sealed, entropy) => aesGcmUnprotect(sealed, `${hardwareFingerprint}:${entropy}`),
    },
    dpapiProtected: false,
  };
}

export function getVerifiedDeviceIdentity(
  hardwareFingerprint: string,
  options?: DeviceIdentityRuntimeOptions
): VerifiedDeviceIdentity {
  const usingCustomAdapter = Boolean(options?.deviceCryptoAdapter || options?.osKeyDir !== undefined);
  if (!usingCustomAdapter && !isTestRuntime() && cachedDefaultVerifiedIdentity) {
    return cachedDefaultVerifiedIdentity;
  }

  const dpapiInfo = getEffectiveDpapiAdapter(hardwareFingerprint, options);

  try {
    const adapter: DeviceCryptoAdapter =
      options?.deviceCryptoAdapter ??
      (process.platform === 'win32' && !isTestRuntime()
        ? createWindowsCngAdapter()
        : createLocalSealedEcdsaAdapter(hardwareFingerprint, options?.osKeyDir));

    const challenge = crypto.randomBytes(32);
    const proof = adapter.getIdentityWithProof(challenge);
    const valid = verifyChallengeSignature(
      proof.devicePublicKeySpkiB64,
      challenge,
      proof.signatureIeeeP1363
    );

    if (!valid) {
      return {
        deviceKeyId: computeDeviceKeyId(proof.devicePublicKeySpkiB64),
        devicePublicKeySpkiB64: proof.devicePublicKeySpkiB64,
        devicePublicKeyHash: computeDeviceKeyHash(proof.devicePublicKeySpkiB64),
        backend: proof.backend,
        tpmHardwareBacked: proof.tpmHardwareBacked,
        dpapiProtected: dpapiInfo.dpapiProtected,
        identityVerified: false,
        verificationError: 'DEVICE_CHALLENGE_SIGNATURE_INVALID',
      };
    }

    const identity: VerifiedDeviceIdentity = {
      deviceKeyId: computeDeviceKeyId(proof.devicePublicKeySpkiB64),
      devicePublicKeySpkiB64: proof.devicePublicKeySpkiB64,
      devicePublicKeyHash: computeDeviceKeyHash(proof.devicePublicKeySpkiB64),
      backend: options?.deviceCryptoAdapter ? proof.backend : proof.backend,
      tpmHardwareBacked: proof.tpmHardwareBacked,
      dpapiProtected: dpapiInfo.dpapiProtected,
      identityVerified: true,
      verificationError: null,
    };

    if (!usingCustomAdapter && !isTestRuntime()) {
      cachedDefaultVerifiedIdentity = identity;
    }
    return identity;
  } catch (err) {
    return {
      deviceKeyId: 'DK-UNVERIFIED',
      devicePublicKeySpkiB64: '',
      devicePublicKeyHash: '',
      backend: process.platform === 'win32' ? 'windows-cng-software' : 'local-sealed-ecdsa',
      tpmHardwareBacked: false,
      dpapiProtected: dpapiInfo.dpapiProtected,
      identityVerified: false,
      verificationError: err instanceof Error ? err.message : 'DEVICE_IDENTITY_ERROR',
    };
  }
}

export function clearDeviceIdentityCache(): void {
  cachedDefaultVerifiedIdentity = null;
}
