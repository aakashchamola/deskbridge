'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { KEYS } = require('../lib/keymap');
const { Receiver } = require('../lib/files');

// --- Parse Linux input-event-codes.h for ground-truth KEY_* values ---
function parseHeader() {
  const headerPath = '/usr/include/linux/input-event-codes.h';
  if (!fs.existsSync(headerPath)) return null; // not on Windows
  const text = fs.readFileSync(headerPath, 'utf8');
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^#define\s+(KEY_[A-Z0-9_]+)\s+(0x[0-9a-fA-F]+|\d+)\b/);
    if (m) {
      map.set(m[1], Number(m[2]));
    }
  }
  return map;
}

const EVDEV_NAME = {
  // Letters
  ...Object.fromEntries('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((c) => [`Key${c}`, `KEY_${c}`])),
  // Digits
  ...Object.fromEntries('0123456789'.split('').map((d) => [`Digit${d}`, `KEY_${d}`])),
  // Punctuation
  Backquote: 'KEY_GRAVE',
  Minus: 'KEY_MINUS',
  Equal: 'KEY_EQUAL',
  BracketLeft: 'KEY_LEFTBRACE',
  BracketRight: 'KEY_RIGHTBRACE',
  Backslash: 'KEY_BACKSLASH',
  Semicolon: 'KEY_SEMICOLON',
  Quote: 'KEY_APOSTROPHE',
  Comma: 'KEY_COMMA',
  Period: 'KEY_DOT',
  Slash: 'KEY_SLASH',
  // Functional & modifiers
  Escape: 'KEY_ESC',
  Backspace: 'KEY_BACKSPACE',
  Tab: 'KEY_TAB',
  Enter: 'KEY_ENTER',
  Space: 'KEY_SPACE',
  CapsLock: 'KEY_CAPSLOCK',
  ControlLeft: 'KEY_LEFTCTRL',
  ControlRight: 'KEY_RIGHTCTRL',
  ShiftLeft: 'KEY_LEFTSHIFT',
  ShiftRight: 'KEY_RIGHTSHIFT',
  AltLeft: 'KEY_LEFTALT',
  AltRight: 'KEY_RIGHTALT',
  MetaLeft: 'KEY_LEFTMETA',
  MetaRight: 'KEY_RIGHTMETA',
  ContextMenu: 'KEY_COMPOSE',
  // Function keys
  ...Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`F${i + 1}`, `KEY_F${i + 1}`])),
  // System
  PrintScreen: 'KEY_SYSRQ',
  ScrollLock: 'KEY_SCROLLLOCK',
  Pause: 'KEY_PAUSE',
  // Navigation & arrows
  Insert: 'KEY_INSERT',
  Home: 'KEY_HOME',
  PageUp: 'KEY_PAGEUP',
  Delete: 'KEY_DELETE',
  End: 'KEY_END',
  PageDown: 'KEY_PAGEDOWN',
  ArrowUp: 'KEY_UP',
  ArrowDown: 'KEY_DOWN',
  ArrowLeft: 'KEY_LEFT',
  ArrowRight: 'KEY_RIGHT',
  // Numpad
  NumLock: 'KEY_NUMLOCK',
  NumpadDivide: 'KEY_KPSLASH',
  NumpadMultiply: 'KEY_KPASTERISK',
  NumpadSubtract: 'KEY_KPMINUS',
  NumpadAdd: 'KEY_KPPLUS',
  NumpadEnter: 'KEY_KPENTER',
  NumpadDecimal: 'KEY_KPDOT',
  ...Object.fromEntries('0123456789'.split('').map((d) => [`Numpad${d}`, `KEY_KP${d}`])),
  // International & IME
  IntlBackslash: 'KEY_102ND',
  IntlRo: 'KEY_RO',
  IntlYen: 'KEY_YEN',
  KanaMode: 'KEY_KATAKANAHIRAGANA',
  Convert: 'KEY_HENKAN',
  NonConvert: 'KEY_MUHENKAN',
  // Media, volume, browser, launch
  AudioVolumeMute: 'KEY_MUTE',
  AudioVolumeDown: 'KEY_VOLUMEDOWN',
  AudioVolumeUp: 'KEY_VOLUMEUP',
  MediaTrackNext: 'KEY_NEXTSONG',
  MediaTrackPrevious: 'KEY_PREVIOUSSONG',
  MediaStop: 'KEY_STOPCD',
  MediaPlayPause: 'KEY_PLAYPAUSE',
  MediaSelect: 'KEY_CONFIG',
  LaunchMail: 'KEY_MAIL',
  LaunchApp1: 'KEY_COMPUTER',
  LaunchApp2: 'KEY_CALC',
  BrowserSearch: 'KEY_SEARCH',
  BrowserHome: 'KEY_HOMEPAGE',
  BrowserBack: 'KEY_BACK',
  BrowserForward: 'KEY_FORWARD',
  BrowserStop: 'KEY_STOP',
  BrowserRefresh: 'KEY_REFRESH',
  BrowserFavorites: 'KEY_BOOKMARKS',
};

