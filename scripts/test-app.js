'use strict';
// Windows only: starts the real app twice on this PC, lets one control the other, and checks
// the picture, pointer, buttons, keys, clipboard, a file and reconnecting. It moves the mouse.
//   node scripts/test-app.js
const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocket } = require('ws');

if (process.platform !== 'win32') { console.log('skipped: needs Windows'); process.exit(0); }
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const POINT = koffi.struct('TPOINT', { x: 'int32', y: 'int32' });
const GetCursorPos = user32.func('int __stdcall GetCursorPos(_Out_ TPOINT *p)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int n)');
const GetKeyState = user32.func('int16 __stdcall GetKeyState(int key)');
const pointer = () => { const p = {}; GetCursorPos(p); return p; };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'db-app-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kids = [];

function start(name, port) {
  const env = { ...process.env, DB_USER_DATA: path.join(root, name), DB_HOSTNAME: name, DB_LOG: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const out = fs.openSync(path.join(root, `${name}.log`), 'a');
  const p = spawn(require('electron'), [path.join(__dirname, '..'), `--remote-debugging-port=${port}`], { env, stdio: ['ignore', out, out] });
  p.on('exit', () => { p.done = true; });
  kids.push(p);
  return p;
}

async function attach(port, page) {
  let t;
  for (let i = 0; i < 100 && !t; i++) {
    try { t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.url.includes(page)); } catch {}
    if (!t) await sleep(200);
  }
  if (!t) throw new Error(`${page} did not open`);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const waiting = new Map();
  let n = 0;
  ws.on('message', (d) => { const m = JSON.parse(d); waiting.get(m.id)?.(m.result || {}); waiting.delete(m.id); });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++n, timer = setTimeout(() => reject(new Error(`${page}: ${method} timed out`)), 10000);
    waiting.set(id, (r) => { clearTimeout(timer); resolve(r); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(`${page}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const until = async (what, expression, seconds = 20) => {
    for (let i = 0; i < seconds * 10; i++) { if (await ev(expression).catch(() => false)) return; await sleep(100); }
    throw new Error(`${page}: ${what} did not happen. It shows: ${(await ev('document.body.innerText')).slice(0, 300)}`);
  };
  return { call, ev, until };
}

(async () => {
  let deskProcess = start('desk', 9611);
  start('laptop', 9612);
  let desk = await attach(9611, 'home.html');
  const laptop = await attach(9612, 'home.html');

  await laptop.until('finding the desk', "[...document.querySelectorAll('.device')].some((d) => d.innerText.includes('desk'))");
  console.log('1. found each other');
  await laptop.ev("[...document.querySelectorAll('.device')].find((d) => d.innerText.includes('desk')).querySelector('[data-act=control]').click()");
  await desk.until('the request', "document.querySelector('[data-answer=always]')");
  await desk.ev("document.querySelector('[data-answer=always]').click()");

  const viewer = await attach(9612, 'viewer.html');
  await viewer.until('the picture', "video.videoWidth > 0 && $('#cover').hidden");
  const width = GetSystemMetrics(0), height = GetSystemMetrics(1);
  console.log(`2. picture ${await viewer.ev("video.videoWidth + 'x' + video.videoHeight")} of a ${width}x${height} screen`);
  const bright = await viewer.ev("(() => { const c = new OffscreenCanvas(64, 64), g = c.getContext('2d'); g.drawImage(video, 0, 0, 64, 64); return g.getImageData(0, 0, 64, 64).data.reduce((a, b, i) => a + (i % 4 < 3 ? b : 0), 0); })()");
  assert(bright > 0, 'the picture is black');

  // Both apps share one screen here, so a pointer moved over the viewer would be sent on again
  // as a new movement. With two PCs that cannot happen: switch the viewer's own mouse off.
  await viewer.ev("stage.style.pointerEvents = 'none'");
  for (const [x, y] of [[0.5, 0.5], [0.1, 0.9], [0.93, 0.07], [0, 0], [1, 1]]) {
    await viewer.ev(`sendMove({ x: ${x}, y: ${y} })`);
    await sleep(250);
    const p = pointer();
    assert(Math.abs(p.x - x * (width - 1)) <= 1 && Math.abs(p.y - y * (height - 1)) <= 1, `pointer at ${p.x},${p.y} for ${x},${y}`);
  }
  console.log('3. the pointer goes exactly where it is told');

  // Click into the desk's own name field through the link, then type through the link.
  await desk.ev("document.querySelector('#displayName').scrollIntoView({ block: 'center' })");
  await desk.call('Page.bringToFront');
  await sleep(500);
  const at = await desk.ev("(() => { const b = document.querySelector('#displayName').getBoundingClientRect(), f = (outerWidth - innerWidth) / 2; return [(screenX + f + b.left + b.width / 2) * devicePixelRatio, (screenY + outerHeight - innerHeight - f + b.top + b.height / 2) * devicePixelRatio]; })()");
  const pos = `x: ${at[0] / (width - 1)}, y: ${at[1] / (height - 1)}`;
  const keys = async (...codes) => { for (const c of codes) await viewer.ev(`tell({ t: 'k', c: '${c.slice(1)}', d: ${c[0] === '+' ? 1 : 0} })`); };
  const tap = async (...codes) => { for (const c of codes) await keys(`+${c}`, `-${c}`); };
  await viewer.ev(`link.seq++; tell({ t: 'b', b: 0, d: 1, n: link.seq, ${pos} }); tell({ t: 'b', b: 0, d: 0, n: link.seq, ${pos} })`);
  await desk.until('the click', "document.activeElement.id === 'displayName'");
  await keys('+ControlLeft'); await tap('KeyA'); await keys('-ControlLeft');
  await tap('KeyO', 'KeyK'); await keys('+ShiftLeft'); await tap('KeyX'); await keys('-ShiftLeft'); await tap('ArrowLeft', 'Digit7', 'End', 'Delete');
  await sleep(500);
  assert.strictEqual(await desk.ev("document.querySelector('#displayName').value"), 'ok7X');
  // The number pad types digits only while NumLock is on at the controlled PC, as on its own keyboard.
  const numLock = GetKeyState(0x90) & 1;
  await tap('Numpad5'); await sleep(300);
  assert.strictEqual(await desk.ev("document.querySelector('#displayName').value"), numLock ? 'ok7X5' : 'ok7X', `NumLock ${numLock}`);
  if (numLock) await tap('Backspace');
  await tap('KeyZ', 'Backspace'); await sleep(300);
  assert.strictEqual(await desk.ev("document.querySelector('#displayName').value"), 'ok7X');
  console.log(`   (NumLock was ${numLock ? 'on' : 'off'})`);
  console.log('4. click, letters, Shift, Ctrl, arrows, Home/End block and Backspace work');

  await keys('+ControlLeft'); await tap('KeyA', 'KeyC'); await keys('-ControlLeft');
  await viewer.until('the copied text', "link.lastClip === 'ok7X'");
  await viewer.ev("link.lastClip = 'from the laptop'; tell({ t: 'clip', text: 'from the laptop' })");
  await sleep(500);
  await keys('+ControlLeft'); await tap('KeyA', 'KeyV'); await keys('-ControlLeft');
  await desk.until('the paste', "document.querySelector('#displayName').value === 'from the laptop'");
  console.log('5. copy and paste, both ways');

  await viewer.ev("tell({ t: 'blur' }); uploads.add([new File([new Uint8Array(5e6).fill(7)], 'deskbridge-test.bin')])");
  await viewer.until('the file', "/^Sent deskbridge-test/.test($('#toast').innerText)");
  const folder = path.join(os.homedir(), 'Downloads', 'DeskBridge');
  const file = fs.readdirSync(folder).filter((f) => f.startsWith('deskbridge-test')).map((f) => path.join(folder, f))[0];
  assert(fs.readFileSync(file).equals(Buffer.alloc(5e6, 7)));
  fs.rmSync(file);
  console.log('6. a file arrives intact');

  await sleep(1500);
  console.log('7. speed', JSON.stringify(await viewer.ev('window.stats')));

  await desk.ev("document.querySelector('#quit').click()").catch(() => {});
  for (let i = 0; i < 100 && !deskProcess.done; i++) await sleep(100);
  assert(deskProcess.done, 'Quit did not end the app');
  await viewer.until('reconnecting', '/Reconnecting/.test(document.body.innerText)');
  deskProcess = start('desk', 9611);
  await viewer.until('coming back', "video.videoWidth > 0 && $('#cover').hidden", 30);
  desk = await attach(9611, 'home.html');
  assert.strictEqual(await desk.ev("!!document.querySelector('.request')"), false);
  console.log('8. reconnected without a question');
  console.log('all app checks passed');
})().then(() => 0, (err) => {
  console.error('FAILED:', err.message);
  for (const f of ['desk', 'laptop']) try { console.error(`--- ${f}\n${fs.readFileSync(path.join(root, `${f}.log`), 'utf8').split('\n').slice(-25).join('\n')}`); } catch {}
  return 1;
}).then(async (code) => {
  for (const p of kids) if (!p.done) p.kill();
  await sleep(800);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  process.exit(code);
});
