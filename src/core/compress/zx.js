// ZX Spectrum snapshots (D146): .z80 (versions 1, 2, 3), .sna (48K, 128K) and .szx (zx-state) unpacked to the
// memory they hold. Written from the published format descriptions (the .z80 and .sna formats as documented by
// their emulators and World of Spectrum, the zx-state specification of Spectaculator). No DOM.
//
// The result is RAM, no ROM (a snapshot has none):
//   48K (and 16K, Timex): 48 KB = addresses 0x4000-0xFFFF, so Disasm works with base 0x4000 and the screen is at 0;
//   128K and later: option "layout" — 'banks': banks 0-7 in order (bank n at n * 16 KB, the screen in bank 5 at
//   0x14000); 'cpu': the 48 KB the CPU sees (banks 5, 2 and the one paged at 0xC000), then the other banks in order.
// src maps every output byte to the input byte (or the RLE command) it came from; banks come in file order, so
// src is not sorted (unsorted: true).

import { zlib } from './inflate.js';

const K16 = 0x4000;
const K48 = 0xc000;
export const ZX_LAYOUT = { key: 'layout', label: 'Memory', options: [['banks', 'banks 0–7 (128K)'], ['cpu', 'as the CPU sees it (5, 2, paged)']] };

const w16 = (d, i) => d[i] | (d[i + 1] << 8);
const hex = (n, w = 4) => `0x${n.toString(16).toUpperCase().padStart(w, '0')}`;

// ---- .z80 ----

// hardware mode byte (34) -> model; v2 and v3 number them differently from 3 on
const Z80_V2 = { 0: '48K', 1: '48K + Interface 1', 2: '48K + SamRam', 3: '128K', 4: '128K + Interface 1' };
const Z80_V3 = {
  0: '48K', 1: '48K + Interface 1', 2: '48K + SamRam', 3: '48K + M.G.T.', 4: '128K', 5: '128K + Interface 1',
  6: '128K + M.G.T.', 7: '+3', 8: '+3', 9: 'Pentagon 128K', 10: 'Scorpion 256K', 11: 'Didaktik Kompakt', 12: '+2',
  13: '+2A', 14: 'TC2048', 15: 'TC2068', 128: 'TS2068',
};
const Z80_128_V2 = new Set([3, 4]);
const Z80_128_V3 = new Set([4, 5, 6, 7, 8, 9, 10, 12, 13]);

/**
 * The header of a .z80 snapshot at s, or null: { version, model, is128, pc, sp, im, border, port7ffd, dataAt,
 * compressed (v1) }.
 */
export function z80Header(d, s = 0) {
  if (s + 34 > d.length) return null;
  const im = d[s + 29] & 3;
  if (im === 3) return null;
  let flags = d[s + 12];
  if (flags === 0xff) flags = 1; // v1 compatibility
  const regs = { sp: w16(d, s + 8), i: d[s + 10], im, border: (flags >> 1) & 7, iff1: d[s + 27] ? 1 : 0, iff2: d[s + 28] ? 1 : 0 };
  const pc1 = w16(d, s + 6);
  if (pc1 !== 0) return { version: 1, model: '48K', is128: false, pc: pc1, ...regs, port7ffd: 0, dataAt: s + 30, compressed: (flags & 0x20) !== 0 };
  const ext = w16(d, s + 30);
  if (ext !== 23 && ext !== 54 && ext !== 55) return null;
  const version = ext === 23 ? 2 : 3;
  const hw = d[s + 34];
  // emulators also write the v3 numbers into v2 files (9: Pentagon): a number v2 does not have means the v3 one
  const v2 = version === 2 && hw in Z80_V2;
  const names = v2 ? Z80_V2 : Z80_V3;
  if (!(hw in names)) return null;
  const is128 = (v2 ? Z80_128_V2 : Z80_128_V3).has(hw);
  let model = names[hw];
  if (d[s + 37] & 0x80) { // "modify hardware": 48K -> 16K, 128K -> +2, +3 -> +2A
    if (!is128) model = '16K';
    else if (hw === 7 || hw === 8) model = '+2A';
    else if (hw <= 5) model = '+2';
  }
  return { version, model, is128, pc: w16(d, s + 32), ...regs, port7ffd: is128 ? d[s + 35] : 0, dataAt: s + 32 + ext, hw };
}

