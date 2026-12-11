// Registry of the unpackers (D113). No DOM.
//
// Each format: id, name, family (scan filter; null = not scanned), align (stream start), unpack(d, s, opts) ->
// { data, src, end, ok, error?, note?, info?, copies, ... }, params (options of the pipeline step and the
// Unpack menu). Scanned formats also have: variants (option sets tried by the scan, e.g. the copy byte order),
// probe(d, s, v) (cheap test before a full unpack), accept(r, s, ctx) (is a scan hit plausible; ctx: isRef(s),
// codeScore(cpu, from, to)), rank (lower = more reliable: wins overlaps), limit (most output bytes in the scan),
// preview (tile format of the thumbnail).
//
// opts of unpack: limit (most output bytes), track (src = input offset per output byte), and the params.
// The acceptance rules were calibrated on 4 MB of random bytes (no hits but Enigma / SNES: 0-2), Sonic 1-3,
// Super Mario World, Zelda: A Link to the Past, Kirby Super Star, EarthBound and five GBA games (D113).

import { rncUnpack } from './rnc.js';
import { lz10, lz11, rl, huffman, biosHeader } from './bios.js';
import { nemesis, kosinski, kosinskiModuled, enigma } from './sega.js';
import { nintendoLz, hal, snesPlausible } from './snes.js';
import { inflateRaw, zlib, zlibHeader, gzip } from './inflate.js';
import { lzss, packBits } from './generic.js';
import { zxZ80, zxSna, zxSzx, ZX_LAYOUT } from './zx.js';

export const FAMILIES = Object.freeze([
  { id: 'sega', name: 'Sega', title: 'Nemesis, Kosinski, Kosinski Moduled, Enigma (Mega Drive)' },
  { id: 'gba', name: 'GBA', title: 'LZ10, RL, Huffman (Game Boy Advance and Nintendo DS BIOS)' },
  { id: 'ds', name: 'DS', title: 'LZ11 (Nintendo DS BIOS; the GBA BIOS has no LZ11)' },
  { id: 'snes', name: 'SNES', title: 'Nintendo LZ (Super Mario World, Zelda) and HAL (Kirby, EarthBound)' },
  { id: 'zlib', name: 'zlib', title: 'zlib streams (deflate with a header and a checksum)' },
]);

/** RNC through the common result shape (the header carries the sizes) */
function rnc(d, s, opts = {}) {
  const r = rncUnpack(d, s);
  if (!r) return { data: new Uint8Array(0), src: null, ok: false, error: 'no RNC header here' };
  // no per-command offsets in the RNC unpacker: every byte maps to the header
  const src = opts.track ? new Uint32Array(r.data.length).fill(s) : null;
  return { data: r.data, src, ok: r.ok, end: s + 18 + r.header.packed, error: r.error, note: r.note, info: `method ${r.header.method}` };
}

// a size made of the type byte again (11 11 11 ..) is pixel data of one color, not a header
const biosSize = (d, s) => (d[s + 1] === d[s] && d[s + 2] === d[s] ? 0 : biosHeader(d, s)?.size ?? 0);
const ratio = (r, s) => r.data.length / Math.max(1, r.end - s);
// tiny BIOS streams are mostly chance hits in tables (a 12-byte LZ11 "stream" of 0x11 bytes)
const big = (r, s) => r.end - s >= 16 && r.data.length >= 64;
const ORDER_LE = { key: 'order', label: 'Copy offset', options: [['le', 'little-endian'], ['be', 'big-endian']] };
const ORDER_BE = { key: 'order', label: 'Copy offset', options: [['be', 'big-endian'], ['le', 'little-endian']] };
const BOTH = [{ order: 'le' }, { order: 'be' }];

