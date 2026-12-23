'use strict';

const { app, BrowserWindow, Menu, shell, ipcMain, session, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
  getHardwareUid,
  createLicenseStore,
  verifyAndDecryptOfflineBundle,
} = require('./core/licenseEngine.cjs');
const { getBundleAesKey } = require('./core/bundleKey.cjs');
const { createLocalLanServer, formatHttpBaseUrl, getLanAddresses } = require('./core/localServer.cjs');

const ONLINE_APP_URL = 'https://halawa-51w.pages.dev/pos';
const ONLINE_ORIGIN = new URL(ONLINE_APP_URL).origin;
const PREFERRED_LAN_PORTS = [80, 8787];
const IS_SMOKE_TEST = process.env.NUZUM_SMOKE_TEST === '1';

let mainWindow = null;
let licenseStore = null;
let localServer = null;
let localOrigin = null;
let activeMode = 'launcher'; // 'launcher' | 'online' | 'offline'
let launcherNotice = '';
let decryptedBundleFiles = null;
let bundleIntegrityOk = false;
let bundleIntegrityError = '';
let licenseWatchdogTimer = null;

function getModePrefPath() {
  return path.join(app.getPath('userData'), 'desktop-mode.json');
}

function readModePref() {
  try {
    const file = getModePrefPath();
    if (!fs.existsSync(file)) return 'launcher';
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && (parsed.mode === 'online' || parsed.mode === 'offline')) {
      return parsed.mode;
    }
  } catch {
    // Ignore
  }
  return 'launcher';
}

function saveModePref(mode) {
  try {
    const file = getModePrefPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ mode, updatedAt: new Date().toISOString() }), 'utf8');
  } catch {
    // Ignore
  }
}

function loadAndVerifyOfflineBundle() {
  const bundlePath = path.join(__dirname, 'offline-bundle.nzm');
  const sigPath = path.join(__dirname, 'offline-bundle.sig');

  if (fs.existsSync(bundlePath) && fs.existsSync(sigPath)) {
    try {
      const bundleBuf = fs.readFileSync(bundlePath);
      const sigText = fs.readFileSync(sigPath, 'utf8');
      const aesKey = getBundleAesKey();
      const verified = verifyAndDecryptOfflineBundle(bundleBuf, sigText, aesKey);
      decryptedBundleFiles = verified.files;
      bundleIntegrityOk = true;
      bundleIntegrityError = '';
      return true;
    } catch (err) {
      decryptedBundleFiles = null;
      bundleIntegrityOk = false;
      bundleIntegrityError = err instanceof Error ? err.message : 'BUNDLE_TAMPERED';
      return false;
    }
  }

  // Unpackaged local development fallback ONLY (never allowed in packaged .exe!)
  if (!app.isPackaged) {
    const devDist = path.resolve(__dirname, '..', 'dist');
    if (fs.existsSync(path.join(devDist, 'index.html'))) {
      decryptedBundleFiles = null;
      bundleIntegrityOk = true;
      bundleIntegrityError = '';
      return true;
    }
  }

  decryptedBundleFiles = null;
  bundleIntegrityOk = false;
  bundleIntegrityError = 'BUNDLE_MISSING';
  return false;
}

function isAllowedAppUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.origin === ONLINE_ORIGIN) return true;
    if (localOrigin && u.origin === localOrigin) return true;
    return false;
  } catch {
    return false;
  }
}

function isLocalInternalPage(rawUrl) {
  if (!rawUrl || !rawUrl.startsWith('file://')) return false;
  const lower = rawUrl.toLowerCase();
  return lower.endsWith('/launcher.html') || lower.endsWith('/offline.html');
}

function openExternalSafely(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'https:' || u.protocol === 'mailto:') {
      void shell.openExternal(u.toString());
    }
  } catch {
    // Reject malformed URLs
  }
}

function readWindowBounds() {
  try {
    const file = path.join(app.getPath('userData'), 'window-state.json');
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        typeof parsed.width === 'number' &&
        typeof parsed.height === 'number' &&
        parsed.width >= 800 &&
        parsed.height >= 600
      ) {
        return parsed;
      }
    }
  } catch {
    // Ignore
  }
  return { width: 1366, height: 820, maximized: true };
}

