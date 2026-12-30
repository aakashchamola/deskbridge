'use strict';
// Shared by the host and the viewer: the fixed shape of a connection and SDP tuning.
// All lines exist from the start, so switching a mic or a screen never renegotiates.
const LINES = ['screen', 'sound', 'hostMic', 'guestMic', 'guestSound'];
const CHANNELS = {
  ctl: { negotiated: true, id: 1 },                                      // clicks, keys, clipboard, settings
  move: { negotiated: true, id: 2, ordered: false, maxRetransmits: 0 },  // pointer: only the newest matters
  file: { negotiated: true, id: 3 },
};
const OPUS = 'minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=256000;maxplaybackrate=48000;cbr=0;usedtx=0';

function tuneSdp(sdp) {
  return sdp.split(/(?=^m=)/m).map((section) => {
    if (section.startsWith('m=audio')) {
      const pt = section.match(/a=rtpmap:(\d+) opus\/48000\/2/)?.[1];
      if (!pt) return section;
      section = section.replace(new RegExp(`a=fmtp:${pt} [^\\r\\n]*\\r\\n`), '').replace(`a=rtpmap:${pt} opus/48000/2\r\n`, `a=rtpmap:${pt} opus/48000/2\r\na=fmtp:${pt} ${OPUS}\r\n`);
      return /a=ptime:/.test(section) ? section : section.replace(/^(m=audio[^\r\n]*\r\n)/, '$1a=ptime:10\r\n');
    }
    if (section.startsWith('m=video')) {
      // A local network can take a sharp picture from the first second; do not creep up to it.
      const rate = 'x-google-start-bitrate=12000;x-google-min-bitrate=1500;x-google-max-bitrate=50000';
      for (const [line, pt] of section.matchAll(/a=rtpmap:(\d+) (?:VP8|VP9|H264|AV1|H265)\/90000\r\n/g)) {
        const fmtp = new RegExp(`(a=fmtp:${pt} [^\\r\\n]*)`);
        section = fmtp.test(section) ? section.replace(fmtp, `$1;${rate}`) : section.replace(line, `${line}a=fmtp:${pt} ${rate}\r\n`);
      }
    }
    return section;
  }).join('');
}

function openChannels(pc) {
  const out = {};
  for (const [name, options] of Object.entries(CHANNELS)) out[name] = pc.createDataChannel(name, options);
  out.move.binaryType = out.file.binaryType = 'arraybuffer';
  return out;
}

// Messages are handled strictly one after another.
function serial(handler) {
  let queue = Promise.resolve();
  return (msg) => { queue = queue.then(() => handler(msg)).catch((err) => console.error(err.message)); return queue; };
}
