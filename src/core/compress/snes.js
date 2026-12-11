// Super Nintendo formats (D113): Nintendo LZ (LC_LZ2 of Lunar Compress: Super Mario World, Zelda: A Link to
// the Past) and HAL Laboratory (Kirby, EarthBound). Written from the format descriptions. No DOM.
//
// Both: a command byte CCCLLLLL (length - 1 in 5 bits); 111CCCLL + a byte = command CCC with a 10-bit length;
// 0xFF ends the stream. Commands: 0 = length literal bytes; 1 = one byte repeated; 2 = two bytes alternating
// (LZ: length bytes in all, HAL: the pair length times); 3 = a byte incremented after each write; 4 = copy
// from an absolute offset of the output (two bytes; the byte order is an option, `order`). HAL only:
// 5 = copy with the bits of each byte reversed, 6 = copy backwards from the offset.

import { run, byteAt, Corrupt } from './stream.js';

export const SNES_MAX = 1 << 20;

const REV = Uint8Array.from({ length: 256 }, (_, v) => {
  let r = 0;
  for (let k = 0; k < 8; k++) r |= ((v >> k) & 1) << (7 - k);
  return r;
});

/**
 * Commands no packer writes: a run or copy shorter than its own coding, a literal right after a short literal.
 * Random bytes give many; the scan uses the count to reject them.
 */
function wasteful(cmd, len, prevCmd, prevLen, hal) {
  if (cmd === 0) return prevCmd === 0 && prevLen < 32;
  if (cmd === 1 || cmd === 3) return len < 2;
  if (cmd === 2) return hal ? len < 1 : len < 3;
  return len < 3;
}

function body(d, s, out, hal, big) {
  const rd = byteAt(d, d.length);
  let p = s;
  let prevCmd = -1;
  let prevLen = 0;
  out.waste = 0;
  out.commands = 0;
  for (;;) {
    out.at = p;
    const b = rd(p++);
    if (b === 0xff) return p;
    let cmd;
    let len;
    if ((b & 0xe0) === 0xe0) {
      cmd = (b >> 2) & 7;
      len = (((b & 3) << 8) | rd(p++)) + 1;
    } else {
      cmd = b >> 5;
      len = (b & 31) + 1;
    }
    if (wasteful(cmd, len, prevCmd, prevLen, hal)) out.waste++;
    out.commands++;
    prevCmd = cmd;
    prevLen = len;
    switch (cmd) {
      case 0:
        for (let k = 0; k < len; k++) out.put(rd(p++));
        break;
      case 1:
        out.fill(rd(p++), len);
        break;
      case 2: {
        const a = rd(p);
        const c = rd(p + 1);
        p += 2;
        const n = hal ? len * 2 : len;
        out.room(n);
        for (let k = 0; k < n; k++) out.put(k & 1 ? c : a);
        break;
      }
      case 3: {
        const v = rd(p++);
        out.room(len);
        for (let k = 0; k < len; k++) out.put((v + k) & 255);
        break;
      }
      case 4:
      case 5:
      case 6: {
        if (cmd !== 4 && !hal) throw new Corrupt(`command ${cmd}`);
        const addr = big ? (rd(p) << 8) | rd(p + 1) : rd(p) | (rd(p + 1) << 8);
        p += 2;
        if (addr >= out.o) throw new Corrupt(`a copy from output ${addr}, only ${out.o} bytes so far`);
        if (cmd === 6 && addr - len + 1 < 0) throw new Corrupt('a backward copy before the start');
        out.copies++;
        out.room(len);
        for (let k = 0; k < len; k++) {
          const v = out.b[cmd === 6 ? addr - k : addr + k];
          out.put(cmd === 5 ? REV[v] : v);
        }
        break;
      }
      default:
        throw new Corrupt(`command ${cmd}`);
    }
  }
}

/**
 * Scan pre-check without output: true when the stream at s ends (0xFF) with at least `minCommands` commands,
 * one copy, no wasteful command and every copy inside the output so far. Most offsets fail within a few bytes.
 */
export function snesPlausible(d, s, hal, big, limit = SNES_MAX, minCommands = 12) {
  const n = d.length;
  let p = s;
  let o = 0;
  let prevCmd = -1;
  let prevLen = 0;
  let commands = 0;
  let copies = 0;
  while (p < n) {
    const b = d[p++];
    if (b === 0xff) return commands >= minCommands && copies > 0;
    let cmd;
    let len;
    if ((b & 0xe0) === 0xe0) {
      if (p >= n) return false;
      cmd = (b >> 2) & 7;
      len = (((b & 3) << 8) | d[p++]) + 1;
    } else {
      cmd = b >> 5;
      len = (b & 31) + 1;
    }
    if (wasteful(cmd, len, prevCmd, prevLen, hal)) return false;
    prevCmd = cmd;
    prevLen = len;
    commands++;
    switch (cmd) {
      case 0: p += len; o += len; break;
      case 1: p += 1; o += len; break;
      case 2: p += 2; o += hal ? len * 2 : len; break;
      case 3: p += 1; o += len; break;
      case 4: case 5: case 6: {
        if (cmd !== 4 && !hal) return false;
        if (p + 2 > n) return false;
        const addr = big ? (d[p] << 8) | d[p + 1] : d[p] | (d[p + 1] << 8);
        p += 2;
        if (addr >= o || (cmd === 6 && addr - len + 1 < 0)) return false;
        copies++;
        o += len;
        break;
      }
      default: return false;
    }
    if (o > limit) return false;
  }
  return false;
}

/** opts.order: 'be' | 'le' (the copy offset; default 'le') */
export function nintendoLz(d, s, opts = {}) {
  return run(opts.limit ?? SNES_MAX, opts.track, (out) => ({ end: body(d, s, out, false, opts.order === 'be'), waste: out.waste, commands: out.commands }), opts.hint);
}

/** opts.order: 'be' | 'le' (default 'be') */
export function hal(d, s, opts = {}) {
  return run(opts.limit ?? SNES_MAX, opts.track, (out) => ({ end: body(d, s, out, true, opts.order !== 'le'), waste: out.waste, commands: out.commands }), opts.hint);
}
