'use strict';
// The PC being used: captures its screen and sound once, sends them to every guest, and
// applies the guests' input. Everything that arrives from a guest is checked here.

const { ipcRenderer, clipboard } = require('electron');
const { KEYS } = require('../lib/keymap');
const { Receiver } = require('../lib/files');

const main = (action, arg) => ipcRenderer.invoke('host', action, arg);
const say = (line) => main('log', line);
const FPS = 60;      // Windows capture; Linux follows the screen, up to MAX_FPS
const MAX_FPS = 90;
const MAX_TEXT = 1 << 20;
const MAX_FILE = 64 * 2 ** 30;
const HEIGHTS = new Set([0, 720, 1080, 1440]);

let info, settings;
const linux = process.platform === 'linux';
const guests = new Map();
const local = { screen: null, sound: null, mic: null }; // MediaStreamTracks
let input = null;            // LinuxDesktop or WindowsInput
let screens = [];            // [{width, height}]
let current = 0;             // screen being sent
let maxHeight = 0;
let lastClip = null;
let waiting = false;

const wantsScreen = () => [...guests.values()].some((g) => g.level !== 'sound');
const hasControl = () => [...guests.values()].some((g) => g.level === 'control');
const report = () => main('status', { waiting, mic: !!local.mic });

// One change at a time: guests come and go while captures are still starting.
let jobs = Promise.resolve();
const queue = (job) => { jobs = jobs.then(job).catch((err) => { say(err.message); tellAll({ t: 'error', message: err.message }); }); return jobs; };

// ---------------------------------------------------------------- screen

let writer = null, lastFrame = null, idle = null, repeats = 0;

function showFrame(frame) {
  lastFrame?.close();
  lastFrame = frame;
  repeats = 0;
  clearTimeout(idle);
  push();
}

// A still screen sends nothing new. Repeat its last picture a few times so the encoder can
// sharpen it, then once a second so a lost packet or a new guest never stays blank.
function push() {
  if (!writer || !lastFrame) return;
  if (writer.desiredSize === null || writer.desiredSize > 0) writer.write(new VideoFrame(lastFrame, { timestamp: Math.round(performance.now() * 1000) })).catch(() => {});
  idle = setTimeout(push, repeats++ < 8 ? 80 : 1000);
}

const up4 = (n) => (n + 3) & ~3;
function i420(f) {
  const h2 = (f.height + 1) & ~1, y = up4(f.width), c = up4(((f.width + 1) & ~1) / 2);
  return new VideoFrame(f.data, {
    format: 'I420', codedWidth: f.width, codedHeight: f.height, timestamp: 0,
    layout: [{ offset: 0, stride: y }, { offset: y * h2, stride: c }, { offset: y * h2 + c * (h2 / 2), stride: c }],
    transfer: [f.data.buffer],
  });
}

function openLinuxDesktop() {
  const { LinuxDesktop } = require('../lib/input-linux');
  return new Promise((resolve, reject) => {
    const desk = new LinuxDesktop();
    // A remembered permission answers at once; otherwise the desktop is asking the person here.
    const asking = setTimeout(() => { waiting = true; report(); tellAll({ t: 'waiting' }); }, 1500);
    const answered = () => { clearTimeout(asking); if (waiting) { waiting = false; report(); } };
    desk.on('ready', (e) => {
      answered();
      main('token', { token: e.token, control: e.control });
      info.token = e.token;
      input = desk;
      screens = e.screens;
      desk.canControl = e.control;
      resolve();
    });
    desk.on('error', (message) => {
      answered();
      desk.stop();
      if (input !== desk) { reject(new Error(message === 'declined' ? 'the desktop permission was not given on that PC' : message)); return; }
      input = null;
      stopScreen();
      say(`screen stopped: ${message}`);
      tellAll({ t: 'error', message });
    });
    desk.on('frame', (f) => showFrame(i420(f)));
    desk.on('clipboard', gotClipboard);
    desk.start(info.token);
  });
}

