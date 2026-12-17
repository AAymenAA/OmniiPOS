const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { cleanupElectronUserData, configureElectronStoragePaths } = require('./cleanup.cjs');

let mainWindow = null;
let isRelaunching = false;
let clientStaticServer = null;
let rendererReloadAttempts = 0;

function writeElectronLog(level, scope, message, detail) {
  try {
    const logDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, 'electron.log');
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) {
      const backup = `${logFile}.1`;
      if (fs.existsSync(backup)) fs.unlinkSync(backup);
      fs.renameSync(logFile, backup);
    }
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      scope,
      message,
      ...(detail ? { detail: String(detail) } : {}),
    });
    fs.appendFileSync(logFile, `${line}\n`, 'utf8');
  } catch {
    // ignore log write errors
  }
}

process.on('uncaughtException', (err) => {
  writeElectronLog('error', 'ElectronMain', 'Uncaught exception', err?.stack || err);
  console.error('[OmniPOS Electron uncaughtException]', err);
});

process.on('unhandledRejection', (reason) => {
  writeElectronLog('error', 'ElectronMain', 'Unhandled rejection', reason);
  console.error('[OmniPOS Electron unhandledRejection]', reason);
});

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

function getNetworkConfigFilePath() {
  return path.join(app.getPath('userData'), 'omnipos-network-config.json');
}

function normalizeNetworkConfig(raw) {
  const mode = raw && raw.mode === 'client' ? 'client' : 'server';
  const serverUrl = typeof raw?.serverUrl === 'string' ? raw.serverUrl.trim().replace(/\/+$/, '') : '';
  const terminalId =
    typeof raw?.terminalId === 'string' && raw.terminalId.trim()
      ? raw.terminalId
          .trim()
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 40)
      : mode === 'server'
        ? 'POS-MAIN'
        : 'POS-02';
  const terminalName =
    typeof raw?.terminalName === 'string' && raw.terminalName.trim()
      ? raw.terminalName.trim().slice(0, 60)
      : mode === 'server'
        ? 'Caisse Principale'
        : 'Caisse 2';
  return {
    mode,
    serverUrl,
    terminalId: terminalId || (mode === 'server' ? 'POS-MAIN' : 'POS-02'),
    terminalName,
  };
}

function readNetworkConfigFile() {
  try {
    const filePath = getNetworkConfigFilePath();
    if (!fs.existsSync(filePath)) return normalizeNetworkConfig({});
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return normalizeNetworkConfig(parsed);
  } catch {
    return normalizeNetworkConfig({});
  }
}

function writeNetworkConfigFile(data) {
  const clean = normalizeNetworkConfig(data);
  try {
    const filePath = getNetworkConfigFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(clean, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    // ignore write failure
  }
  return clean;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json',
};

function startClientStaticShell(distDir) {
  return new Promise((resolve, reject) => {
    const resolvedDist = path.resolve(distDir);
    const server = http.createServer((req, res) => {
      try {
        const cleanUrl = (req.url || '/').split('?')[0];
        const rel = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
        let filePath = path.resolve(resolvedDist, rel);
        if (!filePath.startsWith(resolvedDist) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          filePath = path.join(resolvedDist, 'index.html');
        }
        const ext = path.extname(filePath).toLowerCase();
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        fs.createReadStream(filePath).pipe(res);
      } catch {
        res.statusCode = 500;
        res.end('Static shell error');
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : 3000;
      clientStaticServer = server;
      resolve(`http://127.0.0.1:${boundPort}`);
    });
  });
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
ipcMain.handle('omnipos:network-get', () => readNetworkConfigFile());
ipcMain.handle('omnipos:network-set', (_event, payload) => writeNetworkConfigFile(payload));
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
    try {
      if (clientStaticServer) {
        clientStaticServer.close();
        clientStaticServer = null;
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
  const bundle = resolveElectronRuntimeBundle();
  process.env.OMNIPOS_LIVE_APP_DIR = bundle.liveAppDir;
  const netConfig = readNetworkConfigFile();

  let targetUrl = `http://127.0.0.1:${port}`;

  if (netConfig.mode === 'client' && netConfig.serverUrl) {
    targetUrl = await startClientStaticShell(bundle.distDir);
  } else {
    // Boot embedded Express + DB backend in desktop server mode unless an external server is already running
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
  }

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

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    writeElectronLog('error', 'Renderer', `render-process-gone: ${details.reason}`, `exitCode=${details.exitCode}`);
    console.error('[OmniPOS Renderer Gone]', details);
    if (details.reason !== 'clean-exit' && !isRelaunching && rendererReloadAttempts < 3) {
      rendererReloadAttempts += 1;
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.loadURL(targetUrl);
        }
      }, 600);
    }
  });

  mainWindow.on('unresponsive', () => {
    writeElectronLog('warn', 'Renderer', 'Main window became unresponsive');
  });

  mainWindow.on('responsive', () => {
    rendererReloadAttempts = 0;
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

let isQuittingCleanly = false;
app.on('before-quit', (event) => {
  if (isRelaunching || isQuittingCleanly) return;
  event.preventDefault();
  isQuittingCleanly = true;
  Promise.resolve()
    .then(async () => {
      if (typeof globalThis.__omniposStopServer === 'function') {
        await globalThis.__omniposStopServer();
      }
    })
    .catch(() => {})
    .finally(() => {
      try {
        if (clientStaticServer) {
          clientStaticServer.close();
          clientStaticServer = null;
        }
      } catch {
        // ignore
      }
      app.quit();
    });
});

app.whenReady().then(createWindow).catch((err) => {
  writeElectronLog('error', 'ElectronMain', 'createWindow failed', err?.stack || err);
  console.error('[OmniPOS Electron startup failure]', err);
});

app.on('window-all-closed', () => {
  if (!isRelaunching && process.platform !== 'darwin') app.quit();
});
