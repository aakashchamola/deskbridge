'use strict';
// The PC in front of you: shows the other one's screen, plays its sound, and sends it your
// mouse, keys, microphone, clipboard and files.

const $ = (s) => document.querySelector(s);
const video = $('#video'), stage = $('#stage'), bar = $('#bar');
const soundOnly = new URLSearchParams(location.search).get('sound') === '1';
document.body.classList.toggle('sound', soundOnly);

let link = null;       // the live connection, see connect()
let info = null;       // what the other PC last said about itself
let peer = null;       // {name, want, allow, clipboard}
const players = { sound: new Audio(), hostMic: new Audio() };
const mine = { mic: null, sound: null }; // tracks we send

// ---------------------------------------------------------------- messages on screen

function cover(title, text = '', { spin = true, again = false } = {}) {
  $('#cover').hidden = !title;
  $('#cover-title').textContent = title || '';
  $('#cover-text').textContent = text;
  $('.spin').hidden = !spin;
  $('#again').hidden = !again;
}

let toastTimer;
function toast(text, ms = 3500) {
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, ms);
}

function showInfo() {
  document.body.classList.toggle('control', !!info?.control);
  const select = $('#screen'), screens = info?.screens || [];
  select.hidden = screens.length < 2;
  select.innerHTML = screens.map((s, i) => `<option value="${i}">Screen ${i + 1}</option>`).join('');
  select.value = String(info?.screen ?? 0);
  if (soundOnly) cover('Sound is on', info?.mic ? 'You also hear its microphone.' : '', { spin: false });
  else if (video.videoWidth && info?.live) cover('');
}

// ---------------------------------------------------------------- connection

function connect(p) {
  disconnect();
  peer = p;
  $('#name').textContent = p.name;
  cover('Connecting…');
  const pc = new RTCPeerConnection({ iceServers: [] });
  const me = link = { pc, ch: openChannels(pc), lines: {}, seq: 0, keys: new Set(), buttons: new Set(), lastClip: null, prev: {} };

  me.handle = serial(async (msg) => {
    if (link !== me) return;
    if (msg.t === 'ice') { await pc.addIceCandidate(msg.candidate); return; }
    if (msg.t !== 'sdp' || msg.description.type !== 'offer') return;
    await pc.setRemoteDescription({ type: 'offer', sdp: tuneSdp(msg.description.sdp) });
    pc.getTransceivers().forEach((t, i) => { me.lines[LINES[i]] = t; if (LINES[i].startsWith('guest')) t.direction = 'sendonly'; });
    for (const t of pc.getTransceivers()) if (t.receiver && !LINES[pc.getTransceivers().indexOf(t)].startsWith('guest')) t.receiver.jitterBufferTarget = 0; // play at once
    await me.lines.guestMic.sender.replaceTrack(mine.mic);
    await me.lines.guestSound.sender.replaceTrack(mine.sound);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription({ type: 'answer', sdp: tuneSdp(answer.sdp) });
    db.viewer('signal', { t: 'sdp', description: pc.localDescription.toJSON() });
  });
  pc.onicecandidate = ({ candidate }) => { if (candidate) db.viewer('signal', { t: 'ice', candidate: candidate.toJSON() }); };
  pc.ontrack = ({ track, transceiver }) => {
    const line = LINES[pc.getTransceivers().indexOf(transceiver)];
    const el = line === 'screen' ? video : players[line];
    el.srcObject = new MediaStream([track]);
    el.play().catch(() => {});
  };
  pc.onconnectionstatechange = () => { if (link === me && pc.connectionState === 'disconnected') cover('Connection is weak', 'Trying to get it back…'); else if (link === me && pc.connectionState === 'connected') showInfo(); };
  me.ch.ctl.onmessage = (e) => { if (link === me) onCtl(JSON.parse(e.data)); };
  me.ch.ctl.onopen = () => { if (Number($('#height').value)) tell({ t: 'height', h: Number($('#height').value) }); tellPlaying(); syncClipboard(); };
}

function disconnect() {
  const old = link;
  link = info = null;
  uploads.cancel();
  old?.pc.close();
  video.srcObject = null;
  document.body.classList.remove('control');
  $('#stats').textContent = '';
}

const tell = (msg) => { if (link?.ch.ctl.readyState === 'open') link.ch.ctl.send(JSON.stringify(msg)); };

const tellPlaying = () => tell({ t: 'playing', on: !!(mine.mic || mine.sound) });

