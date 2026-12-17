import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const {
  DEFAULT_OMNIPOS_PUBLIC_KEY_PEM,
  buildLicenseExportFileContent,
  generateVendorKeypair,
  issuePermanentLicense,
  parseServerIdentityInput,
  validatePrivateKeyMatchesPublic,
  verifyLicenseKey,
} = require('./core.cjs');
const { createKeyVault } = require('./vault.cjs');

test('OmniPOS License Studio: v2 OMNI-ID issuance, signature verification, DPAPI vault sealing, and client isolation', (t) => {
  const pair = generateVendorKeypair();
  const ecDevice = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const deviceSpkiB64 = ecDevice.publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64url');
  const hwFp = 'OMNI-SRV-9A8B-7C6D-5E4F';
  const omniId = `OMNI-ID-${Buffer.from(
    JSON.stringify({ v: 2, fp: hwFp, pk: deviceSpkiB64 }),
    'utf8'
  ).toString('base64url')}`;

  // 1) Parse OMNI-ID and verify DK- prefix + ECDSA validation
  const parsed = parseServerIdentityInput(omniId);
  assert.equal(parsed.format, 'v2-device-identity');
  assert.equal(parsed.serverFingerprint, hwFp);
  assert.ok(parsed.dkid.startsWith('DK-'));
  assert.ok(parsed.dpk.length > 20);

  // 2) Encrypted Key Vault stores cipherB64 via safeStorage/DPAPI and NEVER plaintext PEM
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-studio-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const mockKey = crypto.randomBytes(32);
  const mockSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (str) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', mockKey, iv);
      const enc = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), enc]);
    },
    decryptString: (buf) => {
      const decipher = crypto.createDecipheriv('aes-256-gcm', mockKey, buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    },
  };

  const vault = createKeyVault({
    vaultDir: tmpDir,
    safeStorageAdapter: mockSafeStorage,
    expectedPublicKeyPem: pair.publicKeyPem,
  });

  assert.equal(vault.getStatus().configured, false);
  const st = vault.importPrivateKey(pair.privateKeyPem);
  assert.equal(st.configured, true);
  assert.equal(st.matchesClientApp, true);

  const rawVaultFile = fs.readFileSync(path.join(tmpDir, 'vendor-key.vault.json'), 'utf8');
  assert.equal(rawVaultFile.includes('BEGIN PRIVATE KEY'), false, 'Vault file must never store plaintext private key');

  // 3) Issue v2 license & verify both signature and OMNI-ID binding
  const loadedPriv = vault.loadPrivateKeyPem();
  const issued = issuePermanentLicense({
    privateKeyPem: loadedPriv,
    publicKeyPem: pair.publicKeyPem,
    serverIdentity: omniId,
    maxDevices: 6,
    customerName: 'Supermarché Atlas',
    notes: '1 Server + 5 POS',
  });

  assert.equal(issued.payload.v, 2);
  assert.equal(issued.payload.maxDev, 6);
  assert.equal(issued.payload.cust, 'Supermarché Atlas');
  assert.equal(issued.payload.dkid, parsed.dkid);
  assert.ok(issued.activationKey.startsWith('OMNI1-'));

  const verifiedOk = verifyLicenseKey({
    activationKey: issued.activationKey,
    publicKeyPem: pair.publicKeyPem,
    expectedIdentity: omniId,
  });
  assert.equal(verifiedOk.valid, true);

  // Clone with different ECDSA TPM key MUST fail verification even with same hardware fingerprint
  const otherEc = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const otherOmniId = `OMNI-ID-${Buffer.from(
    JSON.stringify({
      v: 2,
      fp: hwFp,
      pk: otherEc.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    }),
    'utf8'
  ).toString('base64url')}`;

  const verifiedMismatch = verifyLicenseKey({
    activationKey: issued.activationKey,
    publicKeyPem: pair.publicKeyPem,
    expectedIdentity: otherOmniId,
  });
  assert.equal(verifiedMismatch.valid, false);
  assert.equal(verifiedMismatch.reason, 'DEVICE_IDENTITY_MISMATCH');

  // 4) Export text & Ledger persistence
  const exportTxt = buildLicenseExportFileContent(issued);
  assert.ok(exportTxt.includes(issued.activationKey));
  assert.ok(exportTxt.includes('Supermarché Atlas'));
  const ledger = vault.appendLedger(issued.summary);
  assert.equal(ledger.length, 1);

  // 5) Security & Isolation verification
  const studioFiles = [
    'core.cjs',
    'vault.cjs',
    'main.cjs',
    'preload.cjs',
    'package.json',
    'renderer/index.html',
    'renderer/app.js',
  ];
  for (const rel of studioFiles) {
    const content = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    assert.equal(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{16,}/.test(content),
      false,
      `${rel} must not contain private key material`
    );
  }

  // Embedded public key in studio matches client build public key
  const rootRoot = path.resolve(__dirname, '..', '..');
  const clientPubFile = fs.readFileSync(path.join(rootRoot, 'server', 'licensePublicKey.ts'), 'utf8');
  const match = clientPubFile.match(/`([\s\S]*?)`/);
  assert.ok(match?.[1]);
  assert.equal(
    crypto.createPublicKey(match[1].trim()).export({ type: 'spki', format: 'pem' }),
    crypto.createPublicKey(DEFAULT_OMNIPOS_PUBLIC_KEY_PEM.trim()).export({ type: 'spki', format: 'pem' })
  );

  // Client Electron build MUST NOT include tools/
  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootRoot, 'package.json'), 'utf8'));
  const clientFiles = rootPkg.build?.files || [];
  assert.equal(
    clientFiles.some((pattern) => String(pattern).includes('tools')),
    false,
    'Root client build.files must never include tools/'
  );
  assert.equal(typeof validatePrivateKeyMatchesPublic(pair.privateKeyPem, pair.publicKeyPem).matches, 'boolean');
});
