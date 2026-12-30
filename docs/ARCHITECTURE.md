# DeskBridge architecture

How DeskBridge works, what crosses the network, and where the code lives.
Read this before changing `lib/nearby.js`, `lib/portal.py`, `renderer/host.js`,
or `renderer/viewer.js`.

## Windows and processes

One Electron app runs on both PCs. It uses three renderer windows plus the main
process:

```
┌──────────────────────── Host PC (used) ───────────────────────┐
│  main.js                               renderer/host.js       │
│  Nearby (UDP/TCP :47811) ◄── IPC ───►  (hidden window, Node)  │
│  settings/desktop JSON                 capture + input + RTC  │
└───────────▲──────────────────────────────────────▲────────────┘
            │ WS :47811 (signaling, encrypted)     │ WebRTC (LAN only)
┌───────────▼──────────────────────────────────────▼────────────┐
│  main.js                               renderer/viewer.js     │
│  Nearby (UDP/TCP :47811) ◄── IPC ───►  (one window per PC)    │
│  home window (renderer/home.js)        video, audio, input UI │
└─────────────────────── Viewer PC (yours) ─────────────────────┘
```

| Process / window | File | Role |
|---|---|---|
| **main** | `main.js` | Tray (`lib/background.js`), autostart, clipboard IPC, `displayMedia` handler, `Nearby` link, JSON store. Never sees video frames or audio samples. |
| **home** | `renderer/home.*` | Device list, connection requests, settings, Linux permission setup, log viewer. Context-isolated via `preload.js`. |
| **viewer** | `renderer/viewer.*` | One window per remote PC (compact window for sound-only). Plays screen/sound, sends mouse/keys/clipboard/files/mic/sound. Context-isolated via `preload.js`. |
| **host** | `renderer/host.*` | Hidden window, created while someone uses this PC. Captures screen/sound/mic, feeds WebRTC, applies remote input, receives files. Only page with `nodeIntegration: true`, `contextIsolation: false`, `sandbox: false` so frames and input stay in one process without IPC. |

`preload.js` exposes `window.db`. `main.js` checks `e.sender` so a viewer cannot
call `home` actions and only the host window can call `host` actions.
`background.js` keeps the app alive in the tray when Home is closed; `--quit`
or the tray/window Quit button exits.

## Path of a picture

- **Linux (Wayland and X11):**
  `host.js` spawns `lib/portal.py` via `lib/input-linux.js` (unpacked from
  `app.asar` when installed). `portal.py` uses `xdg-desktop-portal`
  (`RemoteDesktop` + `ScreenCast` + `Clipboard`) and gets a PipeWire fd from
  `OpenPipeWireRemote`.
  GStreamer runs:
  `pipewiresrc` -> `video/x-raw` -> leaky `queue` (`max-size-buffers=1`) ->
  `videoconvertscale` -> `I420` `appsink` (`sync=false`, `drop=true`).
  Frames go over stdout as `[type u8][length u32 LE][payload]` with type `'V'`
  and payload `[w u16][h u16][I420 pixels]`. A `Semaphore(2)` pauses capture
  until `input-linux.js` replies `{op:'ack'}`.
  `host.js` wraps each frame in a `VideoFrame` and writes it to a
  `MediaStreamTrackGenerator` video track fed into WebRTC.
- **Windows:**
  `host.js` sets `captureNext` to the screen index, then calls
  `getDisplayMedia` (`cursor: 'never'`, max 60 fps, optional max height).
  `main.js` answers with `desktopCapturer.getSources({types:['screen']})`.
- **Both platforms:**
  `contentHint` is `'detail'`. On a still screen, `host.js` repeats `lastFrame`
  (8 times at 80 ms, then every 1 s) so the encoder sharpens it and new guests
  are never left blank.

## Path of a click and pointer move

- Pointer moves go on the `move` data channel (`ordered: false`,
  `maxRetransmits: 0`, id `2`). `viewer.js` reads `pointerrawupdate`, throttles
  to ~4 ms, and sends a 6-byte `Uint16Array([seq, x, y])` (coordinates mapped to
  `0..65535`).
