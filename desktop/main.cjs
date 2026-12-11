'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { app, BrowserWindow, dialog, ipcMain, net, protocol, screen, shell } = require('electron');
const { readJson, writeJson } = require('./src/jsonStore.cjs');
const { resolveAppPath, mimeFor } = require('./src/protocol.cjs');
const { defaultRoot, createSaveWatcher } = require('./src/saves.cjs');
const { createUpdater, cleanupOld, swapAfterExitScript, launchOutsideJobScript, encodePs } = require('./src/update.cjs');

const SMOKE = process.argv.includes('--smoke');
const AFTER_UPDATE = process.argv.includes('--after-update');
const WEB_ROOT = path.join(__dirname, 'web');
const ORIGIN = 'app://toolbox';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const SMOKE_DIR = SMOKE ? fs.mkdtempSync(path.join(os.tmpdir(), 'melvor-toolbox-smoke-')) : '';
if (SMOKE) {
  app.setPath('userData', SMOKE_DIR);
  // Chromium releases its files only at exit, so remove the temporary profile then.
  app.on('quit', () => {
    try {
      fs.rmSync(SMOKE_DIR, { recursive: true, force: true });
      return;
    } catch {
      /* still locked: a detached helper retries once this process is gone */
    }
    const script = `const fs=require('fs');let n=0;const t=setInterval(()=>{try{fs.rmSync(process.argv[1],{recursive:true,force:true});clearInterval(t)}catch{if(++n>30)clearInterval(t)}},500)`;
    spawn(process.execPath, ['-e', script, SMOKE_DIR], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    }).unref();
  });
}

/** @type {BrowserWindow | null} */
let win = null;
const userFile = (name) => path.join(app.getPath('userData'), name);

function log(msg) {
  const line = `[desktop] ${msg}`;
  console.log(line);
  if (SMOKE) {
    try {
      fs.appendFileSync(path.join(os.tmpdir(), 'melvor-toolbox-smoke.log'), line + '\n');
    } catch {
      /* ignore */
    }
  }
}

const send = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

// ---- Settings, watcher, updater ----
const settingsFile = () => userFile('settings.json');
const settings = () => readJson(settingsFile(), { savesRoot: '' });
const currentRoot = () => settings().savesRoot || defaultRoot();

/** @type {ReturnType<typeof createSaveWatcher>} */
let watcher;
/** @type {ReturnType<typeof createUpdater>} */
let updater;

function setupServices() {
  watcher = createSaveWatcher({
    getRoot: currentRoot,
    onSave: (msg) => {
      log(`save ${msg.name} (${msg.bytes.length} bytes)`);
      send('save:event', msg);
    },
    onStatus: (s) => send('watch:status-event', s),
  });
  updater = createUpdater({
    currentVersion: app.getVersion(),
    exePath: process.env.PORTABLE_EXECUTABLE_FILE || '',
    fetch: (url, init) => net.fetch(url, init),
    onStatus: (s) => send('update:event', s),
    relaunch: (exe) =>
      new Promise((resolve) => {
        const child = spawn(exe, ['--after-update'], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) });
        child.once('spawn', () => {
          child.unref();
          resolve(true);
        });
        child.once('error', (err) => {
          log(`could not start the updated app: ${err.message}`);
          void dialog
            .showMessageBox({
              type: 'error',
              title: 'Melvor 2 Toolbox',
              message: 'The update was installed, but the app could not be restarted.',
              detail: `Please start it again from: ${exe}\n\n${err.message}`,
            })
            .then(() => resolve(false));
        });
      }),
    swapAfterExit: async (exe) => {
      const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const cwd = path.dirname(exe);
      const logFile = path.join(os.tmpdir(), 'melvor-toolbox-update.log');
      const helper = `"${ps}" -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${encodePs(swapAfterExitScript(exe, logFile))}`;
      const run = (args, opts) =>
        new Promise((resolve) => {
          const child = spawn(ps, args, { stdio: 'ignore', windowsHide: true, cwd, ...opts });
          child.once('error', (err) => {
            log(`update: ${err.message}`);
            resolve(-1);
          });
          if (opts?.detached) child.once('spawn', () => (child.unref(), resolve(0)));
          else child.once('exit', (code) => resolve(code ?? -1));
        });
      // Start the helper outside the launcher's job (see launchOutsideJobScript); else directly.
      const viaWmi = await run(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encodePs(launchOutsideJobScript(helper, cwd))]);
      if (viaWmi === 0) {
        log('update: swap scheduled (outside the job)');
        return true;
      }
      log(`update: WMI start failed (${viaWmi}); starting the helper directly`);
      return (await run(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encodePs(swapAfterExitScript(exe, logFile))], { detached: true })) === 0;
    },
    quit: () => app.quit(),
  });

  ipcMain.handle('save:latest', () => watcher.getLatest());
  ipcMain.handle('watch:status', () => watcher.getStatus());
  ipcMain.handle('watch:choose', async () => {
    const opts = { title: 'Choose the game save folder', defaultPath: currentRoot(), properties: ['openDirectory'] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths[0]) return watcher.getStatus();
    writeJson(settingsFile(), { ...settings(), savesRoot: r.filePaths[0] });
    watcher.reset();
    return watcher.getStatus();
  });
  ipcMain.handle('watch:reset', () => {
    writeJson(settingsFile(), { ...settings(), savesRoot: '' });
    watcher.reset();
    return watcher.getStatus();
  });
  ipcMain.handle('update:status', () => updater.getStatus());
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:install', () => updater.install());
}