function saveWindowBounds(win) {
  try {
    const file = path.join(app.getPath('userData'), 'window-state.json');
    const isMax = win.isMaximized();
    const bounds = isMax ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(
      file,
      JSON.stringify({ width: bounds.width, height: bounds.height, maximized: isMax }),
      'utf8'
    );
  } catch {
    // Ignore
  }
}

// Single-instance lock: prevent duplicate POS windows on the same cashier PC
if (!IS_SMOKE_TEST) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  }
}

function configurePermissions() {
  const ses = session.defaultSession;

  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    const currentUrl = webContents.getURL();
    if (!isAllowedAppUrl(currentUrl) && !isLocalInternalPage(currentUrl)) {
      callback(false);
      return;
    }
    const allowed = new Set([
      'notifications',
      'clipboard-read',
      'clipboard-sanitized-write',
      'fullscreen',
      'hid',
      'usb',
      'serial',
      'geolocation',
    ]);
    callback(allowed.has(permission));
  });

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    const originOk =
      requestingOrigin === ONLINE_ORIGIN ||
      (localOrigin && requestingOrigin === localOrigin) ||
      requestingOrigin === 'file://';
    if (!originOk) return false;
    return [
      'notifications',
      'usb',
      'serial',
      'clipboard-read',
      'clipboard-sanitized-write',
      'fullscreen',
      'geolocation',
    ].includes(permission);
  });

  ses.setDevicePermissionHandler((details) => {
    const originOk =
      details.origin === ONLINE_ORIGIN || (localOrigin && details.origin === localOrigin);
    return Boolean(originOk) && (details.deviceType === 'usb' || details.deviceType === 'serial');
  });

  ses.on('select-usb-device', (event, details, callback) => {
    event.preventDefault();
    if (details.deviceList && details.deviceList.length > 0) {
      callback(details.deviceList[0].deviceId);
    } else {
      callback();
    }
  });

  ses.on('select-serial-port', (event, portList, _webContents, callback) => {
    event.preventDefault();
    if (portList && portList.length > 0) {
      callback(portList[0].portId);
    } else {
      callback('');
    }
  });
}

async function stopOfflineServer() {
  if (licenseWatchdogTimer) {
    clearInterval(licenseWatchdogTimer);
    licenseWatchdogTimer = null;
  }
  if (localServer) {
    try {
      await localServer.stop();
    } catch {
      // Ignore
    }
    localServer = null;
    localOrigin = null;
  }
}

async function openLauncherPage(notice = '') {
  activeMode = 'launcher';
  launcherNotice = notice || '';
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadFile(path.join(__dirname, 'launcher.html'));
  }
}

async function startOfflineMode() {
  if (!bundleIntegrityOk) {
    const msg = `⛔ تعذر تشغيل الوضع الأوفلاين — فشل التحقق من سلامة الملفات (${bundleIntegrityError || 'TAMPERED'}). أعد تثبيت البرنامج.`;
    await openLauncherPage(msg);
    return { ok: false, reason: 'BUNDLE_TAMPERED', message: msg };
  }

  const lic = licenseStore.checkStatus();
  if (!lic.ok) {
    await openLauncherPage(lic.message || '');
    return lic;
  }

  if (!localServer) {
    const devDist = !app.isPackaged ? path.resolve(__dirname, '..', 'dist') : null;
    localServer = createLocalLanServer({
      preferredPorts: PREFERRED_LAN_PORTS,
      stateFilePath: path.join(app.getPath('userData'), 'offline-lan-state.json'),
      memoryFiles: decryptedBundleFiles,
      staticDir: decryptedBundleFiles ? null : devDist,
      getLicenseStatus: () => licenseStore.checkStatus(),
    });
    const started = await localServer.start();
    localOrigin = formatHttpBaseUrl('127.0.0.1', started.port);
  }

  if (licenseWatchdogTimer) clearInterval(licenseWatchdogTimer);
  licenseWatchdogTimer = setInterval(() => {
    if (activeMode !== 'offline') return;
    const status = licenseStore.checkStatus();
    if (!status.ok) {
      void stopOfflineServer().then(() => openLauncherPage(status.message || 'انتهت صلاحية الترخيص'));
    }
  }, 5 * 60 * 1000);

  activeMode = 'offline';
  launcherNotice = '';
  saveModePref('offline');

  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(`${localOrigin}/pos`);
  }
  return { ok: true, url: `${localOrigin}/pos`, license: lic, network: localServer.getNetworkInfo() };
}

