const { app, BrowserWindow, Tray, Menu, desktopCapturer, ipcMain, nativeImage, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { fork } = require('node:child_process');

const PORT = Number(process.env.PORT || 3000);
const HOST = '127.0.0.1';
const APP_URL = `http://${HOST}:${PORT}`;

let mainWindow = null;
let tray = null;
let serverProcess = null;
let isQuitting = false;

function loadEnvFile(envPath) {
  const vars = {};
  if (!fs.existsSync(envPath)) return vars;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

function getMergedEnv() {
  const userEnv = loadEnvFile(path.join(app.getPath('userData'), '.env'));
  const exeEnv = loadEnvFile(path.join(path.dirname(process.execPath), '.env'));
  const localEnv = loadEnvFile(path.join(app.getAppPath(), '.env'));
  return {
    ...localEnv,
    ...exeEnv,
    ...userEnv,
    ...process.env,
    NODE_ENV: 'production',
    HOST,
    PORT: String(PORT),
    LEAGUTILITY_DIST_DIR: path.join(app.getAppPath(), 'dist'),
  };
}

function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(`${APP_URL}/api/worker/status`, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) {
          reject(new Error('Local Leagutility server did not start in time.'));
          return;
        }
        setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

function startLocalServer() {
  const serverEntry = path.join(app.getAppPath(), 'dist-server', 'server.cjs');
  serverProcess = fork(serverEntry, [], {
    env: getMergedEnv(),
    stdio: 'pipe',
  });
  serverProcess.stdout?.on('data', (chunk) => process.stdout.write(chunk));
  serverProcess.stderr?.on('data', (chunk) => process.stderr.write(chunk));
}

function setupSilentLeagueCapture() {
  // Automatically grants screen capture for the app itself on Windows with zero prompt popup.
  // Prefers the League of Legends game window and falls back to the primary display.
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['window', 'screen'],
        fetchWindowIcons: false,
      });
      const leagueWindow = sources.find((s) =>
        /league of legends/i.test(s.name) && !/client/i.test(s.name)
      );
      const primaryScreen = sources.find((s) => s.id.startsWith('screen:')) ?? sources[0];
      const chosen = leagueWindow ?? primaryScreen;
      if (!chosen) {
        callback({});
        return;
      }
      callback({ video: chosen });
    } catch {
      callback({});
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0f121b',
    autoHideMenuBar: true,
    title: 'Leagutility',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(APP_URL)) {
      event.preventDefault();
      if (url.startsWith('https://') || url.startsWith('http://')) {
        shell.openExternal(url);
      }
    }
  });

  mainWindow.loadURL(APP_URL);

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  // Compact generated 16x16 indigo tray icon (no external .ico dependency required)
  const icon = nativeImage.createEmpty();
  tray = new Tray(icon);
  tray.setToolTip('Leagutility — Watching for League matches');
  const menu = Menu.buildFromTemplate([
    {
      label: 'Open Leagutility',
      click: () => {
        if (!mainWindow) createWindow();
        mainWindow.show();
        mainWindow.focus();
      },
    },
    { type: 'separator' },
    {
      label: 'Open Config Folder (.env)',
      click: () => {
        shell.openPath(app.getPath('userData'));
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Leagutility',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    if (!mainWindow) createWindow();
    mainWindow.show();
    mainWindow.focus();
  });
}

ipcMain.on('leagutility:open-external', (_event, rawUrl) => {
  if (typeof rawUrl === 'string' && (rawUrl.startsWith('https://') || rawUrl.startsWith('http://'))) {
    shell.openExternal(rawUrl);
  }
});

app.whenReady().then(async () => {
  setupSilentLeagueCapture();
  startLocalServer();
  await waitForServer();
  createWindow();
  createTray();
});

app.on('before-quit', () => {
  isQuitting = true;
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill();
    serverProcess = null;
  }
});

app.on('window-all-closed', () => {
  // Keep running in system tray on Windows so auto-recording watches for matches
  if (process.platform === 'darwin' && !isQuitting) return;
});