function onCtl(m) {
  if (m.t === 'info') {
    info = m;
    if (!soundOnly && !m.live) cover('Starting the screen…');
    showInfo();
  } else if (m.t === 'waiting') cover('Permission needed on that PC', `At ${peer.name}: turn on "Allow Remote Interaction", choose the screen and press Share. It is asked only once.`);
  else if (m.t === 'error') cover('The screen is not available', m.message, { spin: false, again: true });
  else if (m.t === 'note') toast(m.message);
  else if (m.t === 'cursor') stage.style.cursor = CSS.supports('cursor', m.css) ? m.css : 'default';
  else if (m.t === 'clip') { if (peer.clipboard) { link.lastClip = m.text; clipTurn++; db.viewer('writeClipboard', m.text); } }
  else if (m.t === 'pong') link.rtt = performance.now() - m.n;
  else if (m.t === 'file-done' || m.t === 'file-failed') uploads.answered(m);
}

video.addEventListener('resize', showInfo);

db.onPeer((p) => {
  if (p.event === 'settings') { if (peer) peer.clipboard = p.clipboard; }
  else if (p.event === 'joined') connect(p);
  else if (p.event === 'reconnecting') { disconnect(); cover('Reconnecting…', `Lost ${$('#name').textContent || 'the other PC'}. It comes back by itself when it is on the network.`); }
  else { disconnect(); cover('Disconnected', { 'stopped by the other PC': 'It was stopped on the other PC.', declined: 'It said no.' }[p.reason] || '', { spin: false, again: true }); }
});
db.onSignal((msg) => link?.handle(msg));

// ---------------------------------------------------------------- mouse

const live = () => !!(link && info?.control && $('#cover').hidden);

// Where on the other screen a point is; null in the black borders unless clamped.
function locate(e, clamp) {
  const box = video.getBoundingClientRect();
  const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
  const w = video.videoWidth * scale, h = video.videoHeight * scale;
  const x = (e.clientX - box.left - (box.width - w) / 2) / w, y = (e.clientY - box.top - (box.height - h) / 2) / h;
  if (!clamp && (x < 0 || y < 0 || x > 1 || y > 1)) return null;
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}

let lastSent = 0, trailing = null;
function sendMove(at) {
  clearTimeout(trailing);
  const wait = 4 - (performance.now() - lastSent);
  if (wait > 0) { trailing = setTimeout(sendMove, wait, at); return; }
  if (!live() || link.ch.move.readyState !== 'open') return;
  lastSent = performance.now();
  link.seq = (link.seq + 1) & 0xffff;
  link.ch.move.send(new Uint16Array([link.seq, Math.round(at.x * 65535), Math.round(at.y * 65535)]));
}

// "rawupdate" arrives as the mouse moves, not once per drawn frame.
stage.addEventListener('pointerrawupdate', (e) => {
  if (!live()) return;
  const at = locate(e, link.buttons.size > 0);
  if (at) sendMove(at);
});
stage.addEventListener('pointerdown', (e) => {
  closeMenu();
  stage.focus();
  // No preventDefault: it would cancel the mouse events below.
  if (live()) stage.setPointerCapture(e.pointerId);
});
// Mouse events, because pointerdown fires only for the first of several buttons.
stage.addEventListener('mousedown', (e) => pressButton(e, true));
stage.addEventListener('mouseup', (e) => pressButton(e, false));
function pressButton(e, down) {
  if (!live()) return;
  e.preventDefault();
  const at = locate(e, !down);
  if (!at || (!down && !link.buttons.has(e.button))) return;
  clearTimeout(trailing);
  if (down) link.buttons.add(e.button); else link.buttons.delete(e.button);
  link.seq = (link.seq + 1) & 0xffff;
  tell({ t: 'b', b: e.button, d: down ? 1 : 0, n: link.seq, ...at });
}
stage.addEventListener('contextmenu', (e) => e.preventDefault());
stage.addEventListener('wheel', (e) => {
  if (!live()) return;
  e.preventDefault();
  const unit = [1, 40, 800][e.deltaMode];
  tell({ t: 'w', x: e.deltaX * unit, y: e.deltaY * unit });
}, { passive: false });

// ---------------------------------------------------------------- keyboard

const typingHere = () => bar.contains(document.activeElement) || !$('#menu').hidden;

function onKey(e, down) {
  if (e.ctrlKey && e.altKey && e.code === 'KeyF') { e.preventDefault(); if (down && !e.repeat) { releaseAll(); toggleFull(); } return; }
  if (!live() || !e.code) return;
  if (typingHere() && down) return;
  e.preventDefault();
  if (down) link.keys.add(e.code); else if (!link.keys.delete(e.code)) return;
  tell({ t: 'k', c: e.code, d: down ? 1 : 0, r: e.repeat ? 1 : 0 });
}
window.addEventListener('keydown', (e) => onKey(e, true), true);
window.addEventListener('keyup', (e) => onKey(e, false), true);

