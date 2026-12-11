// Finding palettes in the data (D144): blocks of color words that are valid in a console's palette format (the
// unused bits are 0) and look like a palette — several distinct colors, more than one channel used, smooth steps
// (ramps), often a dark first color — and not like text or a table of small numbers. The formats are narrowed by
// the header of the data when it names a console. No DOM.

import { colorFormat, colorToRGBA, readWord } from './colorformat.js';
import { gbHeader } from '../identify/gb.js';
import { gbaHomebrew } from '../identify/bytes.js';

export const PAL_FORMATS = Object.freeze([
  { id: 'bgr555', color: 'xBGR1555', endian: 'le', bytes: 2, mask: 0x8000, name: 'BGR555 (SNES, GBA, GBC, DS)' },
  { id: 'md', color: 'BGR333 MD', endian: 'be', bytes: 2, mask: 0xf111, name: 'Mega Drive' },
  { id: 'bgr444', color: 'xBGR4444', endian: 'le', bytes: 2, mask: 0xf000, name: 'Game Gear, Neo Geo Pocket Color' },
  { id: 'rgb444', color: 'xRGB4444', endian: 'le', bytes: 2, mask: 0xf000, name: 'WonderSwan Color' },
  { id: 'sms', color: 'xxBBGGRR', endian: 'le', bytes: 1, mask: 0xc0, name: 'Master System' },
  { id: 'pce', color: 'GRB333 PCE', endian: 'le', bytes: 2, mask: 0xfe00, name: 'PC Engine' },
]);

const ascii = (d, o, n) => String.fromCharCode(...d.subarray(o, o + n));

/** The palette formats (ids) and entries per palette the header of the data suggests; null formats = all. */
export function platformPalettes(d) {
  if (gbHeader(d)) return { formats: ['bgr555'], size: 4, platform: 'Game Boy Color' };
  if (d.length >= 0x200 && /^ ?SEGA/.test(ascii(d, 0x100, 5))) return { formats: ['md'], size: 16, platform: 'Mega Drive' };
  const logo = [0x24, 0xff, 0xae, 0x51, 0x69, 0x9a, 0xa2, 0x21];
  if ((d.length >= 0xc0 && logo.every((b, k) => d[4 + k] === b)) || gbaHomebrew(d)) return { formats: ['bgr555'], size: 16, platform: 'Game Boy Advance' };
  if (d.length >= 0x40 && /(COPYRIGHT|LICENSED) BY SNK/.test(ascii(d, 0, 0x20))) return { formats: ['bgr444'], size: 16, platform: 'Neo Geo Pocket' };
  // WonderSwan: the footer's far jump (0xEA) 16 bytes before the end
  if (d.length >= 0x10000 && d[d.length - 16] === 0xea) return { formats: ['rgb444'], size: 16, platform: 'WonderSwan Color' };
  for (const h of [0x7ff0, 0x3ff0, 0x1ff0]) {
    if (d.length >= h + 16 && ascii(d, h, 8) === 'TMR SEGA') {
      // the region code (high nibble of the last header byte): 3 / 4 Master System, 5-7 Game Gear
      const region = d[h + 15] >> 4;
      if (region >= 5 && region <= 7) return { formats: ['bgr444'], size: 16, platform: 'Game Gear' };
      if (region === 3 || region === 4) return { formats: ['sms'], size: 16, platform: 'Master System' };
      return { formats: ['sms', 'bgr444'], size: 16, platform: 'Master System / Game Gear' };
    }
  }
  for (const h of [0x7fc0, 0xffc0]) {
    if (h + 0x20 > d.length) continue;
    const chk = d[h + 0x1e] | (d[h + 0x1f] << 8);
    const cpl = d[h + 0x1c] | (d[h + 0x1d] << 8);
    if (chk && (chk ^ cpl) === 0xffff) return { formats: ['bgr555'], size: 16, platform: 'SNES' };
  }
  return { formats: null, size: 16, platform: null };
}

/**
 * The score of one palette candidate of n entries at byte `at`, or -Infinity when it does not look like one.
 * words: the color words; rgb: their [r, g, b] in 0..255.
 */