/**
 * The .z80 RLE (ED ED nn bb: nn copies of bb) from d[p] until `end` (or `stop` output bytes, or the v1 end marker
 * 00 ED ED 00 when `marker`) into out at o. Returns { p, o } after it.
 */
function unrle(d, p, end, out, o, stop, src, marker) {
  while (p < end && o < stop) {
    if (marker && d[p] === 0 && d[p + 1] === 0xed && d[p + 2] === 0xed && d[p + 3] === 0) return { p: p + 4, o, marked: true };
    if (d[p] === 0xed && d[p + 1] === 0xed && p + 3 < end) {
      const n = d[p + 2];
      const b = d[p + 3];
      for (let k = 0; k < n && o < stop; k++) {
        if (src) src[o] = p;
        out[o++] = b;
      }
      p += 4;
    } else {
      if (src) src[o] = p;
      out[o++] = d[p++];
    }
  }
  return { p, o, marked: false };
}

/** where a v2/v3 page of a 48K model goes in the 48 KB image (-1: not memory) */
const page48 = (n) => (n === 8 ? 0 : n === 4 ? K16 : n === 5 ? 2 * K16 : -1);

/** The pages of a .z80 v2/v3 at h.dataAt: [{ page, at (data), len, packed }] chained to the end of the data, or null. */
function z80Pages(d, h) {
  const pages = [];
  let p = h.dataAt;
  while (p + 3 <= d.length) {
    const len = w16(d, p);
    const page = d[p + 2];
    const packed = len !== 0xffff;
    const n = packed ? len : K16;
    if (p + 3 + n > d.length) return { pages, end: p, truncated: true };
    pages.push({ page, at: p + 3, len: n, packed });
    p += 3 + n;
    if (pages.length > 32) break;
  }
  return { pages, end: p, truncated: p !== d.length };
}

export function zxZ80(d, s = 0, opts = {}) {
  const h = z80Header(d, s);
  if (!h) return fail('no .z80 header here');
  const track = !!opts.track;
  if (h.version === 1) {
    const out = new Uint8Array(K48);
    const src = track ? new Uint32Array(K48).fill(s) : null;
    let end;
    let ok;
    let note;
    if (h.compressed) {
      const r = unrle(d, h.dataAt, d.length, out, 0, K48, src, true);
      // the end marker after a full 48 KB belongs to the snapshot
      const marker = !r.marked && d[r.p] === 0 && d[r.p + 1] === 0xed && d[r.p + 2] === 0xed && d[r.p + 3] === 0;
      end = marker ? r.p + 4 : r.p;
      ok = r.o === K48;
      if (!ok) note = `the packed memory ends after ${r.o} bytes`;
    } else {
      const n = Math.min(K48, d.length - h.dataAt);
      out.set(d.subarray(h.dataAt, h.dataAt + n));
      if (src) for (let i = 0; i < n; i++) src[i] = h.dataAt + i;
      end = h.dataAt + n;
      ok = n === K48;
      if (!ok) note = `only ${n} bytes of memory`;
    }
    return { data: out, src, end, ok, note, info: info(h, '.z80 v1'), snapshot: h, unsorted: false };
  }
  const { pages, end, truncated } = z80Pages(d, h);
  const banks = new Map(); // memory index -> { at, len, packed } of its page
  for (const pg of pages) {
    const k = h.is128 ? pg.page - 3 : page48(pg.page);
    if (h.is128 ? k >= 0 && k < 16 : k >= 0) banks.set(h.is128 ? k : k / K16, pg);
  }
  const fill = (out, src, o, pg) => {
    if (pg.packed) unrle(d, pg.at, pg.at + pg.len, out, o, o + K16, src, false);
    else {
      out.set(d.subarray(pg.at, pg.at + K16), o);
      if (src) for (let i = 0; i < K16; i++) src[o + i] = pg.at + i;
    }
  };
  const r = build(h, banks, fill, opts, s, track);
  return { ...r, end, ok: r.ok && !truncated, note: truncated ? 'the last page is cut short' : r.note, info: info(h, `.z80 v${h.version}`, r.order), snapshot: h, unsorted: true };
}

