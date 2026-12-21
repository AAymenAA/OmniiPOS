#!/usr/bin/env node
/**
 * OmniPOS Standalone Vendor License Generator (Offline Ed25519)
 * -------------------------------------------------------------------------
 * Keep this script and vendor-secrets/ strictly on the vendor's machine.
 * Do NOT distribute vendor-secrets/ to client installations.
 *
 * Usage:
 *   node scripts/license-tool.mjs init-keys [--force]
 *   node scripts/license-tool.mjs issue --fingerprint OMNI-SRV-XXXX-XXXX-XXXX --max-devices 4 --customer "Store Name" [--notes "LAN x4"]
 *   node scripts/license-tool.mjs verify --license "OMNI1-..." [--fingerprint OMNI-SRV-XXXX-XXXX-XXXX]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const DEFAULT_PRIVATE_KEY_PATH = path.join(PROJECT_ROOT, 'vendor-secrets', 'omnipos-vendor-private.pem');
const PUBLIC_KEY_TS_PATH = path.join(PROJECT_ROOT, 'server', 'licensePublicKey.ts');
const LICENSE_KEY_PREFIX = 'OMNI1';

function parseArgs(argv) {
  const args = argv.slice(2);
  const command = args[0] || 'help';
  const flags = {};
  for (let i = 1; i < args.length; i += 1) {
    const token = args[i];
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
    } else {
      const key = token.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = 'true';
      }
    }
  }
  return { command, flags };
}

function readEmbeddedPublicKeyPem() {
  if (!fs.existsSync(PUBLIC_KEY_TS_PATH)) {
    throw new Error(`Missing ${PUBLIC_KEY_TS_PATH}. Run "node scripts/license-tool.mjs init-keys" first.`);
  }
  const content = fs.readFileSync(PUBLIC_KEY_TS_PATH, 'utf8');
  const match = content.match(/`([\s\S]*?-----END PUBLIC KEY-----[\s\S]*?)`/);
  if (!match) {
    throw new Error('Could not parse EMBEDDED_LICENSE_PUBLIC_KEY_PEM from server/licensePublicKey.ts');
  }
  return `${match[1].trim()}\n`;
}

function writePublicKeyTs(publicKeyPem) {
  const content = `// Auto-generated public verification key for OmniPOS offline licenses.\n// ONLY the public key lives in client builds — keep the private signing key strictly offline on the vendor machine.\nexport const EMBEDDED_LICENSE_PUBLIC_KEY_PEM = \`${publicKeyPem.trim()}\`;\n`;
  fs.mkdirSync(path.dirname(PUBLIC_KEY_TS_PATH), { recursive: true });
  fs.writeFileSync(PUBLIC_KEY_TS_PATH, content, 'utf8');
}

function initKeys(force = false) {
  if (fs.existsSync(DEFAULT_PRIVATE_KEY_PATH) && !force) {
    console.error(`Private key already exists at ${DEFAULT_PRIVATE_KEY_PATH}. Use --force to overwrite.`);
    process.exit(1);
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  fs.mkdirSync(path.dirname(DEFAULT_PRIVATE_KEY_PATH), { recursive: true });
  fs.writeFileSync(DEFAULT_PRIVATE_KEY_PATH, privateKey, { encoding: 'utf8', mode: 0o600 });
  writePublicKeyTs(publicKey);

  console.log('Initialized new OmniPOS Ed25519 vendor signing keypair:');
  console.log(`  Private key (KEEP SECRET, never ship): ${DEFAULT_PRIVATE_KEY_PATH}`);
  console.log(`  Public key (embedded in client app): ${PUBLIC_KEY_TS_PATH}`);
}

function loadPrivateKeyPem(keyPathFlag) {
  const envPriv = (process.env.OMNIPOS_LICENSE_SIGNING_PRIVATE_KEY || '').trim();
  if (envPriv) {
    return envPriv.replace(/\\n/g, '\n');
  }
  const resolved = path.resolve(keyPathFlag || DEFAULT_PRIVATE_KEY_PATH);
  if (!fs.existsSync(resolved)) {
    throw new Error(
      `Private key not found at ${resolved}. Run "node scripts/license-tool.mjs init-keys" or pass --key <path>.`
    );
  }
  return fs.readFileSync(resolved, 'utf8');
}

function computeDeviceKeyHash(devicePublicKeySpkiB64) {
  return crypto.createHash('sha256').update(devicePublicKeySpkiB64.trim(), 'utf8').digest('base64url');
}

function computeDeviceKeyId(devicePublicKeySpkiB64) {
  const hex = crypto
    .createHash('sha256')
    .update(devicePublicKeySpkiB64.trim(), 'utf8')
    .digest('hex')
    .toUpperCase();
  return `DK-${hex.slice(0, 12)}`;
}

function parseServerIdentityInput(input) {
  const cleaned = String(input || '')
    .trim()
    .replace(/\s+/g, '');
  if (!cleaned) return null;

  if (cleaned.startsWith('OMNI-ID-')) {
    const encoded = cleaned.slice('OMNI-ID-'.length);
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    const fp = typeof parsed?.fp === 'string' ? parsed.fp.trim().toUpperCase() : '';
    const pk = typeof parsed?.pk === 'string' ? parsed.pk.trim() : '';
    if (!/^OMNI-SRV-[A-Z0-9-]{6,}$/.test(fp) || !pk) {
      throw new Error('Malformed OMNI-ID registration code payload');
    }
    const pubObj = crypto.createPublicKey({
      key: Buffer.from(pk, 'base64url'),
      format: 'der',
      type: 'spki',
    });
    if (pubObj.asymmetricKeyType !== 'ec') {
      throw new Error('OMNI-ID registration code must contain an ECDSA P-256 public key');
    }
    return {
      fp,
      spkiB64: pk,
      dpk: computeDeviceKeyHash(pk),
      dkid: computeDeviceKeyId(pk),
    };
  }

  const upper = cleaned.toUpperCase();
  if (/^OMNI-SRV-[A-Z0-9-]{6,}$/.test(upper)) {
    return { fp: upper, spkiB64: null, dpk: null, dkid: null };
  }

  throw new Error(
    'Invalid server identifier (expected OMNI-ID-... registration code or OMNI-SRV-XXXX-XXXX-XXXX fingerprint)'
  );
}

function issueKey(flags) {
  const rawIdentity = flags['device-id'] || flags.deviceId || flags.fingerprint || flags.fp || '';
  const parsed = parseServerIdentityInput(rawIdentity);
  if (!parsed) {
    throw new Error(
      'Missing --device-id (OMNI-ID-...) or --fingerprint (OMNI-SRV-XXXX-XXXX-XXXX)'
    );
  }

  const explicitSpki = flags['device-pubkey'] ? String(flags['device-pubkey']).trim() : null;
  if (explicitSpki) {
    const pubObj = crypto.createPublicKey({
      key: Buffer.from(explicitSpki, 'base64url'),
      format: 'der',
      type: 'spki',
    });
    if (pubObj.asymmetricKeyType !== 'ec') {
      throw new Error('Invalid --device-pubkey (must be base64url SPKI ECDSA public key)');
    }
  }
  const explicitHash = flags['device-pubkey-hash'] ? String(flags['device-pubkey-hash']).trim() : null;

  const resolvedSpki = explicitSpki || parsed.spkiB64 || null;
  const resolvedDpk =
    explicitHash || (resolvedSpki ? computeDeviceKeyHash(resolvedSpki) : parsed.dpk || undefined);
  const resolvedDkid = resolvedSpki ? computeDeviceKeyId(resolvedSpki) : parsed.dkid || undefined;

  const maxDevices = Number.parseInt(String(flags['max-devices'] || flags.maxDevices || '4'), 10);
  if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 500) {
    throw new Error('Invalid --max-devices (must be an integer between 1 and 500)');
  }

  const customerName = String(flags.customer || flags.store || 'OmniPOS Client').trim().slice(0, 80);
  const notes = String(flags.notes || '').trim().slice(0, 200);
  const privateKeyPem = loadPrivateKeyPem(flags.key);
  const licenseId = `LIC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const issuedAt = new Date().toISOString();

  const payload = {
    v: resolvedDpk ? 2 : 1,
    id: licenseId,
    type: 'permanent',
    fp: parsed.fp,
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
  const activationKey = `${LICENSE_KEY_PREFIX}-${encodedPayload}.${signature}`;

  // Cross-verify against target public key (or embedded server/licensePublicKey.ts) before returning to vendor
  const pubPem = flags['public-key']
    ? fs.readFileSync(path.resolve(flags['public-key']), 'utf8')
    : readEmbeddedPublicKeyPem();
  const ok = crypto.verify(
    null,
    Buffer.from(encodedPayload, 'utf8'),
    pubPem,
    Buffer.from(signature, 'base64url')
  );
  if (!ok) {
    throw new Error(
      'Generated key signature did not match server/licensePublicKey.ts! Ensure your private key matches the embedded public key.'
    );
  }

  console.log('\n=== OmniPOS Permanent License Issued ===');
  console.log(`License Version: v${payload.v}`);
  console.log(`License ID:      ${licenseId}`);
  console.log(`Customer:        ${customerName}`);
  console.log(`Fingerprint:     ${parsed.fp}`);
  if (resolvedDkid) console.log(`Device Key ID:   ${resolvedDkid} (TPM/CNG Public Key Bound)`);
  console.log(`Max Devices:     ${maxDevices}`);
  console.log(`Issued At:       ${issuedAt}`);
  if (notes) console.log(`Notes:           ${notes}`);
  console.log('\nActivation Key:');
  console.log(activationKey);
  console.log('');
}

function verifyKeyCmd(flags) {
  const raw = String(flags.license || flags['key-string'] || '')
    .trim()
    .replace(/\s+/g, '');
  if (!raw.startsWith(`${LICENSE_KEY_PREFIX}-`)) {
    throw new Error('Invalid key format (must start with OMNI1-)');
  }
  const body = raw.slice(LICENSE_KEY_PREFIX.length + 1);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= body.length - 1 || body.indexOf('.', dotIdx + 1) !== -1) {
    throw new Error('Malformed activation key');
  }
  const encodedPayload = body.slice(0, dotIdx);
  const signatureB64 = body.slice(dotIdx + 1);
  const pubPem = flags['public-key']
    ? fs.readFileSync(path.resolve(flags['public-key']), 'utf8')
    : readEmbeddedPublicKeyPem();
  const verified = crypto.verify(
    null,
    Buffer.from(encodedPayload, 'utf8'),
    pubPem,
    Buffer.from(signatureB64, 'base64url')
  );
  if (!verified) {
    throw new Error('Ed25519 signature verification FAILED');
  }
  const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  const expectedRaw = flags['device-id'] || flags.deviceId || flags.fingerprint || flags.fp || '';
  if (expectedRaw) {
    const expected = parseServerIdentityInput(expectedRaw);
    if (expected && payload.fp !== expected.fp) {
      throw new Error(`Signature valid, but fingerprint mismatch (key=${payload.fp}, expected=${expected.fp})`);
    }
    if (expected?.dpk && payload.dpk && payload.dpk !== expected.dpk) {
      throw new Error(
        `Signature valid, but Device Public Key (TPM/CNG) mismatch (key=${payload.dkid || payload.dpk}, expected=${expected.dkid})`
      );
    }
  }
  console.log('Valid permanent OmniPOS license:', JSON.stringify(payload, null, 2));
}

function printHelp() {
  console.log(`OmniPOS Standalone License Generator

Commands:
  init-keys [--force]
      Generate Ed25519 keypair: saves secret private key to vendor-secrets/omnipos-vendor-private.pem
      and writes the verification public key to server/licensePublicKey.ts

  issue --device-id OMNI-ID-... [--max-devices 4] [--customer "Store"] [--notes "..."] [--key path]
      Issue an offline permanent Activation Key (v2) bound to both Hardware Fingerprint AND TPM/CNG Device Public Key
      (Legacy --fingerprint OMNI-SRV-XXXX-XXXX-XXXX is also accepted, with optional --device-pubkey <spkiB64>)

  verify --license "OMNI1-..." [--device-id OMNI-ID-... | --fingerprint OMNI-SRV-...]
      Verify an Activation Key against server/licensePublicKey.ts
`);
}

try {
  const { command, flags } = parseArgs(process.argv);
  if (command === 'init-keys') {
    initKeys(flags.force === 'true');
  } else if (command === 'issue') {
    issueKey(flags);
  } else if (command === 'verify') {
    verifyKeyCmd(flags);
  } else {
    printHelp();
  }
} catch (err) {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
