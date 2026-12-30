'use strict';
// Screen, input and clipboard on Linux, through lib/portal.py and the desktop's own
// remote-desktop permission. Runs in the hidden host window, so frames never cross IPC.
const { spawn } = require('child_process');
const EventEmitter = require('events');
const path = require('path');
const { KEYS } = require('./keymap');

const BUTTONS = [0x110, 0x112, 0x111, 0x113, 0x114]; // DOM button -> evdev: left, middle, right, back, forward

// Events: 'ready' {token, control, clipboard, screens}, 'error' message, 'clipboard' text, 'frame' {width, height, data}
class LinuxDesktop extends EventEmitter {
  constructor() {
    super();
    this.header = Buffer.alloc(5);
    this.have = 0;      // bytes of the current header or body
    this.body = null;
  }

  start(token) {
    // Inside an installed app the script sits next to app.asar, where python can read it.
    const script = path.join(__dirname, 'portal.py').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    const env = { ...process.env };
    for (const k of ['PYTHONHOME', 'PYTHONPATH', 'LD_LIBRARY_PATH', 'GST_PLUGIN_PATH']) delete env[k];
    this.child = spawn('/usr/bin/python3', [script], { stdio: ['pipe', 'pipe', 'pipe'], env });
    this.child.stdout.on('data', (d) => this._read(d));
    this.child.stderr.on('data', (d) => { this.lastError = String(d).trim().split('\n').pop(); });
    this.child.stdin.on('error', () => {});
    this.child.on('error', (err) => this.emit('error', `the Linux helper could not start: ${err.message}`));
    this.child.on('exit', (code) => {
      if (this.stopped || this.failed) return;
      this.emit('error', code ? `the Linux helper stopped: ${this.lastError || `code ${code}`}` : 'the desktop session ended');
    });
    this._send({ token: token || '' });
  }

  stop() {
    this.stopped = true;
    if (!this.child) return;
    const { child } = this;
    child.stdin.end(); // it closes the desktop session and exits
    setTimeout(() => child.kill('SIGKILL'), 1500);
  }

  _send(obj) { if (this.child?.stdin.writable) this.child.stdin.write(`${JSON.stringify(obj)}\n`); }

  // [type u8][length u32][payload], cut into arbitrary pieces by the pipe.
  _read(chunk) {
    let at = 0;
    while (at < chunk.length) {
      if (!this.body) {
        const n = Math.min(5 - this.have, chunk.length - at);
        chunk.copy(this.header, this.have, at, at + n);
        this.have += n; at += n;
        if (this.have < 5) return;
        this.body = new Uint8Array(this.header.readUInt32LE(1));
        this.have = 0;
      }
      const n = Math.min(this.body.length - this.have, chunk.length - at);
      this.body.set(chunk.subarray(at, at + n), this.have);
      this.have += n; at += n;
      if (this.have < this.body.length) return;
      const body = this.body;
      this.body = null;
      this.have = 0;
      if (this.header[0] === 0x56) {
        this._send({ op: 'ack' });
        this.emit('frame', { width: body[0] | (body[1] << 8), height: body[2] | (body[3] << 8), data: body.subarray(4) });
      } else {
        const e = JSON.parse(Buffer.from(body).toString('utf8'));
        if (e.ev === 'error') { this.failed = true; this.emit('error', e.message); }
        else if (e.ev === 'clipboard') this.emit('clipboard', e.text);
        else if (e.ev === 'ready') this.emit('ready', e);
      }
    }
  }

  play(screen, maxHeight) { this._send({ op: 'play', screen, maxHeight }); }
  pause() { this._send({ op: 'pause' }); }
  move(x, y) { this._send({ op: 'm', x, y }); }
  button(b, down) { this._send({ op: 'b', b: BUTTONS[b], d: down ? 1 : 0 }); }
  // Browser pixels to the desktop's units: one wheel notch is about 120 px here, 10 there.
  wheel(dx, dy) { this._send({ op: 'w', x: dx / 12, y: dy / 12 }); }
  // The desktop repeats held keys by itself.
  key(code, down, repeat) { if (!repeat) this._send({ op: 'k', c: KEYS[code].evdev, d: down ? 1 : 0 }); }
  setClipboard(text) { this._send({ op: 'clipboard', text }); }
}

module.exports = { LinuxDesktop };
