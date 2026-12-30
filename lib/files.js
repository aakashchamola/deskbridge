'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_NAME_LEN = 180;
const WIN_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const CONTROL_CHARS = /[\p{Cc}\p{Cf}]/gu; // also invisible characters that can disguise an extension
const WIN_FORBIDDEN = /[<>:"|?*]/g;           // ':' would even name a hidden NTFS stream

function splitName(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

function sanitizeName(raw) {
  let name = typeof raw === 'string' ? raw : '';
  // Strip control characters before path splitting so embedded NULs cannot hide separators.
  name = name.replace(CONTROL_CHARS, '');
  // Keep only the base name for both POSIX (/) and Windows (\) separators.
  name = name.replace(/^.*[\\/]/, '');
  name = name.replace(WIN_FORBIDDEN, '_');
  // Drop leading dots/spaces and trailing dots/spaces.
  name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!name) return 'file';

  // Neutralize Windows reserved device names (including with extensions like CON.txt).
  const firstDot = name.indexOf('.');
  const devicePart = (firstDot >= 0 ? name.slice(0, firstDot) : name).replace(/[.\s]+$/, '');
  if (WIN_RESERVED.test(devicePart)) {
    name = '_' + name;
  }

  // Cap length to 180 chars, keeping the extension when it fits.
  if (name.length > MAX_NAME_LEN) {
    const { stem, ext } = splitName(name);
    if (ext && ext.length < MAX_NAME_LEN) {
      const trimmedStem = stem.slice(0, MAX_NAME_LEN - ext.length).replace(/[.\s]+$/, '');
      name = trimmedStem + ext;
    } else {
      name = name.slice(0, MAX_NAME_LEN);
    }
    name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  }

  return name || 'file';
}

function targetExists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch (err) {
    return err.code !== 'ENOENT';
  }
}

class Receiver {
  constructor(dir, { maxBytes = 1024 * 1024 * 1024 } = {}) {
    if (typeof dir !== 'string' || dir.length === 0) {
      throw new TypeError('dir must be a non-empty string');
    }
    if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes < 0) {
      throw new RangeError('maxBytes must be a finite non-negative number');
    }
    this.dir = path.resolve(dir);
    this.maxBytes = maxBytes;
    this.transfers = new Map();
    fs.mkdirSync(this.dir, { recursive: true });
    this.dir = fs.realpathSync(this.dir);
  }

  _assertInsideDir(targetPath) {
    const resolved = path.resolve(targetPath);
    const rel = path.relative(this.dir, resolved);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Path escapes target directory: ${targetPath}`);
    }
    return resolved;
  }

  _cleanup(tx) {
    this.transfers.delete(tx.id);
    if (tx.fd !== null) {
      try {
        fs.closeSync(tx.fd);
      } catch (_) {
        // Ignore close errors during cleanup.
      }
      tx.fd = null;
    }
    try {
      fs.unlinkSync(tx.partPath);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Ignore missing file; surface unexpected unlink errors only if needed.
      }
    }
  }

  _openPartFile(safeName) {
    const activeParts = new Set(Array.from(this.transfers.values(), (t) => t.partPath));
    for (let n = 0; ; n += 1) {
      const partName = n === 0 ? `${safeName}.part` : `${safeName} (${n}).part`;
      const candidate = this._assertInsideDir(path.join(this.dir, partName));
      if (activeParts.has(candidate)) continue;
      try {
        const fd = fs.openSync(candidate, 'wx');
        return { fd, partPath: candidate };
      } catch (err) {
        if (err.code === 'EEXIST') continue;
        throw err;
      }
    }
  }

  _pickFinalPath(safeName) {
    const { stem, ext } = splitName(safeName);
    for (let n = 0; ; n += 1) {
      let name;
      if (n === 0) {
        name = safeName;
      } else {
        const suffix = ` (${n})`;
        const maxStem = Math.max(1, MAX_NAME_LEN - ext.length - suffix.length);
        const clipped = stem.slice(0, maxStem).replace(/[.\s]+$/, '') || 'file';
        name = `${clipped}${suffix}${ext}`;
      }
      const candidate = this._assertInsideDir(path.join(this.dir, name));
      if (!targetExists(candidate)) return candidate;
    }
  }

  _getTransfer(id) {
    if (typeof id !== 'string' || !this.transfers.has(id)) {
      throw new Error(`Unknown transfer id: ${String(id)}`);
    }
    return this.transfers.get(id);
  }

  begin({ id, name, size } = {}) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new TypeError('Transfer id must be a non-empty string');
    }
    if (this.transfers.has(id)) {
      throw new Error(`Duplicate transfer id: ${id}`);
    }
    if (typeof size !== 'number' || !Number.isFinite(size) || !Number.isInteger(size) || size < 0) {
      throw new RangeError(`Invalid transfer size: ${size}`);
    }
    if (size > this.maxBytes) {
      throw new RangeError(`Transfer size ${size} exceeds maxBytes ${this.maxBytes}`);
    }
    const safeName = sanitizeName(name);
    const { fd, partPath } = this._openPartFile(safeName);
    this.transfers.set(id, { id, safeName, partPath, fd, size, received: 0 });
  }

  chunk(id, buf) {
    const tx = this._getTransfer(id);
    if (!Buffer.isBuffer(buf)) {
      this._cleanup(tx);
      throw new TypeError('Chunk must be a Buffer');
    }
    if (tx.received + buf.length > tx.size) {
      this._cleanup(tx);
      throw new Error(`Transfer ${id} exceeded announced size ${tx.size}`);
    }
    try {
      let offset = 0;
      while (offset < buf.length) {
        offset += fs.writeSync(tx.fd, buf, offset, buf.length - offset);
      }
      tx.received += buf.length;
    } catch (err) {
      this._cleanup(tx);
      throw err;
    }
  }

  end(id) {
    const tx = this._getTransfer(id);
    if (tx.received !== tx.size) {
      this._cleanup(tx);
      throw new Error(`Transfer ${id} incomplete: got ${tx.received} of ${tx.size} bytes`);
    }
    try {
      fs.closeSync(tx.fd);
      tx.fd = null;
      const finalPath = this._pickFinalPath(tx.safeName);
      this._assertInsideDir(finalPath);
      fs.renameSync(tx.partPath, finalPath);
      this.transfers.delete(tx.id);
      return finalPath;
    } catch (err) {
      this._cleanup(tx);
      throw err;
    }
  }

  cancel(id) {
    const tx = this._getTransfer(id);
    this._cleanup(tx);
  }

  cancelAll() {
    for (const tx of Array.from(this.transfers.values())) {
      this._cleanup(tx);
    }
  }
}

module.exports = { Receiver };
