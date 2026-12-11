// More ADPCM and companded formats (D192), from public descriptions and BSD-licensed code:
//  - IMA / DVI ADPCM (the IMA recommendation): 89 steps, 16-bit; PC WAV, Nintendo DS (low nibble first);
//  - Yamaha ADPCM-A (YM2610 / YM2608 rhythm and Neo Geo V ROMs; as ymfm, BSD-3-Clause): the OKI steps, other
//    step changes, a 12-bit accumulator that wraps;
//  - Yamaha ADPCM-B / delta-T (YM2610 B, YM2608, Y8950; as ymfm): the step multiplied by the nibble, 16-bit;
//  - Yamaha YMZ280B and AICA (Dreamcast) ADPCM (as MAME ymz280b.cpp / aica.cpp, BSD-3-Clause): the same scheme
//    with another step table (230/256 … 614/256 against ADPCM-B's 57/64 … 153/64). The difference is about 1 %,
//    but the step error builds up and the signal drifts: ADPCM-B tables on YMZ280B data give a large DC offset
//    and noise, and the reverse runs into the limits (D209). AICA takes the low nibble first;
//  - SNES BRR (fullsnes, blargg's decoder): blocks of 9 bytes, a header (shift, filter, loop, end) and 16 nibbles;
//  - PlayStation SPU ADPCM (psx-spx): blocks of 16 bytes, shift / filter, flags (end, repeat, start), 28 nibbles;
//  - G.711 μ-law and A-law (8-bit companded PCM: ICS2115 μ-law is G.711 with the sign flipped, which sounds the
//    same); Namco C352 μ-law has its own curve (D199).
// Nibble decoders take (data, firstNibble, count, order, out, o, state) like decodeOki; block decoders take
// (data, phase, firstSample, count, out, o, state) where blocks start at phase + k · blockBytes.

const clamp16 = (v) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);
const nibbleAt = (data, idx, high) => {
  const byte = idx >> 1 < data.length ? data[idx >> 1] : 0;
  return (idx & 1) === high ? byte >> 4 : byte & 15;
};

// ---- IMA ----

export const IMA_STEPS = Object.freeze([
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484,
  7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
]);
const IMA_INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];

export function decodeIma(data, first, count, order, out, o = 0, state = { signal: 0, step: 0 }) {
  let { signal, step } = state;
  const high = order === 'high' ? 0 : 1;
  for (let k = 0; k < count; k++) {
    const nib = nibbleAt(data, first + k, high);
    const s = IMA_STEPS[step];
    let diff = s >> 3;
    if (nib & 4) diff += s;
    if (nib & 2) diff += s >> 1;
    if (nib & 1) diff += s >> 2;
    signal = clamp16(nib & 8 ? signal - diff : signal + diff);
    step += IMA_INDEX[nib & 7];
    if (step < 0) step = 0; else if (step > 88) step = 88;
    out[o + k] = signal;
  }
  state.signal = signal;
  state.step = step;
  return state;
}

// ---- Yamaha ADPCM-A ----

const A_STEPS = [16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157,
  173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552];
const A_INC = [-1, -1, -1, -1, 2, 5, 7, 9];

export function decodeAdpcmA(data, first, count, order, out, o = 0, state = { signal: 0, step: 0 }) {
  let { signal, step } = state;
  const high = order === 'low' ? 1 : 0;
  for (let k = 0; k < count; k++) {
    const nib = nibbleAt(data, first + k, high);
    let delta = ((2 * (nib & 7) + 1) * A_STEPS[step]) >> 3;
    if (nib & 8) delta = -delta;
    signal = (((signal + delta) & 0xfff) << 20) >> 20; // 12 bits, wrapping
    step += A_INC[nib & 7];
    if (step < 0) step = 0; else if (step > 48) step = 48;
    out[o + k] = signal;
  }
  state.signal = signal;
  state.step = step;
  return state;
}

// ---- Yamaha ADPCM-B (delta-T), YMZ280B / AICA ----

const B_MIN = 127;
const B_MAX = 24576;

/** A Yamaha delta decoder with step table `scale` (step · scale[n & 7] >> shift; the step is never negative). */
function yamahaDelta(scale, shift) {
  return function decode(data, first, count, order, out, o = 0, state = { signal: 0, step: B_MIN }) {
    let signal = state.signal;
    let step = state.step || B_MIN;
    const high = order === 'low' ? 1 : 0;
    for (let k = 0; k < count; k++) {
      const nib = nibbleAt(data, first + k, high);
      let delta = Math.trunc(((2 * (nib & 7) + 1) * step) / 8);
      if (nib & 8) delta = -delta;
      signal = clamp16(signal + delta);
      step = (step * scale[nib & 7]) >> shift;
      if (step < B_MIN) step = B_MIN; else if (step > B_MAX) step = B_MAX;
      out[o + k] = signal;
    }
    state.signal = signal;
    state.step = step;
    return state;
  };
}

export const decodeAdpcmB = yamahaDelta([57, 57, 57, 57, 77, 102, 128, 153], 6);
export const decodeYmz280b = yamahaDelta([230, 230, 230, 230, 307, 409, 512, 614], 8);

// ---- SNES BRR ----

export const BRR_BLOCK = 9;
export const BRR_SAMPLES = 16;

/** One BRR sample from its nibble and the block header, with the two previous outputs (blargg's arithmetic). */
function brrStep(n, shift, filter, p1, p2raw) {
  let s = shift <= 12 ? (n << shift) >> 1 : n < 0 ? -2048 : 0;
  const p2 = p2raw >> 1;
  if (filter === 1) { s += p1 >> 1; s += (-p1) >> 5; } else if (filter === 2) {
    s += p1; s -= p2; s += p2 >> 4; s += (p1 * -3) >> 6;
  } else if (filter === 3) {
    s += p1; s -= p2; s += (p1 * -13) >> 7; s += (p2 * 3) >> 4;
  }
  s = clamp16(s);
  return ((s << 17) >> 16); // the 15-bit value, doubled with bit 15 lost
}