async function startScreen() {
  if (local.screen) return;
  if (linux) {
    if (!input) await openLinuxDesktop();
    if (!wantsScreen()) return stopScreen();
    current = Math.min(current, screens.length - 1);
    const track = new MediaStreamTrackGenerator({ kind: 'video' });
    writer = track.writable.getWriter();
    local.screen = track;
    input.play(current, maxHeight);
  } else {
    const { WindowsInput } = require('../lib/input-windows');
    input ||= new WindowsInput();
    input.canControl = true;
    screens = await main('screens');
    if (!screens.length) throw new Error('that PC has no screen to show');
    current = Math.min(current, screens.length - 1);
    await main('capture', current);
    const size = maxHeight ? { height: { max: maxHeight } } : {};
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: FPS, max: FPS }, cursor: 'never', ...size } });
    local.screen = stream.getVideoTracks()[0];
    local.screen.onended = () => { local.screen = null; tellAll({ t: 'error', message: 'the screen capture stopped' }); };
    input.setArea(screens[current]);
  }
  local.screen.contentHint = 'detail';
}

function stopScreen() {
  clearTimeout(idle);
  if (local.screen) { local.screen.onended = null; local.screen.stop(); }
  writer?.abort().catch(() => {});
  lastFrame?.close();
  local.screen = writer = lastFrame = null;
  if (linux && input) { const desk = input; input = null; desk.stop(); }
}

// ---------------------------------------------------------------- sound

// On Linux the capture includes what guests play here, so they would hear themselves. While
// one of them does, echo cancelling removes exactly that; otherwise music stays untouched.
const cancelEcho = () => linux && [...guests.values()].some((g) => g.playing);

async function startSound() {
  const echoCancellation = cancelEcho();
  if (local.sound && local.sound.cancelsEcho === echoCancellation) return;
  local.sound?.stop();
  local.sound = null;
  await main('capture', 'audio');
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation, noiseSuppression: false, autoGainControl: false } });
  stream.getVideoTracks().forEach((t) => t.stop());
  const track = stream.getAudioTracks()[0];
  if (!track) throw new Error('this PC gave no sound to share');
  track.contentHint = 'music';
  track.cancelsEcho = echoCancellation;
  track.onended = () => { if (local.sound === track) local.sound = null; };
  local.sound = track;
}

// This PC's microphone is switched on here, by its owner, never by a guest.
async function syncMic() {
  const wanted = settings.shareMic && guests.size > 0;
  if (local.mic && (!wanted || local.mic.wantedId !== settings.micId)) { local.mic.stop(); local.mic = null; }
  if (wanted && !local.mic) {
    const id = settings.micId ? { deviceId: { ideal: settings.micId } } : {};
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...id, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    local.mic = stream.getAudioTracks()[0];
    local.mic.wantedId = settings.micId;
  }
  report();
}

async function sync() {
  if (!guests.size) {
    stopScreen();
    local.sound?.stop();
    local.sound = null;
    await syncMic();
    return;
  }
  // Sound first: it needs no permission, so it plays while the desktop may still be asking.
  for (const step of [startSound, syncMic]) {
    try { await step(); } catch (err) { say(err.message); tellAll({ t: 'note', message: err.message }); }
  }
  await attachAll();
  if (wantsScreen()) await startScreen(); else stopScreen();
  await attachAll();
}

async function attachAll() { for (const g of guests.values()) await g.attach(); }
const tellAll = (msg) => { for (const g of guests.values()) g.tell(msg); };

// ---------------------------------------------------------------- clipboard

function gotClipboard(text) {
  if (!settings.clipboard || !text || text === lastClip || text.length > MAX_TEXT) return;
  lastClip = text;
  for (const g of guests.values()) if (g.level === 'control') g.tell({ t: 'clip', text });
}
if (!linux) {
  setInterval(() => { if (hasControl() && settings.clipboard) gotClipboard(clipboard.readText()); }, 500);
  let shape = '';
  setInterval(() => {
    if (!input || !hasControl()) { shape = ''; return; }
    const now = input.cursor();
    if (now !== shape) { shape = now; tellAll({ t: 'cursor', css: now }); }
  }, 50);
}

// ---------------------------------------------------------------- a guest

const unit = (v) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : null);
const clamp = (v) => (Number.isFinite(v) ? Math.max(-5000, Math.min(5000, v)) : 0);

