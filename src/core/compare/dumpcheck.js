// Dump check (D124): what one file says about the state of its dump, without a second dump to compare with.
// Size (a power of two, two chips, a known header before the ROM), copies of other parts of the file (an
// address line without effect in a part of the dump: floating, stuck), fill (missing chip or bank, the unused
// rest of a larger chip), data bits that never change (stuck data line) in the whole file or a part of it, the
// address on the data bus (an open bus) and the header checksum of a console ROM (the only way to see single
// wrong bytes; passed in by the caller, from Identify). Calibrated on GoodTools sets: [!] dumps against [bN]
// dumps of the same game (D124). No DOM.

import { addressBits } from '../transforms.js';

const hex = (n, d = 2) => `0x${n.toString(16).toUpperCase().padStart(d, '0')}`;
const size = (n) => (n >= 1 << 20 && n % (1 << 20) === 0 ? `${n / (1 << 20)} MB`
  : n >= 1024 && n % 1024 === 0 ? `${n / 1024} KB` : `${n} B`);
const isPow2 = (n) => n > 0 && Number.isInteger(Math.log2(n));
const range = (a, b) => `${hex(a, 6)}–${hex(b - 1, 6)}`;

// thresholds (D124 calibration)
export const LIMITS = {
  copyMin: 16 * 1024,    // a copy run: at least this many bytes ...
  copyShare: 1 / 64,     // ... and this share of the file
  copyVariety: 16,       // blocks with fewer distinct bytes say nothing (fill, sparse tables)
  copyAlign: 4096,       // a copy made by an address line starts on this boundary, and so does its source
  fillMin: 4 * 1024,     // a fill run: at least this ...
  fillShare: 1 / 32,     // ... and this share of the file
  tailShare: 1 / 16,     // "data ends at": the uniform tail is at least this share
  stuckWindows: 2,       // a data bit constant in this many windows in a row (where it changes elsewhere)
  rareShare: 1e-5,       // "D3 is 0 except in N bytes": N at most this share of the file (and at least 1)
  busWindows: 4,         // the address on the data bus in this many 256-byte windows in a row
  maxRows: 6,            // rows per kind
};

/**
 * 512 bytes of a copier header: mostly zeros, and something other than zeros right after. (The same test on
 * files of a power-of-two size, for a header that pushed the ROM out by 512 bytes, hit as many [!] dumps as
 * [b] ones: not reported, D124.)
 */
function copierLike(d) {
  let zero = 0;
  for (let i = 0; i < 512; i++) if (d[i] === 0) zero++;
  let after = 0;
  for (let i = 512; i < 1024; i++) if (d[i] !== 0) after++;
  return zero >= 400 && after >= 64;
}

/** A header in front of the ROM, by size and magic. */
export function headerOf(d) {
  const n = d.length;
  const at = (s) => [...s].every((c, i) => d[i] === c.charCodeAt(0));
  if (n > 1024 && n % 1024 === 16 && at('NES\x1a')) return { size: 16, name: 'iNES header' };
  if (n > 1024 && n % 1024 === 16 && at('FDS\x1a')) return { size: 16, name: 'fwNES FDS header' };
  if (n > 1024 && n % 1024 === 64 && at('LYNX')) return { size: 64, name: 'Lynx header' };
  // a copier header (SMC / SWC / Magic Griffin / SMD) is mostly zeros, not code
  if (n > 2048 && n % 1024 === 512 && copierLike(d)) return { size: 512, name: 'copier header' };
  return null;
}

function sizeFinding(n, header) {
  const m = n - (header?.size ?? 0);
  const h = header ? ` + ${header.size}-byte ${header.name} (the checks below skip it)` : '';
  if (isPow2(m)) return { level: 'info', kind: 'size', text: `size ${hex(n, 1)} = ${size(m)}${h}` };
  let hi = 1;
  while (hi * 2 <= m) hi *= 2;
  if (isPow2(m - hi)) return { level: 'info', kind: 'size', text: `size ${hex(n, 1)} = ${size(hi)} + ${size(m - hi)}${h} (two chips?)` };
  return { level: 'suspect', kind: 'size-odd', text: `size ${hex(n, 1)}${h}: not a power of 2 (${size(hi)} + ${hex(m - hi, 1)} bytes) — cut, or extra bytes?` };
}

