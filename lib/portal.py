#!/usr/bin/python3
"""DeskBridge helper for Linux desktops (Wayland and X11), using the desktop's own
remote-desktop permission (xdg-desktop-portal). One permission covers the screen, the
mouse and keyboard, and the clipboard; the desktop remembers it through a token.

stdout: binary messages, each [type u8][length u32 LE][payload]
    'J' JSON event   'V' video frame: [width u16][height u16][I420 pixels]
stdin:  one JSON command per line
"""
import collections
import fcntl
import json
import os
import struct
import sys
import threading

import gi
gi.require_version('Gst', '1.0')
from gi.repository import Gio, GLib, Gst  # noqa: E402

BUS = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'
REMOTE = 'org.freedesktop.portal.RemoteDesktop'
CAST = 'org.freedesktop.portal.ScreenCast'
CLIP = 'org.freedesktop.portal.Clipboard'
TEXT_TYPES = ('text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain')
MAX_CLIP = 1 << 20
MOTION = 'NotifyPointerMotionAbsolute'

out = os.fdopen(os.dup(1), 'wb', buffering=0)
os.dup2(2, 1)  # stray prints must not corrupt the stream
out_lock = threading.Lock()
try:
    fcntl.fcntl(out, 1031, 1 << 20)  # F_SETPIPE_SZ: fewer wake-ups per frame (no effect on sockets)
except OSError:
    pass
loop = GLib.MainLoop()


def write_all(*parts):
    with out_lock:
        for part in parts:
            view = memoryview(part)
            while view:
                view = view[out.write(view):]


def event(**kw):
    data = json.dumps(kw).encode()
    write_all(b'J' + struct.pack('<I', len(data)), data)


def fail(message):
    event(ev='error', message=message)
    loop.quit()


