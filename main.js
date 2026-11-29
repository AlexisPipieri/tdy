const { app, BrowserWindow, Tray, nativeImage, ipcMain, screen, Menu, shell, dialog, Notification, powerMonitor, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { autoUpdater } = require('electron-updater');
const { shouldCheck } = require('./src/update-policy');
const { claudeCodeCommand } = require('./src/mcp-connect');
const { createStore, saveLabel, deleteLabel } = require('./src/task-store');

app.setName('tdy');

// Single instance: two processes writing the same tasks.json would clobber each other.
// Dev runs are exempt so `npm run dev` can coexist with the installed app.
if (app.isPackaged && !app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let tray = null;
let mainWindow = null;
let settingsWindow = null;

const DATA_DIR = process.env.TDY_ENV === 'test'
  ? path.join(app.getPath('appData'), 'tdy-test')
  : app.getPath('userData');

const store = createStore(DATA_DIR, {
  legacyDataDir: path.join(app.getPath('appData'), 'menutodo'),
});
const DATA_FILE = store.dataFile;

// ── Onboarding ───────────────────────────────────────────
// The app has no dock icon and starts hidden, so a first launch looks like nothing happened.
// On first launch the window opens under the tray icon with a short welcome card.
// Existing users (tasks.json already there) are treated as onboarded.
const PREFS_FILE = path.join(DATA_DIR, 'prefs.json');

function readPrefs() {
  try { return JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')); } catch { return {}; }
}

function writePrefs(prefs) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(PREFS_FILE, JSON.stringify(prefs, null, 2));
}

const needsOnboarding = process.env.TDY_ONBOARDING === '1'
  || (!readPrefs().onboarded && !fs.existsSync(DATA_FILE));
let lastBlurHide = 0;    // when the window last hid itself on blur; lets a tray click on an open window close it
let onboarding = false;  // true while the welcome card is up: the window must not hide on blur

function processRollover(data) {
  return data;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 380,
    height: 480,
    show: false,
    frame: false,
    resizable: false,
    transparent: true,
    vibrancy: 'popover',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  mainWindow.loadFile('src/index.html');


  mainWindow.on('blur', () => {
    if (onboarding) return;
    mainWindow.hide();
    lastBlurHide = Date.now();
  });
}

function startOnboarding() {
  onboarding = true;
  mainWindow.webContents.once('did-finish-load', () => {
    // Tray bounds can be empty right after creation; give the menu bar a moment to lay out
    setTimeout(() => {
      const bounds = tray.getBounds();
      showWindowAtTray(bounds);
      app.focus({ steal: true });
      // Where the tray icon sits horizontally inside the window, so the arrow points at it
      const win = mainWindow.getBounds();
      const iconX = bounds.width > 0 ? Math.round(bounds.x + bounds.width / 2 - win.x) : null;
      mainWindow.webContents.send('show-onboarding', { iconX });
    }, 300);
  });
}

function createSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 820,
    height: 540,
    title: 'Settings',
    resizable: false,
    minimizable: false,
    maximizable: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  settingsWindow.loadFile('src/settings.html');
  app.dock?.show();

  settingsWindow.on('closed', () => {
    settingsWindow = null;
    if (app.isPackaged) app.dock?.hide();
  });
}

// ── Background updates ───────────────────────────────────
// Checks happen at natural moments (launch, window opened, wake) and are throttled to once a day.
// Nothing is shown unless a new version has finished downloading.
let updateReady = null;      // version string once downloaded
let lastUpdateCheck = null;

function checkForUpdatesInBackground() {
  if (!app.isPackaged) return;
  const now = Date.now();
  if (!shouldCheck({ now, lastCheck: lastUpdateCheck, ready: updateReady })) return;
  lastUpdateCheck = now;
  autoUpdater.checkForUpdates().catch(() => { lastUpdateCheck = null; });  // offline: retry at the next moment
}

autoUpdater.on('update-downloaded', (info) => {
  updateReady = info.version;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-ready', updateReady);
});
autoUpdater.on('error', () => { lastUpdateCheck = null; });  // background failures stay silent

function installUpdate() {
  autoUpdater.quitAndInstall(false, true);
}

// Manual check from Settings → About. Resolves when the whole flow has ended (up to date, update
// downloaded, or failed), so the button can stay in a "Checking…" / "Downloading…" state meanwhile.
// One check at a time: further clicks join the one in flight instead of stacking listeners/dialogs.
let manualCheck = null;

function sendUpdateStatus(status) {
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send('update-status', status);
}

function showUpdateReadyDialog() {
  return dialog.showMessageBox({ type: 'info', title: 'tdy', message: 'Update ready', detail: 'A new version has been downloaded. Restart to apply it.', buttons: ['Restart Now', 'Later'] })
    .then(({ response }) => { if (response === 0) installUpdate(); });
}

function checkForUpdates() {
  if (manualCheck) return manualCheck;
  if (updateReady) { showUpdateReadyDialog(); return Promise.resolve(); }

  manualCheck = new Promise((resolve) => {
    const listeners = {
      'update-not-available': () => {
        dialog.showMessageBox({ type: 'info', title: 'tdy', message: 'You\'re up to date!', detail: `Version ${app.getVersion()} is the latest.`, buttons: ['OK'] });
        finish();
      },
      'update-available': () => sendUpdateStatus({ state: 'downloading', percent: 0 }),
      'download-progress': (p) => sendUpdateStatus({ state: 'downloading', percent: Math.round(p.percent) }),
      'update-downloaded': () => { showUpdateReadyDialog(); finish(); },
      'error': (err) => {
        dialog.showMessageBox({ type: 'error', title: 'tdy', message: 'Update check failed', detail: err.message, buttons: ['OK'] });
        finish();
      },
    };

    function finish() {
      for (const [event, fn] of Object.entries(listeners)) autoUpdater.removeListener(event, fn);
      manualCheck = null;
      sendUpdateStatus({ state: 'idle' });
      resolve();
    }

    for (const [event, fn] of Object.entries(listeners)) autoUpdater.on(event, fn);
    sendUpdateStatus({ state: 'checking' });
    // null means the updater is inactive (unpackaged dev build): there is nothing to wait for
    autoUpdater.checkForUpdates().then((result) => { if (result == null) finish(); }).catch(() => {});
  });
  return manualCheck;
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'trayTemplate.png'));
  icon.setTemplateImage(true);

  tray = new Tray(icon);
  tray.setToolTip('tdy');

  tray.on('right-click', () => {
    const menu = Menu.buildFromTemplate([
      { label: `tdy v${app.getVersion()}`, enabled: false },
      ...(updateReady ? [{ label: `Restart to update to v${updateReady}`, click: installUpdate }] : []),
      { type: 'separator' },
      { label: 'Settings…', click: () => createSettingsWindow() },
      { type: 'separator' },
      { label: 'Restart', click: () => { app.relaunch(); app.quit(); } },
      { label: 'Quit', click: () => app.quit() },
    ]);
    tray.popUpContextMenu(menu);
  });

  tray.on('click', (event, bounds) => {
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else if (Date.now() - lastBlurHide < 500) {
      // The press on the icon blurred the window and hid it just before this click: treat it as a close, not a reopen
    } else {
      showWindowAtTray(bounds);
    }
  });
}

