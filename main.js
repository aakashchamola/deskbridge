'use strict';
// DeskBridge main process: windows, tray, nearby devices and settings.
//
//   home window     your devices, requests, settings              renderer/home.*
//   viewer window   one per PC you are using                      renderer/viewer.*
//   host window     hidden, exists while someone uses this PC:    renderer/host.*
//                   captures screen and sound, applies input
//
// Pictures, sound and input travel over WebRTC between a viewer and a host window.
// This process only carries their connection messages, through the Nearby link.

const { app, BrowserWindow, Menu, ipcMain, session, desktopCapturer, screen, clipboard, powerSaveBlocker, shell, Notification } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JsonStore } = require('./lib/store');
const { Nearby } = require('./lib/nearby');
const { Background, QUIT_ARG } = require('./lib/background');

const HIDDEN_ARG = '--hidden';
const LINUX = process.platform === 'linux';
const ICON = path.join(__dirname, 'assets', 'icon.png');
const RETRY_MS = 2500;

// Both ends are ours, so use real LAN addresses instead of mDNS names.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (LINUX) app.commandLine.appendSwitch('enable-features', 'PulseaudioLoopbackForScreenShare');

// Test hooks: optional environment variables, nothing happens when they are unset.
const TEST = { userData: process.env.DB_USER_DATA, hostname: process.env.DB_HOSTNAME, log: process.env.DB_LOG === '1' };
if (TEST.userData) app.setPath('userData', TEST.userData);

const quitAsked = process.argv.includes(QUIT_ARG);
const primary = app.requestSingleInstanceLock();
if (!primary || quitAsked) app.quit();
app.on('second-instance', (_e, argv) => { if (argv.includes(QUIT_ARG)) app.quit(); else showHome(); });

let store, nearby, background, home, hostWin;
let hostQueue = null;        // messages for a host window that is still loading
let hostStatus = {};         // what the host window last told us (mic on, waiting for permission)
let captureNext = 'audio';   // what the host window's next getDisplayMedia() should return
let awake = null;            // powerSaveBlocker id
const viewers = new Map();   // device id -> { win, want, name, ended, timer }
const guests = new Map();    // device id -> { name, level } using this PC now
const logLines = [];

const DEFAULTS = { displayName: '', clipboard: true, shareMic: false, micId: '' };
const settings = () => ({ ...DEFAULTS, ...store.read('settings', {}) });
const myName = () => String(settings().displayName || TEST.hostname || os.hostname()).slice(0, 64);
const toWindow = (win, channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };

function log(line) {
  const text = `${new Date().toLocaleTimeString([], { hour12: false })}  ${line}`;
  logLines.push(text);
  if (logLines.length > 300) logLines.shift();
  if (TEST.log) console.log(text);
  toWindow(home, 'log', text);
}

// ---------------------------------------------------------------- windows

function makeWindow(page, options, query) {
  const { webPreferences, ...rest } = options;
  const win = new BrowserWindow({
    icon: ICON, backgroundColor: '#0e1116', ...rest,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, ...webPreferences },
  });
  win.loadFile(path.join(__dirname, 'renderer', page), query ? { query } : undefined);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('console-message', (event) => { if (TEST.log || event.level === 'error') log(`[${page}] ${event.message}`); });
  return win;
}

function showHome() {
  if (!home || home.isDestroyed()) return;
  if (home.isMinimized()) home.restore();
  home.show();
  home.focus();
}

function openViewer(id, p) {
  let v = viewers.get(id);
  if (v) {
    v.ended = false;
    clearTimeout(v.timer);
    Object.assign(v, { name: p.name, want: p.want });
  } else {
    const sound = p.want === 'sound';
    const win = makeWindow('viewer.html', sound
      ? { width: 420, height: 340, minWidth: 340, minHeight: 300, title: `Sound from ${p.name}` }
      : { width: 1280, height: 780, minWidth: 560, minHeight: 360, title: p.name },
    { sound: sound ? '1' : '' });
    v = { win, want: p.want, name: p.name, ended: false, timer: null, ready: false, queue: [] };
    viewers.set(id, v);
    win.on('page-title-updated', (event) => event.preventDefault());
    win.on('closed', () => {
      clearTimeout(v.timer);
      viewers.delete(id);
      nearby?.disconnect(id, 'out');
      updateStatus();
    });
  }
  toViewer(v, 'peer', { event: 'joined', name: p.name, want: p.want, allow: p.allow, clipboard: settings().clipboard });
  updateStatus();
}

