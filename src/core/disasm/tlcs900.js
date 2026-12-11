// Toshiba TLCS-900/H disassembler (D83): Neo Geo Pocket / Color (TMP95C061). Written from the opcode maps of
// the Toshiba TLCS-900/H manual; MAME's dasm900 is only the reference of the tests (and its core the arbiter).
// Syntax: Toshiba mnemonics and registers in lowercase (xwa, qw1, ixl), memory operands in parentheses
// ((xix+0x10), (-xsp), (xwa+), (xwa+bc)), numbers in the 0x convention (D59), no '#'.
// Little-endian, 24-bit addresses, instructions of 1 to 7 bytes, no alignment.

import { hx, dataBytes } from './format.js';

const R8 = ['w', 'a', 'b', 'c', 'd', 'e', 'h', 'l'];
const R16 = ['wa', 'bc', 'de', 'hl', 'ix', 'iy', 'iz', 'sp'];
const R32 = ['xwa', 'xbc', 'xde', 'xhl', 'xix', 'xiy', 'xiz', 'xsp'];
export const CC = ['f', 'lt', 'le', 'ule', 'ov', 'mi', 'z', 'c', 't', 'ge', 'gt', 'ugt', 'nov', 'pl', 'nz', 'nc'];
const ALU = ['add', 'adc', 'sub', 'sbc', 'and', 'xor', 'or', 'cp'];
const SHIFTS = ['rlc', 'rrc', 'rl', 'rr', 'sla', 'sra', 'sll', 'srl'];
const BLOCK = ['ldi', 'ldir', 'ldd', 'lddr', 'cpi', 'cpir', 'cpd', 'cpdr'];
const MULDIV = ['mul', 'muls', 'div', 'divs'];
// MUL / DIV with a byte operand: the 16-bit register holding the byte register of code r (a, c, e, l only)
const MULR16 = [null, 'wa', null, 'bc', null, 'de', null, 'hl'];
const CF = ['andcf', 'orcf', 'xorcf', 'ldcf', 'stcf'];

const h2 = (v) => hx(v, 2);
const h4 = (v) => hx(v, 4);
const h6 = (v) => hx(v, 6);
const sx = (v, bits) => (v & (1 << (bits - 1)) ? v - (1 << bits) : v);
const sd = (v, digits) => (v < 0 ? `-${hx(-v, digits)}` : `+${hx(v, digits)}`);
const a24 = (v) => ((v % 0x1000000) + 0x1000000) % 0x1000000;

// ---- extended registers: the register-file address of the C7 / D7 / E7 forms and of (C3) ----
// 0x00-0x3F banks 0-3, 0xD0-0xDF the previous bank, 0xE0-0xEF the current bank, 0xF0-0xFF xix..xsp;
// in a bank, bytes 0-3 are a, w, qa, qw (then c, b, qc, qb ...).

const QUAD8 = [['a', 'w', 'qa', 'qw'], ['c', 'b', 'qc', 'qb'], ['e', 'd', 'qe', 'qd'], ['l', 'h', 'ql', 'qh']];
const QUAD16 = [['wa', 'qwa'], ['bc', 'qbc'], ['de', 'qde'], ['hl', 'qhl']];
const XQUAD = ['xwa', 'xbc', 'xde', 'xhl'];
const IDX8 = [['ixl', 'ixh', 'qixl', 'qixh'], ['iyl', 'iyh', 'qiyl', 'qiyh'], ['izl', 'izh', 'qizl', 'qizh'], ['spl', 'sph', 'qspl', 'qsph']];
const IDX16 = [['ix', 'qix'], ['iy', 'qiy'], ['iz', 'qiz'], ['sp', 'qsp']];

const banked = (bank) => bank <= 3 || bank === 0xd;
const bankSuffix = (bank) => (bank <= 3 ? String(bank) : '-1');
const raw = (c, s) => `r${c.toString(16).padStart(2, '0')}${s}`;