export function decodeBrr(data, phase, first, count, out, o = 0, state = { p1: 0, p2: 0 }) {
  let { p1, p2 } = state;
  for (let k = 0; k < count; k++) {
    const s = first + k;
    const at = phase + Math.floor(s / BRR_SAMPLES) * BRR_BLOCK;
    const h = at < data.length ? data[at] : 0;
    const i = s % BRR_SAMPLES;
    const byte = at + 1 + (i >> 1) < data.length ? data[at + 1 + (i >> 1)] : 0;
    const n = ((i & 1 ? byte & 15 : byte >> 4) << 28) >> 28;
    const v = brrStep(n, h >> 4, (h >> 2) & 3, p1, p2);
    p2 = p1;
    p1 = v;
    out[o + k] = v;
  }
  state.p1 = p1;
  state.p2 = p2;
  return state;
}

/** The BRR sample starting at `at`: its blocks up to the one with the end flag; null when a header is not valid first. */
export function brrChain(d, at, maxBlocks = 1 << 16) {
  let k = 0;
  for (; k < maxBlocks; k++) {
    const p = at + k * BRR_BLOCK;
    if (p + BRR_BLOCK > d.length) return null;
    const h = d[p];
    if (h >> 4 > 12) return null;
    if (h & 1) return { blocks: k + 1, end: p + BRR_BLOCK, loop: !!(h & 2) };
  }
  return null;
}

/** A whole BRR sample (from `at` to its end block) as floats. */
export function brrSample(d, at) {
  const c = brrChain(d, at);
  const n = (c ? c.blocks : 0) * BRR_SAMPLES;
  const out = new Int16Array(n);
  decodeBrr(d, at, 0, n, out);
  return Float32Array.from(out, (v) => v / 32768);
}

// ---- PlayStation SPU ADPCM ----

export const SPU_BLOCK = 16;
export const SPU_SAMPLES = 28;
const SPU_POS = [0, 60, 115, 98, 122];
const SPU_NEG = [0, 0, -52, -55, -60];

export function decodeSpu(data, phase, first, count, out, o = 0, state = { p1: 0, p2: 0 }) {
  let { p1, p2 } = state;
  for (let k = 0; k < count; k++) {
    const s = first + k;
    const at = phase + Math.floor(s / SPU_SAMPLES) * SPU_BLOCK;
    const h = at < data.length ? data[at] : 0;
    let shift = h & 15;
    if (shift > 12) shift = 9;
    const f = Math.min(4, (h >> 4) & 7);
    const i = s % SPU_SAMPLES;
    const byte = at + 2 + (i >> 1) < data.length ? data[at + 2 + (i >> 1)] : 0;
    const n = ((i & 1 ? byte >> 4 : byte & 15) << 28) >> 28; // low nibble first
    const v = clamp16(((n << 12) >> shift) + ((p1 * SPU_POS[f] + p2 * SPU_NEG[f] + 32) >> 6));
    p2 = p1;
    p1 = v;
    out[o + k] = v;
  }
  state.p1 = p1;
  state.p2 = p2;
  return state;
}

/** The SPU ADPCM stream at `at`: blocks up to the one with the end flag (flags bit 0); null when one is not valid first. */
export function spuChain(d, at, maxBlocks = 1 << 16) {
  for (let k = 0; k < maxBlocks; k++) {
    const p = at + k * SPU_BLOCK;
    if (p + SPU_BLOCK > d.length) return null;
    if ((d[p] & 15) > 12 || d[p] >> 4 > 4 || d[p + 1] > 7) return null;
    if (d[p + 1] & 1) return { blocks: k + 1, end: p + SPU_BLOCK, loop: !!(d[p + 1] & 2) };
  }
  return null;
}

export function spuSample(d, at, blocks = spuChain(d, at)?.blocks ?? 0) {
  const n = blocks * SPU_SAMPLES;
  const out = new Int16Array(n);
  decodeSpu(d, at, 0, n, out);
  return Float32Array.from(out, (v) => v / 32768);
}

// ---- G.711 ----

export const ULAW = Int16Array.from({ length: 256 }, (_, i) => {
  const u = ~i & 0xff;
  const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
  return u & 0x80 ? 0x84 - t : t - 0x84;
});
export const ALAW = Int16Array.from({ length: 256 }, (_, i) => {
  const a = i ^ 0x55;
  let t = (a & 0x0f) << 4;
  const seg = (a & 0x70) >> 4;
  if (seg === 0) t += 8; else if (seg === 1) t += 0x108; else t = (t + 0x108) << (seg - 1);
  return a & 0x80 ? t : -t;
});

// ---- Namco C352 μ-law (D199; as MAME c352.cpp, BSD-3-Clause) ----
// Not G.711: sign and magnitude (bit 7 = negative, magnitude grows with the low 7 bits) on Namco's own curve of
// 16 steps of 1, 8 of 2, 24 of 4, 52 of 8 and 28 of 16 (× 32). On C352 data G.711 decodes to noise.
export const C352_MULAW = (() => {
  const t = new Int16Array(256);
  let j = 0;
  for (let i = 0; i < 128; i++) {
    t[i] = j << 5;
    j += i < 16 ? 1 : i < 24 ? 2 : i < 48 ? 4 : i < 100 ? 8 : 16;
  }
  for (let i = 0; i < 128; i++) t[i + 128] = (~t[i] & 0xffe0) << 16 >> 16;
  return t;
})();
