// ARM disassemblers (D72): A32 (ARM state, ARMv7-A with VFPv4 and NEON, arm-neon.js), Thumb-1 (ARMv5T
// 16-bit, BL / BLX pairs) and Thumb-2 (T32, ARMv7-A, thumb2.js). UAL syntax as llvm-mc prints it, numbers
// in the 0x convention (D59). Little- and big-endian variants.
//
// A decoded jump to a known address that changes the instruction set (BLX immediate) carries `switchTo`
// with the id of the other decoder, so the view can follow it.

import { hx, dataBytes } from './format.js';
import { decodeVfp, decodeNeonData, decodeNeonLdSt } from './arm-neon.js';

const R = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12', 'sp', 'lr', 'pc'];
const CC = ['eq', 'ne', 'hs', 'lo', 'mi', 'pl', 'vs', 'vc', 'hi', 'ls', 'ge', 'lt', 'gt', 'le', '', ''];
const SHIFT = ['lsl', 'lsr', 'asr', 'ror'];

const u32 = (v) => v >>> 0;
const bits = (w, hi, lo) => (w >>> lo) & ((2 ** (hi - lo + 1)) - 1);
const bit = (w, n) => (w >>> n) & 1;
const rotr = (v, n) => (n === 0 ? v >>> 0 : ((v >>> n) | (v << (32 - n))) >>> 0);
const rotl = (v, n) => rotr(v, (32 - n) & 31);
const ctz = (v) => (v === 0 ? 32 : 31 - Math.clz32(v & -v));

/** "#0x10", "#-0x4" */
const imm = (v) => (v < 0 ? `#-${hx(-v, 1)}` : `#${hx(v, 1)}`);
const reglist = (mask) => `{${R.filter((_, i) => mask & (1 << i)).join(', ')}}`;
const popcount = (v) => {
  let c = 0;
  for (let x = v; x; x &= x - 1) c++;
  return c;
};

// ---- modified immediates (llvm ARMAddressingModes.h) ----

function soImmRotate(v) {
  if ((v & ~255) === 0) return 0;
  const rot = ctz(v) & ~1;
  if ((rotr(v, rot) & ~255) === 0) return (32 - rot) & 31;
  if (v & 63) {
    const rot2 = ctz(v & ~63) & ~1;
    if ((rotr(v, rot2) & ~255) === 0) return (32 - rot2) & 31;
  }
  return (32 - rot) & 31;
}

function soImmVal(v) {
  if ((v & ~255) === 0) return v;
  const rot = soImmRotate(v);
  if (rotr(~255 >>> 0, rot) & v) return -1;
  return (rotl(v, rot) | ((rot >> 1) << 8)) >>> 0;
}

/** Operand of a data-processing immediate, as llvm prints it ("#bits, #rot" for non-canonical forms). */
function modImm(enc12, unsigned) {
  const b = enc12 & 0xff;
  const rot = (enc12 >> 7) & 0x1e;
  const value = rotr(b, rot);
  if (soImmVal(value) === enc12) return unsigned ? `#${hx(value, 1)}` : imm(value | 0);
  return `#${hx(b, 1)}, #${rot}`;
}

// ---- shifts ----

function shiftImm(type, amount) {
  if (type === 0 && amount === 0) return '';
  if (type === 3 && amount === 0) return ', rrx';
  return `, ${SHIFT[type]} #${amount === 0 ? 32 : amount}`;
}

// ---- result helpers ----

const ins = (mn, ops = '', extra = {}) => ({ len: 4, mn, ops, ...extra });
const undef = (data, off, len, w) => ({ ...dataBytes(data, off, len, '.inst'), ops: hx(w, len * 2) });

// ---- A32 ----

function dataProcReg(w, c) {
  const op = bits(w, 24, 21);
  const s = bit(w, 20);
  const rn = R[bits(w, 19, 16)];
  const rd = R[bits(w, 15, 12)];
  const rm = R[bits(w, 3, 0)];
  const regShift = bit(w, 4);
  const type = bits(w, 6, 5);
  const shift = regShift ? `, ${SHIFT[type]} ${R[bits(w, 11, 8)]}` : shiftImm(type, bits(w, 11, 7));
  const name = ['and', 'eor', 'sub', 'rsb', 'add', 'adc', 'sbc', 'rsc', 'tst', 'teq', 'cmp', 'cmn', 'orr', 'mov', 'bic', 'mvn'][op];
  const sx = s ? 's' : '';
  if (op >= 8 && op <= 11) return ins(`${name}${c}`, `${rn}, ${rm}${shift}`);
  // MOV needs its Rn field zero (llvm; MVN does not)
  if (op === 13 && bits(w, 19, 16)) return null;
  if (op === 13) {
    // MOV with a shift is LSL / LSR / ASR / ROR / RRX in UAL
    if (regShift) return ins(`${SHIFT[type]}${sx}${c}`, `${rd}, ${rm}, ${R[bits(w, 11, 8)]}`);
    const amount = bits(w, 11, 7);
    if (type === 0 && amount === 0) return ins(`mov${sx}${c}`, `${rd}, ${rm}`, movKind(rd, rm));
    if (type === 3 && amount === 0) return ins(`rrx${sx}${c}`, `${rd}, ${rm}`);
    return ins(`${SHIFT[type]}${sx}${c}`, `${rd}, ${rm}, #${amount === 0 ? 32 : amount}`);
  }
  if (op === 15) return ins(`mvn${sx}${c}`, `${rd}, ${rm}${shift}`);
  return ins(`${name}${sx}${c}`, `${rd}, ${rn}, ${rm}${shift}`);
}

const movKind = (rd, rm) => (rd === 'pc' ? (rm === 'lr' ? { kind: 'return' } : { kind: 'jump' }) : {});

