// Console ROM headers and CPU vector rules of Identify (D82): the functions named in rules.json (checksum,
// check, size, field types, disassembler bases). No DOM.

import { u8, u16le, u16be, u32le, u32be, hexN, crc16Modbus, asciiAt, offsetOf, gbaHomebrew } from './bytes.js';
import { msxHeader, msxBase, msxMapper } from './msx.js';

export { msxHeader, msxMapper };
import { builtinEncoding } from '../encodings.js';
import { cpuById } from '../disasm/index.js';
import { transputerStub } from '../disasm/transputer.js';
import { tricoreBootJump } from '../disasm/tricore.js';

/** Shift-JIS text of a byte range (Virtual Boy titles) */
function decodeSjis(bytes) {
  const enc = builtinEncoding('sjis');
  const out = {};
  let s = '';
  for (let i = 0; i < bytes.length;) {
    enc.next(bytes, i, out);
    if (bytes[i] === 0) break;
    s += out.ok ? out.text : ' ';
    i += out.len;
  }
  return s;
}

// ---- checksums: (data, base) -> { ok, text, data? } ----
// ok: the header is consistent; data: the checksum over the ROM matches (undefined when the header has none)

function gbHeader(d) {
  let x = 0;
  for (let i = 0x134; i <= 0x14c; i++) x = (x - d[i] - 1) & 0xff;
  return x === d[0x14d];
}

export const CHECKSUMS = {
  gb(d) {
    const header = gbHeader(d);
    let sum = 0;
    for (let i = 0; i < d.length; i++) if (i !== 0x14e && i !== 0x14f) sum = (sum + d[i]) & 0xffff;
    const global = sum === u16be(d, 0x14e);
    return { ok: header, data: global, text: `header checksum ${header ? 'OK' : 'bad'}, global ${global ? 'OK' : 'bad'}` };
  },
  gba(d) {
    let c = 0;
    for (let i = 0xa0; i <= 0xbc; i++) c = (c - d[i]) & 0xff;
    const ok = ((c - 0x19) & 0xff) === d[0xbd];
    return { ok, text: `header checksum ${ok ? 'OK' : 'bad'}` };
  },
  nds(d) {
    const ok = crc16Modbus(d, 0, 0x15e) === u16le(d, 0x15e);
    return { ok, text: `header CRC ${ok ? 'OK' : 'bad'}` };
  },
  snes(d, base) {
    const comp = u16le(d, base + 0x1c);
    const sum = u16le(d, base + 0x1e);
    const pair = (comp ^ sum) === 0xffff;
    // the checksum of the ROM (power-of-two part plus the mirrored rest), without a copier header
    const rom = d.subarray((d.length % 1024) === 512 ? 512 : 0);
    let pow = 1;
    while (pow * 2 <= rom.length) pow *= 2;
    let total = 0;
    for (let i = 0; i < pow; i++) total += rom[i];
    if (rom.length > pow) {
      const rest = rom.length - pow;
      let r = 0;
      for (let i = pow; i < rom.length; i++) r += rom[i];
      total += r * Math.floor(pow / rest);
    }
    const real = (total & 0xffff) === sum;
    return { ok: pair, data: pair ? real : undefined, text: `checksum / complement ${pair ? 'match' : 'do not match'}${pair ? `, checksum of the data ${real ? 'OK' : 'differs'}` : ''}` };
  },
  md(d) {
    let sum = 0;
    for (let i = 0x200; i + 1 < d.length; i += 2) sum = (sum + ((d[i] << 8) | d[i + 1])) & 0xffff;
    const ok = sum === u16be(d, 0x18e);
    return { ok, data: ok, text: `checksum ${ok ? 'OK' : `bad (header ${hexN(u16be(d, 0x18e), 4)}, data ${hexN(sum, 4)})`}` };
  },
  sms(d) {
    const h = smsHeader(d);
    if (h < 0) return { ok: false, text: '' };
    const code = d[h + 0x0f] & 15;
    const range = { 0xa: 0x1ff0, 0xb: 0x3ff0, 0xc: 0x7ff0, 0xe: 0x10000, 0xf: 0x20000, 0x0: 0x40000, 0x1: 0x80000, 0x2: 0x100000 }[code];
    if (!range) return { ok: false, text: 'unknown size code' };
    let sum = 0;
    for (let i = 0; i < Math.min(range, d.length); i++) if (i < 0x7ff0 || i >= 0x8000) sum = (sum + d[i]) & 0xffff;
    const ok = sum === u16le(d, h + 0x0a);
    return { ok, data: ok, text: `checksum ${ok ? 'OK' : 'bad (often not set)'}` };
  },
  ws(d) {
    let sum = 0;
    for (let i = 0; i < d.length - 2; i++) sum = (sum + d[i]) & 0xffff;
    const ok = sum === u16le(d, d.length - 2);
    return { ok, data: ok, text: `checksum ${ok ? 'OK' : 'bad'}` };
  },
};

function smsHeader(d) {
  for (const o of [0x7ff0, 0x3ff0, 0x1ff0]) if (asciiAt(d, o, 8) === 'TMR SEGA') return o;
  return -1;
}

// ---- named checks: (data, base) -> boolean ----

