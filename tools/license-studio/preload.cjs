'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('licenseStudio', {
  getVaultStatus: () => ipcRenderer.invoke('studio:vault-status'),
  importPrivateKeyFile: () => ipcRenderer.invoke('studio:vault-import-file'),
  importPrivateKeyPem: (pemText) => ipcRenderer.invoke('studio:vault-import-pem', pemText),
  clearVaultKey: () => ipcRenderer.invoke('studio:vault-clear'),
  generateKeypair: () => ipcRenderer.invoke('studio:generate-keypair'),
  savePrivateKeyFile: (pemText) => ipcRenderer.invoke('studio:save-private-key-file', pemText),
  inspectIdentity: (rawIdentity) => ipcRenderer.invoke('studio:inspect-identity', rawIdentity),
  issueLicense: (payload) => ipcRenderer.invoke('studio:issue-license', payload),
  verifyLicense: (payload) => ipcRenderer.invoke('studio:verify-license', payload),
  exportLicenseFile: (summary) => ipcRenderer.invoke('studio:export-license-file', summary),
  listLedger: () => ipcRenderer.invoke('studio:ledger-list'),
  deleteLedgerEntry: (licenseId) => ipcRenderer.invoke('studio:ledger-delete', licenseId),
  copyText: (text) => ipcRenderer.invoke('studio:copy-text', text),
});
