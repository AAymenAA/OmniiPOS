const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { cleanupElectronUserData, configureElectronStoragePaths } = require('./cleanup.cjs');

let mainWindow = null;
let isRelaunching = false;

function getTourProgressFilePath() {
  return path.join(app.getPath('userData'), 'omnipos-tour-progress.json');
}

function readTourProgressFile() {
  try {
    const filePath = getTourProgressFilePath();
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeTourProgressFile(data) {
  try {
    const filePath = getTourProgressFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data && typeof data === 'object' ? data : {}, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    return true;
  } catch {
    return false;
  }
}

function compareSemver(a, b) {
  const norm = (v) =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = norm(a);
  const pb = norm(b);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function resolveElectronRuntimeBundle() {
  const builtInRoot = path.join(__dirname, '..');
  const builtInVersion = app.getVersion();
  const liveAppDir = path.join(app.getPath('userData'), 'live-app');
  const livePkgPath = path.join(liveAppDir, 'package.json');
  const liveServerCjs = path.join(liveAppDir, 'server.cjs');
  const liveIndexHtml = path.join(liveAppDir, 'dist', 'index.html');

  try {
    if (fs.existsSync(livePkgPath) && fs.existsSync(liveServerCjs) && fs.existsSync(liveIndexHtml)) {
      const parsed = JSON.parse(fs.readFileSync(livePkgPath, 'utf8'));
      const liveVersion = String(parsed?.version || '').trim();
      if (liveVersion && compareSemver(liveVersion, builtInVersion) >= 0) {
        return {
          appRoot: liveAppDir,
          distDir: path.join(liveAppDir, 'dist'),
          serverCjs: liveServerCjs,
          version: liveVersion,
          liveAppDir,
        };
      }
    }
  } catch (err) {
    console.warn('[OmniPOS] Failed to inspect live-app bundle, falling back to built-in:', err);
  }

  return {
    appRoot: builtInRoot,
    distDir: path.join(builtInRoot, 'dist'),
    serverCjs: fs.existsSync(path.join(builtInRoot, 'server.cjs'))
      ? path.join(builtInRoot, 'server.cjs')
      : null,
    version: builtInVersion,
    liveAppDir,
  };
}

async function clearElectronWebCache() {
  try {
    await session.defaultSession.clearStorageData({
      storages: ['serviceworkers', 'cachestorage'],
    });
  } catch {
    // ignore
  }
  try {
    await session.defaultSession.clearCache();
  } catch {
    // ignore
  }
}

ipcMain.handle('omnipos:tour-get', () => readTourProgressFile());
ipcMain.handle('omnipos:tour-set', (_event, payload) => writeTourProgressFile(payload));
ipcMain.handle('omnipos:relaunch', () => {
  isRelaunching = true;
  setTimeout(async () => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.hide();
      }
    } catch {
      // ignore
    }
    await clearElectronWebCache();
    try {
      if (typeof globalThis.__omniposStopServer === 'function') {
        await globalThis.__omniposStopServer();
      }
    } catch {
      // ignore
    }
    app.relaunch();
    app.exit(0);
  }, 120);
  return true;
});

function waitForServer(url, retries = 30) {
  return new Promise((resolve, reject) => {
    const attempt = (n) => {
      http
        .get(url, (res) => {
          res.resume();
          resolve();
        })
        .on('error', () => {
          if (n <= 0) reject(new Error('OmniPOS server failed to start'));
          else setTimeout(() => attempt(n - 1), 300);
        });
    };
    attempt(retries);
  });
}

async function createWindow() {
  // Handle explicit full-uninstall userData cleanup invocation
  if (process.argv.includes('--omnipos-uninstall-cleanup')) {
    const isUpdate = process.argv.includes('--is-update');
    const deleteLicense = process.argv.includes('--delete-license');
    cleanupElectronUserData(app.getPath('userData'), { isUpdate, deleteLicense });
    app.exit(0);
    return;
  }

  // Always isolate SQLite DB and backups inside Electron userData so full uninstall removes all local data cleanly
  configureElectronStoragePaths(app.getPath('userData'), process.env);

  const port = process.env.PORT || 3000;
  const targetUrl = `http://127.0.0.1:${port}`;
  const bundle = resolveElectronRuntimeBundle();
  process.env.OMNIPOS_LIVE_APP_DIR = bundle.liveAppDir;
  process.env.OMNIPOS_IS_ELECTRON = '1';

  // Boot embedded Express + SQLite backend in-process when launched from packaged desktop app
  if (!process.env.OMNIPOS_EXTERNAL_SERVER) {
    process.env.NODE_ENV = process.env.NODE_ENV || 'production';
    process.env.OMNIPOS_APP_VERSION = bundle.version;
    process.env.OMNIPOS_APP_ROOT = bundle.appRoot;
    process.env.OMNIPOS_DIST_DIR = bundle.distDir;
    try {
      if (bundle.serverCjs) {
        require(bundle.serverCjs);
      } else {
        await import('../server.ts');
      }
    } catch (err) {
      console.error('Failed to start embedded OmniPOS server:', err);
    }
  }

  await waitForServer(`${targetUrl}/api/health`);
  await clearElectronWebCache();

  const candidateIcons = [
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(bundle.distDir, 'pwa-512x512.png'),
  ];
  const windowIconPath = candidateIcons.find((p) => fs.existsSync(p));

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'OmniPOS',
    ...(windowIconPath ? { icon: windowIconPath } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(targetUrl);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (!isRelaunching && process.platform !== 'darwin') app.quit();
});
