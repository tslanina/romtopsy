// Scan for packed streams without a magic (D113): every offset (at the format's alignment) of the chosen
// families goes through the format's cheap probe, then a full unpack with the scan output limit, then the
// format's plausibility rule. Each format (and option variant) keeps its own hits, skipping offsets inside its
// last hit; at the end overlapping hits are resolved by rank, then by how many hits the variant has (the byte
// order a game uses wins over the other one). Runs as a job in slices. No DOM.

import { FORMATS } from './index.js';
import { createScorer } from '../regularity.js';
import { gbaHomebrew } from '../identify/bytes.js';

const FILL_RUN = 16;
const PREVIEW_BYTES = 4096;

/** 16 equal bytes at s: no stream starts inside fill */
function fillAt(d, s) {
  if (s + FILL_RUN > d.length) return false;
  const v = d[s];
  for (let k = 1; k < FILL_RUN; k++) if (d[s + k] !== v) return false;
  return true;
}

/**
 * Mega Drive pointers: 24-bit addresses after lea abs.l / move(a).l #imm, in tables of longs (a neighbor long
 * also points into the data), and targets of lea (d16,pc). A bitmap over the data length.
 */
function mdPointers(d) {
  const n = d.length;
  const bits = new Uint8Array((n >> 3) + 1);
  const mark = (v) => { bits[v >> 3] |= 1 << (v & 7); };
  // a long whose high byte is small (0, or a load list number as in the Sonic level headers) pointing inside
  const romPtr = (o) => o >= 0 && o + 4 <= n && d[o] < 0x40 && !(d[o + 3] & 1) && ((d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) < n;
  for (let o = 0; o + 4 <= n; o += 2) {
    if ((d[o] & 0xf1) === 0x41 && d[o + 1] === 0xfa) {
      const t = o + 2 + ((((d[o + 2] << 8) | d[o + 3]) << 16) >> 16);
      if (t >= 0 && t < n) mark(t);
    }
    if (o < 2 || !romPtr(o)) continue;
    const op = (d[o - 2] << 8) | d[o - 1];
    const insn = d[o] === 0 && ((op & 0xf1ff) === 0x41f9 || (op & 0xf03f) === 0x203c);
    if (insn || romPtr(o - 4) || romPtr(o + 4)) mark((d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]);
  }
  return (s) => ((bits[s >> 3] >> (s & 7)) & 1) === 1;
}

/** Families worth scanning by the header of the data (null: unknown, scan all). */
export function guessFamilies(d) {
  const ascii = (o, n) => String.fromCharCode(...d.subarray(o, o + n));
  if (d.length >= 0x200 && /^ ?SEGA/.test(ascii(0x100, 5))) return ['sega', 'zlib'];
  const logo = [0x24, 0xff, 0xae, 0x51, 0x69, 0x9a, 0xa2, 0x21];
  const at = (o) => logo.every((b, k) => d[o + k] === b);
  if (d.length >= 0xc0 && at(4)) return ['gba', 'zlib'];        // GBA cartridge
  if (gbaHomebrew(d)) return ['gba', 'zlib'];                    // GBA homebrew without the logo (D128)
  if (d.length >= 0x200 && at(0xc0)) return ['gba', 'ds', 'zlib']; // DS cartridge
  for (const h of [0x7fc0, 0xffc0, 0x7fc0 + 0x200, 0xffc0 + 0x200]) { // SNES LoROM / HiROM, with a copier header
    if (h + 0x20 > d.length) continue;
    const chk = d[h + 0x1e] | (d[h + 0x1f] << 8);
    const cpl = d[h + 0x1c] | (d[h + 0x1d] << 8);
    if (chk && (chk ^ cpl) === 0xffff) return ['snes', 'zlib'];
  }
  return null;
}

/**
 * @param {Uint8Array} data
 * @param {string[]} families
 * @returns {{ hits: Array, done: boolean, progress: number, step(maxBytes): boolean }}
 *   hits (when done): [{ offset, end, size, format, opts, unpacked, preview, previewKind, info }] by offset
 */
export function createPackedScan(data, families) {
  const lanes = [];
  for (const f of FORMATS) {
    if (!f.family || !families.includes(f.family)) continue;
    for (const v of f.variants ?? [{}]) lanes.push({ f, v, busy: 0, hits: [] });
  }
  let isRef = null;
  const scorers = new Map();
  const ctx = {
    isRef: (s) => (isRef ??= mdPointers(data))(s),
    codeScore(cpu, from, to) {
      if (!scorers.has(cpu)) scorers.set(cpu, createScorer(`code:${cpu}`));
      return scorers.get(cpu).score(data, [[from, to]]);
    },
  };
  let pos = 0;
  const n = data.length;
  const job = {
    hits: [],
    done: !lanes.length || !n,
    get progress() { return n ? pos / n : 1; },
    step(maxBytes = 1 << 16) {
      const end = Math.min(n, pos + maxBytes);
      for (; pos < end; pos++) {
        const s = pos;
        let fill = null;
        for (const lane of lanes) {
          const { f, v } = lane;
          if (s < lane.busy || s % f.align || s + 4 > n) continue;
          if (!f.probe(data, s, v) || (f.pre && !f.pre(s, ctx))) continue;
          fill ??= fillAt(data, s);
          if (fill) continue;
          const r = f.unpack(data, s, { ...v, limit: f.limit });
          if (!r.ok || !f.accept(r, s, ctx)) continue;
          lane.hits.push({ offset: s, end: r.end, f, v, r: { length: r.data.length, info: r.info, preview: f.preview ? r.data.slice(0, PREVIEW_BYTES) : null } });
          lane.busy = r.end;
        }
      }
      if (pos >= n && !job.done) finish();
      return job.done;
    },
  };

  function finish() {
    // overlaps: the more reliable format, then the variant with more whole-tile results (a multiple of 16
    // bytes: the variant a game really uses gives them, another one decoding the same bytes mostly does not)
    const round = (lane) => lane.hits.filter((h) => h.r.length % 16 === 0).length;
    for (const lane of lanes) lane.round = round(lane);
    const order = lanes.slice().sort((a, b) => a.f.rank - b.f.rank || b.round - a.round || b.hits.length - a.hits.length);
    const taken = []; // [start, end) sorted by start
    const free = (a, b) => {
      let lo = 0;
      let hi = taken.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (taken[m][0] < b) lo = m + 1;
        else hi = m;
      }
      return !(lo > 0 && taken[lo - 1][1] > a);
    };
    const out = [];
    for (const lane of order) {
      for (const h of lane.hits) {
        if (!free(h.offset, h.end)) continue;
        let i = taken.findIndex((t) => t[0] > h.offset);
        if (i < 0) i = taken.length;
        taken.splice(i, 0, [h.offset, h.end]);
        out.push({
          offset: h.offset, end: h.end, size: h.end - h.offset, format: h.f, opts: h.v,
          unpacked: h.r.length, info: h.r.info ?? '', preview: h.r.preview, previewKind: h.f.preview,
        });
      }
    }
    out.sort((a, b) => a.offset - b.offset);
    job.hits = out;
    job.done = true;
  }

  if (job.done) job.hits = [];
  return job;
}

/** the whole scan at once (tests) */
export function scanPacked(data, families) {
  const job = createPackedScan(data, families);
  while (!job.step(1 << 24));
  return job.hits;
}
