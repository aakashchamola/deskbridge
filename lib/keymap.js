'use strict';

// W3C KeyboardEvent.code -> { evdev, scan, ext }.
// evdev: Linux /usr/include/linux/input-event-codes.h (KEY_* constants).
// scan/ext: Windows PS/2 Set-1 scancode; ext=true means E0 prefix (KEYEVENTF_EXTENDEDKEY).
const KEYS = {
  // Letters
  KeyA: { evdev: 30, scan: 0x1e, ext: false },
  KeyB: { evdev: 48, scan: 0x30, ext: false },
  KeyC: { evdev: 46, scan: 0x2e, ext: false },
  KeyD: { evdev: 32, scan: 0x20, ext: false },
  KeyE: { evdev: 18, scan: 0x12, ext: false },
  KeyF: { evdev: 33, scan: 0x21, ext: false },
  KeyG: { evdev: 34, scan: 0x22, ext: false },
  KeyH: { evdev: 35, scan: 0x23, ext: false },
  KeyI: { evdev: 23, scan: 0x17, ext: false },
  KeyJ: { evdev: 36, scan: 0x24, ext: false },
  KeyK: { evdev: 37, scan: 0x25, ext: false },
  KeyL: { evdev: 38, scan: 0x26, ext: false },
  KeyM: { evdev: 50, scan: 0x32, ext: false },
  KeyN: { evdev: 49, scan: 0x31, ext: false },
  KeyO: { evdev: 24, scan: 0x18, ext: false },
  KeyP: { evdev: 25, scan: 0x19, ext: false },
  KeyQ: { evdev: 16, scan: 0x10, ext: false },
  KeyR: { evdev: 19, scan: 0x13, ext: false },
  KeyS: { evdev: 31, scan: 0x1f, ext: false },
  KeyT: { evdev: 20, scan: 0x14, ext: false },
  KeyU: { evdev: 22, scan: 0x16, ext: false },
  KeyV: { evdev: 47, scan: 0x2f, ext: false },
  KeyW: { evdev: 17, scan: 0x11, ext: false },
  KeyX: { evdev: 45, scan: 0x2d, ext: false },
  KeyY: { evdev: 21, scan: 0x15, ext: false },
  KeyZ: { evdev: 44, scan: 0x2c, ext: false },

  // Digits
  Digit1: { evdev: 2, scan: 0x02, ext: false },
  Digit2: { evdev: 3, scan: 0x03, ext: false },
  Digit3: { evdev: 4, scan: 0x04, ext: false },
  Digit4: { evdev: 5, scan: 0x05, ext: false },
  Digit5: { evdev: 6, scan: 0x06, ext: false },
  Digit6: { evdev: 7, scan: 0x07, ext: false },
  Digit7: { evdev: 8, scan: 0x08, ext: false },
  Digit8: { evdev: 9, scan: 0x09, ext: false },
  Digit9: { evdev: 10, scan: 0x0a, ext: false },
  Digit0: { evdev: 11, scan: 0x0b, ext: false },

  // Punctuation and symbols
  Backquote: { evdev: 41, scan: 0x29, ext: false },
  Minus: { evdev: 12, scan: 0x0c, ext: false },
  Equal: { evdev: 13, scan: 0x0d, ext: false },
  BracketLeft: { evdev: 26, scan: 0x1a, ext: false },
  BracketRight: { evdev: 27, scan: 0x1b, ext: false },
  Backslash: { evdev: 43, scan: 0x2b, ext: false },
  Semicolon: { evdev: 39, scan: 0x27, ext: false },
  Quote: { evdev: 40, scan: 0x28, ext: false },
  Comma: { evdev: 51, scan: 0x33, ext: false },
  Period: { evdev: 52, scan: 0x34, ext: false },
  Slash: { evdev: 53, scan: 0x35, ext: false },

  // Main functional and modifier keys
  Escape: { evdev: 1, scan: 0x01, ext: false },
  Backspace: { evdev: 14, scan: 0x0e, ext: false },
  Tab: { evdev: 15, scan: 0x0f, ext: false },
  Enter: { evdev: 28, scan: 0x1c, ext: false },
  Space: { evdev: 57, scan: 0x39, ext: false },
  CapsLock: { evdev: 58, scan: 0x3a, ext: false },
  ControlLeft: { evdev: 29, scan: 0x1d, ext: false },
  ControlRight: { evdev: 97, scan: 0x1d, ext: true },
  ShiftLeft: { evdev: 42, scan: 0x2a, ext: false },
  ShiftRight: { evdev: 54, scan: 0x36, ext: false },
  AltLeft: { evdev: 56, scan: 0x38, ext: false },
  AltRight: { evdev: 100, scan: 0x38, ext: true },
  MetaLeft: { evdev: 125, scan: 0x5b, ext: true },
  MetaRight: { evdev: 126, scan: 0x5c, ext: true },
  ContextMenu: { evdev: 127, scan: 0x5d, ext: true },

  // Function keys F1-F24
  F1: { evdev: 59, scan: 0x3b, ext: false },
  F2: { evdev: 60, scan: 0x3c, ext: false },
  F3: { evdev: 61, scan: 0x3d, ext: false },
  F4: { evdev: 62, scan: 0x3e, ext: false },
  F5: { evdev: 63, scan: 0x3f, ext: false },
  F6: { evdev: 64, scan: 0x40, ext: false },
  F7: { evdev: 65, scan: 0x41, ext: false },
  F8: { evdev: 66, scan: 0x42, ext: false },
  F9: { evdev: 67, scan: 0x43, ext: false },
  F10: { evdev: 68, scan: 0x44, ext: false },
  F11: { evdev: 87, scan: 0x57, ext: false },
  F12: { evdev: 88, scan: 0x58, ext: false },
  F13: { evdev: 183, scan: 0x64, ext: false },
  F14: { evdev: 184, scan: 0x65, ext: false },
  F15: { evdev: 185, scan: 0x66, ext: false },
  F16: { evdev: 186, scan: 0x67, ext: false },
  F17: { evdev: 187, scan: 0x68, ext: false },
  F18: { evdev: 188, scan: 0x69, ext: false },
  F19: { evdev: 189, scan: 0x6a, ext: false },
  F20: { evdev: 190, scan: 0x6b, ext: false },
  F21: { evdev: 191, scan: 0x6c, ext: false },
  F22: { evdev: 192, scan: 0x6d, ext: false },
  F23: { evdev: 193, scan: 0x6e, ext: false },
  F24: { evdev: 194, scan: 0x76, ext: false },

  // System keys (Pause uses 0x45 non-ext vs NumLock 0x45 ext, matching Win32/Chromium;
  // raw PS/2 hardware sends E1 1D 45 for Pause).
  PrintScreen: { evdev: 99, scan: 0x37, ext: true },
  ScrollLock: { evdev: 70, scan: 0x46, ext: false },
  Pause: { evdev: 119, scan: 0x45, ext: false },

  // Navigation cluster
  Insert: { evdev: 110, scan: 0x52, ext: true },
  Home: { evdev: 102, scan: 0x47, ext: true },
  PageUp: { evdev: 104, scan: 0x49, ext: true },
  Delete: { evdev: 111, scan: 0x53, ext: true },
  End: { evdev: 107, scan: 0x4f, ext: true },
  PageDown: { evdev: 109, scan: 0x51, ext: true },

  // Arrow keys
  ArrowUp: { evdev: 103, scan: 0x48, ext: true },
  ArrowDown: { evdev: 108, scan: 0x50, ext: true },
  ArrowLeft: { evdev: 105, scan: 0x4b, ext: true },
  ArrowRight: { evdev: 106, scan: 0x4d, ext: true },

  // Numpad
  NumLock: { evdev: 69, scan: 0x45, ext: true },
  NumpadDivide: { evdev: 98, scan: 0x35, ext: true },
  NumpadMultiply: { evdev: 55, scan: 0x37, ext: false },
  NumpadSubtract: { evdev: 74, scan: 0x4a, ext: false },
  NumpadAdd: { evdev: 78, scan: 0x4e, ext: false },
  NumpadEnter: { evdev: 96, scan: 0x1c, ext: true },
  Numpad7: { evdev: 71, scan: 0x47, ext: false },
  Numpad8: { evdev: 72, scan: 0x48, ext: false },
  Numpad9: { evdev: 73, scan: 0x49, ext: false },
  Numpad4: { evdev: 75, scan: 0x4b, ext: false },
  Numpad5: { evdev: 76, scan: 0x4c, ext: false },
  Numpad6: { evdev: 77, scan: 0x4d, ext: false },
  Numpad1: { evdev: 79, scan: 0x4f, ext: false },
  Numpad2: { evdev: 80, scan: 0x50, ext: false },
  Numpad3: { evdev: 81, scan: 0x51, ext: false },
  Numpad0: { evdev: 82, scan: 0x52, ext: false },
  NumpadDecimal: { evdev: 83, scan: 0x53, ext: false },

  // International and IME keys
  IntlBackslash: { evdev: 86, scan: 0x56, ext: false },
  IntlRo: { evdev: 89, scan: 0x73, ext: false },
  IntlYen: { evdev: 124, scan: 0x7d, ext: false },
  KanaMode: { evdev: 93, scan: 0x70, ext: false },
  Convert: { evdev: 92, scan: 0x79, ext: false },
  NonConvert: { evdev: 94, scan: 0x7b, ext: false },

  // Media, volume, browser, and app launch keys
  AudioVolumeMute: { evdev: 113, scan: 0x20, ext: true },
  AudioVolumeDown: { evdev: 114, scan: 0x2e, ext: true },
  AudioVolumeUp: { evdev: 115, scan: 0x30, ext: true },
  MediaTrackNext: { evdev: 163, scan: 0x19, ext: true },
  MediaTrackPrevious: { evdev: 165, scan: 0x10, ext: true },
  MediaStop: { evdev: 166, scan: 0x24, ext: true },
  MediaPlayPause: { evdev: 164, scan: 0x22, ext: true },
  MediaSelect: { evdev: 171, scan: 0x6d, ext: true },
  LaunchMail: { evdev: 155, scan: 0x6c, ext: true },
  LaunchApp1: { evdev: 157, scan: 0x6b, ext: true },
  LaunchApp2: { evdev: 140, scan: 0x21, ext: true },
  BrowserSearch: { evdev: 217, scan: 0x65, ext: true },
  BrowserHome: { evdev: 172, scan: 0x32, ext: true },
  BrowserBack: { evdev: 158, scan: 0x6a, ext: true },
  BrowserForward: { evdev: 159, scan: 0x69, ext: true },
  BrowserStop: { evdev: 128, scan: 0x68, ext: true },
  BrowserRefresh: { evdev: 173, scan: 0x67, ext: true },
  BrowserFavorites: { evdev: 156, scan: 0x66, ext: true },
};

for (const entry of Object.values(KEYS)) {
  Object.freeze(entry);
}
Object.freeze(KEYS);

module.exports = { KEYS };
