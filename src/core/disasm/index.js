// Disassembler registry and instruction boundaries (D59). A CPU module exports a descriptor:
//
//   { id, name, addrDigits, addrMask, maxLen, align, avgLen, word (bytes per group in the bytes column),
//     endian, decode(data, off, pc) -> { len, mn, ops, target?, kind?, undoc?, invalid? },
//     vectors() -> [{ name, target } | { name, at, size?, data? }] }
//
// Adding a CPU = a new module + one line in CPUS.

import { Z80 } from './z80.js';
import { M6502, M65C02 } from './m6502.js';
import { M68000 } from './m68000.js';
import { ARM, THUMB, ARM_BE, THUMB_BE } from './arm.js';
import { V810 } from './v810.js';
import { SM8500 } from './sm8500.js';
import { HYPERSTONE } from './hyperstone.js';
import { A64 } from './a64.js';
import { THUMB2, THUMB2_BE } from './thumb2.js';
import { TLCS900 } from './tlcs900.js';
import { TRICORE } from './tricore.js';
import { TRANSPUTER } from './transputer.js';
import { RISCV32, RISCV64, RISCV32MCU } from './riscv.js';
import { SM83 } from './sm83.js';
import { G65816, G65816_LOROM, G65816_HIROM } from './g65816.js';
import { UPD7725, UPD96050 } from './upd77c25.js';
import { I8080, I8085 } from './i8080.js';
import { MCS48, UPI41 } from './mcs48.js';
import { UPD7810 } from './upd7810.js';
import { TMS9900, TMS9995 } from './tms9900.js';
import { TMS32010, TMS32025 } from './tms320.js';
import { C167, C166 } from './c166.js';
import { GSU } from './gsu.js';
import { CX4 } from './hg51b.js';
import { V30MZ, I8086, I80186, V30 } from './v30mz.js';
import { M6809 } from './m6809.js';
import { MIPS, MIPS_BE, MIPS_PSX } from './mips.js';
import { SH2, SH4, SH4_BE } from './sh.js';
import { MCS51 } from './mcs51.js';
import { H8, H8H, H8S } from './h8.js';
import { EEC8061, EEC8065, EEC8065_256, EEC8065_112, EEC8065_112R } from './eec.js';
import { PPC, PPC_MPC5XX, PPC_GEKKO, PPC_403 } from './ppc.js';

export const CPUS = Object.freeze([Z80, SM83, I8080, I8085, M6502, M65C02, M6809, MCS48, UPI41, MCS51, UPD7810, G65816_LOROM, G65816_HIROM, G65816, GSU, CX4, UPD7725, UPD96050, TMS32010, TMS32025, M68000, TMS9900, TMS9995, C167, C166, EEC8061, EEC8065, EEC8065_256, EEC8065_112, EEC8065_112R, ARM,THUMB, THUMB2, ARM_BE, THUMB_BE, THUMB2_BE, A64, RISCV32, RISCV32MCU, RISCV64, MIPS, MIPS_BE, MIPS_PSX, PPC, PPC_MPC5XX, PPC_403, PPC_GEKKO, SH2, SH4, SH4_BE, H8, H8H, H8S, I8086, I80186, V30, V30MZ, V810, SM8500, HYPERSTONE, TLCS900, TRICORE, TRANSPUTER]);
export const CPU_IDS = Object.freeze(CPUS.map((c) => c.id));

export function cpuById(id) {
  return CPUS.find((c) => c.id === id) ?? CPUS[0];
}

const EXACT_WALK = 4096; // bytes: from the anchor, boundaries are exact up to this distance
const backBytes = (c) => 16 * c.maxLen;

/**
 * CPU address of a data offset (32-bit masks without the sign of JS bit operations). A CPU with a `map`
 * ({ pc(base, off), off(base, addr) }, e.g. SNES LoROM: 32 KB banks at 0x8000) maps non-linearly (D95).
 */
export const pcOf = (c, base, off) => (c.map ? c.map.pc(base, off) : c.addrMask >= 0xffffffff ? (base + off) % (c.addrMask + 1) : (base + off) & c.addrMask);
/** Data offset of a CPU address (-1 or out of range when the address is not in the data). */
export const offOf = (c, base, addr) => (c.map ? c.map.off(base, addr) : addr - base);
/**
 * The offsets that addresses reach (D126): the data, or less when the CPU module knows that the data is longer
 * than its window (an MSX MegaROM: the cartridge ends at 0xBFFF, the other banks are not at higher addresses).
 */
export const reachOf = (c, data, base) => Math.min(data.length, c.window?.(data, base) ?? data.length);
const alignDown = (c, off) => off - (off % c.align);

// Decoding context (D95): a CPU may keep state from one instruction to the next (65C816: the M / X flags,
// changed by REP / SEP). c.newContext() gives the state at an anchor; decode(data, off, pc, ctx) reads and
// updates it. Walks from the anchor carry it along; CPUs without newContext ignore the argument.
const newCtx = (c) => (c.newContext ? c.newContext() : undefined);

function length(c, data, off, base, ctx) {
  return c.decode(data, off, pcOf(c, base, off), ctx).len || c.align;
}