class Portal:
    def __init__(self):
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION)
        self.me = self.bus.get_unique_name()[1:].replace('.', '_')
        self.count = 0
        self.session = None
        self.streams = []
        self.pipeline = None
        self.current = 0
        self.max_height = 0
        self.clip_ok = False
        self.clip_text = None
        self.inputs = collections.deque()
        self.input_busy = False
        self.pending_frame = threading.Semaphore(2)  # frames sent but not yet used by the app

    # -- plumbing

    def call(self, iface, method, args, reply=None, fds=False):
        if fds:
            return self.bus.call_with_unix_fd_list_sync(BUS, PATH, iface, method, args, None, 0, 5000, None, None)
        return self.bus.call_sync(BUS, PATH, iface, method, args, None, 0, 5000, None)

    def request(self, iface, method, make_args, then):
        """Portal calls answer through a Request object; subscribe before calling."""
        self.count += 1
        token = f'deskbridge{self.count}'
        path = f'/org/freedesktop/portal/desktop/request/{self.me}/{token}'

        def on_response(_c, _s, _p, _i, _n, params):
            self.bus.signal_unsubscribe(sub)
            code, results = params.unpack()
            if code == 0:
                then(results)
            else:
                fail('declined' if code == 1 else 'the desktop closed the permission question')
        sub = self.bus.signal_subscribe(BUS, 'org.freedesktop.portal.Request', 'Response', path, None, 0, on_response)
        self.call(iface, method, make_args(GLib.Variant('s', token)))

    # -- session: create, pick devices + screens + clipboard, start

    def start(self, token):
        try:  # lets the desktop show our name instead of "An app" (needs the installed .desktop file)
            self.call('org.freedesktop.host.portal.Registry', 'Register', GLib.Variant('(sa{sv})', ('deskbridge', {})))
        except GLib.Error:
            pass
        self.request(REMOTE, 'CreateSession', lambda t: GLib.Variant('(a{sv})', ({
            'handle_token': t, 'session_handle_token': GLib.Variant('s', 'deskbridge')},)),
            lambda r: self.pick_devices(r['session_handle'], token))

    def pick_devices(self, session, token):
        self.session = session
        self.bus.signal_subscribe(BUS, 'org.freedesktop.portal.Session', 'Closed', session, None, 0,
                                  lambda *_: fail('the desktop ended the session'))
        opts = {'types': GLib.Variant('u', 3), 'persist_mode': GLib.Variant('u', 2)}  # keyboard + pointer
        if token:
            opts['restore_token'] = GLib.Variant('s', token)
        self.request(REMOTE, 'SelectDevices', lambda t: GLib.Variant('(oa{sv})', (session, {'handle_token': t, **opts})),
                     lambda _r: self.pick_screens())

    def pick_screens(self):
        opts = {'types': GLib.Variant('u', 1), 'multiple': GLib.Variant('b', True),
                'cursor_mode': GLib.Variant('u', 1)}  # hidden: the viewer draws its own pointer, with no delay
        self.request(CAST, 'SelectSources', lambda t: GLib.Variant('(oa{sv})', (self.session, {'handle_token': t, **opts})),
                     lambda _r: self.open_session())

    def open_session(self):
        try:
            self.call(CLIP, 'RequestClipboard', GLib.Variant('(oa{sv})', (self.session, {})))
        except GLib.Error as err:
            print('clipboard not available:', err.message, file=sys.stderr)
        self.request(REMOTE, 'Start', lambda t: GLib.Variant('(osa{sv})', (self.session, '', {'handle_token': t})), self.started)

    def started(self, r):
        self.streams = [{'node': n, 'size': p.get('size', (0, 0))} for n, p in r.get('streams', [])]
        if not self.streams:
            fail('no screen was shared')
            return
        self.devices = r.get('devices', 0)
        if r.get('clipboard_enabled'):
            self.clip_ok = True
            self.bus.signal_subscribe(BUS, CLIP, 'SelectionOwnerChanged', PATH, None, 0, self.on_clip_owner)
            self.bus.signal_subscribe(BUS, CLIP, 'SelectionTransfer', PATH, None, 0, self.on_clip_transfer)
        event(ev='ready', token=r.get('restore_token', ''), control=bool(self.devices & 3),
              keyboard=bool(self.devices & 1), pointer=bool(self.devices & 2), clipboard=self.clip_ok,
              screens=[{'width': s['size'][0], 'height': s['size'][1]} for s in self.streams])

    # -- video

    def play(self, index, max_height):
        self.stop_video()
        self.current = max(0, min(index, len(self.streams) - 1))
        self.max_height = max_height
        stream = self.streams[self.current]
        reply, fds = self.call(CAST, 'OpenPipeWireRemote', GLib.Variant('(oa{sv})', (self.session, {})), fds=True)
        fd = fds.get(reply.unpack()[0])
        threads = max(1, min(4, (os.cpu_count() or 2) // 2))
        # leaky queue: an old frame is worthless, always work on the newest one
        text = (f'pipewiresrc fd={fd} path={stream["node"]} do-timestamp=true keepalive-time=1000 ! '
                # plain memory (no GPU buffers), at whatever rate the desktop gives
                'video/x-raw ! '
                'queue leaky=downstream max-size-buffers=1 max-size-bytes=0 max-size-time=0 ! '
                f'videoconvertscale name=conv n-threads={threads} ! '
                'capsfilter name=caps caps=video/x-raw,format=I420 ! '
                'appsink name=sink emit-signals=true sync=false max-buffers=1 drop=true')
        self.pipeline = Gst.parse_launch(text)
        self.pipeline.get_by_name('sink').connect('new-sample', self.on_sample)
        self.limit_size(stream['size'])
        bus = self.pipeline.get_bus()
        bus.add_signal_watch()
        bus.connect('message::error', lambda _b, m: fail(f'screen capture failed: {m.parse_error()[0].message}'))
        self.pipeline.set_state(Gst.State.PLAYING)

    def limit_size(self, size):
        width, height = size
        caps = 'video/x-raw,format=I420'
        if self.max_height and height > self.max_height:
            h = self.max_height & ~1
            w = round(width * h / height) & ~1
            caps += f',width={w},height={h}'
        self.pipeline.get_by_name('caps').set_property('caps', Gst.Caps.from_string(caps))

    def stop_video(self):
        if self.pipeline:
            self.pipeline.get_bus().remove_signal_watch()
            self.pipeline.set_state(Gst.State.NULL)
            self.pipeline = None

    def on_sample(self, sink):
        sample = sink.emit('pull-sample')
        if not sample or not self.pending_frame.acquire(timeout=1):
            return Gst.FlowReturn.OK
        s = sample.get_caps().get_structure(0)
        w, h = s.get_value('width'), s.get_value('height')
        buf = sample.get_buffer()
        ok, info = buf.map(Gst.MapFlags.READ)
        if not ok:
            self.pending_frame.release()
            return Gst.FlowReturn.OK
        try:
            write_all(b'V' + struct.pack('<IHH', 4 + info.size, w, h), info.data)
        except OSError:
            loop.quit()
        finally:
            buf.unmap(info)
        return Gst.FlowReturn.OK

    # -- input

    # The portal handles calls on several threads, so two calls in flight can swap: a click
    # would land where the pointer was before. Send the next one when the last is confirmed.

    def notify(self, method, sig, *args):
        call = (method, GLib.Variant(f'(oa{{sv}}{sig})', (self.session, {}, *args)))
        if self.inputs and method == MOTION == self.inputs[-1][0]:
            self.inputs[-1] = call  # only the newest position matters
        else:
            self.inputs.append(call)
        if not self.input_busy:
            self.next_input()

    def next_input(self):
        self.input_busy = bool(self.inputs)
        if self.inputs:
            method, args = self.inputs.popleft()
            self.bus.call(BUS, PATH, REMOTE, method, args, None, Gio.DBusCallFlags.NO_AUTO_START, 2000, None, self.input_done)

    def input_done(self, bus, result):
        try:
            bus.call_finish(result)
        except GLib.Error as err:
            print('input failed:', err.message, file=sys.stderr)
        self.next_input()

    def move(self, x, y):
        s = self.streams[self.current]
        w, h = s['size']
        self.notify(MOTION, 'udd', s['node'], min(max(x, 0.0), 1.0) * (w - 1), min(max(y, 0.0), 1.0) * (h - 1))

    # -- clipboard (text)

    def on_clip_owner(self, _c, _s, _p, _i, _n, params):
        session, opts = params.unpack()
        if session != self.session or opts.get('session_is_owner'):
            return
        mime = next((t for t in TEXT_TYPES if t in opts.get('mime_types', [])), None)
        if mime:
            threading.Thread(target=self.read_clip, args=(mime,), daemon=True).start()

    def read_clip(self, mime):
        try:
            reply, fds = self.call(CLIP, 'SelectionRead', GLib.Variant('(os)', (self.session, mime)), fds=True)
            with os.fdopen(fds.get(reply.unpack()[0]), 'rb') as f:
                data = f.read(MAX_CLIP + 1)
            if len(data) <= MAX_CLIP:
                event(ev='clipboard', text=data.decode('utf-8', 'replace'))
        except (GLib.Error, OSError) as err:
            print('clipboard read failed:', err, file=sys.stderr)

    def set_clip(self, text):
        if not self.clip_ok:
            return
        self.clip_text = text
        self.call(CLIP, 'SetSelection', GLib.Variant('(oa{sv})', (self.session, {'mime_types': GLib.Variant('as', TEXT_TYPES)})))

    def on_clip_transfer(self, _c, _s, _p, _i, _n, params):
        session, _mime, serial = params.unpack()
        if session == self.session and self.clip_text is not None:
            threading.Thread(target=self.write_clip, args=(serial, self.clip_text.encode()), daemon=True).start()

    def write_clip(self, serial, data):
        ok = False
        try:
            reply, fds = self.call(CLIP, 'SelectionWrite', GLib.Variant('(ou)', (self.session, serial)), fds=True)
            with os.fdopen(fds.get(reply.unpack()[0]), 'wb') as f:
                f.write(data)
            ok = True
        except (GLib.Error, OSError) as err:
            print('clipboard write failed:', err, file=sys.stderr)
        try:
            self.call(CLIP, 'SelectionWriteDone', GLib.Variant('(oub)', (self.session, serial, ok)))
        except GLib.Error:
            pass

    # -- commands from the app

    def command(self, c):
        op = c['op']
        if op == 'm':
            self.move(c['x'], c['y'])
        elif op == 'b':
            self.notify('NotifyPointerButton', 'iu', c['b'], c['d'])
        elif op == 'w':
            # 'finish' is not sent: every wheel event stands for itself
            self.notify('NotifyPointerAxis', 'dd', c['x'], c['y'])
        elif op == 'k':
            self.notify('NotifyKeyboardKeycode', 'iu', c['c'], c['d'])
        elif op == 'ack':
            self.pending_frame.release()
        elif op == 'play':
            self.play(c['screen'], c['maxHeight'])
        elif op == 'pause':
            self.stop_video()
        elif op == 'clipboard':
            self.set_clip(c['text'])


def main():
    Gst.init(None)
    portal = Portal()

    def on_input(channel, _cond):
        status, line, _len, _end = channel.read_line()
        if status == GLib.IOStatus.EOF:
            loop.quit()
            return False
        if status == GLib.IOStatus.NORMAL and line.strip():
            try:
                portal.command(json.loads(line))
            except GLib.Error as err:
                print('command failed:', err.message, file=sys.stderr)
        return True

    first = json.loads(sys.stdin.buffer.raw.readline())
    channel = GLib.IOChannel.unix_new(0)
    channel.set_encoding('utf-8')
    GLib.io_add_watch(channel, GLib.PRIORITY_HIGH, GLib.IOCondition.IN | GLib.IOCondition.HUP, on_input)
    try:
        portal.start(first.get('token'))
        loop.run()
    except GLib.Error as err:
        event(ev='error', message=f'this desktop does not offer remote control: {err.message}')
    portal.stop_video()
    if portal.session:
        try:
            portal.bus.call_sync(BUS, portal.session, 'org.freedesktop.portal.Session', 'Close', None, None, 0, 1000, None)
        except GLib.Error:
            pass


main()