// ---- Window ----
const stateFile = () => userFile('window-state.json');

function initialBounds() {
  const saved = readJson(stateFile(), { width: 1400, height: 900, maximized: false });
  const b = { width: Math.max(800, saved.width | 0), height: Math.max(600, saved.height | 0) };
  if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return saved.x < a.x + a.width - 50 && saved.x + b.width > a.x + 50 && saved.y >= a.y - 10 && saved.y < a.y + a.height - 50;
    });
    if (visible) Object.assign(b, { x: saved.x, y: saved.y });
  }
  return { bounds: b, maximized: !!saved.maximized };
}

function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  writeJson(stateFile(), { ...win.getNormalBounds(), maximized: win.isMaximized() });
}

function createWindow() {
  const { bounds, maximized } = initialBounds();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 800,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#14161a',
    title: 'Melvor 2 Toolbox',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [`--app-version=${app.getVersion()}`],
    },
  });
  win.removeMenu();
  if (maximized) win.maximize();
  win.once('ready-to-show', () => win && win.show());

  let t = null;
  const debounced = () => {
    if (t) clearTimeout(t);
    t = setTimeout(saveWindowState, 400);
  };
  win.on('resize', debounced);
  win.on('move', debounced);
  win.on('close', saveWindowState);
  win.on('closed', () => (win = null));

  const external = (url) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    external(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    // Hash routing changes only the fragment, which does not trigger will-navigate.
    if (url.startsWith(`${ORIGIN}/`)) return;
    e.preventDefault();
    external(url);
  });

  void win.loadURL(`${ORIGIN}/index.html`);
  return win;
}

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    const file = resolveAppPath(WEB_ROOT, request.url);
    if (!file) return new Response('Not found', { status: 404 });
    try {
      const body = await fs.promises.readFile(file);
      return new Response(body, { headers: { 'Content-Type': mimeFor(file) } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

// ---- Smoke test: load the app, wait for the first import of a real save, report, exit ----
function runSmoke() {
  const started = Date.now();
  let saveSeen = false;
  const w = createWindow();
  w.webContents.on('did-fail-load', (_e, code, desc) => log(`load failed: ${code} ${desc}`));
  w.webContents.on('console-message', (e) => {
    const m = e.level === 'error' || e.level === 3 ? e.message : null;
    if (m) log(`renderer error: ${m}`);
  });
  const timer = setInterval(async () => {
    const status = watcher.getStatus();
    const latest = watcher.getLatest();
    if (latest && !saveSeen) {
      saveSeen = true;
      log(`main found save: ${latest.path} (${latest.bytes.length} bytes, mtime ${new Date(latest.mtimeMs).toISOString()})`);
    }
    let ui = null;
    try {
      ui = await w.webContents.executeJavaScript(
        `(() => { const c = document.querySelector('.topbar .who .char'); return { char: c ? c.textContent : null, api: typeof window.melvorDesktop, version: window.melvorDesktop && window.melvorDesktop.version, skills: document.querySelectorAll('.sidebar .nav-item .lvl').length }; })()`,
      );
    } catch {
      /* page still loading */
    }
    if (ui && ui.char && ui.skills > 0) {
      clearInterval(timer);
      log(`renderer imported: character "${ui.char}", ${ui.skills} skills in sidebar, bridge=${ui.api}, version=${ui.version}`);
      log(`watch folders: ${JSON.stringify(status.folders)}`);
      log('SMOKE OK');
      process.exitCode = 0;
      app.quit();
    } else if (Date.now() - started > 90_000) {
      clearInterval(timer);
      log(`SMOKE FAILED: no import after 90 s (status=${JSON.stringify(status)}, ui=${JSON.stringify(ui)})`);
      process.exitCode = 1;
      app.quit();
    }
  }, 1000);
}

// ---- Startup ----
async function acquireLock() {
  if (SMOKE) return true;
  if (app.requestSingleInstanceLock()) return true;
  if (!AFTER_UPDATE) return false;
  // Started by the updater while the old instance is still shutting down.
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (app.requestSingleInstanceLock()) return true;
  }
  return false;
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(async () => {
  if (!(await acquireLock())) return app.quit();
  registerAppProtocol();
  setupServices();
  if (process.env.PORTABLE_EXECUTABLE_FILE) void cleanupOld(process.env.PORTABLE_EXECUTABLE_FILE);
  watcher.start();
  if (SMOKE) return runSmoke();
  createWindow();
  updater.start();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  if (watcher) watcher.stop();
  if (updater) updater.stop();
});
