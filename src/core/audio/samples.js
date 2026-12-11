// Sample ROMs and sample streams found in the data (D192), and their samples decoded for Listen / WAV.
//  - OKI MSM6295: the first 1 KB of its ROM (or of each 256 KB bank) is a table of 128 entries of 8 bytes:
//    start (18 bits, big-endian, 3 bytes), end (3 bytes), 2 unused; entry 0 is not played. Samples are OKI ADPCM,
//    high nibble first, at 1 MHz / 132 (pin 7 high: 7576 Hz) or 1 MHz / 165 (6061 Hz) for the usual 1 MHz clock.
//  - SNES BRR and PlayStation SPU ADPCM streams: runs of valid blocks ending in a block with the end flag.

import { decodeOki } from './adpcm-oki.js';
import { upd7759Decode } from './adpcm-upd7759.js';
import { brrChain, brrSample, spuChain, spuSample, BRR_BLOCK, BRR_SAMPLES, SPU_BLOCK, SPU_SAMPLES } from './adpcm-more.js';
import { roughness } from './which.js';

export const OKI_TABLE = 0x400;
export const OKI_BANK = 0x40000;
export const OKI_RATE = 7576;

/**
 * The OKI MSM6295 sample table at s (for a ROM or bank of up to 256 KB from s): the samples, or null. Entries are
 * either empty (all 00 or all FF) or a start at or past the table, an end after it, inside the bank and the data;
 * every entry must be one of these, and at least 2 must be samples.
 */
export function okiTable(d, s = 0) {
  if (s + OKI_TABLE > d.length) return null;
  const limit = Math.min(d.length, s + OKI_BANK);
  const samples = [];
  for (let i = 1; i < 128; i++) {
    const p = s + i * 8;
    let same = 1;
    for (let k = 1; k < 8; k++) if (d[p + k] === d[p]) same++;
    if (same === 8) continue; // empty: 00, FF, or the silence 88 of some games
    if (d[p] === d[p + 1] && d[p] === d[p + 2] && d[p + 3] === d[p] && d[p + 4] === d[p] && d[p + 5] === d[p]) continue;
    const start = ((d[p] << 16) | (d[p + 1] << 8) | d[p + 2]) & 0x3ffff;
    const end = ((d[p + 3] << 16) | (d[p + 4] << 8) | d[p + 5]) & 0x3ffff;
    if ((d[p] & 0xfc) || (d[p + 3] & 0xfc)) return null; // 18-bit addresses
    if (start < OKI_TABLE || end <= start || s + end >= limit) return null;
    samples.push({ index: i, start: s + start, end: s + end + 1 });
  }
  if (samples.length < 2) return null;
  // samples that overlap a lot are a table by chance
  const sorted = [...samples].sort((a, b) => a.start - b.start);
  let overlap = 0;
  for (let i = 1; i < sorted.length; i++) if (sorted[i].start < sorted[i - 1].end - 16) overlap++;
  if (overlap > sorted.length / 4) return null;
  return { start: s, samples, end: Math.max(...samples.map((x) => x.end)) };
}

/** The OKI tables of the data: at 0 and at every 256 KB bank (combined sample ROMs, banked boards). */
export function okiTables(d) {
  const out = [];
  for (let s = 0; s + OKI_TABLE <= d.length; s += OKI_BANK) {
    const t = okiTable(d, s);
    if (t) out.push(t);
  }
  return out;
}

export function okiSample(d, start, end) {
  const n = (end - start) * 2;
  const out = new Int16Array(n);
  decodeOki(d, start * 2, n, 'high', out);
  return Float32Array.from(out, (v) => v / 2048);
}

// ---- streams of blocks ----

const MIN_BLOCKS = 16;

/**
 * A decoded stream that sounds like sound: not clipped, smoother than noise, not a random walk. Random bytes
 * that happen to pass as blocks decode to saturated noise (a BRR shift of 12 on random nibbles).
 */
function soundLike(pcm) {
  const m = roughness(pcm);
  return !!m && m.clip < 0.005 && m.rough < 1.6 && m.wander < 0.5;
}

/**
 * BRR samples starting in [a, b): at every offset, a chain of at least MIN_BLOCKS valid blocks that ends with the
 * end flag and passes brrLooksReal; found samples are skipped over. A chain can start in bytes before the sample
 * that happen to be valid headers, so it is also tried from its first sound and from where its loop flag settles.
 * @returns { hits: [{ start, end, blocks, loop }], next } (next: where a following call goes on)
 */
export function scanBrr(d, a = 0, b = d.length, maxHits = 2000, reach = { at: new Float64Array(BRR_BLOCK) }) {
  const out = [];
  let p = a;
  for (; p < b && p + BRR_BLOCK * MIN_BLOCKS <= d.length && out.length < maxHits; p++) {
    const h = d[p];
    if (h >> 4 > 12 || h & 1) continue;
    // a chain from p + 9k runs into the same blocks as the one from p and stops where it stops: each chain is
    // looked at once, from a few places a sample can start (its first block, the block before its first sound)
    const cls = p % BRR_BLOCK;
    if (p < reach.at[cls]) continue;
    const c = brrChain(d, p, 4096);
    reach.at[cls] = c ? c.end : chainStop(d, p);
    if (!c || c.blocks < MIN_BLOCKS) continue;
    let firstLoud = p;
    while (firstLoud < c.end && d.subarray(firstLoud + 1, firstLoud + BRR_BLOCK).every((v) => !v)) firstLoud += BRR_BLOCK;
    // the loop flag is the same in every block of a sample but its last: back from the end while it holds
    const lastBody = c.end - 2 * BRR_BLOCK;
    let settled = lastBody;
    while (settled - BRR_BLOCK >= p && ((d[settled - BRR_BLOCK] ^ d[lastBody]) & 2) === 0) settled -= BRR_BLOCK;
    const starts = [...new Set([p, firstLoud - BRR_BLOCK, firstLoud, settled])].filter((q) => q >= p && q < c.end);
    const hit = starts.find((q) => brrLooksReal(d, q, c.end));
    if (hit === undefined) continue;
    const blocks = (c.end - hit) / BRR_BLOCK;
    out.push({ start: hit, end: c.end, blocks, loop: c.loop });
    p = c.end - 1;
  }
  return { hits: out, next: p, reach };
}

