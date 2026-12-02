const fs = require('node:fs');
const path = require('node:path');

const LICENSE_PATTERNS = [/licen[cs]e/i, /activation/i, /\.lic$/i, /\.key$/i];

function isLicenseRelatedName(entryName) {
  const name = String(entryName || '');
  return LICENSE_PATTERNS.some((re) => re.test(name));
}

function configureElectronStoragePaths(userDataDir, env = process.env) {
  if (!userDataDir) {
    throw new Error('userDataDir is required');
  }
  const resolvedUserData = path.resolve(userDataDir);
  if (!env.OMNIPOS_DB_PATH) {
    env.OMNIPOS_DB_PATH = path.join(resolvedUserData, 'data', 'omnipos.db');
  }
  if (!env.OMNIPOS_BACKUP_DIR) {
    env.OMNIPOS_BACKUP_DIR = path.join(resolvedUserData, 'backups');
  }
  return {
    userDataDir: resolvedUserData,
    dbPath: env.OMNIPOS_DB_PATH,
    backupDir: env.OMNIPOS_BACKUP_DIR,
  };
}

function removeEntryRecursive(targetPath, options, deletedEntries, preservedLicenseEntries) {
  if (!fs.existsSync(targetPath)) return;
  const baseName = path.basename(targetPath);

  if (!options.deleteLicense && isLicenseRelatedName(baseName)) {
    preservedLicenseEntries.push(targetPath);
    return;
  }

  const stat = fs.lstatSync(targetPath);
  if (stat.isDirectory()) {
    const children = fs.readdirSync(targetPath);
    for (const child of children) {
      removeEntryRecursive(
        path.join(targetPath, child),
        options,
        deletedEntries,
        preservedLicenseEntries
      );
    }
    const remaining = fs.readdirSync(targetPath);
    if (remaining.length === 0) {
      fs.rmdirSync(targetPath);
      deletedEntries.push(targetPath);
    }
    return;
  }

  fs.rmSync(targetPath, { force: true });
  deletedEntries.push(targetPath);
}

function cleanupElectronUserData(userDataDir, options = {}) {
  const isUpdate = Boolean(options.isUpdate);
  const deleteLicense = Boolean(options.deleteLicense);
  const extraDirs = Array.isArray(options.extraDirs) ? options.extraDirs : [];

  if (isUpdate) {
    return {
      wiped: false,
      preservedUpdate: true,
      deletedEntries: [],
      preservedLicenseEntries: [],
    };
  }

  const deletedEntries = [];
  const preservedLicenseEntries = [];
  const cleanupOpts = { deleteLicense };

  if (userDataDir && fs.existsSync(userDataDir)) {
    const entries = fs.readdirSync(userDataDir);
    for (const entry of entries) {
      removeEntryRecursive(
        path.join(userDataDir, entry),
        cleanupOpts,
        deletedEntries,
        preservedLicenseEntries
      );
    }
    try {
      if (fs.existsSync(userDataDir) && fs.readdirSync(userDataDir).length === 0) {
        fs.rmdirSync(userDataDir);
      }
    } catch {
      // ignore if parent folder busy
    }
  }

  for (const extraDir of extraDirs) {
    if (!extraDir || !fs.existsSync(extraDir)) continue;
    removeEntryRecursive(extraDir, cleanupOpts, deletedEntries, preservedLicenseEntries);
  }

  return {
    wiped: true,
    preservedUpdate: false,
    deletedEntries,
    preservedLicenseEntries,
  };
}

module.exports = {
  isLicenseRelatedName,
  configureElectronStoragePaths,
  cleanupElectronUserData,
};
