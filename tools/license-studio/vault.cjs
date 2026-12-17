'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_OMNIPOS_PUBLIC_KEY_PEM,
  publicKeyFingerprint,
  validatePrivateKeyMatchesPublic,
} = require('./core.cjs');

/**
 * Stores the vendor Ed25519 private signing key in Electron userData encrypted via
 * Electron safeStorage (Windows DPAPI on Windows, Keychain on macOS, libsecret on Linux).
 * NEVER stores plaintext secrets when safeStorage encryption is available.
 */
function createKeyVault({
  vaultDir,
  safeStorageAdapter = null,
  expectedPublicKeyPem = DEFAULT_OMNIPOS_PUBLIC_KEY_PEM,
}) {
  const vaultFilePath = path.join(vaultDir, 'vendor-key.vault.json');
  const ledgerFilePath = path.join(vaultDir, 'issued-ledger.json');

  function ensureDir() {
    fs.mkdirSync(vaultDir, { recursive: true });
  }

  function sealString(plainText) {
    if (safeStorageAdapter && safeStorageAdapter.isEncryptionAvailable()) {
      const cipherBuf = safeStorageAdapter.encryptString(plainText);
      return {
        storageProtection: process.platform === 'win32' ? 'windows-dpapi' : 'os-keychain',
        cipherB64: cipherBuf.toString('base64'),
      };
    }
    throw new Error(
      'OS cryptographic key protection (DPAPI/safeStorage) is unavailable. Cannot seal private key safely.'
    );
  }

  function unsealString(record) {
    if (!record || typeof record.cipherB64 !== 'string') return null;
    if (safeStorageAdapter && safeStorageAdapter.isEncryptionAvailable()) {
      const buf = Buffer.from(record.cipherB64, 'base64');
      return safeStorageAdapter.decryptString(buf);
    }
    throw new Error('OS cryptographic key protection (DPAPI/safeStorage) is unavailable.');
  }

  function getStatus() {
    const expectedFp = publicKeyFingerprint(expectedPublicKeyPem);
    if (!fs.existsSync(vaultFilePath)) {
      return {
        configured: false,
        matchesClientApp: false,
        protection: safeStorageAdapter?.isEncryptionAvailable?.()
          ? process.platform === 'win32'
            ? 'windows-dpapi'
            : 'os-keychain'
          : 'unavailable',
        keyFingerprint: null,
        expectedFingerprint: expectedFp,
        importedAt: null,
        vaultFilePath,
      };
    }
    try {
      const record = JSON.parse(fs.readFileSync(vaultFilePath, 'utf8'));
      const privateKeyPem = unsealString(record);
      const validation = validatePrivateKeyMatchesPublic(privateKeyPem, expectedPublicKeyPem);
      return {
        configured: true,
        matchesClientApp: validation.matches,
        protection: record.storageProtection || 'os-keychain',
        keyFingerprint: validation.keyFingerprint,
        expectedFingerprint: validation.expectedFingerprint,
        importedAt: record.importedAt || null,
        vaultFilePath,
      };
    } catch (err) {
      return {
        configured: false,
        matchesClientApp: false,
        protection: 'error',
        error: err instanceof Error ? err.message : String(err),
        keyFingerprint: null,
        vaultFilePath,
      };
    }
  }

  function importPrivateKey(privateKeyPem) {
    const cleanPem = String(privateKeyPem || '').trim();
    const validation = validatePrivateKeyMatchesPublic(cleanPem, expectedPublicKeyPem);
    const sealed = sealString(cleanPem);
    ensureDir();
    const payload = {
      version: 1,
      storageProtection: sealed.storageProtection,
      cipherB64: sealed.cipherB64,
      keyFingerprint: validation.keyFingerprint,
      matchesClientApp: validation.matches,
      importedAt: new Date().toISOString(),
    };
    const tmp = `${vaultFilePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, vaultFilePath);
    return getStatus();
  }

  function loadPrivateKeyPem() {
    if (!fs.existsSync(vaultFilePath)) {
      throw new Error('Private signing key is not configured yet. Import your vendor key in Key Vault.');
    }
    const record = JSON.parse(fs.readFileSync(vaultFilePath, 'utf8'));
    return unsealString(record);
  }

  function clearPrivateKey() {
    if (fs.existsSync(vaultFilePath)) {
      fs.unlinkSync(vaultFilePath);
    }
    return getStatus();
  }

  function listLedger() {
    try {
      if (!fs.existsSync(ledgerFilePath)) return [];
      const raw = JSON.parse(fs.readFileSync(ledgerFilePath, 'utf8'));
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function appendLedger(entry) {
    ensureDir();
    const items = listLedger();
    items.unshift(entry);
    const trimmed = items.slice(0, 500);
    const tmp = `${ledgerFilePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, ledgerFilePath);
    return trimmed;
  }

  function deleteLedgerEntry(licenseId) {
    ensureDir();
    const next = listLedger().filter((item) => item.licenseId !== licenseId);
    const tmp = `${ledgerFilePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, ledgerFilePath);
    return next;
  }

  return {
    appendLedger,
    clearPrivateKey,
    deleteLedgerEntry,
    getStatus,
    importPrivateKey,
    listLedger,
    loadPrivateKeyPem,
  };
}

module.exports = {
  createKeyVault,
};