function testKeymap() {
  const header = parseHeader();
  const codes = Object.keys(KEYS);
  const expectedCodes = Object.keys(EVDEV_NAME);

  assert.equal(codes.length, 140, `expected 140 keys, got ${codes.length}`);
  assert.deepEqual(codes.slice().sort(), expectedCodes.slice().sort(), 'key set matches expected table');

  const seenEvdev = new Set();
  const seenScanExt = new Set();

  for (const code of codes) {
    const entry = KEYS[code];
    assert.equal(typeof entry.evdev, 'number', `${code}: evdev must be number`);
    assert.equal(typeof entry.scan, 'number', `${code}: scan must be number`);
    assert.equal(typeof entry.ext, 'boolean', `${code}: ext must be boolean`);
    assert.ok(entry.scan > 0 && entry.scan <= 0x7f, `${code}: scan out of Set-1 make range`);

    const headerKey = EVDEV_NAME[code];
    if (header) assert.ok(header.has(headerKey), `${code}: header missing ${headerKey}`);
    if (header) assert.equal(entry.evdev, header.get(headerKey), `${code}: evdev mismatch with ${headerKey}`);

    assert.ok(!seenEvdev.has(entry.evdev), `duplicate evdev ${entry.evdev} on ${code}`);
    seenEvdev.add(entry.evdev);

    const scanKey = `${entry.ext ? 'E0:' : ''}${entry.scan.toString(16)}`;
    assert.ok(!seenScanExt.has(scanKey), `duplicate (scan, ext) ${scanKey} on ${code}`);
    seenScanExt.add(scanKey);
  }

  // Spot checks: letters, digits, arrows, modifiers, numpad, extras
  assert.deepEqual(KEYS.KeyA, { evdev: 30, scan: 0x1e, ext: false });
  assert.deepEqual(KEYS.KeyZ, { evdev: 44, scan: 0x2c, ext: false });
  assert.deepEqual(KEYS.KeyQ, { evdev: 16, scan: 0x10, ext: false });
  assert.deepEqual(KEYS.KeyM, { evdev: 50, scan: 0x32, ext: false });
  assert.deepEqual(KEYS.Digit1, { evdev: 2, scan: 0x02, ext: false });
  assert.deepEqual(KEYS.Digit0, { evdev: 11, scan: 0x0b, ext: false });
  assert.deepEqual(KEYS.ArrowUp, { evdev: 103, scan: 0x48, ext: true });
  assert.deepEqual(KEYS.ArrowDown, { evdev: 108, scan: 0x50, ext: true });
  assert.deepEqual(KEYS.ArrowLeft, { evdev: 105, scan: 0x4b, ext: true });
  assert.deepEqual(KEYS.ArrowRight, { evdev: 106, scan: 0x4d, ext: true });
  assert.deepEqual(KEYS.ShiftLeft, { evdev: 42, scan: 0x2a, ext: false });
  assert.deepEqual(KEYS.ShiftRight, { evdev: 54, scan: 0x36, ext: false });
  assert.deepEqual(KEYS.ControlLeft, { evdev: 29, scan: 0x1d, ext: false });
  assert.deepEqual(KEYS.ControlRight, { evdev: 97, scan: 0x1d, ext: true });
  assert.deepEqual(KEYS.AltLeft, { evdev: 56, scan: 0x38, ext: false });
  assert.deepEqual(KEYS.AltRight, { evdev: 100, scan: 0x38, ext: true });
  assert.deepEqual(KEYS.MetaLeft, { evdev: 125, scan: 0x5b, ext: true });
  assert.deepEqual(KEYS.MetaRight, { evdev: 126, scan: 0x5c, ext: true });
  assert.deepEqual(KEYS.NumpadEnter, { evdev: 96, scan: 0x1c, ext: true });
  assert.deepEqual(KEYS.NumpadDivide, { evdev: 98, scan: 0x35, ext: true });
  assert.deepEqual(KEYS.IntlBackslash, { evdev: 86, scan: 0x56, ext: false });
  assert.deepEqual(KEYS.IntlRo, { evdev: 89, scan: 0x73, ext: false });
  assert.deepEqual(KEYS.IntlYen, { evdev: 124, scan: 0x7d, ext: false });
  assert.deepEqual(KEYS.F13, { evdev: 183, scan: 0x64, ext: false });
  assert.deepEqual(KEYS.F24, { evdev: 194, scan: 0x76, ext: false });
  assert.deepEqual(KEYS.AudioVolumeMute, { evdev: 113, scan: 0x20, ext: true });
  assert.deepEqual(KEYS.BrowserBack, { evdev: 158, scan: 0x6a, ext: true });
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskbridge-t202-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assertNoParts(dir) {
  const parts = fs.readdirSync(dir).filter((f) => f.endsWith('.part'));
  assert.deepEqual(parts, [], `expected no leftover .part files, found: ${parts.join(', ')}`);
}

function testReceiver() {
  // Basic multi-chunk transfer, .part exists while in flight, renamed on end
  withTempDir((dir) => {
    const r = new Receiver(dir, { maxBytes: 1024 });
    const data = Buffer.from('hello world!');
    r.begin({ id: 't1', name: 'greeting.txt', size: data.length });
    assert.ok(fs.existsSync(path.join(dir, 'greeting.txt.part')), '.part created on begin');
    assert.ok(!fs.existsSync(path.join(dir, 'greeting.txt')), 'final file absent before end');
    r.chunk('t1', data.subarray(0, 5));
    r.chunk('t1', data.subarray(5));
    const finalPath = r.end('t1');
    assert.equal(finalPath, path.join(fs.realpathSync(dir), 'greeting.txt'));
    assert.deepEqual(fs.readFileSync(finalPath), data);
    assertNoParts(dir);
  });

  // Zero-byte file transfer
  withTempDir((dir) => {
    const r = new Receiver(dir, { maxBytes: 0 });
    r.begin({ id: 'empty', name: 'empty.txt', size: 0 });
    const finalPath = r.end('empty');
    assert.equal(path.basename(finalPath), 'empty.txt');
    assert.equal(fs.readFileSync(finalPath).length, 0);
    assertNoParts(dir);
  });

  // Never overwrite: a.txt -> a (1).txt -> a (2).txt
  withTempDir((dir) => {
    const r = new Receiver(dir, { maxBytes: 1024 });
    const names = [];
    for (let i = 0; i < 3; i += 1) {
      const buf = Buffer.from(`v${i}`);
      r.begin({ id: `dup${i}`, name: 'a.txt', size: buf.length });
      r.chunk(`dup${i}`, buf);
      names.push(path.basename(r.end(`dup${i}`)));
    }
    assert.deepEqual(names, ['a.txt', 'a (1).txt', 'a (2).txt']);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'v0');
    assert.equal(fs.readFileSync(path.join(dir, 'a (1).txt'), 'utf8'), 'v1');
    assert.equal(fs.readFileSync(path.join(dir, 'a (2).txt'), 'utf8'), 'v2');
    assertNoParts(dir);
  });

  // Hostile filenames stay inside dir and obey sanitization rules
  withTempDir((dir) => {
    const r = new Receiver(dir, { maxBytes: 1024 });
    const cases = [
      ['../../etc/passwd', 'passwd'],
      ['C:\\Windows\\System32\\cmd.exe', 'cmd.exe'],
      ['..\\..\\evil.txt', 'evil.txt'],
      ['foo/bar\\baz.bin', 'baz.bin'],
      ['bad\x00\x01\x1f\x7fname.txt', 'badname.txt'],
      ['CON', '_CON'],
      ['nul.txt', '_nul.txt'],
      ['COM1.log', '_COM1.log'],
      ['LPT9', '_LPT9'],
      ['CON .txt', '_CON .txt'],
      ['...hidden.txt...   ', 'hidden.txt'],
      ['   ...   ', 'file'],
      ['../../', 'file'],
      ['', 'file'],
    ];
    cases.forEach(([raw, expected], idx) => {
      withTempDir((caseDir) => {
        const cr = new Receiver(caseDir, { maxBytes: 1024 });
        const id = `h${idx}`;
        cr.begin({ id, name: raw, size: 1 });
        cr.chunk(id, Buffer.from('x'));
        const out = cr.end(id);
        assert.equal(path.dirname(out), fs.realpathSync(caseDir), `escaped dir for ${JSON.stringify(raw)}`);
        assert.equal(path.basename(out), expected, `bad sanitization for ${JSON.stringify(raw)}`);
        assertNoParts(caseDir);
      });
    });
  });

  // 180-char cap (preserving extension when present)
  withTempDir((dir) => {
    const r = new Receiver(dir, { maxBytes: 1024 });
    const longWithExt = 'a'.repeat(220) + '.txt';
    r.begin({ id: 'l1', name: longWithExt, size: 0 });
    const out1 = path.basename(r.end('l1'));
    assert.equal(out1.length, 180);
    assert.ok(out1.endsWith('.txt'), 'preserves extension');

    const longNoExt = 'b'.repeat(250);
    r.begin({ id: 'l2', name: longNoExt, size: 0 });
    const out2 = path.basename(r.end('l2'));
    assert.equal(out2.length, 180);

    // Collision on a 180-char name stays within 180 chars
    r.begin({ id: 'l3', name: longWithExt, size: 0 });
    const out3 = path.basename(r.end('l3'));
    assert.ok(out3.length <= 180, `collision name too long: ${out3.length}`);
    assert.ok(out3.endsWith(' (1).txt'));
    assertNoParts(dir);
  });

  // Error cases: every failure deletes its .part
  withTempDir((dir) => {
    const r = new Receiver(dir, { maxBytes: 10 });

    // size < 0 and size > maxBytes
    assert.throws(() => r.begin({ id: 'neg', name: 'a.txt', size: -1 }), RangeError);
    assert.throws(() => r.begin({ id: 'big', name: 'a.txt', size: 11 }), RangeError);
    assert.throws(() => r.begin({ id: 'nan', name: 'a.txt', size: NaN }), RangeError);
    assert.throws(() => r.begin({ id: 'flt', name: 'a.txt', size: 1.5 }), RangeError);
    assertNoParts(dir);

    // More bytes than announced deletes .part and removes transfer
    r.begin({ id: 'over', name: 'over.txt', size: 4 });
    r.chunk('over', Buffer.from('123'));
    assert.throws(() => r.chunk('over', Buffer.from('45')), /exceeded/);
    assertNoParts(dir);
    assert.throws(() => r.end('over'), /Unknown/);

    // End with fewer bytes deletes .part and removes transfer
    r.begin({ id: 'short', name: 'short.txt', size: 5 });
    r.chunk('short', Buffer.from('12'));
    assert.throws(() => r.end('short'), /incomplete/);
    assertNoParts(dir);
    assert.throws(() => r.chunk('short', Buffer.from('3')), /Unknown/);

    // Non-Buffer chunk deletes .part
    r.begin({ id: 'badbuf', name: 'badbuf.txt', size: 4 });
    assert.throws(() => r.chunk('badbuf', 'not-a-buffer'), TypeError);
    assertNoParts(dir);

    // Duplicate id rejected without harming existing transfer
    r.begin({ id: 'dup', name: 'dup.txt', size: 2 });
    assert.throws(() => r.begin({ id: 'dup', name: 'other.txt', size: 2 }), /Duplicate/);
    r.chunk('dup', Buffer.from('ok'));
    assert.equal(path.basename(r.end('dup')), 'dup.txt');
    assertNoParts(dir);

    // Unknown ids rejected
    assert.throws(() => r.chunk('missing', Buffer.from('x')), /Unknown/);
    assert.throws(() => r.end('missing'), /Unknown/);
    assert.throws(() => r.cancel('missing'), /Unknown/);
  });

  // Concurrent same-name transfers get distinct .part and final files
  withTempDir((dir) => {
    const r = new Receiver(dir, { maxBytes: 1024 });
    r.begin({ id: 'c1', name: 'same.txt', size: 3 });
    r.begin({ id: 'c2', name: 'same.txt', size: 3 });
    r.chunk('c1', Buffer.from('one'));
    r.chunk('c2', Buffer.from('two'));
    const p1 = r.end('c1');
    const p2 = r.end('c2');
    assert.notEqual(p1, p2);
    assert.equal(fs.readFileSync(p1, 'utf8'), 'one');
    assert.equal(fs.readFileSync(p2, 'utf8'), 'two');
    assertNoParts(dir);
  });

  // cancel() and cancelAll() remove all .part files
  withTempDir((dir) => {
    const r = new Receiver(dir, { maxBytes: 1024 });
    r.begin({ id: 'x1', name: 'x1.txt', size: 10 });
    r.begin({ id: 'x2', name: 'x2.txt', size: 10 });
    r.begin({ id: 'x3', name: 'x3.txt', size: 10 });
    r.cancel('x1');
    assert.ok(!fs.existsSync(path.join(dir, 'x1.txt.part')));
    assert.ok(fs.existsSync(path.join(dir, 'x2.txt.part')));
    r.cancelAll();
    assertNoParts(dir);
    assert.throws(() => r.end('x2'), /Unknown/);
    assert.throws(() => r.end('x3'), /Unknown/);
  });
}

testKeymap();
testReceiver();
console.log('OK: keymap (140 keys) and Receiver tests passed.');
