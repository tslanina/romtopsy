// Shared parts of the unpackers (D113): a growing output buffer that can remember, for every output byte, the
// input offset of the command that wrote it (the pipeline's Unpack step maps positions back with it), and the
// error a corrupt stream throws. No DOM.

// not an Error: the scan throws it at most offsets it tries, and an Error would capture a stack trace each time
export class Corrupt {
  constructor(message) {
    this.message = message;
  }
}

export class Out {
  /**
   * @param {number} limit most output bytes allowed (more is a corrupt stream)
   * @param {boolean} track remember the input offset per output byte (`at`)
   * @param {number} hint first buffer size
   */
  constructor(limit, track = false, hint = 64) {
    this.limit = limit;
    this.b = new Uint8Array(Math.max(16, Math.min(hint, limit)));
    this.o = 0;
    this.src = track ? new Uint32Array(this.b.length) : null;
    this.at = 0;        // input offset of the command being unpacked
    this.floor = 0;     // back references may not reach below this output offset
    this.copies = 0;    // back references so far (scan plausibility)
  }

  room(n) {
    const need = this.o + n;
    if (need > this.limit) throw new Corrupt(`more than ${this.limit} bytes of output`);
    if (need <= this.b.length) return;
    let size = this.b.length * 2;
    while (size < need) size *= 2;
    size = Math.min(size, this.limit);
    const b = new Uint8Array(size);
    b.set(this.b.subarray(0, this.o));
    this.b = b;
    if (this.src) {
      const s = new Uint32Array(size);
      s.set(this.src.subarray(0, this.o));
      this.src = s;
    }
  }

  put(v) {
    if (this.o === this.b.length) this.room(1);
    if (this.src) this.src[this.o] = this.at;
    this.b[this.o++] = v;
  }

  /** len bytes from dist back (overlapping copies repeat) */
  copy(dist, len) {
    if (dist < 1 || this.o - dist < this.floor) throw new Corrupt(`a back reference ${dist} bytes back at output ${this.o}`);
    this.copies++;
    this.room(len);
    const b = this.b;
    for (let k = 0; k < len; k++) {
      if (this.src) this.src[this.o] = this.at;
      b[this.o] = b[this.o - dist];
      this.o++;
    }
  }

  fill(v, len) {
    this.room(len);
    for (let k = 0; k < len; k++) this.put(v);
  }

  /** the result: { data, src } (src null when not tracked) */
  result() {
    return { data: this.b.slice(0, this.o), src: this.src ? this.src.slice(0, this.o) : null };
  }
}

/** byte reader with a bound: reading at or past `end` is a corrupt stream */
export function byteAt(d, end) {
  return (i) => {
    if (i >= end || i < 0) throw new Corrupt('the stream runs past the end of the data');
    return d[i];
  };
}

/**
 * Runs an unpacker body and turns a Corrupt into a result with ok false and the bytes so far.
 * body(out) returns { end, note?, info? }.
 */
export function run(limit, track, body, hint) {
  const out = new Out(limit, track, hint);
  try {
    const r = body(out) ?? {};
    const res = { ...out.result(), ok: true, copies: out.copies };
    for (const [k, v] of Object.entries(r)) if (v !== undefined) res[k] = v;
    return res;
  } catch (e) {
    if (!(e instanceof Corrupt)) throw e;
    return { ...out.result(), ok: false, end: undefined, error: e.message, copies: out.copies };
  }
}