function releaseAll() {
  if (!link) return;
  link.keys.clear();
  link.buttons.clear();
  tell({ t: 'blur' });
}
window.addEventListener('blur', releaseAll);

// Keys this PC reacts to itself unless the window is full screen.
const COMBOS = [
  ['Windows / Super key', ['MetaLeft']], ['Alt + Tab', ['AltLeft', 'Tab']], ['Alt + F4', ['AltLeft', 'F4']],
  ['Ctrl + Alt + T', ['ControlLeft', 'AltLeft', 'KeyT']], ['Ctrl + Shift + Esc', ['ControlLeft', 'ShiftLeft', 'Escape']],
  ['Print Screen', ['PrintScreen']], ['Esc', ['Escape']],
];
function closeMenu() { $('#menu').hidden = true; }
$('#keys').addEventListener('click', () => {
  const menu = $('#menu');
  if (!menu.hidden) { closeMenu(); return; }
  menu.innerHTML = COMBOS.map(([label], i) => `<button role="menuitem" data-i="${i}">${label}</button>`).join('');
  menu.hidden = false;
  const at = $('#keys').getBoundingClientRect();
  menu.style.top = `${at.bottom + 6}px`;
  menu.style.left = `${Math.min(at.left, innerWidth - menu.offsetWidth - 8)}px`;
  menu.firstChild.focus();
});
$('#menu').addEventListener('click', (e) => {
  const keys = COMBOS[e.target.dataset.i]?.[1];
  closeMenu();
  stage.focus();
  if (!keys) return;
  for (const c of keys) tell({ t: 'k', c, d: 1 });
  for (const c of [...keys].reverse()) tell({ t: 'k', c, d: 0 });
});
$('#menu').addEventListener('keydown', (e) => { if (e.code === 'Escape') { closeMenu(); stage.focus(); } });

// ---------------------------------------------------------------- full screen

async function toggleFull() {
  if (document.fullscreenElement) { await document.exitFullscreen(); return; }
  await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
  await navigator.keyboard?.lock?.().catch(() => {});
  toast('Move the mouse to the top edge for the menu. Ctrl+Alt+F leaves full screen.');
}
document.addEventListener('fullscreenchange', () => { bar.classList.remove('show'); stage.focus(); });
let hideBar;
window.addEventListener('mousemove', (e) => {
  if (!document.fullscreenElement) return;
  if (e.clientY <= 1 && Math.abs(e.clientX - innerWidth / 2) < innerWidth / 4) { clearTimeout(hideBar); hideBar = null; bar.classList.add('show'); }
  else if (bar.classList.contains('show') && !bar.contains(e.target) && e.clientY > 60 && !hideBar) hideBar = setTimeout(() => { hideBar = null; bar.classList.remove('show'); }, 400);
});

// ---------------------------------------------------------------- sound

function setVolume() {
  const on = $('#volume-button').getAttribute('aria-pressed') === 'true';
  for (const p of Object.values(players)) { p.volume = Number($('#volume').value) / 100; p.muted = !on; }
}
$('#volume').addEventListener('input', setVolume);
$('#volume-button').addEventListener('click', (e) => {
  const b = e.currentTarget;
  b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
  setVolume();
});

async function toggleMine(kind, button, open) {
  button.disabled = true;
  try {
    if (mine[kind]) { mine[kind].stop(); mine[kind] = null; }
    else {
      mine[kind] = await open();
      mine[kind].onended = () => { if (mine[kind]) { mine[kind] = null; apply(); } };
    }
    await apply();
  } catch (err) { toast(kind === 'mic' ? `No microphone: ${err.message}` : `Could not share the sound: ${err.message}`); }
  button.disabled = false;
  stage.focus();

  async function apply() {
    button.setAttribute('aria-pressed', String(!!mine[kind]));
    await link?.lines[kind === 'mic' ? 'guestMic' : 'guestSound']?.sender.replaceTrack(mine[kind]);
    tellPlaying();
  }
}
$('#mic').addEventListener('click', (e) => toggleMine('mic', e.currentTarget, async () => (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })).getAudioTracks()[0]));
$('#my-sound').addEventListener('click', (e) => toggleMine('sound', e.currentTarget, async () => {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  stream.getVideoTracks().forEach((t) => t.stop());
  const track = stream.getAudioTracks()[0];
  if (!track) throw new Error('nothing to share');
  track.contentHint = 'music';
  return track;
}));

// ---------------------------------------------------------------- clipboard

let clipTurn = 0; // goes up when text arrives, so a read that started before it is not sent back

