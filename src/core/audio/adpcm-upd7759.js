// NEC uPD7759 ADPCM (D191), as MAME devices/sound/upd7759.cpp (BSD-3-Clause): 4-bit nibbles (high nibble first)
// into a 9-bit DAC value; 16 states, each with its own 16 steps; the state moves by the nibble.
//
// A sample ROM (master mode, up to 128 KB) starts with  nn 5A A5 69 55  (nn = the number of the last sample),
// then a big-endian word per sample: × 2 = its offset in the ROM. A sample is a series of blocks:
//   00dddddd                     silence of 1024 · (d + 1) clocks (00 after the first block: the end)
//   01ffffff  + 128 bytes        256 nibbles at the rate 160 kHz / (f + 1)
//   10ffffff nn + bytes          n + 1 nibbles
//   11---rrr --ffffff nn + bytes  n + 1 nibbles, played r + 1 times
// The chip is clocked at 640 kHz (divided by 4 inside: 160 kHz).

export const UPD7759_STEP = Object.freeze([
  [0, 0, 1, 2, 3, 5, 7, 10, 0, 0, -1, -2, -3, -5, -7, -10],
  [0, 1, 2, 3, 4, 6, 8, 13, 0, -1, -2, -3, -4, -6, -8, -13],
  [0, 1, 2, 4, 5, 7, 10, 15, 0, -1, -2, -4, -5, -7, -10, -15],
  [0, 1, 3, 4, 6, 9, 13, 19, 0, -1, -3, -4, -6, -9, -13, -19],
  [0, 2, 3, 5, 8, 11, 15, 23, 0, -2, -3, -5, -8, -11, -15, -23],
  [0, 2, 4, 7, 10, 14, 19, 29, 0, -2, -4, -7, -10, -14, -19, -29],
  [0, 3, 5, 8, 12, 16, 22, 33, 0, -3, -5, -8, -12, -16, -22, -33],
  [1, 4, 7, 10, 15, 20, 29, 43, -1, -4, -7, -10, -15, -20, -29, -43],
  [1, 4, 8, 13, 18, 25, 35, 53, -1, -4, -8, -13, -18, -25, -35, -53],
  [1, 6, 10, 16, 22, 31, 43, 64, -1, -6, -10, -16, -22, -31, -43, -64],
  [2, 7, 12, 19, 27, 37, 51, 76, -2, -7, -12, -19, -27, -37, -51, -76],
  [2, 9, 16, 24, 34, 46, 64, 96, -2, -9, -16, -24, -34, -46, -64, -96],
  [3, 11, 19, 29, 41, 57, 79, 117, -3, -11, -19, -29, -41, -57, -79, -117],
  [4, 13, 24, 36, 50, 69, 96, 143, -4, -13, -24, -36, -50, -69, -96, -143],
  [4, 16, 29, 44, 62, 85, 118, 175, -4, -16, -29, -44, -62, -85, -118, -175],
  [6, 20, 36, 54, 76, 104, 144, 214, -6, -20, -36, -54, -76, -104, -144, -214],
].map((r) => Object.freeze(r)));
const STATE = [-1, -1, 0, 0, 1, 2, 2, 3, -1, -1, 0, 0, 1, 2, 2, 3];
const STEP = Int16Array.from(UPD7759_STEP.flat());

export const UPD7759_CLOCK = 640000;
export const UPD7759_SCALE = 256; // the DAC value is 9-bit
const rateHz = (f) => UPD7759_CLOCK / 4 / f;
const MAX_BLOCKS = 65536;

/** Is there a uPD7759 sample ROM header at s? */
export const upd7759Header = (d, s = 0) => s + 5 <= d.length && d[s + 1] === 0x5a && d[s + 2] === 0xa5 && d[s + 3] === 0x69 && d[s + 4] === 0x55;

/**
 * The blocks of the sample at byte `at` of `d`: each { at, kind: 'silence'|'data'|'end', clocks?, rate?, data?,
 * nibbles?, repeat? }; null when the stream is not valid (runs past the data, no data block).
 */
export function upd7759Blocks(d, at) {
  const out = [];
  let off = at;
  let valid = false;
  for (let k = 0; k < MAX_BLOCKS; k++) {
    if (off >= d.length) return null;
    const h = d[off];
    const kind = h & 0xc0;
    if (h === 0 && valid) { out.push({ at: off, kind: 'end' }); return out; }
    if (kind === 0x00) { out.push({ at: off, kind: 'silence', clocks: 1024 * ((h & 0x3f) + 1) }); off++; if (h) valid = true; continue; }
    valid = true;
    let rate;
    let nibbles;
    let repeat = 1;
    let data;
    if (kind === 0x40) { rate = (h & 0x3f) + 1; nibbles = 256; data = off + 1; } else if (kind === 0x80) {
      if (off + 1 >= d.length) return null;
      rate = (h & 0x3f) + 1; nibbles = d[off + 1] + 1; data = off + 2;
    } else {
      if (off + 2 >= d.length) return null;
      repeat = (h & 7) + 1; rate = (d[off + 1] & 0x3f) + 1; nibbles = d[off + 2] + 1; data = off + 3;
    }
    if (data + (nibbles >> 1) > d.length) return null;
    out.push({ at: off, kind: 'data', rate: rateHz(rate), data, nibbles, repeat });
    off = data + ((nibbles + 1) >> 1);
  }
  return null;
}