// Position window below the tray icon (top-center of the display if the icon is hidden, e.g. by a menu bar manager)
function showWindowAtTray(bounds) {
  const { width } = mainWindow.getBounds();
  let x, y;
  if (bounds && bounds.width > 0) {
    ({ x, y } = bounds);
  } else {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    x = area.x + Math.round(area.width / 2);
    y = area.y;
  }

  mainWindow.setPosition(Math.round(x - width / 2), y);
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('window-shown');
  checkForUpdatesInBackground();
}

// Launching the app again (Spotlight, Finder) just brings up the existing window
app.on('second-instance', () => {
  if (mainWindow && tray) showWindowAtTray(tray.getBounds());
});


// IPC handlers
ipcMain.handle('load-tasks', () => {
  const data = store.read();
  const processed = processRollover(data);
  if (JSON.stringify(data) !== JSON.stringify(processed)) store.write(processed);
  return processed;
});

ipcMain.handle('save-tasks', (event, data) => {
  store.write(data);
  return true;
});

ipcMain.handle('show-in-finder', () => {
  shell.showItemInFolder(DATA_FILE);
});

ipcMain.handle('open-settings', () => {
  createSettingsWindow();
});

ipcMain.handle('get-settings', () => ({
  loginItem: app.getLoginItemSettings().openAtLogin,
  newTaskPosition: readPrefs().newTaskPosition === 'top' ? 'top' : 'bottom',
  dataPath: DATA_FILE,
  version: app.getVersion(),
}));

ipcMain.handle('set-new-task-position', (event, value) => {
  writePrefs({ ...readPrefs(), newTaskPosition: value === 'top' ? 'top' : 'bottom' });
});

ipcMain.handle('set-login-item', (event, value) => {
  app.setLoginItemSettings({ openAtLogin: value });
});

ipcMain.handle('finish-onboarding', (event, { openAtLogin }) => {
  onboarding = false;
  writePrefs({ ...readPrefs(), onboarded: true });
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin });
});

ipcMain.handle('get-update-ready', () => updateReady);
ipcMain.handle('install-update', () => installUpdate());

ipcMain.handle('check-for-updates', () => checkForUpdates());

// ── Connect to Claude ────────────────────────────────────
// Built by mcp/build.mjs. tdy never edits Claude's config files: Claude Desktop installs the extension
// after asking the user, and for Claude Code the user runs the copied command.
const MCP_DIR = app.isPackaged ? path.join(process.resourcesPath, 'mcp') : path.join(__dirname, 'mcp', 'dist');

// Returns an error message to show, or null
ipcMain.handle('connect-claude-desktop', async () => {
  const error = await shell.openPath(path.join(MCP_DIR, 'tdy.mcpb'));
  return error ? "Couldn't open the extension. Is Claude Desktop installed?" : null;
});