function toViewer(v, channel, payload) {
  if (v.ready) toWindow(v.win, channel, payload); else v.queue.push([channel, payload]);
}

// The link to a PC we use is gone. Bring it back by ourselves only if nobody ended it on
// purpose and that PC lets us in without asking.
function viewerLost(id, reason, final) {
  const v = viewers.get(id);
  if (!v) return;
  const canRetry = !final && nearby.known.get(id)?.canAuto;
  toViewer(v, 'peer', { event: canRetry ? 'reconnecting' : 'left', reason });
  v.ended = !canRetry;
  clearTimeout(v.timer);
  if (canRetry) v.timer = setTimeout(() => nearby.connect(id, v.want, false), RETRY_MS);
  updateStatus();
}

function toHost(channel, payload) {
  if (!hostWin || hostWin.isDestroyed()) {
    if (channel !== 'peer' || payload.event !== 'joined') return;
    hostQueue = [];
    // The only page with Node access: it feeds screen frames to WebRTC and input to the
    // system without a detour. It loads local files only and is never shown.
    hostWin = makeWindow('host.html', { show: false, width: 200, height: 120, title: 'DeskBridge host', webPreferences: { preload: undefined, nodeIntegration: true, contextIsolation: false, sandbox: false } });
    hostWin.webContents.on('render-process-gone', (_e, d) => { log(`host window stopped: ${d.reason}`); hostWin?.destroy(); });
    hostWin.on('closed', () => {
      hostWin = null;
      hostStatus = {};
      // It crashed: end those visits. (When quitting, the link says so itself, and guests may return.)
      if (!background.quitting) for (const id of guests.keys()) nearby?.disconnect(id, 'in');
    });
  }
  if (hostQueue) hostQueue.push([channel, payload]); else toWindow(hostWin, channel, payload);
}

// ---------------------------------------------------------------- nearby

const ACTION = { control: 'is controlling this PC', view: 'is watching this screen', sound: 'is sharing sound with this PC' };
const WANTS = { control: 'wants to control this PC', view: 'wants to see this screen', sound: 'wants to share sound with this PC' };

function notify(body, onClick = showHome) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: 'DeskBridge', body, icon: ICON });
  n.on('click', onClick);
  n.show();
}