/** FNV-1a of a block, and its number of distinct bytes. */
function blockInfo(d, o, len) {
  let h = 0x811c9dc5;
  const seen = new Uint8Array(256);
  let distinct = 0;
  for (let i = o; i < o + len; i++) {
    const v = d[i];
    h = Math.imul(h ^ v, 0x01000193);
    if (!seen[v]) { seen[v] = 1; distinct++; }
  }
  return { h: h >>> 0, distinct };
}

const sameBytes = (d, a, b, len) => {
  for (let i = 0; i < len; i++) if (d[a + i] !== d[b + i]) return false;
  return true;
};

/** Runs of blocks that repeat an earlier part of the file at a constant distance. */
function copies(d, B, wholeLines) {
  const nb = Math.floor(d.length / B);
  const info = Array.from({ length: nb }, (_, i) => blockInfo(d, i * B, B));
  const first = new Map(); // hash -> block indexes
  const runs = [];
  const minBlocks = Math.max(Math.ceil(LIMITS.copyMin / B), Math.ceil((d.length * LIMITS.copyShare) / B));
  let i = 0;
  while (i < nb) {
    const bi = info[i];
    let src = -1;
    if (bi.distinct >= LIMITS.copyVariety) {
      // the earliest equal block, unless one is a single address line away (the copy a floating line makes)
      for (const k of first.get(bi.h) ?? []) {
        if (!sameBytes(d, k * B, i * B, B)) continue;
        if (src < 0) src = k;
        if (isPow2(i ^ k)) { src = k; break; }
      }
    }
    if (src < 0) {
      if (bi.distinct >= LIMITS.copyVariety) { if (!first.has(bi.h)) first.set(bi.h, []); first.get(bi.h).push(i); }
      i++;
      continue;
    }
    // extend at the same distance, through any blocks (fill inside the copy too)
    const delta = i - src;
    let j = i;
    let rich = 0;
    while (j < nb && sameBytes(d, (j - delta) * B, j * B, B)) {
      if (info[j].distinct >= LIMITS.copyVariety) rich++;
      j++;
    }
    while (j > i && info[j - 1].distinct < LIMITS.copyVariety) j--; // trailing fill is not part of the copy
    const bytes = delta * B;
    const line = isPow2(bytes) ? Math.log2(bytes) : -1;
    const aligned = (i * B) % LIMITS.copyAlign === 0 && (bytes % LIMITS.copyAlign) === 0;
    if (rich >= minBlocks && aligned && !wholeLines.has(line)) runs.push({ start: i * B, end: j * B, src: (i - delta) * B, line });
    for (let k = i; k < j; k++) {
      const bk = info[k];
      if (bk.distinct >= LIMITS.copyVariety) { if (!first.has(bk.h)) first.set(bk.h, []); first.get(bk.h).push(k); }
    }
    i = Math.max(j, i + 1);
  }
  return runs;
}

/** Runs of uniform blocks (one byte value), merged. */
function fills(d, B) {
  const runs = [];
  const nb = Math.floor(d.length / B);
  let cur = null;
  for (let b = 0; b < nb; b++) {
    const o = b * B;
    const v = d[o];
    let u = true;
    for (let i = o + 1; i < o + B && u; i++) if (d[i] !== v) u = false;
    if (u && cur && cur.v === v && cur.end === o) cur.end = o + B;
    else if (u) { cur = { start: o, end: o + B, v }; runs.push(cur); } else cur = null;
  }
  return runs;
}

/** Share of the file a range is, as "1/8" when it is a power-of-two part on its own boundary. */
function part(start, end, n) {
  const len = end - start;
  if (!isPow2(len) || !isPow2(n) || start % len) return '';
  return ` (1/${n / len})`;
}