export function reg8x(c) {
  const bank = c >> 4;
  const n = QUAD8[(c >> 2) & 3][c & 3];
  if (bank === 0xe) return n;
  if (bank === 0xf) return IDX8[(c >> 2) & 3][c & 3];
  if (banked(bank)) return `${n.startsWith('q') ? n : `r${n}`}${bankSuffix(bank)}`;
  return raw(c, 'b');
}

// 16 / 32-bit codes not on their register boundary address the register that contains them (as the core
// does); outside the banks the code is shown raw (r40w, r84l).
export function reg16x(c) {
  const bank = c >> 4;
  const q = (c >> 2) & 3;
  const hi = (c >> 1) & 1;
  if (bank === 0xe) return QUAD16[q][hi];
  if (bank === 0xf) return IDX16[q][hi];
  if (banked(bank)) return `${hi ? 'q' : 'r'}${QUAD16[q][0]}${bankSuffix(bank)}`;
  return raw(c & 0xfe, 'w');
}

export function reg32x(c) {
  const bank = c >> 4;
  const q = (c >> 2) & 3;
  if (bank === 0xe) return XQUAD[q];
  if (bank === 0xf) return R32[4 + q];
  if (banked(bank)) return `${XQUAD[q]}${bankSuffix(bank)}`;
  return raw(c & 0xfc, 'l');
}

// control registers of the TMP95C061 (NGP): DMA source / destination (32-bit), count (16), mode (8), INTNEST
const CR = {
  8: { 0x22: 'dmam0', 0x26: 'dmam1', 0x2a: 'dmam2', 0x2e: 'dmam3' },
  16: { 0x20: 'dmac0', 0x24: 'dmac1', 0x28: 'dmac2', 0x2c: 'dmac3', 0x3c: 'intnest' },
  32: { 0x00: 'dmas0', 0x04: 'dmas1', 0x08: 'dmas2', 0x0c: 'dmas3', 0x10: 'dmad0', 0x14: 'dmad1', 0x18: 'dmad2', 0x1c: 'dmad3' },
};
const crName = (size, c) => CR[size][c] ?? `cr${h2(c)}`;

// ---- decoding ----

class Reader {
  constructor(d, off, pc) { this.d = d; this.off = off; this.pc = pc; this.p = 0; }
  u8() { if (this.off + this.p >= this.d.length) throw new RangeError('end'); return this.d[this.off + this.p++]; }
  u16() { const a = this.u8(); return a | (this.u8() << 8); }
  u24() { const a = this.u16(); return a | (this.u8() << 16); }
  u32() { const a = this.u16(); return (a | (this.u16() << 16)) >>> 0; }
  /** address of the next byte */
  get here() { return a24(this.pc + this.p); }
}

const ins = (mn, ops = '', extra = {}) => ({ mn, ops, ...extra });
const imm3 = (v) => String(v === 0 ? 8 : v); // INC / DEC #3: 1..8
const regsOf = (size) => (size === 8 ? R8 : size === 16 ? R16 : R32);
/** relative target: displacement read first, then the address after it */
const rel = (rd, bits) => { const d = sx(bits === 8 ? rd.u8() : rd.u16(), bits); return a24(rd.here + d); };

/** memory operand of the C0-C5 / D0-D5 / E0-E5 / F0-F5 forms: { text, abs? } or null */
function memExt(rd, kind) {
  switch (kind) {
    case 0: { const v = rd.u8(); return { text: h2(v), abs: v }; }
    case 1: { const v = rd.u16(); return { text: h4(v), abs: v }; }
    case 2: { const v = rd.u24(); return { text: h6(v), abs: v }; }
    case 3: {
      const b = rd.u8();
      switch (b & 3) {
        case 0: return { text: reg32x(b) };
        case 1: return { text: `${reg32x(b & 0xfc)}${sd(sx(rd.u16(), 16), 4)}` };
        case 2: return null;
        default:
          if (b === 0x03) { const r = rd.u8(); return { text: `${reg32x(r)}+${reg8x(rd.u8())}` }; }
          if (b === 0x07) { const r = rd.u8(); return { text: `${reg32x(r)}+${reg16x(rd.u8())}` }; }
          if (b === 0x13) { const t = rel(rd, 16); return { text: h6(t), abs: t }; }
          return null;
      }
    }
    case 4: { const b = rd.u8(); return { text: `-${reg32x(b & 0xfc)}` }; }
    case 5: { const b = rd.u8(); return { text: `${reg32x(b & 0xfc)}+` }; }
    default: return null;
  }
}