class Guest {
  constructor({ id, name, level }) {
    Object.assign(this, { id, name, level });
    this.keys = new Set();
    this.buttons = new Set();
    this.seq = 0;            // of the last pointer position used
    this.players = [];
    const pc = this.pc = new RTCPeerConnection({ iceServers: [] }); // local network only: no outside server is asked
    this.lines = Object.fromEntries(LINES.map((line) => [line, pc.addTransceiver(line === 'screen' ? 'video' : 'audio', {
      direction: line.startsWith('guest') ? 'recvonly' : 'sendonly',
      streams: [new MediaStream()], // separate streams, so sound never waits for the picture
    })]));
    preferCodecs(this.lines.screen);
    this.ch = openChannels(pc);
    this.ch.ctl.onopen = () => { this.hello(); };
    this.ch.ctl.onmessage = (e) => { if (typeof e.data === 'string' && e.data.length <= MAX_TEXT * 2) { try { this.onCtl(JSON.parse(e.data) || {}); } catch (err) { say(`${name}: ${err.message}`); } } };
    this.ch.move.onmessage = (e) => this.onMove(e.data);
    this.ch.file.onmessage = (e) => this.onFile(e.data);
    pc.onicecandidate = ({ candidate }) => { if (candidate) this.signal({ t: 'ice', candidate: candidate.toJSON() }); };
    pc.ontrack = ({ track }) => {
      const el = new Audio();
      el.srcObject = new MediaStream([track]);
      el.play().catch((err) => say(err.message));
      this.players.push(el);
    };
    pc.onconnectionstatechange = () => {
      say(`${name}: ${pc.connectionState}`);
      if (pc.connectionState === 'connected') this.limits();
      if (pc.connectionState === 'failed') main('end', id);
    };
    this.handle = serial((msg) => this.onSignal(msg));
    this.offer();
  }

  signal(msg) { main('signal', { id: this.id, msg }); }
  tell(msg) { if (this.ch.ctl.readyState === 'open') this.ch.ctl.send(JSON.stringify(msg)); }
  get mayControl() { return this.level === 'control' && !!input?.canControl; }

  async offer() {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription({ type: 'offer', sdp: tuneSdp(offer.sdp) });
    this.signal({ t: 'sdp', description: this.pc.localDescription.toJSON() });
  }

  async onSignal(msg) {
    if (msg?.t === 'sdp' && msg.description?.type === 'answer') await this.pc.setRemoteDescription({ type: 'answer', sdp: tuneSdp(String(msg.description.sdp)) });
    else if (msg?.t === 'ice') await this.pc.addIceCandidate(msg.candidate);
  }

  async attach() {
    const set = async (line, track) => { const s = this.lines[line].sender; if (s.track !== track) await s.replaceTrack(track); };
    await set('sound', local.sound);
    await set('hostMic', local.mic);
    await set('screen', this.level === 'sound' ? null : local.screen);
    this.hello();
  }

  // Encoding limits exist only once the connection is negotiated.
  async limits() {
    const set = async (line, encoding, more = {}) => {
      const { sender } = this.lines[line], p = sender.getParameters();
      if (!p.encodings?.length) return;
      Object.assign(p.encodings[0], encoding);
      await sender.setParameters(Object.assign(p, more));
    };
    await set('screen', { maxBitrate: 40e6, maxFramerate: MAX_FPS, priority: 'high', networkPriority: 'high' }, { degradationPreference: 'balanced' }).catch((err) => say(err.message));
    await set('sound', { maxBitrate: 256000, networkPriority: 'high' });
    await set('hostMic', { maxBitrate: 64000 });
  }

  hello() {
    this.tell({ t: 'info', name: info.name, platform: process.platform, level: this.level, control: this.mayControl, screens: screens.map((s) => ({ width: s.width, height: s.height })), screen: current, live: !!local.screen, mic: !!local.mic });
  }

  onMove(data) {
    if (!this.mayControl || !(data instanceof ArrayBuffer) || data.byteLength !== 6) return;
    const [seq, x, y] = new Uint16Array(data);
    if (((seq - this.seq) & 0xffff) > 0x7fff) return; // older than what we already used
    this.seq = seq;
    input.move(x / 65535, y / 65535);
  }

  release() {
    if (input) {
      for (const code of this.keys) input.key(code, false);
      for (const b of this.buttons) input.button(b, false);
    }
    this.keys.clear();
    this.buttons.clear();
  }