function scoreBlock(d, at, n, pf, words, rgb) {
  const distinct = new Set(words).size;
  if (distinct < Math.min(4, n)) return -Infinity;
  let zeros = 0;
  let text = 0;
  let small = 0;
  for (let k = 0; k < n; k++) {
    if (words[k] === 0) zeros++;
    if (pf.bytes === 2) {
      const a = d[at + 2 * k];
      const b = d[at + 2 * k + 1];
      if (a >= 0x20 && a < 0x7f && b >= 0x20 && b < 0x7f) text++;
    }
    if (words[k] !== 0 && words[k] < 0x20) small++;
  }
  if (zeros > n / 2 || text > n / 2 || small > n / 2) return -Infinity;
  // channels that change across the block: a table of numbers moves one channel only
  let channels = 0;
  for (let c = 0; c < 3; c++) {
    let lo = 255;
    let hi = 0;
    for (let k = 0; k < n; k++) { lo = Math.min(lo, rgb[k][c]); hi = Math.max(hi, rgb[k][c]); }
    if (hi - lo >= 48) channels++;
  }
  if (channels < 2) return -Infinity;
  // smooth steps between neighbors (ramps of shades)
  let smooth = 0;
  for (let k = 1; k < n; k++) {
    const dist = Math.abs(rgb[k][0] - rgb[k - 1][0]) + Math.abs(rgb[k][1] - rgb[k - 1][1]) + Math.abs(rgb[k][2] - rgb[k - 1][2]);
    if (dist > 0 && dist <= 160) smooth++;
  }
  const lum = (k) => rgb[k][0] * 3 + rgb[k][1] * 6 + rgb[k][2];
  let darkest = 0;
  for (let k = 1; k < n; k++) if (lum(k) < lum(darkest)) darkest = k;
  return distinct / n + smooth / (n - 1) + (channels === 3 ? 0.3 : 0) + (darkest === 0 ? 0.3 : 0) - text / n - zeros / (2 * n);
}

/**
 * Palette candidates, best first, not overlapping: [{ offset, format (PAL_FORMATS id), color, endian, entries,
 * score, colors: Uint32Array }]. opts: { formats: ids | null, size: entries per palette, limit }.
 */
export function findPalettes(d, opts = {}) {
  const guess = platformPalettes(d);
  const ids = opts.formats ?? guess.formats ?? PAL_FORMATS.map((f) => f.id);
  const n = opts.size ?? guess.size;
  const limit = opts.limit ?? 30;
  const all = [];
  for (const pf of PAL_FORMATS.filter((f) => ids.includes(f.id))) {
    const cf = colorFormat(pf.color);
    const count = Math.floor(d.length / pf.bytes);
    // runs of valid words; a candidate starts at every entry of a run with n entries left
    let run = 0;
    const words = new Array(n);
    const rgb = new Array(n);
    for (let i = 0; i < count; i++) {
      const w = readWord(d, i * pf.bytes, pf.bytes, pf.endian);
      run = (w & pf.mask) === 0 ? run + 1 : 0;
      if (run < n) continue;
      const first = i - n + 1;
      const at = first * pf.bytes;
      for (let k = 0; k < n; k++) {
        words[k] = readWord(d, at + k * pf.bytes, pf.bytes, pf.endian);
        const c = colorToRGBA(cf, words[k], 'replicate');
        rgb[k] = [c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff];
      }
      const score = scoreBlock(d, at, n, pf, words, rgb);
      if (score > 1.55) all.push({ offset: at, end: at + n * pf.bytes, pf, score });
    }
  }
  all.sort((a, b) => b.score - a.score || a.offset - b.offset);
  const taken = [];
  const out = [];
  for (const c of all) {
    if (taken.some(([a, b]) => c.offset < b && c.end > a)) continue;
    taken.push([c.offset, c.end]);
    const cf = colorFormat(c.pf.color);
    const colors = new Uint32Array(n);
    for (let k = 0; k < n; k++) colors[k] = colorToRGBA(cf, readWord(d, c.offset + k * c.pf.bytes, c.pf.bytes, c.pf.endian), 'replicate');
    out.push({ offset: c.offset, format: c.pf.id, formatName: c.pf.name, color: c.pf.color, endian: c.pf.endian, entries: n, score: c.score, colors });
    if (out.length >= limit) break;
  }
  return { candidates: out, platform: guess.platform, size: n };
}