/**
 * The sample ROM at s: its samples { index, start, end, rate (Hz, the commonest of its blocks), seconds }, or
 * null when the header is not there or a sample does not decode.
 */
export function upd7759Rom(d, s = 0) {
  if (!upd7759Header(d, s)) return null;
  const count = d[s] + 1;
  if (s + 5 + 2 * count > d.length) return null;
  const samples = [];
  for (let i = 0; i < count; i++) {
    const start = s + ((d[s + 5 + 2 * i] << 8) | d[s + 6 + 2 * i]) * 2;
    if (start < s + 5 + 2 * count || start >= d.length) return null;
    const blocks = upd7759Blocks(d, start);
    if (!blocks || !blocks.some((b) => b.kind === 'data')) return null;
    const last = blocks[blocks.length - 1];
    const rates = new Map();
    let seconds = 0;
    for (const b of blocks) {
      if (b.kind === 'data') { rates.set(b.rate, (rates.get(b.rate) ?? 0) + b.nibbles * b.repeat); seconds += (b.nibbles * b.repeat) / b.rate; }
      if (b.kind === 'silence') seconds += b.clocks / (UPD7759_CLOCK / 4);
    }
    const rate = [...rates].sort((x, y) => y[1] - x[1])[0][0];
    samples.push({ index: i, start, end: last.at + 1, rate, seconds });
  }
  return { start: s, count, samples, end: Math.max(...samples.map((x) => x.end)) };
}

/**
 * A sample decoded in time (silences and repeats played), at `outRate` (default: the sample's commonest rate),
 * as floats in [-1, 1).
 */
export function upd7759Decode(d, start, outRate = 0) {
  const blocks = upd7759Blocks(d, start) ?? [];
  if (!outRate) {
    const r = blocks.find((b) => b.kind === 'data');
    outRate = r ? r.rate : 8000;
  }
  const out = [];
  let sample = 0;
  let st = 0;
  let phase = 0;
  const emit = (v, hz) => {
    phase += outRate / hz;
    while (phase >= 1) { out.push(v / UPD7759_SCALE); phase -= 1; }
  };
  for (const b of blocks) {
    if (b.kind === 'silence') { // the chip clears its signal and state (MAME)
      sample = 0;
      st = 0;
      const n = Math.round((b.clocks / (UPD7759_CLOCK / 4)) * outRate);
      for (let k = 0; k < n; k++) out.push(0);
    } else if (b.kind === 'data') {
      for (let r = 0; r < b.repeat; r++) {
        for (let k = 0; k < b.nibbles; k++) {
          const byte = d[b.data + (k >> 1)];
          const nib = k & 1 ? byte & 15 : byte >> 4;
          sample += STEP[st * 16 + nib];
          st += STATE[nib];
          if (st < 0) st = 0; else if (st > 15) st = 15;
          emit(sample, b.rate);
        }
      }
    }
  }
  return { rate: outRate, pcm: Float32Array.from(out) };
}

// ---- the Audio page: the data as a stream of nibbles ----

const maps = new WeakMap();
/**
 * Per byte of the data: 1 = a block header or count of a sample (not sound), 2 = a silence block or the first
 * byte of a sample (the decoder starts over); from the ROM header at offset 0. Null when there is none.
 */
export function upd7759Marks(d) {
  if (maps.has(d)) return maps.get(d);
  const rom = upd7759Rom(d, 0);
  let marks = null;
  if (rom) {
    marks = new Uint8Array(d.length);
    marks.fill(1, 0, Math.min(d.length, 5 + 2 * rom.count)); // the header and the table
    for (const s of rom.samples) {
      for (const b of upd7759Blocks(d, s.start)) {
        if (b.kind === 'silence') marks[b.at] = 2;
        else if (b.kind === 'end') marks[b.at] = 1;
        else marks.fill(1, b.at, b.data);
      }
      marks[s.start] = 2;
    }
  }
  maps.set(d, marks);
  return marks;
}

/**
 * Decodes `count` nibbles from nibble `first` (high nibble first) into `out` (9-bit values), as decodeOki does.
 * With a sample ROM header, the bytes of block headers hold the value (they are no sound) and the decoder
 * starts over at each sample; without one, every byte is sound.
 */
export function decodeUpd7759(data, first, count, order, out, o = 0, state = { signal: 0, step: 0 }) {
  const marks = upd7759Marks(data);
  let { signal, step } = state;
  const n = data.length;
  const high = order === 'low' ? 1 : 0;
  for (let k = 0; k < count; k++) {
    const idx = first + k;
    const at = idx >> 1;
    const m = marks && at < n ? marks[at] : 0;
    if (m) {
      if (m === 2) { signal = 0; step = 0; }
      out[o + k] = signal;
      continue;
    }
    const byte = at < n ? data[at] : 0;
    const nib = (idx & 1) === high ? byte >> 4 : byte & 15;
    signal += STEP[step * 16 + nib];
    step += STATE[nib];
    if (step < 0) step = 0; else if (step > 15) step = 15;
    out[o + k] = Math.max(-32768, Math.min(32767, signal));
  }
  state.signal = signal;
  state.step = step;
  return state;
}