/** Data bits constant in windows (where they change elsewhere), and bits nearly constant in the whole file. */
function stuckBits(d) {
  const n = d.length;
  const out = [];
  const ones = new Float64Array(8);
  for (let i = 0; i < n; i++) { const v = d[i]; for (let j = 0; j < 8; j++) ones[j] += (v >> j) & 1; }
  const rareMax = Math.max(1, Math.floor(n * LIMITS.rareShare));
  for (let j = 7; j >= 0; j--) {
    const c1 = ones[j];
    const c0 = n - c1;
    const minor = Math.min(c0, c1);
    if (minor === 0) continue; // fixed in the whole file: reported with the fixed bits
    if (minor <= rareMax) {
      const v = c1 < c0 ? 0 : 1;
      const at = [];
      for (let i = 0; i < n && at.length < 4; i++) if (((d[i] >> j) & 1) !== v) at.push(i);
      out.push({ level: 'suspect', kind: 'bit-rare', text: `D${j} is ${v} except in ${minor} byte${minor > 1 ? 's' : ''} (${at.map((x) => hex(x, 6)).join(', ')}${minor > at.length ? ', …' : ''}): a weak data line?`,
        ranges: at.map((x) => ({ start: x, end: x + 1 })) });
    }
  }
  // windows: 1/16 of the file, at least 4 KB
  const W = Math.max(4096, 2 ** Math.ceil(Math.log2(Math.max(1, n / 16))));
  const nw = Math.floor(n / W);
  if (nw < 4) return out;
  const win = [];
  for (let w = 0; w < nw; w++) {
    let or = 0;
    let and = 255;
    const seen = new Uint8Array(256);
    let distinct = 0;
    for (let i = w * W; i < (w + 1) * W; i++) {
      const v = d[i];
      or |= v; and &= v;
      if (!seen[v]) { seen[v] = 1; distinct++; }
    }
    win.push({ or, and, distinct });
  }
  for (let j = 7; j >= 0; j--) {
    const fixedAll = win.every((x) => ((x.or ^ x.and) >> j & 1) === 0);
    if (fixedAll) continue;
    let w = 0;
    let rows = 0;
    while (w < nw && rows < LIMITS.maxRows) {
      const x = win[w];
      const constant = x.distinct >= 32 && ((x.or ^ x.and) >> j & 1) === 0;
      if (!constant) { w++; continue; }
      const v = (x.or >> j) & 1;
      let e = w + 1;
      while (e < nw && win[e].distinct >= 32 && ((win[e].or ^ win[e].and) >> j & 1) === 0 && ((win[e].or >> j) & 1) === v) e++;
      if (e - w >= LIMITS.stuckWindows) {
        // D7 = 0 alone is 7-bit data (text, tables) in good dumps; other bits, or several, are not (D124)
        const seven = j === 7 && v === 0;
        out.push({ level: seven ? 'note' : 'suspect', kind: seven ? 'bit7-window' : 'bit-window',
          text: `D${j} is always ${v} in ${range(w * W, e * W)}${part(w * W, e * W, nw * W)}, but changes elsewhere: ${seven ? '7-bit data (text, tables), or a stuck D7' : 'a stuck data line in one chip?'}`,
          ranges: [{ start: w * W, end: e * W }] });
        rows++;
      }
      w = e;
    }
  }
  return out;
}

/** 256-byte windows that hold their own address (low byte: 00 01 02 …, high byte: the window's page). */
function openBus(d) {
  const out = [];
  const nw = Math.floor(d.length / 256);
  const kind = new Int8Array(nw); // 1 low, 2 high
  for (let w = 0; w < nw; w++) {
    const o = w * 256;
    let lo = 0;
    let hi = 0;
    const page = w & 255;
    for (let i = 0; i < 256; i++) {
      if (d[o + i] === i) lo++;
      if (d[o + i] === page) hi++;
    }
    kind[w] = lo >= 230 ? 1 : hi === 256 && page !== 0 && page !== 255 ? 2 : 0;
  }
  for (let w = 0; w < nw;) {
    if (!kind[w]) { w++; continue; }
    let e = w + 1;
    while (e < nw && kind[e] === kind[w]) e++;
    if (e - w >= LIMITS.busWindows && out.length < LIMITS.maxRows) {
      out.push({ level: 'suspect', kind: 'open-bus', text: `${range(w * 256, e * 256)} holds its own address (${kind[w] === 1 ? 'low byte: 00 01 02 …' : 'high byte: the page number'}): an open bus, no chip answered`,
        ranges: [{ start: w * 256, end: e * 256 }] });
    }
    w = e;
  }
  return out;
}

/**
 * @param {Uint8Array} d the whole file (or the result of the pipeline)
 * @param {{ checksums?: { level: string, text: string }[] }} opts checksum findings from Identify
 * @returns {{ level: 'info'|'note'|'suspect', kind: string, text: string, ranges?: { start: number, end: number, src?: number }[] }[]}
 */