/** a jump / call within the first `n` valid instructions at an address (a reset vector: movhi, movea, jmp) */
function jumpAt(cpuId, d, off, pc, n = 4) {
  const c = cpuById(cpuId);
  // one byte repeated is fill (0xAA at the end of an ECU flash decodes as a V810 jr into the ROM, D105)
  const w = d.subarray(Math.max(0, off), off + 8);
  if (w.length && w.every((b) => b === w[0])) return false;
  let o = off;
  for (let i = 0; i < n && o >= 0 && o < d.length; i++) {
    const r = c.decode(d, o, pc + (o - off));
    if (r.invalid) return false;
    if (r.kind === 'jump' || (r.kind === 'call' && r.target !== undefined)) return true; // not traps (0xFF fill)
    o += r.len;
  }
  return false;
}

function h8Reset(d, advanced) {
  if (d.length < 0x400) return false;
  const reset = advanced ? (d[0] === 0 ? (d[1] << 16) | (d[2] << 8) | d[3] : -1) : (d[0] << 8) | d[1];
  if (reset < (advanced ? 0x100 : 0x40) || reset >= d.length || reset & 1) return false;
  const c = cpuById(advanced ? 'h8s' : 'h8');
  let o = reset;
  for (let i = 0; i < 12; i++) {
    const r = c.decode(d, o, o);
    if (r.invalid) return false;
    if (advanced ? r.mn === 'mov.l' && /^#0x[0-9A-F]+,er7$/.test(r.ops) : r.mn === 'mov.w' && /^#0x[0-9A-F]+,r7$/.test(r.ops)) return true;
    if (r.kind === 'jump' || r.kind === 'return') return false;
    o += r.len;
  }
  return false;
}

// ---- PowerPC (D218) ----

/**
 * A GameCube / Wii executable (DOL): 7 text and 11 data sections, their file offsets at 0x00, load addresses at 0x48
 * and sizes at 0x90; the BSS at 0xD8 / 0xDC, the entry point at 0xE0. Each section is in the file (after the 256-byte
 * header) and in main RAM (0x80000000-0x817FFFFF), aligned; at least one text section; the entry is in one.
 * Returns the first text section { off, addr } or null.
 */
export function dolHeader(d) {
  if (d.length < 0x200) return null;
  let first = null;
  let entryIn = false;
  const entry = u32be(d, 0xe0);
  for (let i = 0; i < 18; i++) {
    const off = u32be(d, 4 * i);
    const addr = u32be(d, 0x48 + 4 * i);
    const size = u32be(d, 0x90 + 4 * i);
    if (!size) continue;
    if (off < 0x100 || off % 4 || addr % 4 || off + size > d.length) return null;
    if (addr < 0x80000000 || addr + size > 0x81800000) return null;
    if (i < 7) {
      if (!first) first = { off, addr };
      if (entry >= addr && entry < addr + size) entryIn = true;
    }
  }
  const bss = u32be(d, 0xd8);
  if (u32be(d, 0xdc) && (bss < 0x80000000 || bss >= 0x81800000)) return null;
  return first && entryIn ? first : null;
}

/**
 * A Bosch MPC5xx flash (EDC16, MED9): the reset vector at 0x100 is an absolute branch (ba) into the data, and the
 * next exception vectors (0x200 machine check … 0x500 external interrupt) decode; or, with the boot sector
 * erased (MED9 dumps read over the diagnostic port), 128 KB of 0xFF and the 5A5A5A5A mark at 0x20000.
 */
function mpc5xxFlash(d) {
  if (d.length < 0x40000) return false;
  const w = u32be(d, 0x100);
  if ((w & 0xfc000003) >>> 0 === 0x48000002) {
    const t = (w & 0x03fffffc) - (w & 0x02000000 ? 0x04000000 : 0);
    if (t < 0x104 || t >= d.length) return false;
    const c = cpuById('ppc-mpc5xx');
    let ok = 0;
    for (const v of [0x200, 0x300, 0x400, 0x500]) if (!c.decode(d, v, v).invalid) ok++;
    return ok >= 3;
  }
  if (u32be(d, 0x20000) !== 0x5a5a5a5a) return false;
  for (let o = 0; o < 0x20000; o += 4) if (u32be(d, o) !== 0xffffffff) return false;
  return true;
}

/**
 * A PowerPC 403 boot ROM (D222): the 403 starts at 0xFFFFFFFC, the last word of a ROM that ends the address space —
 * a branch (b back into the ROM, or ba to an address in it) to code that decodes (8 instructions, or up to a jump).
 * Konami's boards: b 0xFFFFFFE0 into a few instructions before it, then ba to the start of the ROM.
 */
function ppc403Boot(d) {
  if (d.length < 0x10000 || d.length % 4) return false;
  const top = 2 ** 32 - d.length;
  const w = u32be(d, d.length - 4);
  if ((w & 0xfc000001) >>> 0 !== 0x48000000) return false; // b / ba, no link
  const li = (w & 0x03fffffc) - (w & 0x02000000 ? 0x04000000 : 0);
  const t = w & 2 ? li >>> 0 : (0xfffffffc + li) >>> 0;
  const o = t - top;
  if (o < 0 || o >= d.length - 4) return false;
  // the reset code sets up the machine: within 48 instructions (through unconditional branches) a system instruction
  // — a library function that ends a file with a tail call (b) does not
  const c = cpuById('ppc-403');
  for (let k = 0, p = o; k < 48 && p >= 0 && p + 4 <= d.length; k++) {
    const r = c.decode(d, p, top + p);
    if (r.invalid) return false;
    if (/^(mtdcr|mfdcr|iccci|dccci|mtspr|mtmsr|mfmsr|wrteei|isync)$/.test(r.mn)) return true;
    if (r.kind === 'jump') {
      if (r.target === undefined) return false;
      p = r.target - top;
    } else if (r.kind === 'return') return false;
    else p += 4;
  }
  return false;
}

/**
 * The external flash of a Bosch EDC16 (MPC555 / 56x, at 0x800000): a header of 0x58 bytes — its size, an address in
 * the flash, then the Bosch software number in ASCII at 0x10 ("1037…"); PowerPC code follows.
 */
function edc16External(d) {
  if (d.length < 0x40000 || u32be(d, 0) !== 0x58) return false;
  const a = u32be(d, 4);
  if (a < 0x800000 || a >= 0x800000 + d.length) return false;
  for (let i = 0; i < 10; i++) if (d[0x10 + i] < 0x30 || d[0x10 + i] > 0x39) return false;
  return asciiAt(d, 0x10, 4) === '1037';
}

/**
 * A MIPS boot ROM (reset at 0xBFC00000 = offset 0): the first 16 words decode, and within the first 64 the code
 * sets the status register (mtc0 to $12) or jumps / branches into the ROM, and loads an upper half (lui).
 */
function mipsBoot(d, cpuId) {
  if (d.length < 0x10000) return false;
  const c = cpuById(cpuId);
  const inRom = (t) => (t & 0x1fffffff) >= 0x1fc00000 && (t & 0x1fffffff) < 0x1fc00000 + d.length;
  let lui = false;
  let boot = false;
  let o = 0;
  // a ROM may start with a jump over a header (b / j + its delay slot): the check goes on at its target
  const first = c.decode(d, 0, 0xbfc00000);
  if ((first.mn === 'b' || first.mn === 'j') && inRom(first.target) && !c.decode(d, 4, 0xbfc00004).invalid) {
    o = (first.target & 0x1fffffff) - 0x1fc00000;
    boot = true;
  }
  for (let i = 0; i < 64 && o + 4 <= d.length; i++, o += 4) {
    const r = c.decode(d, o, 0xbfc00000 + o);
    if (r.invalid) {
      if (i < 16) return false;
      break;
    }
    if (r.mn === 'lui') lui = true;
    if (r.mn === 'mtc0' && r.ops.endsWith('$12')) boot = true;
    if (r.target !== undefined && r.kind !== 'data' && inRom(r.target)) boot = true;
  }
  return lui && boot;
}

function snesHeader(d, base, modes) {
  const mode = u8(d, base + 0x15);
  if (!modes.includes(mode)) return false;
  if ((u16le(d, base + 0x1c) ^ u16le(d, base + 0x1e)) !== 0xffff) return false;
  const title = asciiAt(d, base, 21);
  return title !== null;
}

export const CHECKS = {
  'snes-lorom': (d, base) => snesHeader(d, base, [0x20, 0x30, 0x22, 0x32]),
  'snes-hirom': (d, base) => snesHeader(d, base, [0x21, 0x31, 0x25, 0x35]),
  // Virtual Boy: the ROM is mirrored up to 0xFFFFFFFF, reset at 0xFFFFFFF0 = the last 16 bytes
  'v810-reset': (d) => d.length >= 16 && jumpAt('v810', d, d.length - 16, 0xfffffff0),
  'e132xs-reset': (d) => d.length >= 8 && jumpAt('e132xs', d, d.length - 8, 0xfffffff8, 1), // a direct movi pc / br
  'pce-reset': (d) => {
    if (d.length < 0x2000 || d.length % 0x2000) return false;
    // IRQ2, IRQ1, timer, NMI and reset of the first bank (mapped at 0xE000) all point into it
    for (let o = 0x1ff6; o <= 0x1ffe; o += 2) {
      const v = u16le(d, o);
      if (v < 0xe000 || v > 0xfff5) return false;
    }
    return jumpLike65(d, u16le(d, 0x1ffe) - 0xe000);
  },
  'm68k-vectors': (d) => {
    if (d.length < 0x100) return false;
    const ssp = u32be(d, 0);
    const pc = u32be(d, 4);
    if (pc & 1 || pc < 8 || pc >= d.length || ssp & 1) return false;
    // most exception vectors: even, below 16 MB, not zero
    let good = 0;
    for (let i = 2; i < 64; i++) {
      const v = u32be(d, i * 4);
      if (!(v & 1) && v < 0x1000000) good++;
    }
    return good >= 56;
  },
  'm6502-vectors': (d) => {
    if (d.length < 0x800 || d.length > 0x10000) return false;
    const base = 0x10000 - d.length;
    const reset = u16le(d, d.length - 4);
    const nmi = u16le(d, d.length - 6);
    const irq = u16le(d, d.length - 2);
    const inside = (v) => v >= base && v < 0xfffa;
    return inside(reset) && (inside(nmi) || inside(irq)) && jumpLike65(d, reset - base);
  },
  // 6809 (D97): big-endian vectors at 0xFFF6-0xFFFF. Reset points into the ROM (mapped to end at 0xFFFF), so does
  // one of NMI / SWI / IRQ / FIRQ, the others are unused (0xFFFF / 0x0000) or in the ROM too; the code at reset
  // (after one jump) decodes as 6809 and sets the CPU up (lds / orcc / tfr to dp) before its next jump. On MAME's
  // sets: 52% of the 6809 ROM files at 0xFFFF match, none of 1734 files of 6502, Z80, 68000 and 6800-family CPUs
  // (the vectors alone matched 2-4% of those).
  'm6809-vectors': (d) => {
    const n = d.length;
    if (n < 0x800 || n > 0x10000) return false;
    const base = 0x10000 - n;
    const inside = (v) => v >= base && v < 0xfff0;
    const reset = u16be(d, n - 2);
    if (!inside(reset)) return false;
    const vs = [4, 6, 8, 10].map((k) => u16be(d, n - k));
    if (!vs.some(inside) || vs.some((v) => !inside(v) && v !== 0xffff && v !== 0)) return false;
    const c = cpuById('6809');
    let o = reset - base;
    let setup = false;
    let hop = true;
    for (let i = 0; i < 24; i++) {
      const r = c.decode(d, o, base + o);
      if (r.invalid) return false;
      if (r.mn === 'lds' || r.mn === 'orcc' || (r.mn === 'tfr' && r.ops.endsWith(',dp'))) setup = true;
      if (hop && r.kind === 'jump' && r.target !== undefined && inside(r.target)) {
        hop = false;
        o = r.target - base;
        continue;
      }
      if (r.kind === 'jump' || r.kind === 'return') return setup;
      o += r.len;
    }
    return setup;
  },
  // 8051 (D100): the code from reset (0, after up to two jumps within the ROM) decodes, does not run into fill, and
  // sets up an 8051 SFR (mov sp / ie / ip / tmod / tcon / scon / psw / pcon / t2con, #imm, or clr / setb ea) within
  // its first 24 instructions
  'mcs51-vectors': (d) => {
    const n = d.length;
    if (n < 0x400 || n > 0x10000) return false;
    const c = cpuById('mcs51');
    const SETUP = new Set([0x81, 0x87, 0x88, 0x89, 0x98, 0xa8, 0xb8, 0xc8, 0xd0]);
    let o = 0;
    let hops = 0;
    for (let i = 0; i < 24; i++) {
      if (o + 3 > n || ((d[o] === 0xff || d[o] === 0x00) && d[o + 1] === d[o] && d[o + 2] === d[o])) return false;
      const r = c.decode(d, o, o);
      if (r.invalid) return false;
      if ((d[o] === 0x75 && SETUP.has(d[o + 1])) || ((d[o] === 0xc2 || d[o] === 0xd2) && d[o + 1] === 0xaf)) return true;
      if (r.kind === 'jump' || r.kind === 'call') {
        if (r.target === undefined || r.target >= n || r.target === o || ++hops > 2) return false;
        o = r.target;
        continue;
      }
      if (r.kind === 'return') return false;
      o += r.len;
    }
    return false;
  },
  // H8 (D101): the reset vector at 0 points into the ROM past the vector table, and the code there decodes and sets
  // the stack pointer (mov.l #imm,er7 in advanced mode / mov.w #imm,r7 on the H8/300) within 12 instructions
  'h8h-vectors': (d) => h8Reset(d, true),
  'h8-vectors': (d) => h8Reset(d, false),
  // MIPS boot ROM at 0xBFC00000 (D98), little- / big-endian words
  'gc-dol': (d) => dolHeader(d) !== null,
  'mpc5xx-flash': mpc5xxFlash,
  'edc16-external': edc16External,
  'ppc403-boot': ppc403Boot,
  'mips-boot-le': (d) => mipsBoot(d, 'mips'),
  'mips-boot-be': (d) => mipsBoot(d, 'mips-be'),
  'z80-start': (d) => {
    if (d.length < 0x100) return false;
    const b = d[0];
    const jp = b === 0xc3 && u16le(d, 1) < d.length;
    const ld = b === 0x31; // ld sp, nn
    const di = b === 0xf3 && (d[1] === 0xc3 || d[1] === 0x31 || d[1] === 0xed || d[1] === 0x3e || d[1] === 0x21 || d[1] === 0xaf);
    return jp || ld || di;
  },
  'arm-vectors': (d) => {
    if (d.length < 0x40) return false;
    let n = 0;
    for (let i = 0; i < 8; i++) {
      if (i === 5) continue; // reserved
      const w = u32le(d, i * 4);
      if ((w & 0xff000000) >>> 0 === 0xea000000 || (w & 0xfffff000) >>> 0 === 0xe59ff000) n++;
    }
    return n >= 5;
  },
  'arm64-image': (d) => d.length >= 0x40 && u32le(d, 0x38) === 0x644d5241,
  // MCS-48 / UPI-41 (D119): a program of 1-4 KB laid out around the reset (0), external interrupt (3) and timer (7)
  // entries: a jmp at 0 and a typical interrupt entry (a jmp, retr, or dis / en of the interrupts) at 3 or 7, or
  // typical entries at both with code from 0 that decodes. No match in the other CPUs' corpora (D119).
  'mcs48-vectors': (d) => {
    const n = d.length;
    if (n < 0x400 || n > 0x1000) return false;
    const jmp = (o) => (d[o] & 0x1f) === 0x04 && ((((d[o] >> 5) << 8) | d[o + 1]) < n);
    const entry = (o) => jmp(o) || d[o] === 0x93 || d[o] === 0x15 || d[o] === 0x35 || d[o] === 0x05 || d[o] === 0x25;
    if (jmp(0)) return entry(3) || entry(7);
    if (!entry(3) || !entry(7)) return false;
    const c = cpuById('mcs48');
    for (let o = 0; o < 3;) {
      const r = c.decode(d, o, o);
      if (r.invalid || d[o] === 0) return false;
      o += r.len;
    }
    return true;
  },
  // uPD7810 (D120): reset (0) starts with jmp, or di and jmp / lxi; at least two of the NMI (4), INTT (8) and INTSR
  // (0x28) entries start with jmp, di + jmp, ei + reti or reti
  'upd7810-vectors': (d) => {
    const n = d.length;
    if (n < 0x400 || n > 0x40000) return false;
    const jmp = (o) => d[o] === 0x54 && (d[o + 1] | (d[o + 2] << 8)) < Math.min(n, 0x10000);
    const reset = jmp(0) || (d[0] === 0xba && (jmp(1) || d[1] === 0x04));
    if (!reset) return false;
    const entry = (o) => jmp(o) || (d[o] === 0xba && jmp(o + 1)) || (d[o] === 0xaa && d[o + 1] === 0x62) || d[o] === 0x62;
    return [4, 8, 0x28].filter(entry).length >= 2;
  },
  // TMS9900 / 9995 (D121): the reset vector at 0 is a workspace / PC pair; its PC (even, past the vectors) is in the
  // ROM; an interrupt vector of level 1-3 has its PC in the ROM and a workspace in the same 256 bytes as reset's
  // (the workspaces of a program share a RAM area); 12 instructions at the reset PC decode
  'tms9900-vectors': (d) => {
    const n = d.length;
    if (n < 0x400 || n > 0x10000) return false;
    const word = (o) => (d[o] << 8) | d[o + 1];
    const wp = word(0);
    const pc = word(2);
    // (a workspace at 0 would be the vectors themselves: 32-bit vector tables, 0000 xxxx, are not TMS9900 ones)
    if (wp & 1 || wp < 0x80 || pc & 1 || pc < 0x40 || pc >= n) return false;
    if (d[0x104] === 0xce && d[0x105] === 0xed && d[0x106] === 0x66) return false; // a Game Boy ROM (its logo)
    const inRom = (v) => !(v & 1) && v >= 0x40 && v < n;
    if (![4, 8, 12].some((v) => inRom(word(v + 2)) && word(v) >> 8 === wp >> 8 && !(word(v) & 1))) return false;
    const c = cpuById('tms9900');
    let o = pc;
    for (let i = 0; i < 12; i++) {
      const r = c.decode(d, o, o);
      if (r.invalid || r.undoc) return false;
      if (r.kind === 'jump' || r.kind === 'return') return i >= 2;
      o += r.len;
    }
    return true;
  },
  // Infineon C16x (D123): the trap / interrupt vectors are 4-byte slots from 0; reset (0) is a jmpa cc_uc / jmps
  // into the ROM, at least 4 of the next 31 slots (NMI 0x08, stack traps 0x10 / 0x18, class B 0x28, interrupts from
  // 0x40) are jmpa cc_uc / jmps / reti, and 8 instructions at the reset target decode
  'c16x-vectors': (d) => c16xVectors(d) !== null,
  // Ford EEC-IV / EEC-V (D211): the program starts at 0x2000 with nop / di (ff fa), the interrupt vectors at
  // 0x2010-0x201F point into the program, and the reset code decodes. EEC-IV: 8-64 KB from 0x2000 (or a full 64 KB
  // image); EEC-V: 256 KB = banks 0, 1, 8, 9 of 64 KB; 112 KB = banks 1, 8 (or 8, 1) of 56 KB from 0x2000
  'eec-iv': (d) => eecLayout(d)?.cpu === 'eec8061',
  'eec-v-256': (d) => eecLayout(d)?.cpu === 'eec8065-4x64',
  'eec-v-112': (d) => eecLayout(d)?.cpu === 'eec8065-2x56',
  'eec-v-112r': (d) => eecLayout(d)?.cpu === 'eec8065-2x56r',
  'msx-header': (d) => msxHeader(d) !== null,
  'gba-homebrew': (d) => gbaHomebrew(d),
  // TMS320 C1x / C2x (D122): reset (word 0) is "b" (C1x 0xF900, C2x 0xFF80) into the program past the vectors, and
  // the interrupt entry (word 2) is another b or the code after it; 16-bit big-endian words
  'tms32010-reset': (d) => tms320Reset(d, 0xf900, 0x2000, 'tms32010'),
  'tms32025-reset': (d) => tms320Reset(d, 0xff80, 0x20000, 'tms32025'),
  // 16-bit x86 (D118): a ROM of at most 1 MB ending at 0xFFFFF whose last 16 bytes start with a far jump into it (the
  // reset at 0xFFFF0), the target not fill; not a WonderSwan ROM with a matching checksum (that is its own rule)
  'x86-reset': (d) => {
    const n = d.length;
    if (n < 0x1000 || n > 0x100000 || d[n - 16] !== 0xea) return false;
    if (CHECKSUMS.ws(d).ok) return false;
    const t = u16le(d, n - 15) + u16le(d, n - 13) * 16 - (0x100000 - n);
    if (t < 0 || t >= n - 16) return false;
    const w = d.subarray(t, t + 8);
    return !w.every((b) => b === w[0]);
  },
  // SNES coprocessor dumps (D115). uPD77C25 program + data ROM, 24-bit little-endian words: every original ROM has
  // "jrqm $" (0x97C00x, the word's own address) within its first four words (fullsnes)
  'upd7725-fw': (d) => (d.length === 8192 || d.length === 6144) && jrqmStart(d),
  'upd96050-fw': (d) => (d.length === 53248 || d.length === 49152) && jrqmStart(d),
  // Cx4 data ROM: 1024 24-bit values, the division table first (0xFFFFFF, 0x800000 = 0x800000 / 1)
  'cx4-rom': (d) => d.length === 3072 && matchBytes(d, 0, [0xff, 0xff, 0xff, 0x00, 0x00, 0x80]),
  // ST018: ARM program (128 KB) and data (32 KB)
  'st018-fw': (d) => d.length === 163840 && CHECKS['arm-vectors'](d),
  // transputer / ST20 ROM (a power-of-two size): execution starts at 0x7FFFFFFE, the last two bytes, with
  // "nfix n; j m" back into the ROM; the target must not be fill
  'transputer-boot': (d) => {
    const n = d.length;
    if (n < 4096 || (n & (n - 1)) !== 0 || d[n - 2] >> 4 !== 6 || d[n - 1] >> 4 !== 0) return false; // a ROM size
    const t = n + ((~(d[n - 2] & 15) << 4) | (d[n - 1] & 15)); // offset of the target (relative to the end)
    if (t < 0 || t >= n - 2) return false;
    const w = d.subarray(t, Math.min(n - 2, t + 8));
    return w.some((b) => b !== 0xff) && w.some((b) => b !== 0x00);
  },
  // ST20 firmware update file: the boot stub (ldc K; gcall, and the jump back to it) ends the data (D104)
  'transputer-stub': (d) => !CHECKS['transputer-boot'](d) && transputerStub(d) !== null,
  // TriCore flash image / boot loader that starts with movh.a / lea / ji to its own code (D105)
  'tricore-boot-jump': (d) => !CHECKS['aurix-bmhd'](d) && tricoreBootJump(d) !== null,
  // AURIX TC2xx program flash: boot mode header 0 at the start (ID 0xB359 at +2, start address at +4) whose start
  // address lies in the flash dump, in the cached (0x8...) or non-cached (0xA...) program flash segment
  'aurix-bmhd': (d) => {
    if (d.length < 0x10000 || u16le(d, 2) !== 0xb359) return false;
    const start = u32le(d, 4);
    return (start >>> 28 === 8 || start >>> 28 === 0xa) && (start & 0x0fffffff) < d.length && (start & 1) === 0;
  },
};

/**
 * C16x vector table at 0 (D123): { base } or null. The base: 0x800000 when the program's data pages (extp
 * #page,#1..4) mostly fall in the dump placed at 0x800000 (Bosch ME7.5: the flash at 0x800000, the start mirrored
 * at segment 0), else 0 (ME7.0 dumps address their flash from 0).
 */
/**
 * Ford EEC-IV / EEC-V layout (D211): { cpu, base } or null. `at` is the file offset of address 0x2000 of the
 * reset bank: nop / di there, 6 of the 8 vector words at +0x10 into 0x2020 .. the end of the bank, and 8 instructions of the
 * reset code that decode.
 */
export function eecLayout(d) {
  const n = d.length;
  const startAt = (at, end) => {
    if (d[at] !== 0xff || d[at + 1] !== 0xfa) return false;
    let inside = 0; // a vector may point to another chip (T23B: 0xD004 beside a 32 KB program)
    for (let i = 0; i < 8; i++) {
      const v = u16le(d, at + 0x10 + 2 * i);
      if (v >= 0x2020 && v < end) inside++;
    }
    if (inside < 6) return false;
    const c = cpuById('eec8061');
    for (let i = 0, o = at; i < 8; i++) {
      const r = c.decode(d, o, 0x2000 + o - at);
      if (r.invalid) return false;
      if (r.kind === 'jump' || r.kind === 'return') break;
      o += r.len;
    }
    return true;
  };
  if (n === 0x40000) return startAt(0x22000, 0x10000) ? { cpu: 'eec8065-4x64', base: 0 } : null;
  if (n === 0x1c000) {
    if (startAt(0xe000, 0x10000)) return { cpu: 'eec8065-2x56', base: 0 };
    return startAt(0, 0x10000) ? { cpu: 'eec8065-2x56r', base: 0 } : null;
  }
  if (n === 0x10000 && startAt(0x2000, 0x10000)) return { cpu: 'eec8061', base: 0 };
  if (n >= 0x2000 && n <= 0xe010 && startAt(0, 0x2000 + n)) return { cpu: 'eec8061', base: 0x2000 };
  return null;
}

function c16xVectors(d) {
  const n = d.length;
  if (n < 0x1000 || n > 0x1000000) return null;
  // a slot's jump: [segment or -1 (the current one), address] or null
  const jumpAt = (o) => (d[o] === 0xea && d[o + 1] === 0x00 ? [-1, u16le(d, o + 2)] : d[o] === 0xfa ? [d[o + 1], u16le(d, o + 2)] : null);
  const reset = jumpAt(0);
  if (!reset) return null;
  const pages = Math.ceil(n / 0x4000);
  let low = 0;
  let high = 0;
  for (let o = 0; o + 4 <= n; o += 2) {
    if (d[o] !== 0xd7 || (d[o + 1] & 0x4f) !== 0x40 || d[o + 3] & 0xfc) continue; // extp / extpr #page,#n
    const p = d[o + 2] | ((d[o + 3] & 3) << 8);
    if (p < pages) low++;
    else if (p >= 0x200 && p < 0x200 + pages) high++;
  }
  const base = high > low * 2 ? 0x800000 : 0;
  const target = reset[0] < 0 ? reset[1] : reset[0] * 0x10000 + reset[1] - base;
  if (target < 0x20 || target >= n || target & 1) return null;
  let entries = 0;
  for (let o = 4; o < 0x80; o += 4) if (jumpAt(o) || (d[o] === 0xfb && d[o + 1] === 0x88)) entries++;
  if (entries < 4) return null;
  const c = cpuById('c167');
  for (let i = 0, o = target; i < 8; i++) {
    const r = c.decode(d, o, base + o);
    if (r.invalid || o + r.len > n) return null;
    if (r.kind === 'jump' || r.kind === 'return') break;
    o += r.len;
  }
  const w = d.subarray(target, target + 8);
  return w.every((b) => b === w[0]) ? null : { base };
}

function tms320Reset(d, b, max, cpu) {
  const n = d.length;
  if (n < 0x100 || n > max || n & 1) return false;
  const word = (o) => (d[o] << 8) | d[o + 1];
  const t = word(2);
  if (word(0) !== b || t < 2 || t * 2 >= n) return false;
  const c = cpuById(cpu);
  if (word(4) === b) return word(6) * 2 < n; // the interrupt vector is a branch too
  let o = t * 2;
  for (let i = 0; i < 8; i++) { // else the reset target decodes
    const r = c.decode(d, o, o / 2);
    if (r.invalid) return false;
    o += r.len;
  }
  return true;
}

function jrqmStart(d) {
  for (let i = 0; i < 4; i++) if ((d[i * 3] | (d[i * 3 + 1] << 8) | (d[i * 3 + 2] << 16)) === 0x97c000 + i * 4) return true;
  return false;
}

const matchBytes = (d, at, bytes) => bytes.every((b, i) => d[at + i] === b);

/** the first instructions at a 6502 offset look like code: no BRK / invalid in the first few */
function jumpLike65(d, off) {
  if (off < 0 || off >= d.length) return false;
  const c = cpuById('6502');
  let o = off;
  for (let i = 0; i < 6; i++) {
    const r = c.decode(d, o, 0);
    if (r.invalid || d[o] === 0x00 || d[o] === 0xff) return false;
    o += r.len;
  }
  return true;
}

// ---- size checks ----

export const SIZES = {
  ines(d) {
    const prg = d[4] * 16384;
    const chr = d[5] * 8192;
    const trainer = d[6] & 4 ? 512 : 0;
    const expect = 16 + trainer + prg + chr;
    return expect === d.length ? 'size matches the header' : `header says ${expect} bytes, the data has ${d.length}`;
  },
};

// ---- field types: (data, at, field) -> text or null ----

export const FIELD_TYPES = {
  ascii: (d, at, f) => asciiAt(d, at, f.len ?? 16) || null,
  sjis: (d, at, f) => decodeSjis(d.subarray(at, at + (f.len ?? 16))).replace(/\s+/g, ' ').trim() || null,
  u8: (d, at, f) => (f.values?.[u8(d, at)] ?? String(u8(d, at))),
  hex8: (d, at) => hexN(u8(d, at)),
  hex32le: (d, at) => hexN(u32le(d, at), 8),
  hex32be: (d, at) => hexN(u32be(d, at), 8),
  u8x16k: (d, at) => `${u8(d, at) * 16} KB`,
  u8x8k: (d, at) => `${u8(d, at) * 8} KB`,
  'ines-mapper': (d) => String((d[6] >> 4) | (d[7] & 0xf0)),
  // SNES chipset byte (header +0x16) and, for custom chips, the subtype at header - 1 (0xFFBF) (fullsnes)
  'snes-chip': (d, at) => {
    const v = u8(d, at);
    const extra = ['', ' + RAM', ' + RAM + battery'];
    if (v <= 2) return `ROM${extra[v]}`;
    const parts = { 3: '', 4: ' + RAM', 5: ' + RAM + battery', 6: ' + battery', 9: ' + RAM + battery + RTC', 0xa: ' + RAM + battery' }[v & 15] ?? '';
    const sub = u8(d, at - 0x17);
    const chip = {
      0x0: 'DSP-n (NEC uPD7725; firmware not in the ROM: Disasm CPU "NEC uPD7725" on the DSP dump)',
      0x1: 'Super FX (GSU; Disasm CPU "Super FX GSU", Base 0x008000)',
      0x2: 'OBC1', 0x3: 'SA-1 (65C816)', 0x4: 'S-DD1', 0x5: 'S-RTC', 0xe: 'Super Game Boy / Satellaview',
      0xf: {
        0x00: 'SPC7110', 0x01: 'ST010 / ST011 (NEC uPD96050; firmware not in the ROM: Disasm CPU "NEC uPD96050" on the dump)',
        0x02: 'ST018 (ARM; firmware not in the ROM)', 0x10: 'Cx4 (HG51B169; Disasm CPU "Capcom Cx4", code in this ROM at 02:8000)',
      }[sub] ?? `custom, subtype ${hexN(sub)}`,
    }[v >> 4];
    return chip ? `ROM${parts} + ${chip}` : hexN(v);
  },
  'n64-order': (d) => ({ 0x80: 'big-endian (.z64)', 0x37: 'byte-swapped (.v64)', 0x40: 'little-endian (.n64)' }[d[0]] ?? '?'),
  // the MSX cartridge header (D125): f.part = init / statement / device / text / layout
  msx: (d, at, f) => {
    const h = msxHeader(d);
    if (!h) return null;
    if (f.part === 'layout') {
      const base = msxBase(d, h);
      const kb = (n) => `${Math.round(n / 1024)} KB`;
      if (h.at) return `${kb(d.length)} image from address 0x0000 (the header at 0x4000)`;
      if (!base) return `${kb(d.length)}, built for address 0x0000 (INIT ${hexN(h.init, 4)})`;
      if (d.length <= 0x10000) return `${kb(d.length)} at ${hexN(base, 4)}${d.length > 0xc000 - base ? ' (more than pages 1-2 hold)' : ''}`;
      const m = msxMapper(d);
      return `MegaROM, ${kb(d.length)}; mapper ${m ? `${m.name} (a guess: ${m.why})` : 'unknown'}; the first 16 KB at 0x4000, other banks switch in`;
    }
    const v = h[f.part];
    if (!v) return null;
    return f.part === 'text' ? `${hexN(v, 4)} (a BASIC program in the ROM)` : hexN(v, 4);
  },
  'sms-region': (d) => {
    const h = smsHeader(d);
    if (h < 0) return null;
    return { 3: 'Master System, Japan', 4: 'Master System, export', 5: 'Game Gear, Japan', 6: 'Game Gear, export', 7: 'Game Gear, international' }[d[h + 0x0f] >> 4] ?? hexN(d[h + 0x0f] >> 4);
  },
};

// ---- other CPUs a header names (rules "cpusBy"): (data, header offset) -> CPU ids (D116) ----

export const CPUS_BY = {
  // the coprocessor of a SNES cartridge whose program is in the game ROM (chipset byte +0x16, custom subtype -1)
  'snes-chip': (d, at) => {
    const v = u8(d, at + 0x16);
    if (v >> 4 === 0x1) return ['gsu'];
    if (v >> 4 === 0xf && u8(d, at - 1) === 0x10) return ['cx4'];
    return [];
  },
};

// ---- disassembler bases: (data, base text) -> number or null ----

export function disasmBase(d, text) {
  switch (text) {
    case 'top': return 2 ** 32 - d.length; // mirrored up to 0xFFFFFFFF (V810, Hyperstone)
    case 'top31': return 2 ** 31 - d.length; // ends at 0x7FFFFFFF, the top of the signed address space (transputer)
    case 'transputer-stub': return transputerStub(d)?.base ?? null;
    case 'tricore-boot-jump': return tricoreBootJump(d)?.base ?? null;
    case 'top20': return (2 ** 20 - (d.length % 2 ** 20)) % 2 ** 20; // ends at 0xFFFFF (WonderSwan: the last 1 MB at boot)
    case 'end64k': return Math.max(0, 0x10000 - d.length);
    case 'c16x': return c16xVectors(d)?.base ?? 0;
    case 'eec': return eecLayout(d)?.base ?? 0x2000;
    case 'msx': {
      const h = msxHeader(d);
      return h ? msxBase(d, h) : null;
    }
    case 'ines-prg': {
      const prg = d[4] * 16384;
      const skip = 16 + (d[6] & 4 ? 512 : 0);
      return (prg <= 16384 ? 0xc000 : 0x8000) - skip;
    }
    case 'nds-arm9': return (u32le(d, 0x28) - u32le(d, 0x20)) >>> 0;
    // PS-X EXE: the file without its 2 KB header is loaded at the address at 0x18
    case 'psx-exe': return (u32le(d, 0x18) - 0x800) >>> 0;
    // GameCube / Wii DOL: the first text section at its load address (the others usually follow at the same distance)
    case 'dol': { const t = dolHeader(d); return t ? (t.addr - t.off) >>> 0 : null; }
    // Naomi cartridge: the first entry of the main program's load table at 0x360 (ROM offset, RAM address, size)
    case 'naomi': return (u32le(d, 0x364) - u32le(d, 0x360)) >>> 0;
    // N64: the boot code at file offset 0x1000 runs at the entry point in the header (0x08)
    case 'n64': return ((d[0] === 0x40 ? u32le(d, 8) : u32be(d, 8)) - 0x1000) >>> 0;
    default: return offsetOf(text);
  }
}

// ---- where the Disasm page opens: (data, entry text, base) -> file offset or null (rules disasm.entry) ----

export function disasmEntry(d, text, base) {
  switch (text) {
    case 'msx': {
      const h = msxHeader(d);
      const o = h?.init ? h.init - base : -1;
      return o >= 0 && o < d.length ? o : null;
    }
    default: return null;
  }
}

// ---- disassembler CPUs chosen from the data: (data, cpu text) -> CPU id or null (no disassembly) ----

export function disasmCpu(d, text) {
  switch (text) {
    // N64 byte orders: .z64 big-endian words, .n64 little-endian words, .v64 swapped halfwords (no CPU reads that)
    case 'n64-order': return { 0x80: 'mips-be', 0x40: 'mips' }[d[0]] ?? null;
    default: return text;
  }
}