function dataProcImm(w, c, pc) {
  const op = bits(w, 24, 21);
  const s = bit(w, 20);
  const rn = R[bits(w, 19, 16)];
  const rd = R[bits(w, 15, 12)];
  const name = ['and', 'eor', 'sub', 'rsb', 'add', 'adc', 'sbc', 'rsc', 'tst', 'teq', 'cmp', 'cmn', 'orr', 'mov', 'bic', 'mvn'][op];
  const sx = s ? 's' : '';
  const enc = bits(w, 11, 0);
  if (op >= 8 && op <= 11) return ins(`${name}${c}`, `${rn}, ${modImm(enc, false)}`);
  if (op === 13 || op === 15) return bits(w, 19, 16) ? null : ins(`${name}${sx}${c}`, `${rd}, ${modImm(enc, op === 13 && rd === 'pc')}`);
  const res = ins(`${name}${sx}${c}`, `${rd}, ${rn}, ${modImm(enc, false)}`);
  // add / sub from pc: the address it makes
  if (rn === 'pc' && (op === 4 || op === 2)) {
    const value = rotr(enc & 0xff, (enc >> 7) & 0x1e);
    res.target = u32(pc + 8 + (op === 4 ? value : -value));
    res.kind = 'data';
  }
  return res;
}

function psrName(r, mask) {
  if (!r) {
    if (mask === 8) return 'APSR_nzcvq';
    if (mask === 4) return 'APSR_g';
    if (mask === 12) return 'APSR_nzcvqg';
  }
  let f = '';
  if (mask & 8) f += 'f';
  if (mask & 4) f += 's';
  if (mask & 2) f += 'x';
  if (mask & 1) f += 'c';
  return `${r ? 'SPSR' : 'CPSR'}_${f}`;
}

function misc(w, c) {
  const op = bits(w, 22, 21);
  const op2 = bits(w, 6, 4);
  // BX / BXJ / BLX register: bits 19-8 are ones; CLZ: 19-16 and 11-8
  if ((op2 >= 1 && op2 <= 3 && op === 1 && bits(w, 19, 8) !== 0xfff) || (op2 === 1 && op === 3 && (bits(w, 19, 16) !== 15 || bits(w, 11, 8) !== 15))) return null;
  switch (op2) {
    case 0:
      if (bit(w, 9)) return null; // banked registers (virtualization)
      if (!(op & 1)) {
        if (!bit(w, 22) && bits(w, 19, 16) !== 15) return null; // llvm: SBO for APSR only, not for SPSR
        return ins(`mrs${c}`, `${R[bits(w, 15, 12)]}, ${bit(w, 22) ? 'spsr' : 'apsr'}`);
      }
      if (bits(w, 19, 16) === 0 || bits(w, 15, 12) !== 15 || bits(w, 11, 8) !== 0) return null;
      return ins(`msr${c}`, `${psrName(bit(w, 22), bits(w, 19, 16))}, ${R[bits(w, 3, 0)]}`);
    case 1:
      if (op === 1) {
        const rm = R[bits(w, 3, 0)];
        return ins(`bx${c}`, rm, { kind: rm === 'lr' ? 'return' : c ? 'branch' : 'jump' });
      }
      if (op === 3) return ins(`clz${c}`, `${R[bits(w, 15, 12)]}, ${R[bits(w, 3, 0)]}`);
      return null;
    case 2:
      return op === 1 ? ins(`bxj${c}`, R[bits(w, 3, 0)], { kind: 'jump' }) : null;
    case 3:
      return op === 1 ? ins(`blx${c}`, R[bits(w, 3, 0)], { kind: 'call' }) : null;
    case 5:
      return ins(`${['qadd', 'qsub', 'qdadd', 'qdsub'][op]}${c}`, `${R[bits(w, 15, 12)]}, ${R[bits(w, 3, 0)]}, ${R[bits(w, 19, 16)]}`);
    case 7:
      if (op === 1) return c === '' ? ins('bkpt', `#${hx((bits(w, 19, 8) << 4) | bits(w, 3, 0), 1)}`) : null;
      if (op === 3) return bits(w, 19, 8) ? null : ins(`smc${c}`, `#${hx(bits(w, 3, 0), 1)}`);
      return null;
    default:
      return null;
  }
}

function halfMultiply(w, c) {
  const op = bits(w, 22, 21);
  const x = bit(w, 5) ? 't' : 'b';
  const y = bit(w, 6) ? 't' : 'b';
  const rd = R[bits(w, 19, 16)];
  const ra = R[bits(w, 15, 12)];
  const rm = R[bits(w, 11, 8)];
  const rn = R[bits(w, 3, 0)];
  switch (op) {
    case 0: return ins(`smla${x}${y}${c}`, `${rd}, ${rn}, ${rm}, ${ra}`);
    case 1: return bit(w, 5) ? ins(`smulw${y}${c}`, `${rd}, ${rn}, ${rm}`) : ins(`smlaw${y}${c}`, `${rd}, ${rn}, ${rm}, ${ra}`);
    case 2: return ins(`smlal${x}${y}${c}`, `${ra}, ${rd}, ${rn}, ${rm}`);
    default: return ins(`smul${x}${y}${c}`, `${rd}, ${rn}, ${rm}`);
  }
}

function multiply(w, c) {
  const op = bits(w, 23, 21);
  const s = bit(w, 20) ? 's' : '';
  const rd = R[bits(w, 19, 16)];
  const ra = R[bits(w, 15, 12)];
  const rm = R[bits(w, 11, 8)];
  const rn = R[bits(w, 3, 0)];
  switch (op) {
    case 0: return ins(`mul${s}${c}`, `${rd}, ${rn}, ${rm}`);
    case 1: return ins(`mla${s}${c}`, `${rd}, ${rn}, ${rm}, ${ra}`);
    case 2: return s ? null : ins(`umaal${c}`, `${ra}, ${rd}, ${rn}, ${rm}`);
    case 3: return s ? null : ins(`mls${c}`, `${rd}, ${rn}, ${rm}, ${ra}`);
    default: return ins(`${['umull', 'umlal', 'smull', 'smlal'][op - 4]}${s}${c}`, `${ra}, ${rd}, ${rn}, ${rm}`);
  }
}