async function syncClipboard() {
  if (!link || !peer?.clipboard || !document.hasFocus()) return;
  const me = link, turn = clipTurn, text = await db.viewer('readClipboard');
  if (!text || link !== me || turn !== clipTurn || !info?.control || text === me.lastClip) return;
  me.lastClip = text;
  tell({ t: 'clip', text });
}
window.addEventListener('focus', syncClipboard);
setInterval(syncClipboard, 700);

// ---------------------------------------------------------------- files

const PIECE = 64 * 1024, HIGH = 4 * 1024 * 1024;
const uploads = {
  list: [], busy: false, count: 0, waiting: new Map(),
  add(files) {
    if (!live()) return;
    this.list.push(...files);
    if (!this.busy) this.run();
  },
  cancel() { this.list = []; for (const done of this.waiting.values()) done({ t: 'file-failed', message: 'the connection ended' }); this.waiting.clear(); },
  answered(m) { this.waiting.get(m.id)?.(m); this.waiting.delete(m.id); },
  async run() {
    this.busy = true;
    while (this.list.length) {
      const file = this.list.shift();
      try { await this.send(file); toast(`Sent ${file.name}. It is in Downloads / DeskBridge there.`, 5000); }
      catch (err) { toast(`Could not send ${file.name}: ${err.message}`, 6000); }
    }
    this.busy = false;
  },
  async send(file) {
    const me = link, ch = me.ch.file, id = `f${++this.count}`;
    let failed = null;
    const answer = new Promise((resolve) => { this.waiting.set(id, resolve); }).then((m) => { if (m.t === 'file-failed') failed = m.message; });
    ch.bufferedAmountLowThreshold = HIGH / 4;
    ch.send(JSON.stringify({ t: 'begin', id, name: file.name, size: file.size }));
    for (let at = 0; at < file.size && !failed; at += PIECE) {
      if (ch.bufferedAmount > HIGH) await Promise.race([new Promise((r) => ch.addEventListener('bufferedamountlow', r, { once: true })), answer]);
      if (failed || link !== me) break;
      ch.send(await file.slice(at, at + PIECE).arrayBuffer());
      if (at % (PIECE * 16) === 0) toast(`Sending ${file.name}: ${Math.floor((at / file.size) * 100)}%`, 10000);
    }
    if (!failed && link === me) ch.send(JSON.stringify({ t: 'end', id }));
    await answer;
    if (failed) throw new Error(failed);
  },
};
$('#send-file').addEventListener('click', () => $('#picker').click());
$('#picker').addEventListener('change', (e) => { uploads.add(e.target.files); e.target.value = ''; stage.focus(); });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files.length) uploads.add(e.dataTransfer.files); });

// ---------------------------------------------------------------- the rest of the bar

$('#screen').addEventListener('change', (e) => { tell({ t: 'screen', i: Number(e.target.value) }); stage.focus(); });
$('#height').addEventListener('change', (e) => { tell({ t: 'height', h: Number(e.target.value) }); stage.focus(); });
$('#full').addEventListener('click', toggleFull);
$('#leave').addEventListener('click', () => db.viewer('close'));
$('#again').addEventListener('click', () => { cover('Connecting…', 'If that PC asks, allow it there.'); db.viewer('reconnect'); });

window.stats = {}; // also read by the tests
setInterval(async () => {
  if (!link) return;
  const me = link, prev = me.prev, now = {};
  tell({ t: 'ping', n: performance.now() });
  for (const s of (await me.pc.getStats()).values()) {
    if (s.type === 'inbound-rtp' && s.kind === 'video') Object.assign(now, { frames: s.framesDecoded, decode: s.totalDecodeTime, buffer: s.jitterBufferDelay, emitted: s.jitterBufferEmittedCount, bytes: s.bytesReceived, dropped: s.framesDropped, w: s.frameWidth, h: s.frameHeight });
    if (s.type === 'inbound-rtp' && s.kind === 'audio') now.audio = (now.audio || 0) + s.totalAudioEnergy;
  }
  const n = Math.max(1, now.frames - prev.frames);
  if (link !== me) return;
  window.stats = { fps: now.frames - prev.frames || 0, rtt: me.rtt, decodeMs: ((now.decode - prev.decode) / n) * 1000, bufferMs: ((now.buffer - prev.buffer) / Math.max(1, now.emitted - prev.emitted)) * 1000, mbit: ((now.bytes - prev.bytes) * 8) / 1e6, w: now.w, h: now.h, dropped: now.dropped, audio: now.audio - prev.audio };
  me.prev = now;
  const ms = me.rtt === undefined ? '' : `${Math.max(1, Math.round(me.rtt))} ms`;
  $('#stats').textContent = soundOnly ? ms : [now.w ? `${now.w}×${now.h}` : '', ms].filter(Boolean).join(' · ');
}, 1000);

cover('Connecting…');
db.viewer('ready');
