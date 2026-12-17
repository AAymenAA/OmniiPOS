'use strict';

const { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
  buildLicenseExportFileContent,
  generateVendorKeypair,
  issuePermanentLicense,
  parseServerIdentityInput,
  verifyLicenseKey,
} = require('./core.cjs');
const { createKeyVault } = require('./vault.cjs');

let mainWindow = null;
let vault = null;

function getVault() {
  if (!vault) {
    vault = createKeyVault({
      vaultDir: app.getPath('userData'),
      safeStorageAdapter: safeStorage,
    });
  }
  return vault;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 960,
    minHeight: 680,
    title: 'OmniPOS License Studio',
    backgroundColor: '#f8fafc',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('studio:vault-status', () => {
  return getVault().getStatus();
});

ipcMain.handle('studio:vault-import-file', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Vendor Ed25519 Private Key (.pem)',
    properties: ['openFile'],
    filters: [
      { name: 'PEM Private Key', extensions: ['pem', 'key', 'txt'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths?.[0]) {
    return { canceled: true, status: getVault().getStatus() };
  }
  const pem = fs.readFileSync(res.filePaths[0], 'utf8');
  const status = getVault().importPrivateKey(pem);
  return { canceled: false, status };
});

ipcMain.handle('studio:vault-import-pem', (_event, pemText) => {
  const status = getVault().importPrivateKey(pemText);
  return { canceled: false, status };
});

ipcMain.handle('studio:vault-clear', () => {
  return getVault().clearPrivateKey();
});

ipcMain.handle('studio:generate-keypair', async () => {
  const pair = generateVendorKeypair();
  const publicTsSnippet = `// Auto-generated public verification key for OmniPOS offline licenses.\n// ONLY the public key lives in client builds — keep the private signing key strictly offline on the vendor machine.\nexport const EMBEDDED_LICENSE_PUBLIC_KEY_PEM = \`${pair.publicKeyPem.trim()}\`;\n`;
  return {
    ...pair,
    publicTsSnippet,
  };
});

ipcMain.handle('studio:save-private-key-file', async (_event, pemText) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Vendor Private Signing Key (KEEP SECRET)',
    defaultPath: 'omnipos-vendor-private.pem',
    filters: [{ name: 'PEM Private Key', extensions: ['pem'] }],
  });
  if (res.canceled || !res.filePath) {
    return { canceled: true };
  }
  fs.writeFileSync(res.filePath, String(pemText || ''), { encoding: 'utf8', mode: 0o600 });
  return { canceled: false, filePath: res.filePath };
});

ipcMain.handle('studio:inspect-identity', (_event, rawIdentity) => {
  try {
    return { ok: true, data: parseServerIdentityInput(rawIdentity) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle('studio:issue-license', (_event, payload) => {
  const v = getVault();
  const privateKeyPem = v.loadPrivateKeyPem();
  const issued = issuePermanentLicense({
    privateKeyPem,
    serverIdentity: payload?.serverIdentity,
    maxDevices: payload?.maxDevices,
    customerName: payload?.customerName,
    notes: payload?.notes,
  });
  const ledger = v.appendLedger(issued.summary);
  return { issued, ledger };
});

ipcMain.handle('studio:verify-license', (_event, payload) => {
  return verifyLicenseKey({
    activationKey: payload?.activationKey,
    expectedIdentity: payload?.expectedIdentity || '',
  });
});

ipcMain.handle('studio:export-license-file', async (_event, issuedSummary) => {
  const safeCustomer = String(issuedSummary?.customerName || 'client')
    .replace(/[^a-zA-Z0-9\u0600-\u06FF_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'client';
  const defaultName = `${safeCustomer}-${issuedSummary?.licenseId || 'OMNIPOS'}.lic.txt`;
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Export OmniPOS License Key File',
    defaultPath: defaultName,
    filters: [
      { name: 'OmniPOS License File', extensions: ['txt', 'lic'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePath) {
    return { canceled: true };
  }
  const content = buildLicenseExportFileContent(issuedSummary);
  fs.writeFileSync(res.filePath, content, 'utf8');
  return { canceled: false, filePath: res.filePath };
});

ipcMain.handle('studio:ledger-list', () => {
  return getVault().listLedger();
});

ipcMain.handle('studio:ledger-delete', (_event, licenseId) => {
  return getVault().deleteLedgerEntry(licenseId);
});

ipcMain.handle('studio:copy-text', (_event, text) => {
  clipboard.writeText(String(text || ''));
  return true;
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
