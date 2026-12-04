const { app, BrowserWindow, ipcMain, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { cleanupElectronUserData, configureElectronStoragePaths } = require('./cleanup.cjs');

let mainWindow = null;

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

ipcMain.handle('omnipos:tour-get', () => readTourProgressFile());
ipcMain.handle('omnipos:tour-set', (_event, payload) => writeTourProgressFile(payload));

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

  // Boot embedded Express + SQLite backend in-process when launched from packaged desktop app
  if (!process.env.OMNIPOS_EXTERNAL_SERVER) {
    process.env.NODE_ENV = process.env.NODE_ENV || 'production';
    process.env.OMNIPOS_APP_VERSION = app.getVersion();
    const compiledServer = path.join(__dirname, '../server.js');
    const serverEntry = fs.existsSync(compiledServer) ? '../server.js' : '../server.ts';
    await import(serverEntry).catch((err) => {
      console.error('Failed to start embedded OmniPOS server:', err);
    });
  }

  await waitForServer(`${targetUrl}/api/health`);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'OmniPOS',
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
  if (process.platform !== 'darwin') app.quit();
});
