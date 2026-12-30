'use strict';
const crypto = require('crypto');
const { WebSocket } = require('ws');

// An authenticated, encrypted message channel over one WebSocket.
class Channel {
  constructor(ws, sendKey, recvKey = sendKey) {
    this.ws = ws;
    this.sendKey = sendKey;
    this.recvKey = recvKey;
    this.sendSeq = 0;
    this.recvSeq = 0;
  }

  send(obj) {
    if (this.ws.readyState !== WebSocket.OPEN) return false;
    const seq = ++this.sendSeq;
    const iv = crypto.randomBytes(12);
    const plain = Buffer.from(JSON.stringify({ seq, ...obj }), 'utf8');
    const cipher = crypto.createCipheriv('aes-256-gcm', this.sendKey, iv);
    const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    this.ws.send(JSON.stringify({ t: 'e', iv: iv.toString('base64'), d: ct.toString('base64') }));
    return true;
  }

  // Throws on any tampering, wrong key, or replay.
  open(envelope) {
    if (!envelope || envelope.t !== 'e' || typeof envelope.iv !== 'string' || typeof envelope.d !== 'string') {
      throw new Error('not an envelope');
    }
    const iv = Buffer.from(envelope.iv, 'base64');
    const buf = Buffer.from(envelope.d, 'base64');
    if (iv.length !== 12 || buf.length < 16) throw new Error('malformed envelope');
    const ct = buf.subarray(0, buf.length - 16);
    const tag = buf.subarray(buf.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.recvKey, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
    const obj = JSON.parse(plain.toString('utf8'));
    if (!(Number.isInteger(obj.seq) && obj.seq > this.recvSeq)) throw new Error('replayed message');
    this.recvSeq = obj.seq;
    return obj;
  }
}

function parseJson(data) {
  try { return JSON.parse(data.toString('utf8')); } catch { return null; }
}

function describeRemote(req) {
  const addr = req.socket.remoteAddress || '';
  return addr.replace(/^::ffff:/, '');
}

module.exports = { Channel, parseJson, describeRemote };