async function startOnlineMode() {
  await stopOfflineServer();
  activeMode = 'online';
  launcherNotice = '';
  saveModePref('online');
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(ONLINE_APP_URL);
  }
  return { ok: true, url: ONLINE_APP_URL };
}

function buildAppMenu() {
  const template = [
    {
      label: 'حلويات POS',
      submenu: [
        {
          label: '🖥️ استدعاء / تشغيل الوضع الأوفلاين (Offline)',
          click: () => void startOfflineMode(),
        },
        {
          label: '☁️ التبديل إلى الوضع السحابي (Online SaaS)',
          click: () => void startOnlineMode(),
        },
        {
          label: '🔑 بوابة الوضع والترخيص وكود الجهاز (UID)',
          click: () => void openLauncherPage(''),
        },
        { type: 'separator' },
        {
          label: 'تحديث الشاشة (F5)',
          accelerator: 'F5',
          click: () => mainWindow && mainWindow.webContents.reload(),
        },
        {
          label: 'إعادة تحميل كاملة (بدون كاش)',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => mainWindow && mainWindow.webContents.reloadIgnoringCache(),
        },
        { type: 'separator' },
        {
          label: 'ملء الشاشة للكاشير (F11)',
          accelerator: 'F11',
          click: () => mainWindow && mainWindow.setFullScreen(!mainWindow.isFullScreen()),
        },
        {
          label: 'تكبير العرض',
          accelerator: 'CmdOrCtrl+Plus',
          click: () => {
            if (!mainWindow) return;
            const z = mainWindow.webContents.getZoomFactor();
            mainWindow.webContents.setZoomFactor(Math.min(1.5, Number((z + 0.1).toFixed(2))));
          },
        },
        {
          label: 'تصغير العرض',
          accelerator: 'CmdOrCtrl+-',
          click: () => {
            if (!mainWindow) return;
            const z = mainWindow.webContents.getZoomFactor();
            mainWindow.webContents.setZoomFactor(Math.max(0.7, Number((z - 0.1).toFixed(2))));
          },
        },
        {
          label: 'الحجم الافتراضي (100%)',
          accelerator: 'CmdOrCtrl+0',
          click: () => mainWindow && mainWindow.webContents.setZoomFactor(1),
        },
        { type: 'separator' },
        { label: 'خروج', role: 'quit' },
      ],
    },
    {
      label: 'تحرير',
      submenu: [
        { label: 'تراجع', role: 'undo' },
        { label: 'إعادة', role: 'redo' },
        { type: 'separator' },
        { label: 'قص', role: 'cut' },
        { label: 'نسخ', role: 'copy' },
        { label: 'لصق', role: 'paste' },
        { label: 'تحديد الكل', role: 'selectAll' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  const saved = readWindowBounds();
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  const fallbackIcon = path.resolve(__dirname, '..', 'assets', 'icon.png');
  const resolvedIcon = fs.existsSync(iconPath)
    ? iconPath
    : fs.existsSync(fallbackIcon)
      ? fallbackIcon
      : undefined;

  const win = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    minWidth: 900,
    minHeight: 640,
    title: 'حلويات POS — نظام الكاشير (Online / Offline)',
    backgroundColor: '#1E4D3B',
    icon: resolvedIcon,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: false, // Hard-disabled in production to prevent tampering & inspection
      spellcheck: false,
    },
  });

  mainWindow = win;

  win.once('ready-to-show', () => {
    if (saved.maximized && !IS_SMOKE_TEST) {
      win.maximize();
    }
    if (!IS_SMOKE_TEST) {
      win.show();
    }
  });

  win.on('close', () => saveWindowBounds(win));
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank' || isAllowedAppUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1180,
          height: 780,
          autoHideMenuBar: true,
          backgroundColor: '#F6F7F4',
          icon: resolvedIcon,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            devTools: false,
          },
        },
      };
    }
    openExternalSafely(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (isLocalInternalPage(targetUrl)) return;
    if (!isAllowedAppUrl(targetUrl)) {
      event.preventDefault();
      openExternalSafely(targetUrl);
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (validatedURL && validatedURL.startsWith('file://')) return;
    if (activeMode === 'online') {
      void win.loadFile(path.join(__dirname, 'offline.html'));
    }
  });

  // Block all DevTools keyboard shortcuts unconditionally
  win.webContents.on('before-input-event', (event, input) => {
    const key = String(input.key || '').toLowerCase();
    const isDevToolsShortcut =
      key === 'f12' || ((input.control || input.meta) && input.shift && (key === 'i' || key === 'j' || key === 'c'));
    if (isDevToolsShortcut) {
      event.preventDefault();
    }
  });

  if (IS_SMOKE_TEST) {
    win.webContents.once('did-finish-load', async () => {
      try {
        const title = await win.webContents.executeJavaScript('document.title');
        const currentUrl = win.webContents.getURL();
        const uid = licenseStore.deviceUid;
        console.log(
          JSON.stringify({
            smokeOk: true,
            currentUrl,
            title,
            uid,
            bundleIntegrityOk,
            bundleIntegrityError,
            activeMode,
          })
        );
        app.exit(0);
      } catch (err) {
        console.error('SMOKE_FAIL', err);
        app.exit(1);
      }
    });
    setTimeout(() => {
      console.error('SMOKE_TIMEOUT');
      app.exit(1);
    }, 25000);
  }

  // Decide initial screen cleanly
  const pref = readModePref();
  if (IS_SMOKE_TEST) {
    void openLauncherPage('');
  } else if (pref === 'offline') {
    void startOfflineMode();
  } else if (pref === 'online') {
    void startOnlineMode();
  } else {
    void openLauncherPage('');
  }
}