/** The context at `at`: walked from the anchor when close above, else from a little before `at` (approximate). */
export function contextAt(c, data, at, anchor, base) {
  const ctx = newCtx(c);
  if (!ctx) return undefined;
  let o = anchor <= at && at - anchor <= EXACT_WALK ? alignDown(c, anchor) : alignDown(c, Math.max(0, at - backBytes(c)));
  while (o < at && o < data.length) o += length(c, data, o, base, ctx);
  return ctx;
}

/**
 * Instruction start at or after `at`: walked from the anchor when it is close above, otherwise from a few
 * instructions before `at` (code resynchronizes within a few instructions).
 */
export function syncForward(c, data, at, anchor, base) {
  at = Math.max(0, Math.min(at, data.length));
  at += (c.align - (at % c.align)) % c.align;
  let o;
  if (anchor <= at && at - anchor <= EXACT_WALK) o = alignDown(c, anchor);
  else o = alignDown(c, Math.max(at >= anchor ? anchor : 0, at - backBytes(c)));
  const ctx = newCtx(c);
  while (o < at && o < data.length) o += length(c, data, o, base, ctx);
  return Math.min(o, data.length);
}

/**
 * Start of the instruction before `at` (an instruction start). Exact walk from the anchor when close;
 * otherwise the chain from the farthest start within a window that lands exactly on `at` (the method of
 * the MAME debugger). Falls back to at - align.
 */
export function prevStart(c, data, at, anchor, base) {
  if (at <= 0) return 0;
  const walk = (from) => {
    let o = from;
    let last = -1;
    const ctx = newCtx(c);
    while (o < at) {
      last = o;
      o += length(c, data, o, base, ctx);
    }
    return o === at ? last : -1;
  };
  if (anchor < at && at - anchor <= EXACT_WALK) {
    const r = walk(alignDown(c, anchor));
    if (r >= 0) return r;
  }
  const lower = at > anchor ? anchor : 0;
  for (let s = alignDown(c, Math.max(lower, at - backBytes(c))); s < at; s += c.align) {
    const r = walk(s);
    if (r >= 0) return r;
  }
  return Math.max(0, at - c.align);
}

/**
 * `count` decoded instructions from `start`: [{ off, pc, ...decoded }]. With `anchor`, a CPU with a decoding
 * context starts from the context walked from the anchor (otherwise from its default).
 */
export function decodeLines(c, data, start, count, base, anchor) {
  const out = [];
  let o = start;
  const ctx = anchor === undefined ? newCtx(c) : contextAt(c, data, start, anchor, base);
  while (out.length < count && o < data.length) {
    const pc = pcOf(c, base, o);
    const d = c.decode(data, o, pc, ctx);
    out.push({ off: o, pc, ...d });
    o += d.len || c.align;
  }
  return out;
}

/** Bytes column text: groups of c.word bytes, each group as the value it holds (little-endian groups reversed). */
export function bytesText(c, data, off, len) {
  const parts = [];
  for (let i = 0; i < len; i += c.word) {
    let s = '';
    const n = Math.min(c.word, len - i);
    for (let k = 0; k < n; k++) {
      const b = data[off + i + (c.endian === 'le' && n === c.word ? n - 1 - k : k)];
      s += b.toString(16).toUpperCase().padStart(2, '0');
    }
    parts.push(s);
  }
  return parts.join(' ');
}

/**
 * Value of a vector, or null when outside the data. Kinds: { target } a fixed address; { at, size } a pointer
 * stored at CPU address `at`; { at | rel, insn: true } an instruction (at a CPU address, or `rel` bytes from
 * the start of the data) whose destination is the vector: a jump, or LDR pc of a literal.
 */
export function readVector(c, data, base, v) {
  if (v.target !== undefined) return v.target;
  const off = v.rel !== undefined ? v.rel : offOf(c, base, v.at);
  if (v.insn) {
    if (off < 0 || off + c.align > data.length) return null;
    const d = c.decode(data, off, pcOf(c, base, off));
    if (d.invalid || d.target === undefined) return null;
    if (d.kind === 'jump' || d.kind === 'call') return d.target;
    if (d.kind === 'data' && /^ldr$/.test(d.mn) && /^pc,/.test(d.ops)) {
      const lo = offOf(c, base, d.target);
      if (lo < 0 || lo + 4 > data.length) return null;
      return readWord(c, data, lo, 4);
    }
    return null;
  }
  const size = v.size ?? 2;
  if (off < 0 || off + size > data.length) return null;
  const x = readWord(c, data, off, size);
  return c.addrMask >= 0xffffffff ? x : x & c.addrMask;
}

function readWord(c, data, off, size) {
  let x = 0;
  for (let i = 0; i < size; i++) x = x * 256 + data[off + (c.endian === 'be' ? i : size - 1 - i)];
  return x;
}

/** Plain text of decoded lines, for the clipboard. */
export function linesText(c, data, lines) {
  const bw = c.maxLen * 2 + Math.ceil(c.maxLen / c.word) - 1;
  return lines.map((l) => {
    const addr = l.pc.toString(16).toUpperCase().padStart(c.addrDigits, '0');
    const ops = l.ops ? ' '.repeat(Math.max(1, 8 - l.mn.length)) + l.ops : '';
    return `${addr}  ${bytesText(c, data, l.off, l.len).padEnd(bw)}  ${l.mn}${ops}`.trimEnd();
  }).join('\n');
}