ipcMain.handle('copy-claude-code-command', () => {
  // Outside Applications, macOS may run the app from a temporary path that stops working later
  if (app.isPackaged && !app.isInApplicationsFolder()) return 'Move tdy to your Applications folder first.';
  clipboard.writeText(claudeCodeCommand({ execPath: process.execPath, serverPath: path.join(MCP_DIR, 'server.cjs') }));
  return null;
});

ipcMain.handle('get-labels', () => store.read());

// Always applied to what is on disk now: the Settings window's own copy can be stale
function updateLabels(change) {
  store.write(change(store.read()));
  sendReload();
}

ipcMain.handle('save-label', (event, label) => updateLabels(data => saveLabel(data, label)));
ipcMain.handle('delete-label', (event, id) => updateLabels(data => deleteLabel(data, id)));

function sendReload() {
  [mainWindow, settingsWindow].forEach(win => {
    if (win && !win.isDestroyed()) win.webContents.send('reload-tasks');
  });
}

// Update the badge count on the tray icon

ipcMain.handle('update-badge', (event, count) => {
  if (tray) {
    tray.setTitle(count > 0 ? String(count) : '');
  }
  return true;
});

ipcMain.handle('show-context-menu', (event, taskId, { isFirst, isLast, bucket, hasProject, hasDeadline, completed }) => {
  const send = (action) => event.sender.send('context-action', { action, taskId });
  const template = [];
  if (!completed) {
    if (!isFirst) template.push({ label: '↑ Move to top',    click: () => send('move-top') });
    if (!isLast)  template.push({ label: '↓ Move to bottom', click: () => send('move-bottom') });
    if (template.length) template.push({ type: 'separator' });
    if (bucket === 'today') {
      template.push({ label: '→ Move to Anytime', click: () => send('move-anytime') });
    } else {
      template.push({ label: '→ Move to Today', click: () => send('move-today') });
    }
    template.push({ type: 'separator' });
    template.push({ label: hasProject  ? '🏷 Change label'    : '🏷 Add label',    click: () => send(hasProject  ? 'change-label'    : 'add-label') });
    template.push({ label: hasDeadline ? '📅 Change deadline' : '📅 Set deadline', click: () => send(hasDeadline ? 'change-deadline' : 'set-deadline') });
    template.push({ type: 'separator' });
  }
  template.push({ label: '✕ Delete', click: () => send('delete') });
  const menu = Menu.buildFromTemplate(template);
  menu.popup({ window: BrowserWindow.fromWebContents(event.sender) });
});

function buildAppMenu() {
  return Menu.buildFromTemplate([
    {
      label: 'tdy',
      submenu: [
        { label: 'About tdy', role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => createSettingsWindow() },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    { role: 'windowMenu' },
  ]);
}

// Run from the DMG (or Downloads), auto-update can't replace the app and "open at login"
// points to a volume that goes away. Offer to move it before anything else starts.
// Returns true when the app is being moved (it quits and relaunches from /Applications).
function offerMoveToApplications() {
  if (!app.isPackaged || app.isInApplicationsFolder()) return false;
  app.focus({ steal: true });
  const response = dialog.showMessageBoxSync({
    type: 'question',
    message: 'Move tdy to your Applications folder?',
    detail: 'tdy is running from outside Applications. Moving it lets it update itself and open at login.',
    buttons: ['Move to Applications', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return false;
  // The relaunched copy has to be able to take the single-instance lock, so let go of it first
  app.releaseSingleInstanceLock();
  let moved = false;
  try {
    moved = app.moveToApplicationsFolder();
  } catch {
    moved = false;  // e.g. the admin password prompt was cancelled: keep running where we are
  }
  if (!moved) app.requestSingleInstanceLock();  // staying put: hold the lock again
  return moved;
}

app.whenReady().then(() => {
  if (offerMoveToApplications()) return;
  if (app.isPackaged) app.dock?.hide();
  else app.dock?.setIcon(nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')));

  Menu.setApplicationMenu(buildAppMenu());
  createWindow();
  createTray();
  startFileWatcher();
  if (needsOnboarding) startOnboarding();

  if (!app.isPackaged && !needsOnboarding) {
    createSettingsWindow();
  } else {
    setTimeout(checkForUpdatesInBackground, 3000);
    powerMonitor.on('resume', checkForUpdatesInBackground);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// File watcher — picks up external writes (e.g. MCP) and reloads the renderer
let fileWatcherDebounce = null;

function startFileWatcher() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.watch(DATA_DIR, (eventType, filename) => {
    if (filename !== 'tasks.json') return;
    clearTimeout(fileWatcherDebounce);
    fileWatcherDebounce = setTimeout(sendReload, 200);
  });
}

// Check for rollover at midnight
function scheduleRolloverCheck() {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(0, 0, 0, 0);

  const msUntilMidnight = tomorrow.getTime() - now.getTime();

  setTimeout(() => {
    // Reload tasks with rollover processing
    if (mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send('reload-tasks');
    }
    scheduleRolloverCheck(); // Schedule next check
  }, msUntilMidnight);
}

app.whenReady().then(() => {
  scheduleRolloverCheck();
});