function registerIpcHandlers() {
  ipcMain.handle('nuzum:get-launcher-state', () => {
    const adapters = getLanAddresses();
    const port = localServer ? localServer.getPort() : PREFERRED_LAN_PORTS[0];
    const primaryIp = adapters[0]?.ip || '';
    return {
      deviceUid: licenseStore.deviceUid,
      license: licenseStore.checkStatus(),
      bundleIntegrityOk,
      bundleIntegrityError,
      activeMode,
      notice: launcherNotice,
      lanPreviewUrl: primaryIp ? formatHttpBaseUrl(primaryIp, port) : '',
    };
  });

  ipcMain.handle('nuzum:activate-offline', (_event, activationKey) => {
    return licenseStore.activate(activationKey);
  });

  ipcMain.handle('nuzum:launch-offline', async () => {
    return startOfflineMode();
  });

  ipcMain.handle('nuzum:launch-online', async () => {
    return startOnlineMode();
  });

  ipcMain.handle('nuzum:open-launcher', async () => {
    await openLauncherPage('');
    return { ok: true };
  });

  ipcMain.handle('nuzum:retry-load', async () => {
    return startOnlineMode();
  });

  // Strictly scoped to the local Electron offline origin only (never exposed to remote origins or LAN phones)
  ipcMain.handle('nuzum:get-host-token', (event) => {
    const senderUrl = event.senderFrame?.url || '';
    if (!localServer || !localOrigin || !senderUrl.startsWith(localOrigin)) {
      return null;
    }
    return localServer.hostToken;
  });

  ipcMain.handle('nuzum:get-offline-runtime-info', (event) => {
    const senderUrl = event.senderFrame?.url || '';
    if (!localOrigin || !senderUrl.startsWith(localOrigin)) {
      return { offlineMode: false, deviceUid: licenseStore.deviceUid };
    }
    return {
      offlineMode: true,
      deviceUid: licenseStore.deviceUid,
      license: licenseStore.checkStatus(),
      network: localServer ? localServer.getNetworkInfo() : null,
    };
  });
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(() => {
  app.setAppUserModelId('com.nuzumpos.desktop');
  const deviceUid = getHardwareUid();
  licenseStore = createLicenseStore({
    userDataDir: app.getPath('userData'),
    safeStorage,
    deviceUid,
  });
  loadAndVerifyOfflineBundle();
  configurePermissions();
  buildAppMenu();
  registerIpcHandlers();
  createMainWindow();
});

app.on('before-quit', () => {
  void stopOfflineServer();
});

app.on('window-all-closed', () => {
  void stopOfflineServer().finally(() => app.quit());
});