/**
 * The BRR blocks [q, end) as a sample an encoder made (D199, measured on 103 samples that 6 SNES games had in
 * their APU RAM, found in their ROMs, against valid chains in 20 Mega Drive ROMs: 95 % of the samples pass, 7 of
 * 6483 chains): headers of 3 or more kinds and sound in half the blocks or more; the loop flag the same in every
 * block but the last; the shift (the loudness) jumping by more than 3 at no more than 1 block in 10; the nibbles
 * of the sounding blocks as often +x as −x (prediction errors) and at most 40 % zero. Not how it sounds: games
 * use filter 0 alone, and drums and noise are as rough as noise.
 */
function brrLooksReal(d, q, end) {
  const blocks = (end - q) / BRR_BLOCK;
  if (blocks < MIN_BLOCKS) return false;
  const heads = new Set();
  const nh = new Uint32Array(16);
  const loopBit = d[q] & 2;
  let loud = 0;
  let jumps = 0;
  for (let k = 0; k < blocks; k++) {
    const r = q + k * BRR_BLOCK;
    const h = d[r];
    heads.add(h & 0xfc);
    if (k < blocks - 1 && (h & 2) !== loopBit) return false;
    if (k && Math.abs((h >> 4) - (d[r - BRR_BLOCK] >> 4)) > 3) jumps++;
    let any = false;
    for (let j = 1; j < BRR_BLOCK; j++) if (d[r + j]) { any = true; break; }
    if (!any) continue;
    loud++;
    for (let j = 1; j < BRR_BLOCK; j++) { nh[d[r + j] >> 4]++; nh[d[r + j] & 15]++; }
  }
  if (heads.size < 3 || loud < blocks / 2 || jumps > (blocks - 1) * 0.1) return false;
  const total = loud * 16;
  let asym = 0;
  for (let x = 1; x < 8; x++) asym += Math.abs(nh[x] - nh[16 - x]);
  return asym <= total * 0.2 && nh[0] <= total * 0.4;
}

/** Where a BRR chain from p stops being valid (the first bad header, or 4096 blocks on). */
function chainStop(d, p) {
  let q = p;
  for (let k = 0; k < 4096 && q + BRR_BLOCK <= d.length; k++, q += BRR_BLOCK) if (d[q] >> 4 > 12) break;
  return q;
}

/** PlayStation SPU ADPCM streams starting at 16-byte aligned offsets (from 0) of [a, b): as scanBrr. */
export function scanSpu(d, a = 0, b = d.length, maxHits = 2000) {
  const out = [];
  let p = Math.ceil(a / SPU_BLOCK) * SPU_BLOCK;
  let reach = 0;
  for (; p < b && p + SPU_BLOCK * MIN_BLOCKS <= d.length && out.length < maxHits; p += SPU_BLOCK) {
    if (d[p + 1] & 1 || p < reach) continue;
    const c = spuChain(d, p, 1 << 16);
    if (!c) {
      let q = p; // the same blocks from the next offsets: skip to the first one that is not valid
      while (q + SPU_BLOCK <= d.length && (d[q] & 15) <= 12 && d[q] >> 4 <= 4 && d[q + 1] <= 7 && !(d[q + 1] & 1)) q += SPU_BLOCK;
      reach = q;
      continue;
    }
    reach = c.end;
    if (c.blocks < MIN_BLOCKS) continue;
    const heads = new Set();
    let loud = 0;
    for (let k = 0; k < c.blocks; k++) {
      const q = p + k * SPU_BLOCK;
      heads.add(d[q]);
      for (let j = 2; j < SPU_BLOCK; j++) if (d[q + j]) { loud++; break; }
    }
    if (heads.size < 3 || loud < c.blocks / 2) continue;
    if (!soundLike(spuSample(d, p, c.blocks))) continue;
    out.push({ start: p, end: c.end, blocks: c.blocks, loop: c.loop });
    p = c.end - SPU_BLOCK;
  }
  return { hits: out, next: p };
}

export const blockSamples = { brr: BRR_SAMPLES / BRR_BLOCK, spu: SPU_SAMPLES / SPU_BLOCK };

/**
 * A sample of a Ripper item decoded for a WAV: { rate, pcm } — format.audio says how (upd7759, oki, brr, spu).
 */
export function decodeItem(d, it) {
  const f = it.format;
  if (f.audio === 'upd7759') return upd7759Decode(d, it.offset);
  if (f.audio === 'oki') return { rate: f.rate, pcm: okiSample(d, it.offset, it.offset + it.size) };
  if (f.audio === 'brr') return { rate: f.rate, pcm: brrSample(d, it.offset) };
  if (f.audio === 'spu') return { rate: f.rate, pcm: spuSample(d, it.offset, Math.floor(it.size / SPU_BLOCK)) };
  return null;
}