- `host.js` drops out-of-order moves using 16-bit wraparound comparison:
  `((seq - this.seq) & 0xffff) > 0x7fff`.
- Clicks (`t:'b'`) go on the reliable `ctl` channel (id `1`) with `{b, d, n, x, y}`.
  `host.js` moves the pointer to `(x, y)` and updates `this.seq` before pressing
  or releasing the button.
- **Windows input** (`lib/input-windows.js`): calls `user32.dll` `SendInput`
  through `koffi`, mapping coordinates onto the `0..65535` virtual desktop grid.
  It also polls `GetCursorInfo` every 50 ms so the viewer mirrors the cursor shape.
- **Linux input** (`lib/portal.py`): the portal handles D-Bus calls on several
  threads, so two calls in flight can swap and a click could land where the
  pointer used to be. `Portal.notify()` sends one call at a time, waits for
  `input_done` before sending the next, and replaces queued motion events with
  only the newest position.
- Keys use W3C `KeyboardEvent.code` mapped via `lib/keymap.js` to Linux `evdev`
  codes or Windows Set-1 scancodes (`ext` for E0 keys; `Pause` uses `VK_PAUSE`).

## Sound and echo

- System audio uses `getDisplayMedia({video: true, audio: ...})`. `main.js`
  supplies a blank offscreen page for the required video track (stopped right
  away) and `audio: 'loopbackWithoutChrome'`. On Linux, `main.js` also enables
  `PulseaudioLoopbackForScreenShare`.
- On Linux, loopback capture still includes what guests play on this PC. When
  any guest reports `playing: true` (`guestMic` or `guestSound` active),
  `host.js` restarts capture with `echoCancellation: true`; otherwise it stays
  off so music is untouched.
- Microphones (`hostMic`, `guestMic`) use `getUserMedia` with echo cancellation,
  noise suppression, and auto gain control on.

## Fixed WebRTC lines

`renderer/rtc.js` defines a fixed layout created upfront on every connection so
changing screens, mics, or audio never renegotiates:

- Media transceivers (`LINES`): `screen`, `sound`, `hostMic` (host sendonly),
  `guestMic`, `guestSound` (viewer sendonly). Each uses its own `MediaStream` so
  sound never waits for video. `replaceTrack()` attaches or clears tracks.
- Data channels (`CHANNELS`): `ctl` (id `1`, reliable), `move` (id `2`,
  unordered, `maxRetransmits: 0`), `file` (id `3`, reliable).
- `iceServers` is `[]` (local network only), and `WebRtcHideLocalIpsWithMdns`
  is disabled so peers use real LAN addresses.
- `tuneSdp()` sets Opus to `minptime=10`, FEC, stereo, `maxaveragebitrate=256000`,
  `cbr=0`, `usedtx=0`, and `a=ptime:10`. For video codecs it appends
  `x-google-start-bitrate=12000;x-google-min-bitrate=1500;x-google-max-bitrate=50000`.
- Default video codec order: `['VP8', 'H264']` on Linux, `['H264', 'VP8']` on Windows.
- `host.js` sets sender limits once connected: screen up to 40 Mbps / 90 fps
  (`balanced` degradation), sound 256 kbps, hostMic 64 kbps.

## Discovery, handshake, and permission levels

Implemented in `lib/nearby.js` and `lib/channel.js`:

- **Discovery:** UDP broadcast on port `47811` every 2 s with
  `{db: 1, id, name, port}` (expires after 9 s; `bye: true` on stop/hide).
  Beacons are untrusted hints. TCP WebSocket server listens on port `47811`
  (or a free port if taken) and refuses requests with an `Origin` header or
  while `visible` is false.
- **Identity:** Ed25519 key in `identity.json` (mode `0600`). Device id is the
  first 32 hex chars of SHA-256 of the canonical SPKI public key.