/** MUL / MULS / DIV / DIVS destination for code r: null when undefined */
const mulDst = (size, r) => (size === 8 ? MULR16[r] : R32[r]);

/**
 * second byte of the source-memory groups (80-AF, C0-C5, D0-D5, E0-E5); size 8 / 16 / 32. `blockReg` is the
 * register code of an 80-87 / 90-97 prefix, the only forms with the block transfers: LDI (xrr-1+), (xrr+)
 * and CPI a, (xrr+) (LDD / CPD decrement).
 */
function srcMem(rd, size, M, blockReg = -1) {
  const op = rd.u8();
  const R = regsOf(size);
  const r = op & 7;
  const m = `(${M.text})`;
  const w = size === 16 ? 'w' : '';
  if (op >= 0x80) {
    const alu = ALU[(op >> 4) & 7];
    return op & 8 ? ins(alu, `${m}, ${R[r]}`) : ins(alu, `${R[r]}, ${m}`);
  }
  if (size === 32) return op >= 0x20 && op < 0x28 ? ins('ld', `${R32[r]}, ${m}`) : null;
  switch (op >> 3) {
    case 0:
      if (op === 4) return ins(`push${w}`, m);
      if (op === 6 && size === 8) return ins('rld', `a, ${m}`);
      if (op === 7 && size === 8) return ins('rrd', `a, ${m}`);
      return null;
    case 2: {
      if (blockReg < 0) return null;
      const s = r & 2 ? '-' : '+';
      const src = `(${R32[blockReg]}${s})`;
      return ins(`${BLOCK[r]}${w}`, r & 4 ? `${size === 8 ? 'a' : 'wa'}, ${src}` : `(${R32[(blockReg + 7) & 7]}${s}), ${src}`);
    }
    case 3: return op === 0x19 ? ins(`ld${w}`, `(${h4(rd.u16())}), ${m}`) : null;
    case 4: return ins('ld', `${R[r]}, ${m}`);
    case 6: return ins('ex', `${m}, ${R[r]}`);
    case 7: return ins(`${ALU[r]}${w}`, `${m}, ${size === 8 ? h2(rd.u8()) : h4(rd.u16())}`);
    case 8: case 9: case 10: case 11:
      return mulDst(size, r) ? ins(MULDIV[(op >> 3) & 3], `${mulDst(size, r)}, ${m}`) : null;
    case 12: return ins(`inc${w}`, `${imm3(r)}, ${m}`);
    case 13: return ins(`dec${w}`, `${imm3(r)}, ${m}`);
    case 15: return ins(`${SHIFTS[r]}${w}`, m);
    default: return null;
  }
}