/**
 * The memory image from banks: Map(index -> page). 48K: index 0-2 = 0x4000, 0x8000, 0xC000. 128K: bank number.
 * fill(out, src, at, page) copies one page.
 */
function build(h, banks, fill, opts, s, track) {
  if (!h.is128) {
    const out = new Uint8Array(K48);
    const src = track ? new Uint32Array(K48).fill(s) : null;
    let missing = 0;
    for (let i = 0; i < 3; i++) {
      const pg = banks.get(i);
      if (pg) fill(out, src, i * K16, pg);
      else missing++;
    }
    // a 16K model has only 0x4000-0x7FFF
    const ok = missing === 0 || (h.model === '16K' && banks.has(0));
    return { data: out, src, ok, note: ok ? undefined : `${missing} of 3 memory pages missing` };
  }
  const count = Math.max(8, ...[...banks.keys()].map((k) => k + 1));
  const paged = h.port7ffd & 7;
  const order = opts.layout === 'cpu'
    ? [5, 2, paged, ...Array.from({ length: count }, (_, i) => i).filter((i) => i !== 5 && i !== 2 && i !== paged)]
    : Array.from({ length: count }, (_, i) => i);
  const out = new Uint8Array(order.length * K16);
  const src = track ? new Uint32Array(out.length).fill(s) : null;
  const lacking = [];
  order.forEach((b, i) => {
    const pg = banks.get(b);
    if (pg) fill(out, src, i * K16, pg);
    else if (!lacking.includes(b)) lacking.push(b);
  });
  return { data: out, src, ok: lacking.length === 0, note: lacking.length ? `bank${lacking.length > 1 ? 's' : ''} ${lacking.join(', ')} missing` : undefined, order };
}

// ---- .sna ----

const SNA48 = 27 + K48;
const SNA128 = [SNA48 + 4 + 5 * K16, SNA48 + 4 + 6 * K16];

/** The header of a .sna snapshot (whole data, by its size), or null: { model, is128, pc, sp, im, border, port7ffd }. */
export function snaHeader(d) {
  const is128 = SNA128.includes(d.length);
  if (d.length !== SNA48 && !is128) return null;
  const im = d[25];
  const border = d[26] & 7; // bytes 19 (IFF2 in bit 2) and 26 (border) often carry junk in their other bits
  if (im > 2) return null;
  const sp = w16(d, 23);
  let pc;
  let port7ffd = 0;
  if (is128) {
    pc = w16(d, SNA48);
    port7ffd = d[SNA48 + 2];
    if (port7ffd & 0xc0) return null; // bits 6-7 are unused
  } else {
    // the 48K format keeps PC on the stack (the emulator runs RETN)
    if (sp < 0x4000 || sp > 0xfffe) return null;
    pc = w16(d, 27 + sp - 0x4000);
  }
  return { version: 0, model: is128 ? '128K' : '48K', is128, pc, sp, i: d[0], im, border, port7ffd, iff2: (d[19] >> 2) & 1 };
}

export function zxSna(d, s = 0, opts = {}) {
  const h = s === 0 ? snaHeader(d) : null;
  if (!h) return fail('no .sna snapshot here (the whole data, 49179, 131103 or 147487 bytes)');
  const banks = new Map();
  const at = (k) => ({ at: 27 + k * K16 });
  if (!h.is128) {
    for (let i = 0; i < 3; i++) banks.set(i, at(i));
  } else {
    const paged = h.port7ffd & 7;
    banks.set(5, at(0));
    banks.set(2, at(1));
    banks.set(paged, at(2));
    let p = SNA48 + 4;
    for (let b = 0; b < 8; b++) {
      if (b === 5 || b === 2 || b === paged) continue;
      banks.set(b, { at: p });
      p += K16;
    }
  }
  const fill = (out, src, o, pg) => {
    out.set(d.subarray(pg.at, pg.at + K16), o);
    if (src) for (let i = 0; i < K16; i++) src[o + i] = pg.at + i;
  };
  const r = build(h, banks, fill, opts, s, !!opts.track);
  return { ...r, end: d.length, info: info(h, '.sna', r.order), snapshot: h, unsorted: h.is128 };
}