export function dumpCheck(d, { checksums = [] } = {}) {
  const n = d.length;
  if (!n) return [];
  const header = headerOf(d);
  const off = header?.size ?? 0;
  const body = d.subarray(off);
  const m = body.length;
  const out = [sizeFinding(n, header), ...checksums.map((c) => ({ kind: 'checksum', ...c }))];
  const shift = (f) => (off && f.ranges ? { ...f, ranges: f.ranges.map((r) => ({ ...r, start: r.start + off, end: r.end + off, ...(r.src !== undefined ? { src: r.src + off } : {}) })) } : f);

  // the whole file: one value, fixed bits, address lines without effect
  let or = 0;
  let and = 255;
  let same = true;
  for (let i = 0; i < m; i++) { or |= body[i]; and &= body[i]; if (body[i] !== body[0]) same = false; }
  if (same) return [...out, { level: 'suspect', kind: 'one-value', text: `every byte is ${hex(body[0])}`, ranges: [{ start: off, end: n }] }];
  if ((or & ~and & 255) !== 255) {
    let pattern = '';
    for (let b = 7; b >= 0; b--) pattern += !(or >> b & 1) ? '0' : (and >> b & 1) ? '1' : 'x';
    out.push({ level: 'suspect', kind: 'bits-fixed', text: `fixed data bits ${pattern} (D7…D0) in the whole file: a stuck data line?` });
  }
  const lines = addressBits(m);
  const wholeLines = new Set();
  for (let k = lines - 1; k >= 0; k--) {
    const bit = 2 ** k;
    if (bit >= m) continue;
    let ok = true;
    for (let i = 0; i < m && ok; i++) {
      const j = i ^ bit;
      if (j < m && body[j] !== body[i]) ok = false;
    }
    if (!ok) continue;
    wholeLines.add(k);
    const top = bit * 2 >= m && m % 2 === 0 && k === lines - 1;
    out.push(top
      // 1 of 5200 [!] dumps, 6 of 2962 [b] ones (D124)
      ? { level: 'suspect', kind: 'overdump', text: `1st and 2nd half identical (A${k} has no effect): an overdump (the ROM is half this size), or A${k} stuck`, ranges: [{ start: off + bit, end: n, src: off }] }
      : { level: 'suspect', kind: 'mirror', text: `A${k} has no effect: every ${hex(bit, 1)} bytes repeat (a mirror, or a stuck line)` });
  }

  // parts of the file
  const B = m >= 64 * 1024 ? 1024 : 256;
  const cps = copies(body, B, wholeLines);
  for (const c of cps.slice(0, LIMITS.maxRows)) {
    const why = c.line >= 0 && (c.start & 2 ** c.line) ? `A${c.line} had no effect here (a floating or stuck address line)` : 'an address line had no effect here';
    out.push(shift({ level: 'suspect', kind: 'copy', text: `${range(c.start, c.end)}${part(c.start, c.end, m)} repeats ${range(c.src, c.src + c.end - c.start)}: ${why}, or the game has this part twice`,
      ranges: [{ start: c.start, end: c.end, src: c.src }] }));
  }
  if (cps.length > LIMITS.maxRows) out.push({ level: 'suspect', kind: 'copy', text: `… and ${cps.length - LIMITS.maxRows} more copied parts` });

  // the uniform tail, byte exact
  let t = m - 1;
  while (t > 0 && body[t - 1] === body[m - 1]) t--;
  const tailFrom = t;
  if (m - tailFrom >= Math.max(1024, m * LIMITS.tailShare)) {
    out.push(shift({ level: 'note', kind: 'tail', text: `data ends at ${hex(tailFrom, 6)}: the rest (${size(m - tailFrom)}${part(tailFrom, m, m) || ''}) is ${hex(body[m - 1])}`,
      ranges: [{ start: tailFrom, end: m }] }));
  }
  const fl = fills(body, B).filter((r) => r.end - r.start >= Math.max(LIMITS.fillMin, m * LIMITS.fillShare) && r.end <= tailFrom);
  fl.sort((a, b) => (b.end - b.start) - (a.end - a.start));
  for (const r of fl.slice(0, LIMITS.maxRows).sort((a, b) => a.start - b.start)) {
    out.push(shift({ level: 'note', kind: 'fill', text: `${range(r.start, r.end)}${part(r.start, r.end, m)} is all ${hex(r.v)}`, ranges: [{ start: r.start, end: r.end }] }));
  }

  for (const f of [...stuckBits(body), ...openBus(body)]) out.push(shift(f));
  return out;
}

/** Number of findings worth a look (level suspect). */
export const suspectCount = (findings) => findings.filter((f) => f.level === 'suspect').length;