/** second byte of the destination-memory groups (B0-BF, F0-F5); RET cc only after B0-B7 */
function dstMem(rd, M, retOk = false) {
  const op = rd.u8();
  const r = op & 7;
  const m = `(${M.text})`;
  const at = M.abs !== undefined ? { target: M.abs } : {};
  switch (op) {
    case 0x00: return ins('ld', `${m}, ${h2(rd.u8())}`);
    case 0x02: return ins('ldw', `${m}, ${h4(rd.u16())}`);
    case 0x04: return ins('pop', m);
    case 0x06: return ins('popw', m);
    case 0x14: return ins('ld', `${m}, (${h4(rd.u16())})`);
    case 0x16: return ins('ldw', `${m}, (${h4(rd.u16())})`);
    case 0x28: case 0x29: case 0x2a: case 0x2b: case 0x2c: return ins(CF[op & 7], `a, ${m}`);
    default: break;
  }
  switch (op >> 3) {
    case 4: return ins('lda', `${R16[r]}, ${M.text}`, M.abs !== undefined ? { ...at, kind: 'data' } : {});
    case 6: return ins('lda', `${R32[r]}, ${M.text}`, M.abs !== undefined ? { ...at, kind: 'data' } : {});
    case 8: return ins('ld', `${m}, ${R8[r]}`);
    case 10: return ins('ld', `${m}, ${R16[r]}`);
    case 12: return ins('ld', `${m}, ${R32[r]}`);
    case 16: case 17: case 18: case 19: case 20: return ins(CF[(op >> 3) - 16], `${r}, ${m}`);
    case 21: return ins('tset', `${r}, ${m}`);
    case 22: return ins('res', `${r}, ${m}`);
    case 23: return ins('set', `${r}, ${m}`);
    case 24: return ins('chg', `${r}, ${m}`);
    case 25: return ins('bit', `${r}, ${m}`);
    case 26: case 27: case 28: case 29: { // JP / CALL cc, mem
      const cc = op & 15;
      const mn = op < 0xe0 ? 'jp' : 'call';
      if (cc === 0) return ins(mn, `f, ${M.text}`);
      const kind = mn === 'call' ? 'call' : cc === 8 ? 'jump' : 'branch';
      return ins(mn, cc === 8 ? M.text : `${CC[cc]}, ${M.text}`, { ...at, kind });
    }
    case 30: case 31: { // RET cc
      if (!retOk) return null;
      const cc = op & 15;
      return cc === 8 ? ins('ret', '', { kind: 'return' }) : ins('ret', CC[cc]);
    }
    default: return null;
  }
}

/** second byte of the register groups (C8-CF / C7, D8-DF / D7, E8-EF / E7); rr = the prefix register */
function regOp(rd, size, rr) {
  const op = rd.u8();
  const r = op & 7;
  const R = regsOf(size);
  const b8 = size === 8;
  const b16 = size === 16;
  const b32 = size === 32;
  const imm = () => (b8 ? h2(rd.u8()) : b16 ? h4(rd.u16()) : hx(rd.u32(), 8));
  switch (op) {
    case 0x03: return ins('ld', `${rr}, ${imm()}`);
    case 0x04: return ins('push', rr);
    case 0x05: return ins('pop', rr);
    case 0x06: return b32 ? null : ins('cpl', rr);
    case 0x07: return b32 ? null : ins('neg', rr);
    case 0x08: case 0x09: case 0x0a: case 0x0b: return b32 ? null : ins(MULDIV[op & 3], `${rr}, ${imm()}`);
    case 0x0c: return b32 ? ins('link', `${rr}, ${h4(rd.u16())}`) : null;
    case 0x0d: return b32 ? ins('unlk', rr) : null;
    case 0x0e: return b16 ? ins('bs1f', `a, ${rr}`) : null;
    case 0x0f: return b16 ? ins('bs1b', `a, ${rr}`) : null;
    case 0x10: return b8 ? ins('daa', rr) : null;
    case 0x12: return b8 ? null : ins('extz', rr);
    case 0x13: return b8 ? null : ins('exts', rr);
    case 0x14: return b8 ? null : ins('paa', rr);
    case 0x16: return b16 ? ins('mirr', rr) : null;
    case 0x19: return b16 ? ins('mula', rr) : null;
    case 0x1c: {
      if (b32) return null;
      const t = rel(rd, 8);
      return ins('djnz', `${rr}, ${h6(t)}`, { target: t, kind: 'branch' });
    }
    case 0x20: case 0x21: case 0x22: case 0x23: case 0x24:
      return b32 ? null : ins(CF[op & 7], `${rd.u8() & 15}, ${rr}`);
    case 0x28: case 0x29: case 0x2a: case 0x2b: case 0x2c:
      return b32 ? null : ins(CF[op & 7], `a, ${rr}`);
    case 0x2e: return ins('ldc', `${crName(size, rd.u8())}, ${rr}`);
    case 0x2f: return ins('ldc', `${rr}, ${crName(size, rd.u8())}`);
    case 0x30: case 0x31: case 0x32: case 0x33: case 0x34:
      return b32 ? null : ins(['res', 'set', 'chg', 'bit', 'tset'][op & 7], `${rd.u8() & 15}, ${rr}`);
    case 0x38: case 0x39: case 0x3a: case 0x3c: case 0x3d: case 0x3e: {
      if (!b16) return null;
      const step = 1 << (op & 3);
      return ins(`${op & 4 ? 'mdec' : 'minc'}${step}`, `${h4((rd.u16() + step) & 0xffff)}, ${rr}`);
    }
    default: break;
  }
  switch (op >> 3) {
    case 8: case 9: case 10: case 11: // MUL / MULS / DIV / DIVS RR, r
      return b32 || !mulDst(size, r) ? null : ins(MULDIV[(op >> 3) & 3], `${mulDst(size, r)}, ${rr}`);
    case 12: return ins('inc', `${imm3(r)}, ${rr}`);
    case 13: return ins('dec', `${imm3(r)}, ${rr}`);
    case 14: case 15: return b32 ? null : ins('scc', `${CC[op & 15]}, ${rr}`);
    case 16: return ins('add', `${R[r]}, ${rr}`);
    case 17: return ins('ld', `${R[r]}, ${rr}`);
    case 18: return ins('adc', `${R[r]}, ${rr}`);
    case 19: return ins('ld', `${rr}, ${R[r]}`);
    case 20: return ins('sub', `${R[r]}, ${rr}`);
    case 21: return ins('ld', `${rr}, ${r}`);
    case 22: return ins('sbc', `${R[r]}, ${rr}`);
    case 23: return b32 ? null : ins('ex', `${R[r]}, ${rr}`);
    case 24: return ins('and', `${R[r]}, ${rr}`);
    case 25: return ins(ALU[r], `${rr}, ${imm()}`);
    case 26: return ins('xor', `${R[r]}, ${rr}`);
    case 27: return ins('cp', `${rr}, ${r}`);
    case 28: return ins('or', `${R[r]}, ${rr}`);
    case 29: { const n = rd.u8() & 15; return ins(SHIFTS[r], `${n || 16}, ${rr}`); }
    case 30: return ins('cp', `${R[r]}, ${rr}`);
    case 31: return ins(SHIFTS[r], `a, ${rr}`);
    default: return null;
  }
}