export const FORMATS = Object.freeze([
  // ---- Sega Mega Drive ----
  {
    id: 'nemesis', name: 'Nemesis', family: 'sega', align: 2, rank: 0, limit: 1 << 18, preview: 'md4', unpack: nemesis,
    probe: (d, s) => ((d[s] & 0x7f) | d[s + 1]) !== 0 && d[s + 2] >= 0x80 && d[s + 2] !== 0xff && d[s + 3] < 0x80,
    accept: () => true,
  },
  {
    id: 'kosm', name: 'Kosinski Moduled', family: 'sega', align: 2, rank: 1, limit: 1 << 16, preview: 'md4', unpack: kosinskiModuled,
    // every module must give exactly 4 KB (the last one the rest): strong enough without a pointer
    probe: (d, s) => ((d[s] << 8) | d[s + 1]) >= 64 && (d[s + 2] & 1) === 1,
    accept: () => true,
  },
  {
    // whole data regions decode as long Kosinski streams; real ones are pointed to by the code
    id: 'kosinski', name: 'Kosinski', family: 'sega', align: 2, rank: 4, limit: 1 << 16, preview: 'md4', unpack: kosinski,
    probe: (d, s) => (d[s] & 1) === 1,
    pre: (s, ctx) => ctx.isRef(s), accept: (r) => r.data.length >= 64,
  },
  {
    // no failure mode: random bits end on the end code; real maps are pointed to, end clean and are not code
    id: 'enigma', name: 'Enigma', family: 'sega', align: 2, rank: 6, limit: 1 << 16, preview: null, unpack: enigma,
    probe: (d, s) => d[s] >= 1 && d[s] <= 11 && d[s + 1] <= 0x1f,
    pre: (s, ctx) => ctx.isRef(s),
    accept: (r, s, ctx) => r.clean && r.data.length >= 64 && ctx.codeScore('68000', s, r.end) < 1,
  },
  // ---- GBA / DS BIOS ----
  {
    id: 'lz10', name: 'LZ10 (GBA BIOS)', family: 'gba', align: 4, rank: 2, limit: 1 << 20, preview: 'gba4', unpack: lz10,
    probe: (d, s) => d[s] === 0x10 && biosSize(d, s) >= 32 && !(d[s + 4] & 0x80),
    accept: (r, s) => r.copies > 0 && big(r, s),
  },
  {
    id: 'lz11', name: 'LZ11 (DS BIOS)', family: 'ds', align: 4, rank: 2, limit: 1 << 20, preview: 'gba4', unpack: lz11,
    probe: (d, s) => d[s] === 0x11 && biosSize(d, s) >= 32 && !(d[s + 4] & 0x80),
    accept: (r, s) => r.copies > 1 && ratio(r, s) <= 64 && big(r, s),
  },
  {
    id: 'huffman', name: 'Huffman (GBA BIOS)', family: 'gba', align: 4, rank: 3, limit: 1 << 20, preview: 'gba4', unpack: huffman,
    probe: (d, s) => (d[s] === 0x24 || d[s] === 0x28) && biosSize(d, s) >= 32,
    accept: (r, s) => ratio(r, s) >= 1.05 && r.data.length % 4 === 0 && r.treeUse >= 0.9 && big(r, s),
  },
  {
    id: 'rl', name: 'RL (GBA BIOS)', family: 'gba', align: 4, rank: 5, limit: 1 << 20, preview: 'gba4', unpack: rl,
    probe: (d, s) => d[s] === 0x30 && biosSize(d, s) >= 32,
    accept: (r, s) => r.waste === 0 && r.commands >= 6 && ratio(r, s) >= 1.25 && big(r, s),
  },
  // ---- SNES ----
  {
    id: 'nlz', name: 'Nintendo LZ (LC_LZ2)', family: 'snes', align: 1, rank: 7, limit: 1 << 16, preview: 'snes2', unpack: nintendoLz,
    variants: BOTH, params: [ORDER_LE],
    probe: (d, s, v) => snesPlausible(d, s, false, v.order === 'be', 1 << 16),
    accept: () => true,
  },
  {
    id: 'hal', name: 'HAL', family: 'snes', align: 1, rank: 7, limit: 1 << 16, preview: 'snes2', unpack: hal,
    variants: BOTH, params: [ORDER_BE],
    probe: (d, s, v) => snesPlausible(d, s, true, v.order === 'be', 1 << 16),
    accept: () => true,
  },
  // ---- deflate ----
  {
    id: 'zlib', name: 'zlib', family: 'zlib', align: 1, rank: 0, limit: 64 << 20, preview: null, unpack: zlib,
    probe: zlibHeader, accept: (r) => r.data.length >= 16,
  },
  { id: 'gzip', name: 'gzip', family: null, align: 1, unpack: gzip },
  { id: 'deflate', name: 'Deflate (raw)', family: null, align: 1, unpack: inflateRaw },
  // ---- header in rules.json / no header (manual only) ----
  { id: 'rnc', name: 'RNC ProPack', family: null, align: 1, unpack: rnc },
  {
    id: 'lzss', name: 'LZSS (Okumura)', family: null, align: 1, unpack: lzss,
    params: [
      { key: 'size', label: 'Unpacked size', number: true },
      { key: 'packed', label: 'Packed length', number: true },
      { key: 'fill', label: 'Window fill', options: [[0x20, '0x20'], [0, '0x00']] },
    ],
  },
  {
    id: 'packbits', name: 'PackBits (RLE)', family: null, align: 1, unpack: packBits,
    params: [
      { key: 'size', label: 'Unpacked size', number: true },
      { key: 'packed', label: 'Packed length', number: true },
    ],
  },
  // ---- snapshots: the memory they hold (D146; found by Identify) ----
  { id: 'zx-z80', name: 'ZX Spectrum .z80 snapshot', family: null, align: 1, unpack: zxZ80, params: [ZX_LAYOUT] },
  { id: 'zx-sna', name: 'ZX Spectrum .sna snapshot', family: null, align: 1, unpack: zxSna, params: [ZX_LAYOUT] },
  { id: 'zx-szx', name: 'ZX Spectrum .szx snapshot', family: null, align: 1, unpack: zxSzx, params: [ZX_LAYOUT] },
]);

export const FORMAT_BY_ID = Object.freeze(Object.fromEntries(FORMATS.map((f) => [f.id, f])));

/** the format's options with defaults for the missing ones */
export function formatOptions(id, opts = {}) {
  const out = {};
  for (const p of FORMAT_BY_ID[id]?.params ?? []) {
    const v = opts[p.key];
    if (p.number) out[p.key] = Number.isInteger(v) && v >= 0 ? v : 0;
    else out[p.key] = p.options.some(([k]) => k === v) ? v : p.options[0][0];
  }
  return out;
}

/** short text of the options ("big-endian") */
export function optionsText(id, opts = {}) {
  return (FORMAT_BY_ID[id]?.params ?? []).filter((p) => !p.number || opts[p.key])
    .map((p) => (p.number ? `${p.label.toLowerCase()} ${opts[p.key]}` : p.options.find(([k]) => k === opts[p.key])?.[1]))
    .filter(Boolean).join(', ');
}

/** unpacks with format id at s (unknown id: a failed result) */
export function unpackAt(id, d, s, opts = {}) {
  const f = FORMAT_BY_ID[id];
  if (!f) return { data: new Uint8Array(0), src: null, ok: false, error: `unknown format ${id}` };
  if (s < 0 || s >= d.length) return { data: new Uint8Array(0), src: null, ok: false, error: 'the offset is outside the data' };
  return f.unpack(d, s, { ...formatOptions(id, opts), limit: opts.limit, track: opts.track });
}