function sync(w, c) {
  const op = bits(w, 23, 20);
  const rn = R[bits(w, 19, 16)];
  const rt = bits(w, 15, 12);
  const rt2 = bits(w, 3, 0);
  if ((op & 0xb) === 0) return ins(`swp${op & 4 ? 'b' : ''}${c}`, `${R[rt]}, ${R[rt2]}, [${rn}]`);
  switch (op) {
    default:
  }
  // exclusives: bits 11-8 are 1111, and 3-0 too for the loads
  if (bits(w, 11, 8) !== 15 || ((op & 1) && rt2 !== 15)) return null;
  switch (op) {
    case 8: return ins(`strex${c}`, `${R[rt]}, ${R[rt2]}, [${rn}]`);
    case 9: return ins(`ldrex${c}`, `${R[rt]}, [${rn}]`);
    case 10: return rt2 & 1 || rt2 === 14 ? null : ins(`strexd${c}`, `${R[rt]}, ${R[rt2]}, ${R[rt2 + 1]}, [${rn}]`);
    case 11: return rt & 1 || rt === 14 ? null : ins(`ldrexd${c}`, `${R[rt]}, ${R[rt + 1]}, [${rn}]`);
    case 12: return ins(`strexb${c}`, `${R[rt]}, ${R[rt2]}, [${rn}]`);
    case 13: return ins(`ldrexb${c}`, `${R[rt]}, [${rn}]`);
    case 14: return ins(`strexh${c}`, `${R[rt]}, ${R[rt2]}, [${rn}]`);
    case 15: return ins(`ldrexh${c}`, `${R[rt]}, [${rn}]`);
    default: return null;
  }
}

/** [rn, #+/-imm] / [rn, #imm]! / [rn], #imm  for an already signed immediate (0 with U=0 is "#-0"). */
function memImm(rn, p, u, wb, value, show0 = false) {
  const off = u ? `#${hx(value, 1)}` : `#-${hx(value, 1)}`;
  if (!p) return `[${rn}], ${off}`;
  if (value === 0 && u && !wb && !show0) return `[${rn}]`;
  return `[${rn}, ${off}]${wb ? '!' : ''}`;
}

function memReg(rn, p, u, wb, rm, shift = '') {
  const r = `${u ? '' : '-'}${rm}${shift}`;
  if (!p) return `[${rn}], ${r}`;
  return `[${rn}, ${r}]${wb ? '!' : ''}`;
}

function extraLoadStore(w, c, pc) {
  const p = bit(w, 24);
  const u = bit(w, 23);
  const i = bit(w, 22);
  const wb = bit(w, 21);
  const l = bit(w, 20);
  const rn = R[bits(w, 19, 16)];
  const rt = bits(w, 15, 12);
  const op2 = bits(w, 6, 5);
  const unpriv = !p && wb;
  let name;
  let dual = false;
  if (op2 === 1) name = l ? 'ldrh' : 'strh';
  else if (op2 === 2) [name, dual] = l ? ['ldrsb', false] : ['ldrd', true];
  else [name, dual] = l ? ['ldrsh', false] : ['strd', true];
  if (unpriv) {
    if (dual || (!i && !l && bits(w, 11, 8))) return null;
    name += 't';
  }
  if (dual && rt === 15) return null;
  const regs = dual ? `${R[rt]}, ${R[rt + 1] ?? '?'}` : R[rt];
  const addr = i ? memImm(rn, p, u, wb && !unpriv, (bits(w, 11, 8) << 4) | bits(w, 3, 0)) : memReg(rn, p, u, wb && !unpriv, R[bits(w, 3, 0)]);
  const res = ins(`${name}${c}`, `${regs}, ${addr}`);
  if (i && rn === 'pc' && p) literal(res, pc, u, (bits(w, 11, 8) << 4) | bits(w, 3, 0));
  return res;
}

/** pc-relative load / store: the address, linked, and as a comment. */
function literal(res, pc, u, value) {
  const t = u32(pc + 8 + (u ? value : -value));
  res.target = t;
  res.kind = 'data';
  res.ops += ` @ ${hx(t, 8)}`;
}

function loadStore(w, c, pc) {
  const reg = bit(w, 25);
  const p = bit(w, 24);
  const u = bit(w, 23);
  const b = bit(w, 22);
  const wb = bit(w, 21);
  const l = bit(w, 20);
  const rn = R[bits(w, 19, 16)];
  const rt = R[bits(w, 15, 12)];
  const t = !p && wb;
  const name = `${l ? 'ldr' : 'str'}${b ? 'b' : ''}${t ? 't' : ''}${c}`;
  let addr;
  if (!reg) {
    const value = bits(w, 11, 0);
    addr = memImm(rn, p, u, wb && !t, value);
    // pop {rt} / push {rt}
    if (!b && !t && rn === 'sp' && value === 4) {
      if (l && !p && u) return ins(`pop${c}`, `{${rt}}`, rt === 'pc' ? { kind: 'return' } : {});
      if (!l && p && !u && wb) return ins(`push${c}`, `{${rt}}`);
    }
    const res = ins(name, `${rt}, ${addr}`, l && rt === 'pc' ? { kind: 'jump' } : {});
    if (rn === 'pc' && p && !wb) literal(res, pc, u, value);
    return res;
  }
  addr = memReg(rn, p, u, wb && !t, R[bits(w, 3, 0)], shiftImm(bits(w, 6, 5), bits(w, 11, 7)));
  return ins(name, `${rt}, ${addr}`, l && rt === 'pc' ? { kind: 'jump' } : {});
}