function decodeR(rd) {
  const op = rd.u8();
  const r = op & 7;
  if (op >= 0xc0) {
    if (op >= 0xf8) return ins('swi', String(r), { kind: 'call' });
    const size = [8, 16, 32, 0][(op >> 4) & 3];
    if (op & 8) return regOp(rd, size, regsOf(size)[r]); // C8-CF, D8-DF, E8-EF
    if (r === 6) return null;
    if (r === 7) {
      if (op === 0xf7) { // LDX (n), n: F7 00 n 00 n 00
        rd.u8();
        const a = rd.u8();
        rd.u8();
        const v = rd.u8();
        rd.u8();
        return ins('ldx', `(${h2(a)}), ${h2(v)}`);
      }
      const c = rd.u8();
      return regOp(rd, size, size === 8 ? reg8x(c) : size === 16 ? reg16x(c) : reg32x(c));
    }
    const M = memExt(rd, r);
    if (!M) return null;
    return op >= 0xf0 ? dstMem(rd, M) : srcMem(rd, size, M);
  }
  if (op >= 0x80) { // register-indirect (XRR) / (XRR+d8)
    const M = { text: op & 8 ? `${R32[r]}${sd(sx(rd.u8(), 8), 2)}` : R32[r] };
    if (op >= 0xb0) return dstMem(rd, M, op < 0xb8);
    return srcMem(rd, [8, 16, 32][(op - 0x80) >> 4], M, op < 0xa0 && !(op & 8) ? r : -1);
  }
  if (op >= 0x60) { // JR / JRL cc
    const cc = op & 15;
    const mn = op >= 0x70 ? 'jrl' : 'jr';
    const t = rel(rd, op >= 0x70 ? 16 : 8);
    if (cc === 0) return ins(mn, `f, ${h6(t)}`);
    return ins(mn, cc === 8 ? h6(t) : `${CC[cc]}, ${h6(t)}`, { target: t, kind: cc === 8 ? 'jump' : 'branch' });
  }
  switch (op >> 3) {
    case 4: return ins('ld', `${R8[r]}, ${h2(rd.u8())}`);
    case 5: return ins('push', R16[r]);
    case 6: return ins('ld', `${R16[r]}, ${h4(rd.u16())}`);
    case 7: return ins('push', R32[r]);
    case 8: return ins('ld', `${R32[r]}, ${hx(rd.u32(), 8)}`);
    case 9: return ins('pop', R16[r]);
    case 10: return null;
    case 11: return ins('pop', R32[r]);
    default: break;
  }
  switch (op) {
    case 0x00: return ins('nop');
    case 0x02: return ins('push', 'sr');
    case 0x03: return ins('pop', 'sr');
    case 0x05: return ins('halt');
    case 0x06: return ins('ei', String(rd.u8() & 7));
    case 0x07: return ins('reti', '', { kind: 'return' });
    case 0x08: { const a = rd.u8(); return ins('ld', `(${h2(a)}), ${h2(rd.u8())}`); }
    case 0x09: return ins('push', h2(rd.u8()));
    case 0x0a: { const a = rd.u8(); return ins('ldw', `(${h2(a)}), ${h4(rd.u16())}`); }
    case 0x0b: return ins('pushw', h4(rd.u16()));
    case 0x0c: return ins('incf');
    case 0x0d: return ins('decf');
    case 0x0e: return ins('ret', '', { kind: 'return' });
    case 0x0f: return ins('retd', h4(rd.u16()), { kind: 'return' });
    case 0x10: return ins('rcf');
    case 0x11: return ins('scf');
    case 0x12: return ins('ccf');
    case 0x13: return ins('zcf');
    case 0x14: return ins('push', 'a');
    case 0x15: return ins('pop', 'a');
    case 0x16: return ins('ex', "f, f'");
    case 0x17: return ins('ldf', String(rd.u8() & 3));
    case 0x18: return ins('push', 'f');
    case 0x19: return ins('pop', 'f');
    case 0x1a: { const t = rd.u16(); return ins('jp', h4(t), { target: t, kind: 'jump' }); }
    case 0x1b: { const t = rd.u24(); return ins('jp', h6(t), { target: t, kind: 'jump' }); }
    case 0x1c: { const t = rd.u16(); return ins('call', h4(t), { target: t, kind: 'call' }); }
    case 0x1d: { const t = rd.u24(); return ins('call', h6(t), { target: t, kind: 'call' }); }
    case 0x1e: { const t = rel(rd, 16); return ins('calr', h6(t), { target: t, kind: 'call' }); }
    default: return null; // 01 NORMAL, 04 MAX (TLCS-900 only), 1F
  }
}

/** TLCS-900/H instruction at off: { len, mn, ops, target?, kind? }, or null when not an instruction */
export function decodeTLCS(data, off, pc) {
  const rd = new Reader(data, off, pc);
  try {
    const r = decodeR(rd);
    return r ? { ...r, len: rd.p } : null;
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
}

function decode(data, off, pc) {
  return decodeTLCS(data, off, pc) ?? dataBytes(data, off, 1, 'db');
}

/** NGP: the cartridge header holds the start address at 0x1C; the BIOS reset vector is at 0xFFFF00 */
function vectors900() {
  return [
    { name: 'Cartridge start (header 0x1C)', at: 0x20001c, size: 4 },
    { name: 'BIOS reset (0xFFFF00)', at: 0xffff00, size: 4 },
    { name: 'Start of the data', rel: 0, insn: true },
  ];
}

export const TLCS900 = {
  id: 'tlcs900h', name: 'Toshiba TLCS-900/H', addrDigits: 6, addrMask: 0xffffff, maxLen: 7, align: 1, avgLen: 3, word: 1, endian: 'le',
  decode, vectors: vectors900,
};