- **Handshake:** `near1` (`commit = SHA-256(ephI || nonceI)`) -> `near2`
  (`ephR`, `nonceR`) -> `near3` (`ephI`, `nonceI`, commitment checked) ->
  X25519 + HKDF-SHA256 (`i2r`/`r2i` AES-256-GCM keys, 6-digit code) -> signed
  `id` both ways -> `accepted` or `declined`. Messages use `Channel` (random
  12-byte IV, strictly increasing `seq`).
- **Levels:** `sound` < `view` < `control`. Remembered devices with `allow`
  covering the request connect without prompting; `allow: 'view'` opens at
  `view` level even if `control` is requested. Limits: 8 pending sockets, 3
  concurrent prompts, 64 seen devices, 10 s handshake, 60 s approval, 5 s ping.

## Checks on input from the other PC

- `ctl` messages must be strings `<= MAX_TEXT * 2` (`MAX_TEXT = 1 << 20`).
  Guests at level `sound` ignore screen, height, and input messages. Keys,
  buttons, wheel, blur, clipboard, and files require `mayControl`.
- `move`: requires `mayControl`, `ArrayBuffer` of exactly 6 bytes, newer `seq`.
- `k`: code must be an own property of `KEYS`; key-up ignored unless held.
- `b`: button integer `0..4`, coordinates checked to `[0, 1]`; release ignored
  unless pressed. `w`: clamped to finite `[-5000, 5000]`.
- `screen`: integer in `0..screens.length - 1`. `height`: `{0, 720, 1080, 1440}`.
- `clip`: requires `settings.clipboard`, string `<= 1 MiB`.
- `file` (`lib/files.js`): `Receiver` caps size at 64 GiB, sanitizes names
  (strips control/invisible chars, path separators, Windows forbidden chars,
  reserved names like `CON`/`NUL`, caps at 180 chars), writes to `.part` with
  `wx`, checks exact byte count, verifies the path stays in
  `Downloads/DeskBridge`, never overwrites (`(1)`, `(2)`...), and deletes
  `.part` on any error or cancel.
- Viewer validates remote cursor strings with `CSS.supports('cursor', m.css)`.

## Files on disk

Stored in Electron's `userData` folder (or `DB_USER_DATA`). Writes are atomic
via temp file + rename (`lib/store.js`).

| File | Contents |
|---|---|
| `identity.json` | Ed25519 private key (PEM, mode `0600`). Do not copy to another PC. |
| `nearby.json` | `visible` flag and remembered `devices` (`name`, `address`, `port`, `allow`, `canAuto`). |
| `settings.json` | `displayName`, `clipboard`, `shareMic`, `micId`, `askedAutostart`. |
| `desktop.json` | Linux portal `token` and `control` boolean. |
| `background.json` | `{ hinted: true }` after the first-close tray notification. |

## Test hooks and running tests

Environment variables:

| Variable | Effect |
|---|---|
| `DB_USER_DATA` | Override the `userData` folder. |
| `DB_HOSTNAME` | Override the default display name. |
| `DB_LOG=1` | Print log lines and renderer console output to stdout. |
| `DB_CODEC` | Force one preferred video codec in `renderer/host.js` (e.g. `VP8`, `H264`). |

`renderer/viewer.js` also sets `window.stats` every second (`fps`, `rtt`,
`decodeMs`, `bufferMs`, `mbit`, `w`, `h`, `dropped`, `audio`).

Commands:
- `npm test` — runs `scripts/test-modules.js` and `scripts/test-nearby.js`.
- `node scripts/test-modules.js` — checks all 140 `KEYS` entries against
  `/usr/include/linux/input-event-codes.h` and tests `Receiver` file safety.
- `node scripts/test-nearby.js` — localhost discovery, approval, levels,
  reconnect, impersonation, and web-page/hidden refusal.
- `node scripts/test-app.js` — Windows only. Launches two app instances with
  `--remote-debugging-port` and moves the real mouse to test the full stack.
