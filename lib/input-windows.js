'use strict';
// Mouse and keyboard on Windows: SendInput, called straight from the host window.
// Windows ignores it for programs running as administrator unless DeskBridge is too.
const koffi = require('koffi');
const { KEYS } = require('./keymap');

const user32 = koffi.load('user32.dll');
const MOUSEINPUT = koffi.struct('MOUSEINPUT', { dx: 'int32', dy: 'int32', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr' });
const KEYBDINPUT = koffi.struct('KEYBDINPUT', { wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr' });
const INPUT = koffi.struct('INPUT', { type: 'uint32', u: koffi.union('INPUT_U', { mi: MOUSEINPUT, ki: KEYBDINPUT }) });
const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });
const CURSORINFO = koffi.struct('CURSORINFO', { cbSize: 'uint32', flags: 'uint32', hCursor: 'intptr', ptScreenPos: POINT });
const SendInput = user32.func('uint32 __stdcall SendInput(uint32 cInputs, INPUT *pInputs, int cbSize)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int nIndex)');
const GetCursorInfo = user32.func('int __stdcall GetCursorInfo(_Inout_ CURSORINFO *pci)');
const LoadCursorW = user32.func('intptr __stdcall LoadCursorW(intptr hInstance, intptr lpCursorName)');

const MOVE = 0x0001, ABSOLUTE = 0x8000, VIRTUALDESK = 0x4000, WHEEL = 0x0800, HWHEEL = 0x1000;
// DOM button -> [down flag, up flag, mouseData]
const BUTTONS = [[0x0002, 0x0004, 0], [0x0020, 0x0040, 0], [0x0008, 0x0010, 0], [0x0080, 0x0100, 1], [0x0080, 0x0100, 2]];
const EXTENDED = 0x0001, KEYUP = 0x0002, SCANCODE = 0x0008;
const BY_NAME = { Pause: 0x13, NumLock: 0x90 }; // their scancodes are ambiguous, so use virtual keys
const CURSORS = { 32512: 'default', 32513: 'text', 32514: 'wait', 32515: 'crosshair', 32642: 'nwse-resize', 32643: 'nesw-resize', 32644: 'ew-resize', 32645: 'ns-resize', 32646: 'move', 32648: 'not-allowed', 32649: 'pointer', 32650: 'progress' };

class WindowsInput {
  constructor() {
    this.area = null; // the shared screen in physical pixels: {x, y, width, height}
    this.rest = { x: 0, y: 0 }; // wheel fractions not sent yet
    this.shapes = new Map(Object.entries(CURSORS).map(([id, css]) => [String(LoadCursorW(0, Number(id))), css]));
  }

  setArea(area) { this.area = area; }

  _mouse(dwFlags, dx = 0, dy = 0, mouseData = 0) {
    SendInput(1, [{ type: 0, u: { mi: { dx, dy, mouseData: mouseData >>> 0, dwFlags, time: 0, dwExtraInfo: 0 } } }], koffi.sizeof(INPUT));
  }

  move(x, y) {
    if (!this.area) return;
    const vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    const px = this.area.x + Math.round(x * (this.area.width - 1));
    const py = this.area.y + Math.round(y * (this.area.height - 1));
    // Aim at the middle of the pixel in the 0..65535 grid that spans all screens.
    this._mouse(MOVE | ABSOLUTE | VIRTUALDESK, Math.floor(((px - vx + 0.5) * 65536) / vw), Math.floor(((py - vy + 0.5) * 65536) / vh));
  }

  button(b, down) {
    const [dn, up, data] = BUTTONS[b];
    this._mouse(down ? dn : up, 0, 0, data);
  }

  wheel(dx, dy) {
    this.rest.x += dx; this.rest.y -= dy;
    const x = Math.trunc(this.rest.x), y = Math.trunc(this.rest.y);
    this.rest.x -= x; this.rest.y -= y;
    if (y) this._mouse(WHEEL, 0, 0, y);
    if (x) this._mouse(HWHEEL, 0, 0, x);
  }

  key(code, down) {
    const k = KEYS[code];
    const ki = BY_NAME[code]
      ? { wVk: BY_NAME[code], wScan: 0, dwFlags: down ? 0 : KEYUP }
      : { wVk: 0, wScan: k.scan, dwFlags: SCANCODE | (k.ext ? EXTENDED : 0) | (down ? 0 : KEYUP) };
    SendInput(1, [{ type: 1, u: { ki: { ...ki, time: 0, dwExtraInfo: 0 } } }], koffi.sizeof(INPUT));
  }

  // The pointer's current look as a CSS cursor, so the viewer can draw the same one.
  cursor() {
    const ci = { cbSize: koffi.sizeof(CURSORINFO), flags: 0, hCursor: 0, ptScreenPos: { x: 0, y: 0 } };
    if (!GetCursorInfo(ci)) return 'default';
    if (!(ci.flags & 1)) return 'none';
    return this.shapes.get(String(ci.hCursor)) || 'default';
  }
}

module.exports = { WindowsInput };