  onCtl(m) {
    if (m.t === 'ping') { this.tell({ t: 'pong', n: m.n }); return; }
    if (m.t === 'playing') { this.playing = !!m.on; queue(sync); return; }
    if (this.level === 'sound') return;
    if (m.t === 'screen') {
      if (Number.isInteger(m.i) && m.i >= 0 && m.i < screens.length && m.i !== current) queue(() => this.reshape(m.i, maxHeight));
      return;
    }
    if (m.t === 'height') { if (HEIGHTS.has(m.h) && m.h !== maxHeight) queue(() => this.reshape(current, m.h)); return; }
    if (!this.mayControl) return;
    if (m.t === 'k') {
      if (!Object.hasOwn(KEYS, m.c)) return;
      if (m.d) this.keys.add(m.c); else if (!this.keys.delete(m.c)) return;
      input.key(m.c, !!m.d, !!m.r);
    } else if (m.t === 'b') {
      if (!Number.isInteger(m.b) || m.b < 0 || m.b > 4) return;
      const x = unit(m.x), y = unit(m.y);
      if (x !== null && y !== null && Number.isInteger(m.n)) { this.seq = m.n & 0xffff; input.move(x, y); }
      if (m.d) this.buttons.add(m.b); else if (!this.buttons.delete(m.b)) return;
      input.button(m.b, !!m.d);
    } else if (m.t === 'w') input.wheel(clamp(m.x), clamp(m.y));
    else if (m.t === 'blur') this.release();
    else if (m.t === 'clip' && settings.clipboard && typeof m.text === 'string' && m.text.length <= MAX_TEXT) {
      lastClip = m.text;
      if (linux) input.setClipboard(m.text); else clipboard.writeText(m.text);
    }
  }

  // Another screen or another size.
  async reshape(index, height) {
    this.release();
    current = index;
    maxHeight = height;
    if (linux && input) input.play(current, maxHeight);
    else { stopScreen(); await startScreen(); }
    await attachAll();
  }

  // One file at a time: {begin}, its bytes, {end}.
  onFile(data) {
    if (!this.mayControl) return;
    try {
      if (typeof data !== 'string') { if (this.fileId) this.files.chunk(this.fileId, Buffer.from(data)); return; }
      const m = JSON.parse(data);
      if (m.t === 'begin') {
        if (this.fileId) { this.files.cancel(this.fileId); this.fileId = null; }
        this.files ||= new Receiver(info.downloads, { maxBytes: MAX_FILE });
        this.files.begin({ id: String(m.id), name: String(m.name), size: m.size });
        this.fileId = String(m.id);
      } else if (m.t === 'end' && this.fileId) {
        const file = this.files.end(this.fileId);
        this.tell({ t: 'file-done', id: this.fileId });
        this.fileId = null;
        main('received', file);
      } else if (m.t === 'cancel' && this.fileId) { this.files.cancel(this.fileId); this.fileId = null; }
    } catch (err) {
      this.tell({ t: 'file-failed', id: this.fileId, message: err.message });
      this.fileId = null;
      say(`file from ${this.name}: ${err.message}`);
    }
  }

  close() {
    this.release();
    this.files?.cancelAll();
    for (const el of this.players) el.srcObject = null;
    this.pc.close();
  }
}

// Fastest software encoder first; hardware H.264 is used on its own where Windows has it.
function preferCodecs(line) {
  const order = process.env.DB_CODEC ? [process.env.DB_CODEC] : linux ? ['VP8', 'H264'] : ['H264', 'VP8'];
  const codecs = RTCRtpSender.getCapabilities('video').codecs;
  const rank = (c) => { const i = order.indexOf(c.mimeType.slice(6)); return i < 0 ? 99 : i; };
  line.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b)));
}

// ---------------------------------------------------------------- from main

ipcRenderer.on('peer', (_e, p) => {
  guests.get(p.id)?.close();
  guests.delete(p.id);
  if (p.event === 'joined') guests.set(p.id, new Guest(p));
  queue(sync);
});
ipcRenderer.on('signal', (_e, { id, msg }) => guests.get(id)?.handle(msg));
ipcRenderer.on('settings', (_e, next) => { settings = next; queue(async () => { await syncMic(); await attachAll(); }); });

(async () => {
  info = await main('init');
  settings = info.settings;
  await main('ready');
})();