function updateStatus() {
  if (!background) return;
  const parts = [...guests.values()].map((g) => `${g.name} ${ACTION[g.level]}`);
  for (const v of viewers.values()) if (!v.ended) parts.push(`${v.want === 'sound' ? 'Listening to' : 'Connected to'} ${v.name}`);
  background.setStatus(parts.join(' · ') || 'Not connected');
  // A PC that someone is using from afar must not go dark on them.
  const needed = [...guests.values()].some((g) => g.level !== 'sound');
  if (needed && awake === null) awake = powerSaveBlocker.start('prevent-display-sleep');
  if (!needed && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
}

async function startNearby() {
  nearby = new Nearby({ dir: app.getPath('userData'), store, name: myName() });
  nearby.on('log', log);
  nearby.on('changed', () => sendHome());
  nearby.on('request', (r) => { home.showInactive(); home.flashFrame(true); notify(`${r.name} ${WANTS[r.want]}`); });
  nearby.on('peer-joined', (p) => {
    const [side, id] = p.id.split(':');
    if (side === 'out') { openViewer(id, p); return; }
    const level = p.want === 'sound' ? 'sound' : p.allow;
    guests.set(id, { name: p.name, level });
    toHost('peer', { event: 'joined', id: p.id, name: p.name, level });
    notify(`${p.name} ${ACTION[level]}`);
    updateStatus();
  });
  nearby.on('peer-left', (p) => {
    const [side, id] = p.id.split(':');
    if (side === 'out') { viewerLost(id, p.reason, p.final); return; }
    guests.delete(id);
    toHost('peer', { event: 'left', id: p.id });
    updateStatus();
  });
  nearby.on('refused', (p) => {
    const id = p.id.split(':')[1];
    const said = ['declined', 'no answer', 'busy'].includes(p.reason);
    if (viewers.has(id)) viewerLost(id, p.reason, said);
  });
  nearby.on('message', ({ id: peer, msg }) => {
    const [side, id] = peer.split(':');
    if (side === 'in') toHost('signal', { id: peer, msg });
    else if (viewers.has(id)) toViewer(viewers.get(id), 'signal', msg);
  });
  try { await nearby.start(); } catch (err) { log(`nearby devices are unavailable: ${err.message}`); }
}

// ---------------------------------------------------------------- capture permission

// getDisplayMedia() always wants a picture. For sound alone it gets a blank offscreen page,
// which works while everything is hidden and never opens a screen picker.
let blank = null;
async function blankPage() {
  if (!blank || blank.isDestroyed()) {
    blank = new BrowserWindow({ show: false, width: 64, height: 64, webPreferences: { offscreen: true } });
    await blank.loadURL('about:blank');
  }
  return blank.webContents.mainFrame;
}

async function onDisplayMedia(request, callback) {
  try {
    const fromHost = hostWin && !hostWin.isDestroyed() && request.frame === hostWin.webContents.mainFrame;
    if (fromHost && captureNext !== 'audio') {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
      callback({ video: sources[Math.min(captureNext, sources.length - 1)] });
      return;
    }
    // "WithoutChrome": not our own output, so nobody hears themselves back.
    callback({ video: await blankPage(), audio: 'loopbackWithoutChrome' });
  } catch (err) {
    log(`capture failed: ${err.message}`);
    callback({});
  }
}

// ---------------------------------------------------------------- start with the computer

const autostartFile = path.join(app.getPath('appData'), 'autostart', 'deskbridge.desktop');
function getAutostart() {
  return LINUX ? fs.existsSync(autostartFile) : app.getLoginItemSettings({ args: [HIDDEN_ARG] }).openAtLogin;
}
function setAutostart(on) {
  if (!LINUX) { app.setLoginItemSettings({ openAtLogin: on, args: [HIDDEN_ARG] }); return; }
  if (!on) { fs.rmSync(autostartFile, { force: true }); return; }
  const command = app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`;
  fs.mkdirSync(path.dirname(autostartFile), { recursive: true });
  fs.writeFileSync(autostartFile, `[Desktop Entry]\nType=Application\nName=DeskBridge\nExec=${command} ${HIDDEN_ARG}\nIcon=deskbridge\nTerminal=false\n`);
}

// ---------------------------------------------------------------- Linux: permission in advance

let setup = null;
function setupDesktop() {
  if (setup) return setup;
  const { LinuxDesktop } = require('./lib/input-linux');
  setup = new Promise((resolve) => {
    const desk = new LinuxDesktop();
    desk.on('ready', (e) => { store.write('desktop', { token: e.token, control: e.control }); desk.stop(); resolve({ ok: true, control: e.control, remembered: !!e.token }); });
    desk.on('error', (message) => { desk.stop(); resolve({ ok: false, message }); });
    desk.start('');
  }).finally(() => { setup = null; sendHome(); });
  return setup;
}

// ---------------------------------------------------------------- IPC

function homeState() {
  const desk = store.read('desktop', {}) || {};
  return {
    name: myName(), version: app.getVersion(), platform: process.platform,
    settings: settings(), autostart: getAutostart(),
    // Linux only: has the desktop's own permission been given and remembered?
    desktop: LINUX ? (desk.token ? (desk.control ? 'ready' : 'view') : 'missing') : 'ready',
    waitingHere: !!hostStatus.waiting, micOn: !!hostStatus.mic,
    openViewers: [...viewers].filter(([, v]) => !v.ended).map(([id]) => id),
    ...(nearby ? nearby.snapshot() : { visible: false, devices: [], requests: [] }),
  };
}
const sendHome = () => toWindow(home, 'state', homeState());

const fromHome = (e) => home && e.sender === home.webContents;
const viewerOf = (e) => [...viewers].find(([, v]) => !v.win.isDestroyed() && v.win.webContents === e.sender);
const isHost = (e) => hostWin && !hostWin.isDestroyed() && e.sender === hostWin.webContents;

const HOME_ACTIONS = {
  state: () => homeState(),
  log: () => logLines.join('\n'),
  connect: (id, want) => {
    const v = viewers.get(id);
    if (v && !v.ended && v.want === want) { v.win.show(); v.win.focus(); return; }
    if (v) v.win.destroy(); // 'closed' does the clean-up
    nearby.connect(id, want === 'sound' ? 'sound' : 'control');
  },
  disconnect: (id, side) => { if (side === 'out') viewers.get(id)?.win.close(); nearby.disconnect(id, side === 'in' ? 'in' : 'out'); },
  forget: (id) => { viewers.get(id)?.win.close(); nearby.forget(id); },
  setAllow: (id, allow) => nearby.setAllow(id, allow),
  answer: (requestId, decision, allow) => { home.flashFrame(false); nearby.answer(requestId, decision, allow); },
  setVisible: (on) => nearby.setVisible(on),
  setAutostart: (on) => { setAutostart(!!on); sendHome(); },
  set: (patch) => {
    const next = settings();
    for (const [k, v] of Object.entries(patch || {})) if (k in DEFAULTS && typeof v === typeof DEFAULTS[k]) next[k] = v;
    store.write('settings', next);
    nearby.setName(myName());
    toHost('settings', next);
    for (const v of viewers.values()) toViewer(v, 'peer', { event: 'settings', clipboard: next.clipboard });
    sendHome();
  },
  setupDesktop: () => setupDesktop(),
  quit: () => app.quit(),
};
ipcMain.handle('home', (e, action, args) => {
  if (fromHome(e) && Object.hasOwn(HOME_ACTIONS, action)) return HOME_ACTIONS[action](...(args || []));
});

const VIEWER_ACTIONS = {
  ready: (_id, v) => { v.ready = true; for (const [c, p] of v.queue.splice(0)) toWindow(v.win, c, p); },
  signal: (id, _v, msg) => { nearby.send(`out:${id}`, msg); },
  close: (_id, v) => v.win.close(),
  reconnect: (id, v) => { nearby.connect(id, v.want); },
  readClipboard: () => clipboard.readText().slice(0, 1 << 20),
  writeClipboard: (_id, _v, text) => clipboard.writeText(String(text).slice(0, 1 << 20)),
};
ipcMain.handle('viewer', (e, action, ...args) => {
  const found = viewerOf(e);
  if (found && Object.hasOwn(VIEWER_ACTIONS, action)) return VIEWER_ACTIONS[action](...found, ...args);
});

const HOST_ACTIONS = {
  ready: () => { const q = hostQueue || []; hostQueue = null; for (const [c, p] of q) toWindow(hostWin, c, p); },
  init: () => ({ settings: settings(), token: store.read('desktop', {})?.token || '', platform: process.platform, downloads: path.join(app.getPath('downloads'), 'DeskBridge'), name: myName() }),
  signal: ({ id, msg }) => { nearby.send(id, msg); },
  capture: (what) => { captureNext = what; },
  // In the order desktopCapturer lists them, with the area each covers in real pixels.
  screens: async () => {
    const displays = screen.getAllDisplays();
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
    return sources.map((s, i) => {
      const d = displays.find((x) => String(x.id) === s.display_id) || displays[i] || displays[0];
      return screen.dipToScreenRect ? screen.dipToScreenRect(null, d.bounds) : d.bounds;
    });
  },
  token: ({ token, control }) => { store.write('desktop', { token, control }); sendHome(); },
  status: (s) => { hostStatus = s; if (s.waiting) notify('Allow it on this screen: turn on "Allow Remote Interaction", then press Share.'); sendHome(); },
  log: (line) => log(line),
  received: (file) => notify(`Received ${path.basename(file)}`, () => shell.showItemInFolder(file)),
  end: (id) => nearby.disconnect(String(id).split(':')[1], 'in'),
};
ipcMain.handle('host', (e, action, arg) => {
  if (isHost(e) && Object.hasOwn(HOST_ACTIONS, action)) return HOST_ACTIONS[action](arg);
});

// ---------------------------------------------------------------- life cycle

app.whenReady().then(async () => {
  if (!primary || quitAsked) return;
  // No menu: its Alt, Ctrl+W and Ctrl+R would act here instead of on the other PC.
  Menu.setApplicationMenu(null);
  store = new JsonStore(app.getPath('userData'));
  const ses = session.defaultSession;
  ses.setDisplayMediaRequestHandler(onDisplayMedia, { useSystemPicker: false });
  // Only our own local pages exist, and these are all they need.
  const allowed = new Set(['media', 'display-capture', 'fullscreen', 'keyboardLock', 'pointerLock', 'speaker-selection', 'notifications']);
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));

  background = new Background({ name: 'DeskBridge', icon: ICON, store, show: showHome });
  home = makeWindow('home.html', { width: 820, height: 760, minWidth: 440, minHeight: 480, title: 'DeskBridge', show: !process.argv.includes(HIDDEN_ARG) });
  background.keep(home);
  home.on('closed', () => { home = null; app.quit(); });
  await startNearby();
  sendHome();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { const n = nearby; nearby = null; n?.stop(); });
