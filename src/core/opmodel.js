// Opcode keys of the code scores (stage 12b, D66; ARM / Thumb D72), shared by core/regularity.js and
// tools/make-opfreq.mjs.

import { operandBytes } from './disasm/g65816.js';
import { HAS_MODRM, PREFIXES } from './disasm/v30mz.js';
import { isIndexed6809 } from './disasm/m6809.js';
import { H8, H8H, H8S } from './disasm/h8.js';
import { SECONDARY } from './disasm/transputer.js';
import { decodeC167 } from './disasm/c166.js';
//
// A "walk" key identifies an instruction well enough to know its length (Z80: the first byte, or a prefix
// and the next byte; 6502: the opcode; 68000: the opcode word; Thumb: the halfword; ARM: condition, bits
// 27-20 and 7-4 of the word). A "model" key is the bucket the frequency table counts (68000: the opcode
// word without its low three bits, i.e. without the EA register; Thumb: the top ten bits).

// ---- PowerPC (D218): 0..63 the primary opcode; 64 + xo of opcode 31 (10 bits, OE included); 1088 + xo of opcode 19;
// opcode 63: 2112 + the A-form xo (5 bits, 16..31) or 2144 + the X-form xo (10 bits); 3168 + the opcode-59 xo (5 bits);
// 3200 + the opcode-4 xo (10 bits: the Gekko paired singles); 4224 + BO of bc; 4256 + AA / LK of b ----
const PPC_KEYS = 4260;
const isPpc = (id) => id === 'ppc' || id === 'ppc-mpc5xx' || id === 'ppc-gekko' || id === 'ppc-403';
function ppcKey(w) {
  const op = w >>> 26;
  const xo = (w >>> 1) & 1023;
  switch (op) {
    case 31: return 64 + xo;
    case 19: return 1088 + xo;
    case 63: return (xo & 31) >= 16 ? 2112 + (xo & 31) : 2144 + xo;
    case 59: return 3168 + (xo & 31);
    case 4: return 3200 + xo;
    case 16: return 4224 + ((w >>> 21) & 31);
    case 18: return 4256 + (w & 3);
    default: return op;
  }
}
/** log2 P of a PowerPC model key in random words: the bits it fixes */
function ppcRandom(k) {
  if (k < 64) return -6;
  if (k < 2112) return -16;
  if (k < 2144) return -11;
  if (k < 3168) return -16;
  if (k < 3200) return -11;
  if (k < 4224) return -16;
  if (k < 4256) return -11;
  return -8;
}
const PPC_SLOTS = [1, 2, 3].map((j) => [j, (4 - 1) * 8 + j]);
const ppcBe = (d, i, end) => (i + 3 < end ? ppcKey(((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0) : 0);

export const MODEL_KEYS = Object.freeze({
  z80: { walk: 256 + 4 * 256, model: 256 + 4 * 256 },
  6502: { walk: 256, model: 256 },
  '65c02': { walk: 256, model: 256 },
  68000: { walk: 65536, model: 8192 },
  arm: { walk: 65536, model: 8192 },
  'arm-be': { walk: 65536, model: 8192 },
  thumb: { walk: 65536, model: 1024 },
  'thumb-be': { walk: 65536, model: 1024 },
  v810: { walk: 65536, model: 2048 },
  sm8500: { walk: 65536, model: 256 },
  e132xs: { walk: 131072, model: 4096 },
  a64: { walk: 16384, model: 16384 },
  thumb2: { walk: 65536, model: 1024 },
  'thumb2-be': { walk: 65536, model: 1024 },
  tlcs900h: { walk: 65536 + 8 * 256, model: 256 + 18 * 256 },
  riscv32: { walk: 65536, model: 1024 + 256 },
  riscv64: { walk: 65536, model: 1024 + 256 },
  'riscv32-mcu': { walk: 65536, model: 1024 + 256 },
  sm83: { walk: 512, model: 512 }, // opcode, or 256 + the opcode after CB
  g65816: { walk: 1024, model: 256 }, // opcode | M << 8 | X << 9 (the flags decide immediate lengths)
  'g65816-lorom': { walk: 1024, model: 256 },
  'g65816-hirom': { walk: 1024, model: 256 },
  v30mz: { walk: 65536, model: 256 + 4096 }, // opcode << 8 | ModRM; model: opcode, or opcode / reg / register operand
  8086: { walk: 65536, model: 256 + 4096 }, // the same keys (D118); one table for 8086 / 80186 / V20 / V30
  80186: { walk: 65536, model: 256 + 4096 },
  v30: { walk: 65536, model: 256 + 4096 },
  6809: { walk: 3 * 65536, model: 768 }, // (page << 8 | opcode) << 8 | indexed postbyte; model: page and opcode
  mips: { walk: 768, model: 768 }, // opcode and its sub-field (mipsKey)
  'mips-be': { walk: 768, model: 768 },
  'mips-psx': { walk: 768, model: 768 },
  sh2: { walk: 65536, model: 4096 }, // the halfword; model: bits 15-12 and 7-0 (the operation; bits 11-8 are mostly Rn)
  sh4: { walk: 65536, model: 4096 },
  'sh4-be': { walk: 65536, model: 4096 },
  mcs51: { walk: 256, model: 256 }, // the opcode (it decides the length)
  8080: { walk: 256, model: 256 }, // the opcode (D117)
  mcs48: { walk: 256, model: 256 }, // the opcode (D119); one table for the UPI-41 too
  upi41: { walk: 256, model: 256 },
  tms9900: { walk: 65536, model: 4096 }, // the first word; model: bits 15-4 (D121)
  tms9995: { walk: 65536, model: 4096 },
  upd7810: { walk: 2048, model: 2048 },
  // the first word; model: its operation byte and the direct / indirect bit (D122). The C2x has no table: MAME's
  // C2x programs are mostly loaded into RAM at run time (one ROM region to learn from)
  tms32010: { walk: 65536, model: 512 }, // the opcode, or 256 + prefix index * 256 + the second byte (D120)
  8085: { walk: 256, model: 256 },
  c167: { walk: 256, model: 256 }, // the opcode (it decides the length, C16X_LEN); one table for the 80C166 too (D123)
  c166: { walk: 256, model: 256 },
  h8: { walk: 5 << 16, model: 4096 }, // (length / 2 - 1) << 16 | the first word; model: its top 12 bits
  h8h: { walk: 5 << 16, model: 4096 },
  h8s: { walk: 5 << 16, model: 4096 },
  transputer: { walk: 8 << 12, model: 256 + 4 * 15 * 32 }, // tpWalk: prefix count, function, operation / operand
  tricore: { walk: 256 + 128 * 128, model: 128 + 128 * 128 }, // tcWalk: op1, and bits 27-21 of a 32-bit word
  // Ford 8061 / 8065 (D213): eecWalk = the opcode, | 256 the long-index bit (bit 0 of the register byte of an indexed
  // operand: it decides the length), | 512 after the FE prefix (signed multiply / divide, ALT); one table for all
  // PowerPC (D218): the primary opcode with the field that selects the operation (ppcKey); one table for all three
  ppc: { walk: PPC_KEYS, model: PPC_KEYS },
  'ppc-mpc5xx': { walk: PPC_KEYS, model: PPC_KEYS },
  'ppc-gekko': { walk: PPC_KEYS, model: PPC_KEYS },
  'ppc-403': { walk: PPC_KEYS, model: PPC_KEYS },
  eec8061: { walk: 1024, model: 1024 },
  eec8065: { walk: 1024, model: 1024 },
  'eec8065-4x64': { walk: 1024, model: 1024 },
  'eec8065-2x56': { walk: 1024, model: 1024 },
  'eec8065-2x56r': { walk: 1024, model: 1024 },
});

// ---- Ford 8061 / 8065 (D213) ----
const isEec = (id) => id.startsWith('eec');
const eecIndexed = (op) => op >= 0x40 && op < 0xd0 && (op & 3) === 3;
function eecWalk(d, i, end) {
  let p = i;
  let pre = 0;
  if (d[p] === 0xfe && p + 1 < end) { pre = 512; p++; }
  const op = d[p];
  return pre | (eecIndexed(op) && p + 1 < end ? (d[p + 1] & 1) << 8 : 0) | op;
}
const eecBytes = (walk) => [...(walk & 512 ? [0xfe] : []), walk & 255, (walk >> 8) & 1, 0, 0, 0];

// ---- TriCore (D105): op1 (the first byte; bit 0 = 32-bit) decides the length; 32-bit formats keep their
// secondary opcode in the top bits (RR / RRR1 op2 27-20, RC 27-21, BO 27-22, BIT 22-21 ...): bits 27-21 are a
// format-independent approximation. walk: 16-bit = op1; 32-bit = 256 + (op1 >> 1) << 7 | bits 27-21. The other
// bytes (registers, constants) are scored with the arg table: byte 1 of a halfword, bytes 1 and 2 of a word.
const tcWalk = (d, i, end) => (d[i] & 1 ? 256 + (((d[i] >> 1) << 7) | (i + 3 < end ? ((d[i + 3] << 3) | (d[i + 2] >> 5)) & 127 : 0)) : d[i]);
const TC_SLOTS = [[[1, (2 - 1) * 8 + 1]], [[1, (4 - 1) * 8 + 1], [2, (4 - 1) * 8 + 2]]];

// ---- transputer / ST20 (D104): one step = a prefix chain (pfix / nfix) and its function ----
// walk = prefixes << 12 | function << 8 | low; low = opr: index of the operation (255: unknown), other functions:
// the last operand nibble | 16 when the operand is negative. A run of more than 7 prefixes: the first byte alone.
// model: opr = the operation (any encoding length); others = length class (1, 2, 3, 4+ bytes), function and low.
const TP_OPR = new Map(SECONDARY.map(([c], i) => [c, i]));
const TP_UNKNOWN = 255;
function tpWalk(d, i, end) {
  let o = 0;
  for (let k = 0; k <= 7 && i + k < end; k++) {
    const b = d[i + k];
    const fn = b >> 4;
    if (fn === 2) o = (o | (b & 15)) << 4;
    else if (fn === 6) o = ~(o | (b & 15)) << 4;
    else {
      o |= b & 15;
      return (k << 12) | (fn << 8) | (fn === 15 ? (TP_OPR.get(o) ?? TP_UNKNOWN) : (o < 0 ? 16 : 0) | (b & 15));
    }
  }
  return ((d[i] >> 4) << 8) | (d[i] & 15); // a prefix on its own: one byte (function 2 / 6 and its nibble)
}
const tpLen = (walk) => (walk >> 12) + 1;
function tpModel(walk) {
  const fn = (walk >> 8) & 15;
  if (fn === 15) return walk & 255;
  return 256 + (Math.min(tpLen(walk), 4) - 1) * 15 * 32 + fn * 32 + (walk & 31);
}
/** bytes of the shortest encoding of operand o (the prefixing algorithm) */
const tpBytes = (o) => (o >= 0 && o < 16 ? 1 : 1 + tpBytes(o >= 16 ? o >> 4 : ~o >> 4));
// log2 P in random bytes: an operation = its shortest encoding; unknown = any opr chain (1/16 per position over a
// geometric number of prefixes, each 1/8) less the known ones
const TP_RANDOM = (() => {
  const r = new Float64Array(256);
  let known = 0;
  for (const [c, i] of TP_OPR) {
    r[i] = -8 * tpBytes(c);
    known += 2 ** r[i];
  }
  r[TP_UNKNOWN] = Math.log2(Math.max(1e-6, 1 / 14 - known));
  return r;
})();
function tpRandom(walk) {
  if (((walk >> 8) & 15) === 15) return TP_RANDOM[walk & 255];
  const len = tpLen(walk);
  // the final byte (function and nibble, 1/256), each prefix 1/8, the sign 1/2; 4+ bytes: all longer chains
  return len === 1 ? -8 : len < 4 ? -8 - 3 * (len - 1) - 1 : -8 - 9 - 1 + Math.log2(8 / 7);
}

// ---- H8 (D101): the length of an instruction depends on words after the first (prefixed forms), so the walk
// decodes it; the key carries the length ----
const isH8 = (id) => id === 'h8' || id === 'h8h' || id === 'h8s';
const H8_CPU = { h8: H8, h8h: H8H, h8s: H8S };
function h8Walk(id) {
  const cpu = H8_CPU[id];
  return (d, i, end) => {
    const r = cpu.decode(d, i, 0);
    const len = r.invalid || !r.len ? 2 : r.len;
    const w = (d[i] << 8) | (i + 1 < end ? d[i + 1] : 0);
    return (((len >> 1) - 1) << 16) | w;
  };
}
const isSh = (id) => id === 'sh2' || id === 'sh4' || id === 'sh4-be';

// ---- MIPS (D98): the opcode with the field that selects the operation ----
//   0..63 other opcodes; 64 + SPECIAL function; 128 + REGIMM rt; 160 / 256 + COP0 / COP2 rs (0..31) or
//   32 + function of a coprocessor operation; 352 + COP1 rs below 16; 368 + format (S, D, W, L, other) x 64 +
//   function; 688 + COP1X function.
const isMips = (id) => id === 'mips' || id === 'mips-be' || id === 'mips-psx';
const FMT_IDX = { 16: 0, 17: 1, 20: 2, 21: 3 };
function mipsKey(w) {
  const op = w >>> 26;
  const rs = (w >>> 21) & 31;
  if (op === 0) return 64 + (w & 63);
  if (op === 1) return 128 + ((w >>> 16) & 31);
  if (op === 0x10 || op === 0x12) return (op === 0x10 ? 160 : 256) + (rs < 16 ? rs : 32 + (w & 63));
  if (op === 0x11) return rs < 16 ? 352 + rs : 368 + (FMT_IDX[rs] ?? 4) * 64 + (w & 63);
  if (op === 0x13) return 688 + (w & 63);
  return op;
}
/** log2 P of a MIPS model key in random words: the bits it fixes */
function mipsRandom(k) {
  if (k < 64) return -6;
  if (k < 128) return -12;
  if (k < 160) return -11;
  if (k < 352) return ((k - 160) % 96) < 32 ? -11 : -13; // rs, or bit 25 and the function
  if (k < 368) return -10;
  if (k < 688) return k < 368 + 4 * 64 ? -17 : -12 + Math.log2(12 / 32); // one format of 32 values, or the 12 others
  return -12;
}
// operand bytes scored with the arg table: the immediate / rd and the rt / rs bytes (logical little-endian byte
// 0-2; byte 3 holds the opcode, which the key has; byte 0 of SPECIAL is its function, also in the key). Big-endian
// words read the same logical bytes from mirrored offsets, so one table serves both orders.
const MIPS_SLOTS = [0, 1].map((be) => [0, 1].map((spec) => (spec ? [1, 2] : [0, 1, 2]).map((j) => [be ? 3 - j : j, (4 - 1) * 8 + j])));
/** [[offset in the instruction, arg class], ...] of the bytes scored with the arg table, or null: keyBytesOf .. len */
export function argSlots(id, walk) {
  if (id === 'tricore') return TC_SLOTS[walk >= 256 ? 1 : 0];
  if (isPpc(id)) return PPC_SLOTS; // D218: the register fields and the immediate (bytes 1-3 of the big-endian word)
  if (!isMips(id)) return null;
  return MIPS_SLOTS[id === 'mips-be' ? 1 : 0][walk >= 64 && walk < 128 ? 1 : 0];
}
const mipsLe = (d, i, end) => (i + 3 < end ? mipsKey((d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | (d[i + 3] << 24)) >>> 0) : 0);
const mipsBe = (d, i, end) => (i + 3 < end ? mipsKey(((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0) : 0);

// ---- 6809 (D97): page 0 / 2 (0x10) / 3 (0x11), the opcode and, for indexed modes, the postbyte (it decides the length) ----
function m09Walk(d, i, end) {
  let p = 0;
  if ((d[i] === 0x10 || d[i] === 0x11) && i + 1 < end) { p = d[i] - 0x0f; i++; }
  const op = d[i];
  return (((p << 8) | op) << 8) | (isIndexed6809(op) && i + 1 < end ? d[i + 1] : 0);
}
const m09Bytes = (key) => (key >> 16 ? [0x0f + (key >> 16), (key >> 8) & 255, key & 255] : [(key >> 8) & 255, key & 255]);

// ---- V30MZ (D96) and the other 16-bit x86 (D118): prefixes are one-byte steps; the length of the rest comes from
// the opcode and its ModRM ----
const isX86 = (id) => id === 'v30mz' || id === '8086' || id === '80186' || id === 'v30';
const v30Walk = (d, i, end) => (HAS_MODRM.has(d[i]) ? (d[i] << 8) | (i + 1 < end ? d[i + 1] : 0) : d[i] << 8);
function v30Model(walk) {
  const op = walk >> 8;
  if (!HAS_MODRM.has(op)) return op;
  return 256 + ((op << 4) | (((walk >> 3) & 7) << 1) | ((walk & 0xc0) === 0xc0 ? 1 : 0));
}

// ---- 65C816 (D95): the walk carries the M / X flags; REP / SEP change them, a new walk starts 8-bit ----
const isG65 = (id) => id === 'g65816' || id === 'g65816-lorom' || id === 'g65816-hirom';
const g65 = { data: null, next: -1, m: 1, x: 1 };
function g65Walk(d, i, end) {
  if (d !== g65.data || i !== g65.next) { g65.data = d; g65.m = 1; g65.x = 1; }
  const op = d[i];
  const key = op | (g65.m << 8) | (g65.x << 9);
  if ((op === 0xc2 || op === 0xe2) && i + 1 < end) {
    const v = op === 0xe2 ? 1 : 0;
    if (d[i + 1] & 0x20) g65.m = v;
    if (d[i + 1] & 0x10) g65.x = v;
  }
  g65.next = i + 1 + operandBytes(op, (key >> 8) & 1, (key >> 9) & 1);
  return key;
}

// ---- RISC-V (D92): walk key = the first halfword (bits 1:0 give the length) ----
// model: compressed (bits 1:0 != 11) = quadrant, funct3 (15:13), bit 12, bits 11:10 and 6:5 -> 1024 keys;
// 32-bit = 1024 + opcode (6:2) and funct3 (14:12) -> 256 keys. Each is 10 fixed bits of a random halfword.
const isRv = (id) => id === 'riscv32' || id === 'riscv64' || id === 'riscv32-mcu';
function rvModel(h) {
  if ((h & 3) !== 3) return (((h >> 13) & 7) << 7) | (((h >> 12) & 1) << 6) | (((h >> 10) & 3) << 4) | (((h >> 5) & 3) << 2) | (h & 3);
  return 1024 + ((((h >> 2) & 31) << 3) | ((h >> 12) & 7));
}

// ---- TLCS-900/H (D83): the operation byte follows a prefix and its operands ----
// walk key: first byte Ă— 256 + operation byte; the (C3) modes with two more bytes (+d16, +r8, +r16, PC+d16)
// use 65536 + (size Ă— 2) Ă— 256 + operation byte, undefined (C3) modes 65536 + (size Ă— 2 + 1) Ă— 256.

/** position of the operation byte after first byte f (0: none), or -1 for the (C3) mode byte */
function t900OpAt(f) {
  if (f < 0x80 || f >= 0xf7) return 0;
  if (f < 0xc0) return f & 8 ? 2 : 1;
  if (f & 8) return 1;
  return [2, 3, 4, -1, 2, 2, 0, 2][f & 7];
}

function t900Walk(d, i, end) {
  const at = (k) => (i + k < end ? d[i + k] : 0);
  const f = d[i];
  const p = t900OpAt(f);
  if (p > 0) return (f << 8) | at(p);
  if (p === 0) return f << 8;
  const b = at(1);
  const s = (f >> 4) & 3;
  if ((b & 3) === 0) return (f << 8) | at(2);
  if ((b & 3) === 1 || b === 0x03 || b === 0x07 || b === 0x13) return 65536 + s * 512 + at(4);
  return 65536 + s * 512 + 256;
}

function t900Bytes(key) {
  if (key >= 65536) {
    const k = key - 65536;
    const f = 0xc3 + ((k >> 9) << 4);
    return k & 256 ? [f, 0x02] : [f, 0x01, 0, 0, k & 255];
  }
  const f = key >> 8;
  const p = t900OpAt(f);
  if (p === 0) return [f];
  const b = [f, 0, 0, 0, 0];
  b[p < 0 ? 2 : p] = key & 255;
  return b.slice(0, (p < 0 ? 2 : p) + 1);
}

const t900KeyBytes = (key) => (key >= 65536 ? (key & 256 ? 2 : 5) : Math.max(0, t900OpAt(key >> 8) < 0 ? 2 : t900OpAt(key >> 8)) + 1);

/** model: single first bytes keep their slot; prefixes are 18 classes (80..B8 groups, C8/D8/E8, C7/D7/E7, memory C0/D0/E0/F0) Ă— operation byte */
function t900Class(key) {
  let f;
  let op;
  if (key >= 65536) {
    const k = key - 65536;
    if (k & 256) return { model: 0xc3 + ((k >> 9) << 4), rlog: -8 };
    f = 0xc3 + ((k >> 9) << 4);
    op = k & 255;
  } else {
    f = key >> 8;
    op = key & 255;
  }
  if (t900OpAt(f) === 0) return { model: f, rlog: -8 };
  let cls;
  let members;
  if (f < 0xc0) [cls, members] = [(f - 0x80) >> 3, 8];
  else if (f & 8) [cls, members] = [8 + ((f >> 4) & 3), 8];
  else if ((f & 7) === 7) [cls, members] = [11 + ((f >> 4) & 3), 1];
  else [cls, members] = [14 + ((f >> 4) & 3), 6];
  return { model: 256 + cls * 256 + op, rlog: Math.log2(members) - 16 };
}

/** AArch64 model key: bits 31-22 (class and main opcode) and 15-12 (sub-opcode of register forms). */
const a64Key = (w) => ((w >>> 22) << 4) | ((w >>> 12) & 15);

/** Frequency table used for a CPU (the 65C02 uses the 6502 one; big-endian ARM the little-endian one). */
export const tableOf = (id) => ({ '65c02': '6502', 'arm-be': 'arm', 'thumb-be': 'thumb', 'thumb2-be': 'thumb2', 'riscv32-mcu': 'riscv32',
  'g65816-lorom': 'g65816', 'g65816-hirom': 'g65816', 'mips-be': 'mips', 'mips-psx': 'mips', 'sh4-be': 'sh4', h8: 'h8h', h8s: 'h8h', 8085: '8080', 80186: '8086', v30: '8086', upi41: 'mcs48', tms9995: 'tms9900', c166: 'c167', 'ppc-mpc5xx': 'ppc', 'ppc-gekko': 'ppc', 'ppc-403': 'ppc' }[id] ?? (id.startsWith('eec') ? 'eec8061' : id));

// ---- C166 family (D123): the opcode byte decides the length (2 or 4 bytes; undefined opcodes count as 2) ----
const isC16x = (id) => id === 'c167' || id === 'c166';
const C16X_LEN = Uint8Array.from({ length: 256 }, (_, op) => {
  for (let b = 0; b < 256; b++) {
    // op, b, op, op: the 4-byte specials repeat their opcode (idle 87 78 87 87, diswdt A5 5A A5 A5)
    const r = decodeC167(Uint8Array.of(op, b, op, op), 0, 0);
    if (!r.invalid) return r.len;
  }
  return 2;
});

// ---- TMS9900 / 9995 (D121): the first word (big-endian); model: bits 15-4 ----
const isTms99 = (id) => id === 'tms9900' || id === 'tms9995';
// TMS320 C1x / C2x (D122): the first word (big-endian); model: bits 15-7 (operation byte, direct / indirect)
const isTms320 = (id) => id === 'tms32010' || id === 'tms32025';

// ---- uPD7810 (D120): the opcode, or one of seven prefixes and its second byte ----
const U78_PREFIX_BYTES = [0x48, 0x4c, 0x4d, 0x60, 0x64, 0x70, 0x74];
const U78_PREFIX = new Int8Array(256).fill(-1);
U78_PREFIX_BYTES.forEach((b, i) => { U78_PREFIX[b] = i; });
const u78Walk = (d, i, end) => (U78_PREFIX[d[i]] < 0 ? d[i] : 256 + U78_PREFIX[d[i]] * 256 + (i + 1 < end ? d[i + 1] : 0));

const Z80_PREFIX = new Int8Array(256).fill(-1);
Z80_PREFIX[0xcb] = 0;
Z80_PREFIX[0xdd] = 1;
Z80_PREFIX[0xed] = 2;
Z80_PREFIX[0xfd] = 3;
const Z80_PREFIX_BYTES = [0xcb, 0xdd, 0xed, 0xfd];

const armKey = (w) => (((w >>> 28) << 12) | (((w >>> 20) & 0xff) << 4) | ((w >>> 4) & 0xf)) >>> 0;

/** (data, i, end) -> walk key */
export function walkKeyFn(id) {
  if (id === '68000') return (d, i, end) => (d[i] << 8) | (i + 1 < end ? d[i + 1] : 0);
  if (id === 'z80') {
    return (d, i, end) => {
      const p = Z80_PREFIX[d[i]];
      return p < 0 ? d[i] : 256 + p * 256 + (i + 1 < end ? d[i + 1] : 0);
    };
  }
  if (id === 'arm') return (d, i, end) => (i + 3 < end ? armKey((d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | (d[i + 3] << 24)) >>> 0) : 0);
  if (id === 'arm-be') return (d, i, end) => (i + 3 < end ? armKey(((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0) : 0);
  if (id === 'thumb' || id === 'v810' || id === 'thumb2' || isRv(id)) return (d, i, end) => d[i] | (i + 1 < end ? d[i + 1] << 8 : 0);
  if (id === 'thumb2-be') return (d, i, end) => (d[i] << 8) | (i + 1 < end ? d[i + 1] : 0);
  // SM8500: the opcode and the next byte (its addressing mode decides the length)
  if (id === 'sm8500') return (d, i, end) => (d[i] << 8) | (i + 1 < end ? d[i + 1] : 0);
  if (id === 'thumb-be') return (d, i, end) => (d[i] << 8) | (i + 1 < end ? d[i + 1] : 0);
  // Hyperstone: the BE halfword and the E bit of the next one (it decides between 4 and 6 bytes)
  if (id === 'e132xs') return (d, i, end) => (((d[i] << 8) | (i + 1 < end ? d[i + 1] : 0)) << 1) | (i + 2 < end ? d[i + 2] >> 7 : 0);
  if (id === 'a64') return (d, i, end) => (i + 3 < end ? a64Key((d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | (d[i + 3] << 24)) >>> 0) : 0);
  if (id === 'tlcs900h') return t900Walk;
  if (id === 'sm83') return (d, i, end) => (d[i] === 0xcb ? 256 + (i + 1 < end ? d[i + 1] : 0) : d[i]);
  if (isG65(id)) return g65Walk;
  if (isX86(id)) return v30Walk;
  if (id === '6809') return m09Walk;
  if (isH8(id)) return h8Walk(id);
  if (id === 'mips' || id === 'mips-psx') return mipsLe;
  if (id === 'mips-be') return mipsBe;
  if (isPpc(id)) return ppcBe;
  if (id === 'sh2' || id === 'sh4-be') return (d, i, end) => (d[i] << 8) | (i + 1 < end ? d[i + 1] : 0);
  if (id === 'sh4') return (d, i, end) => d[i] | (i + 1 < end ? d[i + 1] << 8 : 0);
  if (id === 'transputer') return tpWalk;
  if (id === 'tricore') return tcWalk;
  if (isEec(id)) return eecWalk;
  if (id === 'upd7810') return u78Walk;
  if (isTms99(id) || isTms320(id)) return (d, i, end) => (d[i] << 8) | (i + 1 < end ? d[i + 1] : 0);
  return (d, i) => d[i];
}

/** Leading bytes of a walk key (operands are zero when it is decoded). */
export function walkKeyBytes(id, key) {
  if (id === 'e132xs') return [key >> 9, (key >> 1) & 255, (key & 1) << 7];
  if (id === 'tlcs900h') return t900Bytes(key);
  if (id === '68000' || id === 'sm8500' || isTms99(id) || isTms320(id)) return [key >> 8, key & 255];
  if (id === 'v810' || isRv(id)) return [key & 255, key >> 8];
  if (id === 'z80' && key >= 256) return [Z80_PREFIX_BYTES[(key - 256) >> 8], key & 255];
  if (id === 'sm83' && key >= 256) return [0xcb, key - 256];
  if (id === 'upd7810' && key >= 256) return [U78_PREFIX_BYTES[(key - 256) >> 8], key & 255];
  if (isX86(id)) return HAS_MODRM.has(key >> 8) ? [key >> 8, key & 255] : [key >> 8];
  if (id === '6809') return m09Bytes(key);
  if (isEec(id)) return eecBytes(key);
  return [key, 0];
}

/** Instruction length known from the walk key alone (CPUs whose key cannot be decoded back), or undefined. */
export function lengthOf(id, walk) {
  if (id === 'arm' || id === 'arm-be' || id === 'a64') return 4;
  if (id === 'thumb' || id === 'thumb-be') return walk >>> 11 === 30 ? 4 : 2; // BL / BLX pair
  if (id === 'thumb2' || id === 'thumb2-be') return walk >>> 11 >= 0x1d ? 4 : 2; // 32-bit prefixes
  if (id === 'v810') {
    const op = walk >>> 10;
    return op < 0x28 || op === 0x32 || op === 0x36 ? 2 : 4;
  }
  // RISC-V: 32-bit when bits 1:0 are 11 (and bits 4:2 are not 111: longer encodings are shown as one halfword)
  if (isRv(id)) return (walk & 3) === 3 && (walk & 0x1c) !== 0x1c ? 4 : 2;
  if (isMips(id) || isPpc(id)) return 4;
  if (id === 'transputer') return tpLen(walk);
  if (id === 'tricore') return walk >= 256 ? 4 : 2;
  if (isSh(id)) return 2;
  if (isC16x(id)) return C16X_LEN[walk];
  if (isH8(id)) return ((walk >> 16) + 1) * 2;
  if (isG65(id)) return 1 + operandBytes(walk & 255, (walk >> 8) & 1, (walk >> 9) & 1);
  if (isX86(id) && (PREFIXES.has(walk >> 8) || ((id === 'v30' || id === '8086') && (walk >> 8 === 0x64 || walk >> 8 === 0x65)))) return 1; // the prefixed instruction is the next step
  return undefined;
}

export function modelOf(id, walk) {
  if (id === '68000') return walk >> 3;
  if (isTms99(id)) return walk >> 4;
  if (isTms320(id)) return walk >> 7;
  if (id === 'thumb' || id === 'thumb-be' || id === 'thumb2' || id === 'thumb2-be') return walk >> 6;
  if (id === 'v810') return walk >> 5;     // opcode and reg2
  if (id === 'sm8500') return walk >> 8;   // opcode
  if (id === 'e132xs') return walk >> 5;   // opcode byte and the destination register code
  if (id === 'tlcs900h') return t900Class(walk).model;
  if (isRv(id)) return rvModel(walk);
  if (isG65(id)) return walk & 255;
  if (isX86(id)) return v30Model(walk);
  if (isSh(id)) return ((walk >> 12) << 8) | (walk & 255);
  if (isH8(id)) return (walk & 0xffff) >> 4;
  if (id === '6809') return walk >> 8;
  if (id === 'transputer') return tpModel(walk);
  if (id === 'tricore') return walk >= 256 ? 128 + walk - 256 : walk >> 1;
  // ARM: whether the condition is AL, bits 27-20 and 7-4
  if (id === 'arm' || id === 'arm-be') return ((walk >>> 12) === 14 ? 4096 : 0) | (walk & 0xfff);
  return walk;
}

/** log2 of the probability of a model key in random bytes. */
export function randomLog2(id, walk) {
  if (id === '68000') return -13;
  if (id === 'z80') return walk < 256 ? -8 : -16;
  if (id === 'sm83') return walk < 256 ? -8 : -16;
  if (id === 'upd7810') return walk < 256 ? -8 : -16;
  if (id === '6809') return walk >> 16 ? -16 : -8;
  if (isMips(id)) return mipsRandom(walk);
  if (isPpc(id)) return ppcRandom(walk);
  if (id === 'transputer') return tpRandom(walk);
  if (id === 'tricore') return walk >= 256 ? -15 : -8;
  if (isEec(id)) return (walk & 512 ? -16 : -8) - (eecIndexed(walk & 255) ? 1 : 0); // a prefix byte; the long-index bit
  if (isSh(id)) return -12;
  if (isH8(id)) return -12;
  if (isTms99(id)) return -12;
  if (isTms320(id)) return -9;
  // V30MZ: an opcode, plus 3 bits of reg and the register / memory choice (1 of 4) of its ModRM
  if (isX86(id)) return HAS_MODRM.has(walk >> 8) ? -11 + Math.log2((walk & 0xc0) === 0xc0 ? 0.25 : 0.75) : -8;
  if (id === 'arm' || id === 'arm-be') return (walk >>> 12) === 14 ? -16 : -16 + Math.log2(15);
  if (id === 'thumb' || id === 'thumb-be' || id === 'thumb2' || id === 'thumb2-be' || isRv(id)) return -10;
  if (id === 'v810') return -11;
  if (id === 'e132xs') return -12;
  if (id === 'a64') return -14;
  if (id === 'tlcs900h') return t900Class(walk).rlog;
  return -8;
}

/** Bytes of an instruction that belong to its walk key (the rest are operands). */
export const keyBytesOf = (id, walk) => (id === 'transputer' ? tpLen(walk) : isEec(id) ? (walk & 512 ? 2 : 1) : id === 'tricore' ? (walk >= 256 ? 4 : 1) : isMips(id) || isPpc(id) ? 4 : isSh(id) || isH8(id) || isTms99(id) || isTms320(id) ? 2 : id === '6809' ? (walk >> 16 ? 2 : 1) : isX86(id) ? (HAS_MODRM.has(walk >> 8) ? 2 : 1) : id === 'tlcs900h' ? t900KeyBytes(walk) : id === 'arm' || id === 'arm-be' || id === 'a64' ? 4
  : id === '68000' || id === 'thumb' || id === 'thumb-be' || id === 'thumb2' || id === 'thumb2-be' || id === 'v810' || id === 'e132xs' || isRv(id) || ((id === 'z80' || id === 'sm83' || id === 'upd7810') && walk >= 256) ? 2 : 1);

/**
 * Operand byte classes: by instruction length (1..6+) and byte position (0..7+). The operand bytes of code
 * have typical values (address high bytes, small immediates), which a data-line swap disturbs.
 */
export const ARG_CLASSES = 48;
export const argClass = (len, j) => (Math.min(len, 6) - 1) * 8 + Math.min(j, 7);

/**
 * Fill and sparse tables (D76): one byte value is more than half of d[from, to), or the byte entropy is
 * below 2 bits (e.g. 00/01 tables). Never counted by the generator; the code scores give them a fixed score.
 * `hist` is a Uint16Array(256) scratch buffer.
 */
export function lowInformation(d, from, to, hist = new Uint16Array(256)) {
  const n = to - from;
  if (n <= 0) return false;
  hist.fill(0);
  let top = 0;
  for (let i = from; i < to; i++) if (++hist[d[i]] > top) top = hist[d[i]];
  if (top * 2 > n) return true;
  let h = 0;
  for (let v = 0; v < 256; v++) if (hist[v]) h -= hist[v] * Math.log2(hist[v] / n);
  return h < 2 * n;
}

/** Both keys at i (for the generator; the scorer uses walkKeyFn / modelOf directly). */
export function modelKeyOf(id, d, i, end) {
  const walk = walkKeyFn(id)(d, i, end);
  return { walk, model: modelOf(id, walk) };
}