// ---- .szx (zx-state) ----

const SZX_MODELS = ['16K', '48K', '128K', '+2', '+2A', '+3', '+3e', 'Pentagon 128K', 'TC2048', 'TC2068', 'Scorpion 256K',
  'ZX Spectrum SE', 'TS2068', 'Pentagon 512K', 'Pentagon 1024K', '48K (NTSC)', '128Ke'];
const SZX_48 = new Set([0, 1, 8, 9, 12, 15]);

/** The blocks of a .szx at s: { header, blocks: [{ id, at, size }], end } or null. */
function szxBlocks(d, s) {
  if (s + 8 > d.length || d[s] !== 0x5a || d[s + 1] !== 0x58 || d[s + 2] !== 0x53 || d[s + 3] !== 0x54) return null;
  const blocks = [];
  let p = s + 8;
  while (p + 8 <= d.length) {
    const id = String.fromCharCode(d[p], d[p + 1], d[p + 2], d[p + 3]);
    const size = (d[p + 4] | (d[p + 5] << 8) | (d[p + 6] << 16) | (d[p + 7] << 24)) >>> 0;
    if (!/^[A-Z0-9][A-Z0-9 \0]{3}$/.test(id) || p + 8 + size > d.length) break; // "JOY\0"
    blocks.push({ id, at: p + 8, size });
    p += 8 + size;
  }
  return { machine: d[s + 6], major: d[s + 4], minor: d[s + 5], blocks, end: p };
}

/** The header of a .szx snapshot at s, or null. */
export function szxHeader(d, s = 0) {
  const z = szxBlocks(d, s);
  if (!z) return null;
  const machine = z.machine;
  const is128 = !SZX_48.has(machine);
  const r = z.blocks.find((b) => b.id === 'Z80R' && b.size >= 29);
  const c = z.blocks.find((b) => b.id === 'SPCR' && b.size >= 2);
  return {
    version: `${z.major}.${z.minor}`, model: SZX_MODELS[machine] ?? `machine ${machine}`, is128,
    pc: r ? w16(d, r.at + 22) : 0, sp: r ? w16(d, r.at + 20) : 0, i: r ? d[r.at + 24] : 0, im: r ? d[r.at + 28] : 0,
    border: c ? d[c.at] & 7 : 0, port7ffd: c && is128 ? d[c.at + 1] : 0, blocks: z.blocks, end: z.end,
  };
}

export function zxSzx(d, s = 0, opts = {}) {
  const h = szxHeader(d, s);
  if (!h) return fail('no .szx (ZXST) header here');
  const banks = new Map();
  const pages = []; // decoded pages: [bank, { data, at }]
  let bad = 0;
  for (const b of h.blocks.filter((x) => x.id === 'RAMP' && x.size >= 3)) {
    const packed = (d[b.at] & 1) !== 0;
    const page = d[b.at + 2];
    let mem;
    if (packed) {
      const r = zlib(d.subarray(0, b.at + b.size), b.at + 3, { limit: K16 });
      if (!r.ok || r.data.length !== K16) { bad++; continue; }
      mem = r.data;
    } else {
      mem = d.subarray(b.at + 3, b.at + 3 + K16);
      if (mem.length !== K16) { bad++; continue; }
    }
    pages.push([page, { mem, at: b.at + 3 }]);
  }
  for (const [page, pg] of pages) {
    if (h.is128) banks.set(page, pg);
    else if (page === 5 || page === 2 || page === 0) banks.set(page === 5 ? 0 : page === 2 ? 1 : 2, pg);
  }
  const fill = (out, src, o, pg) => {
    out.set(pg.mem, o);
    if (src) src.fill(pg.at, o, o + K16); // a packed page maps to its block
  };
  const r = build(h, banks, fill, opts, s, !!opts.track);
  const note = [r.note, bad ? `${bad} page${bad > 1 ? 's' : ''} could not be read` : null].filter(Boolean).join('; ') || undefined;
  return { ...r, ok: r.ok && !bad, note, end: h.end, info: info(h, `.szx ${h.version}`, r.order), snapshot: h, unsorted: true };
}