function media(w, c) {
  const op1 = bits(w, 24, 20);
  const op2 = bits(w, 7, 5);
  const rd = R[bits(w, 15, 12)];
  const rn = R[bits(w, 19, 16)];
  const rm = R[bits(w, 3, 0)];
  const a = bits(w, 15, 12);
  if ((op1 & 0x18) === 0) {
    // parallel add / subtract
    const pre = [null, 's', 'q', 'sh', null, 'u', 'uq', 'uh'][op1 & 7];
    const name = ['add16', 'asx', 'sax', 'sub16', 'add8', null, null, 'sub8'][op2];
    if (!pre || !name) return null;
    return ins(`${pre}${name}${c}`, `${rd}, ${rn}, ${rm}`);
  }
  if ((op1 & 0x18) === 0x08) {
    const rot = bits(w, 11, 10) ? `, ror #${bits(w, 11, 10) * 8}` : '';
    if (op1 === 0x08 && !(op2 & 1)) {
      const sh = bits(w, 11, 7);
      if (bit(w, 6)) return ins(`pkhtb${c}`, `${rd}, ${rn}, ${rm}, asr #${sh === 0 ? 32 : sh}`);
      return ins(`pkhbt${c}`, `${rd}, ${rn}, ${rm}${sh ? `, lsl #${sh}` : ''}`);
    }
    if ((op1 & 0x1a) === 0x0a && !(op2 & 1)) {
      const sat = bits(w, 20, 16);
      const sh = bits(w, 11, 7);
      const shift = bit(w, 6) ? `, asr #${sh === 0 ? 32 : sh}` : sh ? `, lsl #${sh}` : '';
      return bit(w, 22) ? ins(`usat${c}`, `${rd}, #${hx(sat, 1)}, ${rm}${shift}`) : ins(`ssat${c}`, `${rd}, #${hx(sat + 1, 1)}, ${rm}${shift}`);
    }
    const ext = (s, base) => (bits(w, 19, 16) === 15 ? ins(`${s}${c}`, `${rd}, ${rm}${rot}`) : ins(`${base}${c}`, `${rd}, ${rn}, ${rm}${rot}`));
    switch (`${op1.toString(2).padStart(5, '0')}/${op2.toString(2).padStart(3, '0')}`) {
      case '01000/011': return ext('sxtb16', 'sxtab16');
      case '01000/101': return ins(`sel${c}`, `${rd}, ${rn}, ${rm}`);
      case '01010/001': return bits(w, 11, 8) === 15 ? ins(`ssat16${c}`, `${rd}, #${hx(bits(w, 19, 16) + 1, 1)}, ${rm}`) : null;
      case '01010/011': return ext('sxtb', 'sxtab');
      case '01011/001': return bits(w, 19, 16) === 15 && bits(w, 11, 8) === 15 ? ins(`rev${c}`, `${rd}, ${rm}`) : null;
      case '01011/011': return ext('sxth', 'sxtah');
      case '01011/101': return bits(w, 19, 16) === 15 && bits(w, 11, 8) === 15 ? ins(`rev16${c}`, `${rd}, ${rm}`) : null;
      case '01100/011': return ext('uxtb16', 'uxtab16');
      case '01110/001': return bits(w, 11, 8) === 15 ? ins(`usat16${c}`, `${rd}, #${hx(bits(w, 19, 16), 1)}, ${rm}`) : null;
      case '01110/011': return ext('uxtb', 'uxtab');
      case '01111/001': return bits(w, 19, 16) === 15 && bits(w, 11, 8) === 15 ? ins(`rbit${c}`, `${rd}, ${rm}`) : null;
      case '01111/011': return ext('uxth', 'uxtah');
      case '01111/101': return bits(w, 19, 16) === 15 && bits(w, 11, 8) === 15 ? ins(`revsh${c}`, `${rd}, ${rm}`) : null;
      default: return null;
    }
  }
  if ((op1 & 0x18) === 0x10) {
    // signed multiplies: Rd is bits 19-16, Ra bits 15-12, Rm bits 11-8, Rn bits 3-0
    const d = R[bits(w, 19, 16)];
    const m = R[bits(w, 11, 8)];
    const n = R[bits(w, 3, 0)];
    const x = bit(w, 5) ? 'x' : '';
    switch (op1 & 7) {
      case 0:
        if (op2 >> 1 === 0) return a === 15 ? ins(`smuad${x}${c}`, `${d}, ${n}, ${m}`) : ins(`smlad${x}${c}`, `${d}, ${n}, ${m}, ${R[a]}`);
        if (op2 >> 1 === 1) return a === 15 ? ins(`smusd${x}${c}`, `${d}, ${n}, ${m}`) : ins(`smlsd${x}${c}`, `${d}, ${n}, ${m}, ${R[a]}`);
        return null;
      case 4:
        if (op2 >> 1 === 0) return ins(`smlald${x}${c}`, `${R[a]}, ${d}, ${n}, ${m}`);
        if (op2 >> 1 === 1) return ins(`smlsld${x}${c}`, `${R[a]}, ${d}, ${n}, ${m}`);
        return null;
      case 5: {
        const r = bit(w, 5) ? 'r' : '';
        if (op2 >> 1 === 0) return a === 15 ? ins(`smmul${r}${c}`, `${d}, ${n}, ${m}`) : ins(`smmla${r}${c}`, `${d}, ${n}, ${m}, ${R[a]}`);
        if (op2 >> 1 === 3) return ins(`smmls${r}${c}`, `${d}, ${n}, ${m}, ${R[a]}`);
        return null;
      }
      default:
        return null;
    }
  }
  // 11xxx
  if (op1 === 0x18 && op2 === 0) {
    const d = R[bits(w, 19, 16)];
    return a === 15 ? ins(`usad8${c}`, `${d}, ${rm}, ${R[bits(w, 11, 8)]}`) : ins(`usada8${c}`, `${d}, ${rm}, ${R[bits(w, 11, 8)]}, ${R[a]}`);
  }
  const lsb = bits(w, 11, 7);
  const top = bits(w, 20, 16);
  if ((op1 & 0x1e) === 0x1a && (op2 & 3) === 2) return ins(`sbfx${c}`, `${rd}, ${rm}, #${hx(lsb, 1)}, #${hx(top + 1, 1)}`);
  if ((op1 & 0x1e) === 0x1e && (op2 & 3) === 2) return ins(`ubfx${c}`, `${rd}, ${rm}, #${hx(lsb, 1)}, #${hx(top + 1, 1)}`);
  if ((op1 & 0x1e) === 0x1c && (op2 & 3) === 0) {
    // msb < lsb is unpredictable; llvm shows it as #msb, #1
    const [l0, width] = top < lsb ? [top, 1] : [lsb, top - lsb + 1];
    return bits(w, 3, 0) === 15 ? ins(`bfc${c}`, `${rd}, #${l0}, #${width}`) : ins(`bfi${c}`, `${rd}, ${rm}, #${l0}, #${width}`);
  }
  if (op1 === 0x1f && op2 === 7) return c === '' ? ins('udf', `#${hx((bits(w, 19, 8) << 4) | bits(w, 3, 0), 1)}`, { kind: 'stop' }) : null;
  return null;
}

function blockTransfer(w, c) {
  const kind = bits(w, 24, 23); // 00 da, 01 ia, 10 db, 11 ib
  const s = bit(w, 22);
  const wb = bit(w, 21);
  const l = bit(w, 20);
  const rn = bits(w, 19, 16);
  const list = bits(w, 15, 0);
  if (list === 0) return null;
  const pcIn = !!(list & 0x8000);
  const flow = l && pcIn ? { kind: 'return' } : {};
  if (!s && wb && rn === 13 && popcount(list) > 1) {
    if (l && kind === 1) return ins(`pop${c}`, reglist(list), flow);
    if (!l && kind === 2) return ins(`push${c}`, reglist(list));
  }
  const suffix = ['da', '', 'db', 'ib'][kind];
  return ins(`${l ? 'ldm' : 'stm'}${suffix}${c}`, `${R[rn]}${wb ? '!' : ''}, ${reglist(list)}${s ? ' ^' : ''}`, flow);
}

function coprocessor(w, c, uncond) {
  const op1 = bits(w, 25, 20);
  const cp = `p${bits(w, 11, 8)}`;
  const two = uncond ? '2' : '';
  const crd = `c${bits(w, 15, 12)}`;
  if ((op1 & 0x20) === 0) {
    if ((op1 & 0x3a) === 0) {
      if ((op1 & 0x3e) === 0x04) {
        // MCRR / MRRC
        const name = op1 & 1 ? 'mrrc' : 'mcrr';
        return ins(`${name}${two}${c}`, `${cp}, #${hx(bits(w, 7, 4), 1)}, ${R[bits(w, 15, 12)]}, ${R[bits(w, 19, 16)]}, c${bits(w, 3, 0)}`);
      }
      return null;
    }
    const p = bit(w, 24);
    const u = bit(w, 23);
    const n = bit(w, 22) ? 'l' : '';
    const wb = bit(w, 21);
    const l = bit(w, 20);
    const rn = R[bits(w, 19, 16)];
    const off = bits(w, 7, 0);
    let addr;
    if (!p && !wb) {
      if (!u) return null;
      addr = `[${rn}], {${hx(off, 1)}}`;
    } else {
      addr = memImm(rn, p, u, wb, off * 4, true);
      if (p && !wb && u && off === 0) addr = `[${rn}]`;
      else if (p && !wb && !u && off === 0) addr = `[${rn}, #-0x0]`;
    }
    return ins(`${l ? 'ldc' : 'stc'}${two}${n}${c}`, `${cp}, ${crd}, ${addr}`);
  }
  if ((op1 & 0x30) === 0x20) {
    if (!bit(w, 4)) {
      return ins(`cdp${two}${c}`, `${cp}, #${hx(bits(w, 23, 20), 1)}, ${crd}, c${bits(w, 19, 16)}, c${bits(w, 3, 0)}, #${hx(bits(w, 7, 5), 1)}`);
    }
    const l = bit(w, 20);
    const rt = bits(w, 15, 12);
    const reg = l && rt === 15 ? 'APSR_nzcv' : R[rt];
    return ins(`${l ? 'mrc' : 'mcr'}${two}${c}`, `${cp}, #${hx(bits(w, 23, 21), 1)}, ${reg}, c${bits(w, 19, 16)}, c${bits(w, 3, 0)}, #${hx(bits(w, 7, 5), 1)}`);
  }
  if (uncond) return null;
  return ins(`svc${c}`, `#${hx(bits(w, 23, 0), 1)}`);
}

const BARRIER = { 15: 'sy', 14: 'st', 11: 'ish', 10: 'ishst', 7: 'nsh', 6: 'nshst', 3: 'osh', 2: 'oshst' };

function unconditional(w, pc) {
  const op1 = bits(w, 27, 20);
  if ((op1 & 0xe0) === 0x20) return decodeNeonData(w);
  if ((op1 & 0xf1) === 0x40) return decodeNeonLdSt(w);
  if ((op1 & 0xe0) === 0xa0) {
    // BLX immediate: to Thumb
    const off = ((bits(w, 23, 0) << 8) >> 6) | (bit(w, 24) << 1);
    const t = u32(pc + 8 + off);
    return ins('blx', hx(t, 8), { target: t, kind: 'call', switchTo: 'thumb' });
  }
  if ((op1 & 0x80) === 0) {
    // memory hints, barriers, CPS, SETEND
    if (op1 === 0x10) {
      if (bit(w, 16) && bits(w, 7, 4) === 0 && !bit(w, 5)) return bits(w, 15, 10) === 0 && bits(w, 8, 0) === 0 ? ins('setend', bit(w, 9) ? 'be' : 'le') : null;
      if (!bit(w, 16) && !bit(w, 5)) {
        const imod = bits(w, 19, 18);
        const m = bit(w, 17);
        const flags = `${bit(w, 8) ? 'a' : ''}${bit(w, 7) ? 'i' : ''}${bit(w, 6) ? 'f' : ''}`;
        const mode = bits(w, 4, 0);
        if (imod === 2 || imod === 3) {
          if (!flags) return null;
          return ins(`cps${imod === 2 ? 'ie' : 'id'}`, m ? `${flags}, #${hx(mode, 1)}` : flags);
        }
        if (imod === 0 && m && !flags) return ins('cps', `#${hx(mode, 1)}`);
        return null;
      }
      return null;
    }
    if ((op1 & 0x77) === 0x45 || (op1 & 0x77) === 0x55) {
      // PLI (0100x101) / PLD (0101x101), immediate (PLDW needs the MP extension)
      if (bits(w, 15, 12) !== 15) return null;
      const u = bit(w, 23);
      const name = (op1 & 0x77) === 0x45 ? 'pli' : 'pld';
      const value = bits(w, 11, 0);
      return ins(name, `[${R[bits(w, 19, 16)]}, #${u ? '' : '-'}${hx(value, 1)}]`);
    }
    if (op1 === 0x57) {
      const op2 = bits(w, 7, 4);
      if (bits(w, 19, 8) !== 0xff0) return null;
      if (op2 === 1 && bits(w, 3, 0) !== 15) return null;
      const opt = bits(w, 3, 0);
      if (op2 === 1) return ins('clrex');
      if (op2 === 4 || op2 === 5) return ins(op2 === 4 ? 'dsb' : 'dmb', BARRIER[opt] ?? `#${hx(opt, 1)}`);
      if (op2 === 6) return ins('isb', opt === 15 ? 'sy' : `#${hx(opt, 1)}`);
      return null;
    }
    if ((op1 & 0x77) === 0x65 || (op1 & 0x77) === 0x75) {
      if (bit(w, 4) || bits(w, 15, 12) !== 15) return null;
      const name = (op1 & 0x77) === 0x65 ? 'pli' : 'pld';
      return ins(name, memReg(R[bits(w, 19, 16)], 1, bit(w, 23), 0, R[bits(w, 3, 0)], shiftImm(bits(w, 6, 5), bits(w, 11, 7))).replace(/!$/, ''));
    }
    return null;
  }
  if ((op1 & 0xe5) === 0x84) {
    // SRS: 1111 100P U1W0 1101 0000 0101 000 mode
    if (bits(w, 19, 5) !== 0x6828) return null;
    const mode = ['da', 'ia', 'db', 'ib'][bits(w, 24, 23)];
    return ins(`srs${mode}`, `sp${bit(w, 21) ? '!' : ''}, #${hx(bits(w, 4, 0), 1)}`);
  }
  if ((op1 & 0xe5) === 0x81) {
    // RFE: 1111 100P U0W1 Rn 0000 1010 0000 0000 (llvm ignores the low bits when there is writeback)
    if (!bit(w, 21) && bits(w, 15, 0) !== 0x0a00) return null;
    const mode = ['da', 'ia', 'db', 'ib'][bits(w, 24, 23)];
    return ins(`rfe${mode}`, `${R[bits(w, 19, 16)]}${bit(w, 21) ? '!' : ''}`, { kind: 'return' });
  }
  // since v7, coprocessors 10 and 11 are VFP / Advanced SIMD: not decoded in the unconditional space, except
  // LDC2 / STC2 with an option field (as llvm)
  if ((op1 & 0xe0) === 0xc0 || (op1 & 0xf0) === 0xe0) {
    const option = (op1 & 0xe0) === 0xc0 && !bit(w, 24) && bit(w, 23) && !bit(w, 21);
    return bits(w, 11, 9) === 5 && !option ? null : coprocessor(w, '', true);
  }
  return null;
}

function decodeA32(w, pc) {
  const cond = bits(w, 31, 28);
  if (cond === 15) return unconditional(w, pc);
  const c = CC[cond];
  const op1 = bits(w, 27, 25);
  switch (op1) {
    case 0:
    case 1: {
      const imm = bit(w, 25);
      const op = bits(w, 24, 20);
      const op2 = bits(w, 7, 4);
      if (!imm) {
        if ((op & 0x19) === 0x10 && !(op2 & 8)) return misc(w, c);
        if ((op & 0x19) === 0x10 && (op2 & 9) === 8) return halfMultiply(w, c);
        if (op2 === 9) return op & 0x10 ? sync(w, c) : multiply(w, c);
        if (op2 === 0xb || (op2 & 0xd) === 0xd) return extraLoadStore(w, c, pc);
        if (!(op2 & 1) || !(op2 & 8)) return dataProcReg(w, c);
        return null;
      }
      if (op === 0x10) return ins(`movw${c}`, `${R[bits(w, 15, 12)]}, #${hx((bits(w, 19, 16) << 12) | bits(w, 11, 0), 1)}`);
      if (op === 0x14) return ins(`movt${c}`, `${R[bits(w, 15, 12)]}, #${hx((bits(w, 19, 16) << 12) | bits(w, 11, 0), 1)}`);
      if ((op & 0x1b) === 0x12) {
        const mask = bits(w, 19, 16);
        if (mask === 0 && !bit(w, 22)) {
          if (bits(w, 15, 8) !== 0xf0) return null;
          const hint = bits(w, 7, 0);
          const name = ['nop', 'yield', 'wfe', 'wfi', 'sev'][hint];
          if (name) return ins(`${name}${c}`);
          if ((hint & 0xf0) === 0xf0) return ins(`dbg${c}`, `#${hx(hint & 15, 1)}`);
          return ins(`hint${c}`, `#${hx(hint, 1)}`);
        }
        if (mask === 0 || bits(w, 15, 12) !== 15) return null;
        return ins(`msr${c}`, `${psrName(bit(w, 22), mask)}, ${modImm(bits(w, 11, 0), true)}`);
      }
      if ((op & 0x19) === 0x10) return null;
      return dataProcImm(w, c, pc);
    }
    case 2:
      return loadStore(w, c, pc);
    case 3:
      return bit(w, 4) ? media(w, c) : loadStore(w, c, pc);
    case 4:
      return blockTransfer(w, c);
    case 5: {
      const off = (bits(w, 23, 0) << 8) >> 6;
      const t = u32(pc + 8 + off);
      const link = bit(w, 24);
      return ins(`${link ? 'bl' : 'b'}${c}`, hx(t, 8), { target: t, kind: link ? 'call' : c ? 'branch' : 'jump' });
    }
    default:
      // coprocessors 10 / 11 are VFP / Advanced SIMD (D72 step 6)
      if (bits(w, 27, 24) !== 15 && bits(w, 11, 9) === 5) return decodeVfp(w, c, pc);
      return coprocessor(w, c, false);
  }
}

function makeA32(be) {
  return function decodeArm(data, off, pc) {
    if (off + 4 > data.length) return dataBytes(data, off, data.length - off);
    const w = be
      ? ((data[off] << 24) | (data[off + 1] << 16) | (data[off + 2] << 8) | data[off + 3]) >>> 0
      : (data[off] | (data[off + 1] << 8) | (data[off + 2] << 16) | (data[off + 3] << 24)) >>> 0;
    return decodeA32(w, pc) ?? undef(data, off, 4, w);
  };
}

// ---- Thumb-1 ----

const insT = (mn, ops = '', extra = {}) => ({ len: 2, mn, ops, ...extra });

function decodeT16(h, pc, h2) {
  const lo = (n) => R[bits(h, n + 2, n)];
  switch (h >>> 11) {
    case 0: case 1: case 2: {
      const op = h >>> 11;
      const amount = bits(h, 10, 6);
      if (op === 0 && amount === 0) return insT('movs', `${lo(0)}, ${lo(3)}`);
      return insT(`${SHIFT[op]}s`, `${lo(0)}, ${lo(3)}, #${hx(amount === 0 ? 32 : amount, 1)}`);
    }
    case 3: {
      const sub = bit(h, 9);
      const third = bit(h, 10) ? `#${hx(bits(h, 8, 6), 1)}` : R[bits(h, 8, 6)];
      return insT(sub ? 'subs' : 'adds', `${lo(0)}, ${lo(3)}, ${third}`);
    }
    case 4: return insT('movs', `${lo(8)}, #${hx(bits(h, 7, 0), 1)}`);
    case 5: return insT('cmp', `${lo(8)}, #${hx(bits(h, 7, 0), 1)}`);
    case 6: return insT('adds', `${lo(8)}, #${hx(bits(h, 7, 0), 1)}`);
    case 7: return insT('subs', `${lo(8)}, #${hx(bits(h, 7, 0), 1)}`);
    case 8: {
      if (!bit(h, 10)) {
        const op = bits(h, 9, 6);
        const rd = lo(0);
        const rm = lo(3);
        const name = ['ands', 'eors', 'lsls', 'lsrs', 'asrs', 'adcs', 'sbcs', 'rors', 'tst', 'rsbs', 'cmp', 'cmn', 'orrs', 'muls', 'bics', 'mvns'][op];
        if (op === 9) return insT('rsbs', `${rd}, ${rm}, #0x0`);
        if (op === 13) return insT('muls', `${rd}, ${rm}, ${rd}`);
        return insT(name, `${rd}, ${rm}`);
      }
      const op = bits(h, 9, 8);
      const rd = R[(bit(h, 7) << 3) | bits(h, 2, 0)];
      const rm = R[bits(h, 6, 3)];
      if (op === 3) {
        if (bit(h, 7)) return bits(h, 2, 0) ? null : insT('blx', rm, { kind: 'call' });
        return insT('bx', rm, { kind: rm === 'lr' ? 'return' : 'jump' });
      }
      if (op === 0) return insT('add', rm === 'sp' ? `${rd}, sp, ${rd}` : `${rd}, ${rm}`, rd === 'pc' ? { kind: 'jump' } : {});
      if (op === 1) return insT('cmp', `${rd}, ${rm}`);
      return insT('mov', `${rd}, ${rm}`, rd === 'pc' ? { kind: rm === 'lr' ? 'return' : 'jump' } : {});
    }
    case 9: {
      const value = bits(h, 7, 0) * 4;
      const t = u32(((pc + 4) & ~3) + value);
      return insT('ldr', `${lo(8)}, [pc, #${hx(value, 1)}] @ ${hx(t, 8)}`, { target: t, kind: 'data' });
    }
    case 10: case 11: {
      const name = ['str', 'strh', 'strb', 'ldrsb', 'ldr', 'ldrh', 'ldrb', 'ldrsh'][bits(h, 11, 9)];
      return insT(name, `${lo(0)}, [${lo(3)}, ${lo(6)}]`);
    }
    case 12: case 13: case 14: case 15: case 16: case 17: {
      const top = h >>> 11;
      const scale = top <= 13 ? 4 : top <= 15 ? 1 : 2;
      const name = [['str', 'ldr'], ['strb', 'ldrb'], ['strh', 'ldrh']][top <= 13 ? 0 : top <= 15 ? 1 : 2][bit(h, 11)];
      const value = bits(h, 10, 6) * scale;
      return insT(name, `${lo(0)}, [${lo(3)}${value ? `, #${hx(value, 1)}` : ''}]`);
    }
    case 18: case 19: {
      const value = bits(h, 7, 0) * 4;
      return insT(bit(h, 11) ? 'ldr' : 'str', `${lo(8)}, [sp${value ? `, #${hx(value, 1)}` : ''}]`);
    }
    case 20: {
      const value = bits(h, 7, 0) * 4;
      const t = u32(((pc + 4) & ~3) + value);
      return insT('adr', `${lo(8)}, #${hx(value, 1)} @ ${hx(t, 8)}`, { target: t, kind: 'data' });
    }
    case 21: return insT('add', `${lo(8)}, sp, #${hx(bits(h, 7, 0) * 4, 1)}`);
    case 22: case 23: {
      const op = bits(h, 11, 8);
      if (op === 0) return insT(bit(h, 7) ? 'sub' : 'add', `sp, #${hx(bits(h, 6, 0) * 4, 1)}`);
      if (op === 4 || op === 5) {
        const list = bits(h, 7, 0) | (bit(h, 8) ? 0x4000 : 0);
        return list ? insT('push', reglist(list)) : null;
      }
      if (op === 12 || op === 13) {
        const list = bits(h, 7, 0) | (bit(h, 8) ? 0x8000 : 0);
        return list ? insT('pop', reglist(list), bit(h, 8) ? { kind: 'return' } : {}) : null;
      }
      if (op === 14) return insT('bkpt', `#${hx(bits(h, 7, 0), 1)}`);
      // CPS / SETEND (ARMv6; llvm decodes them for v5T too)
      if (op === 6 && bits(h, 7, 5) === 3 && !bit(h, 3)) {
        const flags = `${bit(h, 2) ? 'a' : ''}${bit(h, 1) ? 'i' : ''}${bit(h, 0) ? 'f' : ''}`;
        return insT(bit(h, 4) ? 'cpsid' : 'cpsie', flags || 'none');
      }
      if ((h & 0xfff7) === 0xb650) return insT('setend', bit(h, 3) ? 'be' : 'le');
      return null;
    }
    case 24: case 25: {
      const rn = bits(h, 10, 8);
      const list = bits(h, 7, 0);
      if (!list) return null;
      if (!bit(h, 11)) return insT('stm', `${R[rn]}!, ${reglist(list)}`);
      return insT('ldm', `${R[rn]}${list & (1 << rn) ? '' : '!'}, ${reglist(list)}`);
    }
    case 26: case 27: {
      const cond = bits(h, 11, 8);
      if (cond === 14) return insT('udf', `#${hx(bits(h, 7, 0), 1)}`, { kind: 'stop' });
      if (cond === 15) return insT('svc', `#${hx(bits(h, 7, 0), 1)}`);
      const t = u32(pc + 4 + ((bits(h, 7, 0) << 24) >> 23));
      return insT(`b${CC[cond]}`, hx(t, 8), { target: t, kind: 'branch' });
    }
    case 28: {
      const t = u32(pc + 4 + ((bits(h, 10, 0) << 21) >> 20));
      return insT('b', hx(t, 8), { target: t, kind: 'jump' });
    }
    case 30: {
      // BL / BLX: prefix + suffix
      if (h2 === undefined) return null;
      const suffix = h2 >>> 11;
      if (suffix !== 31 && suffix !== 29) return null;
      const off = ((bits(h, 10, 0) << 21) >> 9) | (bits(h2, 10, 0) << 1);
      if (suffix === 31) {
        const t = u32(pc + 4 + off);
        return { len: 4, mn: 'bl', ops: hx(t, 8), target: t, kind: 'call' };
      }
      if (h2 & 1) return null;
      const t = u32(((pc + 4) & ~3) + off);
      return { len: 4, mn: 'blx', ops: hx(t, 8), target: t, kind: 'call', switchTo: 'arm' };
    }
    default:
      return null;
  }
}

function makeT16(be) {
  return function decodeThumb(data, off, pc) {
    if (off + 2 > data.length) return dataBytes(data, off, data.length - off);
    const half = (o) => (be ? (data[o] << 8) | data[o + 1] : data[o] | (data[o + 1] << 8));
    const h = half(off);
    const h2 = off + 4 <= data.length ? half(off + 2) : undefined;
    const r = decodeT16(h, pc, h2);
    if (r) return r;
    return { ...dataBytes(data, off, 2, '.inst.n'), ops: hx(h, 4) };
  };
}

// ---- vectors ----

/** ARM exception vectors (instructions) and the first instruction of the data. */
function armVectors() {
  const names = ['Reset', 'Undefined', 'SVC', 'Prefetch abort', 'Data abort', null, 'IRQ', 'FIQ'];
  return [
    { name: 'Start of the data', rel: 0, insn: true },
    ...names.map((name, k) => (name ? { name: `${name} (0x${(k * 4).toString(16).toUpperCase().padStart(2, '0')})`, at: k * 4, insn: true } : null)).filter(Boolean),
  ];
}

const common = { addrDigits: 8, addrMask: 0xffffffff, vectors: armVectors, family: 'arm' };

export const ARM = { id: 'arm', name: 'ARM (A32)', ...common, maxLen: 4, align: 4, avgLen: 4, word: 4, endian: 'le', decode: makeA32(false), modes: { thumb: 'thumb' } };
export const THUMB = { id: 'thumb', name: 'ARM Thumb (16-bit)', ...common, maxLen: 4, align: 2, avgLen: 2, word: 2, endian: 'le', decode: makeT16(false), modes: { arm: 'arm' } };
export const ARM_BE = { id: 'arm-be', name: 'ARM (A32), big-endian', ...common, maxLen: 4, align: 4, avgLen: 4, word: 4, endian: 'be', decode: makeA32(true), modes: { thumb: 'thumb-be' } };
export const THUMB_BE = { id: 'thumb-be', name: 'ARM Thumb (16-bit), big-endian', ...common, maxLen: 4, align: 2, avgLen: 2, word: 2, endian: 'be', decode: makeT16(true), modes: { arm: 'arm-be' } };
export { decodeA32, decodeT16 };
/** Shared with thumb2.js. */
export const armShared = { R, CC, SHIFT, reglist, popcount, imm, shiftImm, coprocessor, psrName, BARRIER, armVectors, common, rotr };