// ---- common ----

function fail(error) {
  return { data: new Uint8Array(0), src: null, ok: false, error };
}

function info(h, what, order) {
  const parts = [`${what}, ${h.model}`, `PC ${hex(h.pc)}`, `SP ${hex(h.sp)}`, `IM ${h.im}`];
  if (h.is128) parts.push(`bank ${h.port7ffd & 7} at 0xC000`, `screen in bank ${h.port7ffd & 8 ? 7 : 5}`);
  if (order) parts.push(`memory: banks ${order.join(' ')}`);
  return parts.join(', ');
}

/**
 * A snapshot in the whole data (from offset 0), checked by unpacking it: { format, header, result } or null.
 * The .z80 must end where its memory ends (v1: the packed 48 KB; v2 / v3: the last page), a .sna has an exact
 * size, a .szx its ZXST magic.
 */
export function zxSnapshot(d) {
  if (d.length < 34 || d.length > 600 * 1024) return null;
  if (d[0] === 0x5a && d[1] === 0x58 && d[2] === 0x53 && d[3] === 0x54) {
    const r = zxSzx(d, 0);
    return r.data.length ? { format: 'zx-szx', header: r.snapshot, result: r } : null;
  }
  const sna = snaHeader(d);
  if (sna) {
    const r = zxSna(d, 0);
    return { format: 'zx-sna', header: sna, result: r };
  }
  const h = z80Header(d, 0);
  if (!h) return null;
  if (h.version === 1) {
    // the packed memory ends at the end of the file (an end marker may follow); unpacked: exactly 48 KB
    if (!h.compressed) return d.length === 30 + K48 ? { format: 'zx-z80', header: h, result: zxZ80(d, 0) } : null;
    const r = zxZ80(d, 0);
    return r.ok && d.length - r.end <= 4 ? { format: 'zx-z80', header: h, result: r } : null;
  }
  const { pages, truncated } = z80Pages(d, h);
  if (truncated || !pages.length) return null;
  const r = zxZ80(d, 0);
  return r.data.length ? { format: 'zx-z80', header: h, result: r } : null;
}

/**
 * Where the code runs from, as offsets in the memory the CPU sees (48 KB from 0x4000, the 'cpu' layout of a 128K):
 * PC, and with interrupt mode 2 the handler its vector table names (the word at I * 256 + 0xFF). In the RAM only.
 */
export function zxEntries(h, mem) {
  const out = [];
  if (h.pc >= 0x4000) out.push(h.pc - 0x4000);
  if (h.im === 2 && h.i !== undefined) {
    const v = ((h.i << 8) | 0xff) - 0x4000;
    if (v >= 0 && v + 1 < Math.min(K48, mem.length)) {
      const a = mem[v] | (mem[v + 1] << 8);
      if (a >= 0x4000) out.push(a - 0x4000);
    }
  }
  return [...new Set(out)];
}

/** The offset of the screen (0x4000) in the unpacked memory of a header, for a layout. */
export function zxScreenOffset(h, layout = 'banks') {
  if (!h.is128) return 0;
  const bank = h.port7ffd & 8 ? 7 : 5;
  if (layout === 'cpu') {
    const paged = h.port7ffd & 7;
    if (bank === 5) return 0;
    if (paged === 7) return 2 * K16;
    const rest = Array.from({ length: 8 }, (_, i) => i).filter((i) => i !== 5 && i !== 2 && i !== paged);
    return (3 + rest.indexOf(7)) * K16;
  }
  return bank * K16;
}
