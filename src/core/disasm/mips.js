// MIPS disassembler (D98). Opcodes from "MIPS IV Instruction Set", Rev 3.2 (Charles Price, MIPS Technologies,
// 1995: appendix A 8 CPU instruction encoding tables A-37..A-40, appendix B FPU tables B-23..B-26); the PlayStation
// GTE (coprocessor 2) commands and registers from the psx-spx documentation (nocash, "Geometry Transformation
// Engine"). Three variants:
//   mips / mips-be  MIPS I-IV with the 64-bit instructions, COP0 (R3000 rfe and the R4000 TLB / eret / cache),
//                   the FPU (COP1, COP1X): PlayStation 2 / N64-era arcade boards (R4650, R5000, VR4300 ...);
//   mips-psx        R3000A of the PlayStation and its arcade boards (Namco System 11 / 12, ZN, Konami System 573):
//                   MIPS I only (no FPU), GTE commands and register names (rtps / mvmva / mtc2 $a0, vxy0).
// Syntax of the GNU / LLVM assemblers with ABI register names and 0x numbers (D59): addiu $sp, $sp, -0x18 /
// lw $ra, 0x14($sp) / jal 0x80012340 / beqz $a0, 0x80001234 / add.s $f0, $f2, $f4; pseudo-instructions nop, move,
// li, b, bal, beqz / bnez, negu, not. A lui followed (within a few instructions, its delay slot included) by
// addiu / ori / a load or store on the same register shows the address they form: lui $a0, 0x8001 ; 0x80012340.
// Branch delay slots are not marked: the instruction after a jump or branch runs before it.

import { hx, dataBytes } from './format.js';

const R = ['$zero', '$at', '$v0', '$v1', '$a0', '$a1', '$a2', '$a3', '$t0', '$t1', '$t2', '$t3', '$t4', '$t5', '$t6', '$t7',
  '$s0', '$s1', '$s2', '$s3', '$s4', '$s5', '$s6', '$s7', '$t8', '$t9', '$k0', '$k1', '$gp', '$sp', '$fp', '$ra'];
const F = (n) => `$f${n}`;
// GTE data registers (cop2r0-31) and control registers (cop2r32-63), psx-spx names in lower case
const GTE_DATA = ['vxy0', 'vz0', 'vxy1', 'vz1', 'vxy2', 'vz2', 'rgbc', 'otz', 'ir0', 'ir1', 'ir2', 'ir3', 'sxy0', 'sxy1', 'sxy2', 'sxyp',
  'sz0', 'sz1', 'sz2', 'sz3', 'rgb0', 'rgb1', 'rgb2', 'res1', 'mac0', 'mac1', 'mac2', 'mac3', 'irgb', 'orgb', 'lzcs', 'lzcr'];
const GTE_CTRL = ['rt11rt12', 'rt13rt21', 'rt22rt23', 'rt31rt32', 'rt33', 'trx', 'try', 'trz', 'l11l12', 'l13l21', 'l22l23', 'l31l32', 'l33',
  'rbk', 'gbk', 'bbk', 'lr1lr2', 'lr3lg1', 'lg2lg3', 'lb1lb2', 'lb3', 'rfc', 'gfc', 'bfc', 'ofx', 'ofy', 'h', 'dqa', 'dqb', 'zsf3', 'zsf4', 'flag'];
// GTE commands by bits 0-5 (psx-spx "GTE Command Summary (sorted by Real Opcode bits)")
const GTE_CMD = { 0x01: 'rtps', 0x06: 'nclip', 0x0c: 'op', 0x10: 'dpcs', 0x11: 'intpl', 0x12: 'mvmva', 0x13: 'ncds', 0x14: 'cdp', 0x16: 'ncdt',
  0x1b: 'nccs', 0x1c: 'cc', 0x1e: 'ncs', 0x20: 'nct', 0x28: 'sqr', 0x29: 'dcpl', 0x2a: 'dpct', 0x2d: 'avsz3', 0x2e: 'avsz4', 0x30: 'rtpt',
  0x3d: 'gpf', 0x3e: 'gpl', 0x3f: 'ncct' };
const MVMVA_MX = ['rt', 'llm', 'lcm', 'mx3'];
const MVMVA_V = ['v0', 'v1', 'v2', 'ir'];
const MVMVA_CV = ['tr', 'bk', 'fc', 'none'];

const sx16 = (v) => (v & 0x8000 ? v - 0x10000 : v);
const sh = (v) => (v < 0 ? `-${hx(-v, 1)}` : hx(v, 1));
const addr = (v) => hx(v >>> 0, 8);

// opcode (bits 31..26) -> load / store: [mnemonic, register file ('r' / 'f' / 'c2' / 'c3'), MIPS level, store?]
const MEM = {
  0x20: ['lb', 'r', 1], 0x21: ['lh', 'r', 1], 0x22: ['lwl', 'r', 1], 0x23: ['lw', 'r', 1], 0x24: ['lbu', 'r', 1], 0x25: ['lhu', 'r', 1],
  0x26: ['lwr', 'r', 1], 0x27: ['lwu', 'r', 3], 0x28: ['sb', 'r', 1, 1], 0x29: ['sh', 'r', 1, 1], 0x2a: ['swl', 'r', 1, 1], 0x2b: ['sw', 'r', 1, 1],
  0x2c: ['sdl', 'r', 3, 1], 0x2d: ['sdr', 'r', 3, 1], 0x2e: ['swr', 'r', 1, 1], 0x30: ['ll', 'r', 2], 0x31: ['lwc1', 'f', 1], 0x32: ['lwc2', 'c2', 1],
  0x34: ['lld', 'r', 3], 0x35: ['ldc1', 'f', 2], 0x36: ['ldc2', 'c2', 2], 0x37: ['ld', 'r', 3], 0x38: ['sc', 'r', 2, 1], 0x39: ['swc1', 'f', 1, 1],
  0x3a: ['swc2', 'c2', 1, 1], 0x3c: ['scd', 'r', 3, 1], 0x3d: ['sdc1', 'f', 2, 1], 0x3e: ['sdc2', 'c2', 2, 1], 0x3f: ['sd', 'r', 3, 1],
  0x1a: ['ldl', 'r', 3], 0x1b: ['ldr', 'r', 3],
};
// SPECIAL function -> [mnemonic, operand form, level]: d = rd, s = rs, t = rt, a = sa
const SPECIAL = {
  0x00: ['sll', 'dta', 1], 0x02: ['srl', 'dta', 1], 0x03: ['sra', 'dta', 1], 0x04: ['sllv', 'dts', 1], 0x06: ['srlv', 'dts', 1], 0x07: ['srav', 'dts', 1],
  0x0a: ['movz', 'dst', 4], 0x0b: ['movn', 'dst', 4],
  0x10: ['mfhi', 'd', 1], 0x11: ['mthi', 's', 1], 0x12: ['mflo', 'd', 1], 0x13: ['mtlo', 's', 1],
  0x14: ['dsllv', 'dts', 3], 0x16: ['dsrlv', 'dts', 3], 0x17: ['dsrav', 'dts', 3],
  0x18: ['mult', 'st', 1], 0x19: ['multu', 'st', 1], 0x1a: ['div', 'st', 1], 0x1b: ['divu', 'st', 1],
  0x1c: ['dmult', 'st', 3], 0x1d: ['dmultu', 'st', 3], 0x1e: ['ddiv', 'st', 3], 0x1f: ['ddivu', 'st', 3],
  0x20: ['add', 'dst', 1], 0x21: ['addu', 'dst', 1], 0x22: ['sub', 'dst', 1], 0x23: ['subu', 'dst', 1],
  0x24: ['and', 'dst', 1], 0x25: ['or', 'dst', 1], 0x26: ['xor', 'dst', 1], 0x27: ['nor', 'dst', 1],
  0x2a: ['slt', 'dst', 1], 0x2b: ['sltu', 'dst', 1], 0x2c: ['dadd', 'dst', 3], 0x2d: ['daddu', 'dst', 3], 0x2e: ['dsub', 'dst', 3], 0x2f: ['dsubu', 'dst', 3],
  0x30: ['tge', 'st', 2], 0x31: ['tgeu', 'st', 2], 0x32: ['tlt', 'st', 2], 0x33: ['tltu', 'st', 2], 0x34: ['teq', 'st', 2], 0x36: ['tne', 'st', 2],
  0x38: ['dsll', 'dta', 3], 0x3a: ['dsrl', 'dta', 3], 0x3b: ['dsra', 'dta', 3], 0x3c: ['dsll32', 'dta', 3], 0x3e: ['dsrl32', 'dta', 3], 0x3f: ['dsra32', 'dta', 3],
};
// I-type ALU: opcode -> [mnemonic, signed immediate?, level]
const IMM = { 0x08: ['addi', 1, 1], 0x09: ['addiu', 1, 1], 0x0a: ['slti', 1, 1], 0x0b: ['sltiu', 1, 1], 0x0c: ['andi', 0, 1], 0x0d: ['ori', 0, 1],
  0x0e: ['xori', 0, 1], 0x18: ['daddi', 1, 3], 0x19: ['daddiu', 1, 3] };
// REGIMM rt -> [mnemonic, kind, level]
const REGIMM = { 0x00: ['bltz', 'b', 1], 0x01: ['bgez', 'b', 1], 0x02: ['bltzl', 'b', 2], 0x03: ['bgezl', 'b', 2],
  0x08: ['tgei', 't', 2], 0x09: ['tgeiu', 't', 2], 0x0a: ['tlti', 't', 2], 0x0b: ['tltiu', 't', 2], 0x0c: ['teqi', 't', 2], 0x0e: ['tnei', 't', 2],
  0x10: ['bltzal', 'c', 1], 0x11: ['bgezal', 'c', 1], 0x12: ['bltzall', 'c', 2], 0x13: ['bgezall', 'c', 2] };
// FPU arithmetic (fmt S / D) by function: [mnemonic, form] (form: 'dst' fd, fs, ft / 'ds' fd, fs)
const FPU = { 0x00: ['add', 'dst'], 0x01: ['sub', 'dst'], 0x02: ['mul', 'dst'], 0x03: ['div', 'dst'], 0x04: ['sqrt', 'ds'], 0x05: ['abs', 'ds'],
  0x06: ['mov', 'ds'], 0x07: ['neg', 'ds'], 0x08: ['round.l', 'ds'], 0x09: ['trunc.l', 'ds'], 0x0a: ['ceil.l', 'ds'], 0x0b: ['floor.l', 'ds'],
  0x0c: ['round.w', 'ds'], 0x0d: ['trunc.w', 'ds'], 0x0e: ['ceil.w', 'ds'], 0x0f: ['floor.w', 'ds'], 0x15: ['recip', 'ds'], 0x16: ['rsqrt', 'ds'],
  0x20: ['cvt.s', 'ds'], 0x21: ['cvt.d', 'ds'], 0x24: ['cvt.w', 'ds'], 0x25: ['cvt.l', 'ds'] };
const COND = ['f', 'un', 'eq', 'ueq', 'olt', 'ult', 'ole', 'ule', 'sf', 'ngle', 'seq', 'ngl', 'lt', 'nge', 'le', 'ngt'];
const FMT = { 16: 's', 17: 'd', 20: 'w', 21: 'l' };

/** Register written by an instruction word (for the lui pairing), or -1. */
function written(w) {
  const op = w >>> 26;
  if (op === 0) {
    const f = w & 63;
    return (f >= 0x18 && f <= 0x1f) || f === 0x08 || f === 0x0c || f === 0x0d || f === 0x11 || f === 0x13 || (f >= 0x30 && f <= 0x36) ? -1 : (w >>> 11) & 31;
  }
  if (op === 3) return 31;
  if ((op >= 0x08 && op <= 0x0f) || op === 0x18 || op === 0x19 || (op >= 0x20 && op <= 0x27) || op === 0x30 || op === 0x34 || op === 0x37 || op === 0x1a || op === 0x1b) return (w >>> 16) & 31;
  if (op === 0x10 || op === 0x12) return ((w >>> 21) & 31) === 0 ? (w >>> 16) & 31 : -1; // mfc0 / mfc2
  return -1;
}

function make({ be = false, psx = false } = {}) {
  const level = psx ? 1 : 4;
  const word = (data, o) => (be ? ((data[o] << 24) | (data[o + 1] << 16) | (data[o + 2] << 8) | data[o + 3])
    : (data[o] | (data[o + 1] << 8) | (data[o + 2] << 16) | (data[o + 3] << 24))) >>> 0;

  /** lui rt, hi: the address formed with the next instructions (a few, the delay slot of a branch included). */
  function luiPair(data, off, rt, hi) {
    for (let k = 1, end = 4; k <= end && off + 4 * k + 4 <= data.length; k++) {
      const n = word(data, off + 4 * k);
      const op = n >>> 26;
      const rs = (n >>> 21) & 31;
      const lo = n & 0xffff;
      if (rs === rt && (op === 0x09 || op === 0x19 || (MEM[op] && MEM[op][2] <= level && (MEM[op][1] === 'r' || !psx || MEM[op][1] === 'c2')))) return (hi << 16) + sx16(lo);
      if (rs === rt && op === 0x0d) return ((hi << 16) | lo) >>> 0;
      if (written(n) === rt) return null;
      // a jump or branch: its delay slot is the last instruction looked at
      if (op === 2 || op === 3 || (op >= 4 && op <= 7) || (op >= 0x14 && op <= 0x17) || op === 1 || (op === 0 && ((n & 63) === 8 || (n & 63) === 9))) end = Math.min(end, k + 1);
    }
    return null;
  }

  function special(w, pc) {
    const rs = (w >>> 21) & 31;
    const rt = (w >>> 16) & 31;
    const rd = (w >>> 11) & 31;
    const sa = (w >>> 6) & 31;
    const f = w & 63;
    if (w === 0) return { mn: 'nop', ops: '' };
    switch (f) {
      case 0x08: // jr
        if (rt || rd || sa) return null;
        return { mn: 'jr', ops: R[rs], kind: rs === 31 ? 'return' : 'jump' };
      case 0x09: // jalr
        if (rt || sa) return null;
        return { mn: 'jalr', ops: rd === 31 ? R[rs] : `${R[rd]}, ${R[rs]}`, kind: 'call' };
      case 0x0c: { // syscall with a 20-bit code
        const code = (w >>> 6) & 0xfffff;
        return { mn: 'syscall', ops: code ? hx(code, 1) : '' };
      }
      case 0x0d: { // break: two 10-bit codes (the debugger's convention)
        const hi = (w >>> 16) & 0x3ff;
        const lo = (w >>> 6) & 0x3ff;
        return { mn: 'break', ops: lo ? `${hx(hi, 1)}, ${hx(lo, 1)}` : hi ? hx(hi, 1) : '' };
      }
      case 0x0f: // sync
        if (level < 2 || (w >>> 11) !== 0) return null;
        return { mn: 'sync', ops: sa ? hx(sa, 1) : '' };
      case 0x01: { // movf / movt (MOVCI)
        if (level < 4 || sa || (w & 0x20000)) return null;
        return { mn: w & 0x10000 ? 'movt' : 'movf', ops: `${R[rd]}, ${R[rs]}, $fcc${(w >>> 18) & 7}` };
      }
      default: break;
    }
    const e = SPECIAL[f];
    if (!e || e[2] > level) return null;
    const [mn, form] = e;
    // fields an operand form does not use must be zero
    const used = { d: rd, s: rs, t: rt, a: sa };
    for (const k of 'dsta') if (!form.includes(k) && used[k] && !(f >= 0x30 && f <= 0x36 && k === 'd') && !(f >= 0x30 && f <= 0x36 && k === 'a')) return null;
    if ((f === 0x10 || f === 0x12) && (rs || rt || sa)) return null;
    if (f >= 0x30 && f <= 0x36) { // traps: bits 15..6 are a code
      const code = (w >>> 6) & 0x3ff;
      return { mn, ops: `${R[rs]}, ${R[rt]}${code ? `, ${hx(code, 1)}` : ''}` };
    }
    if (rt === 0 && (f === 0x21 || f === 0x25 || f === 0x2d)) return { mn: 'move', ops: `${R[rd]}, ${R[rs]}` };
    if (rs === 0 && (f === 0x23 || f === 0x2f)) return { mn: f === 0x23 ? 'negu' : 'dnegu', ops: `${R[rd]}, ${R[rt]}` };
    if (f === 0x27 && (rt === 0 || rs === 0)) return { mn: 'not', ops: `${R[rd]}, ${R[rt === 0 ? rs : rt]}` };
    const ops = [...form].map((k) => (k === 'a' ? hx(sa, 1) : R[used[k]])).join(', ');
    return { mn, ops };
  }

  function cop0(w) {
    const rs = (w >>> 21) & 31;
    const rt = (w >>> 16) & 31;
    const rd = (w >>> 11) & 31;
    if (rs === 0x10) {
      if ((w & 0x1ffffc0) !== 0) return null;
      const f = w & 63;
      if (psx) return f === 0x10 ? { mn: 'rfe', ops: '', kind: 'return' } : null;
      const mn = { 0x01: 'tlbr', 0x02: 'tlbwi', 0x06: 'tlbwr', 0x08: 'tlbp', 0x10: 'rfe', 0x18: 'eret' }[f];
      return mn ? { mn, ops: '', ...(mn === 'eret' ? { kind: 'return' } : {}) } : null;
    }
    if (w & 0x7ff) return null;
    const mn = { 0: 'mfc0', 1: 'dmfc0', 4: 'mtc0', 5: 'dmtc0' }[rs];
    if (!mn || (psx && (rs === 1 || rs === 5))) return null;
    return { mn, ops: `${R[rt]}, $${rd}` };
  }

  function cop1(w, pc) {
    const rs = (w >>> 21) & 31;
    const rt = (w >>> 16) & 31;
    const fs = (w >>> 11) & 31;
    const fd = (w >>> 6) & 31;
    const f = w & 63;
    if (rs < 16) {
      if (rs === 8) { // bc1f / bc1t / bc1fl / bc1tl
        const nd = (w >>> 16) & 3;
        const cc = (w >>> 18) & 7;
        const t = (pc + 4 + (sx16(w & 0xffff) << 2)) >>> 0;
        return { mn: `bc1${nd & 1 ? 't' : 'f'}${nd & 2 ? 'l' : ''}`, ops: `${cc ? `$fcc${cc}, ` : ''}${addr(t)}`, target: t, kind: 'branch' };
      }
      if (w & 0x7ff) return null;
      const mn = { 0: 'mfc1', 1: 'dmfc1', 2: 'cfc1', 4: 'mtc1', 5: 'dmtc1', 6: 'ctc1' }[rs];
      if (!mn) return null;
      return { mn, ops: `${R[rt]}, ${rs === 2 || rs === 6 ? `$${fs}` : F(fs)}` };
    }
    const fmt = FMT[rs];
    if (!fmt) return null;
    if (rs === 20 || rs === 21) { // W / L: conversions only
      if (rt || (f !== 0x20 && f !== 0x21)) return null;
      return { mn: `cvt.${f === 0x20 ? 's' : 'd'}.${fmt}`, ops: `${F(fd)}, ${F(fs)}` };
    }
    if (f >= 0x30) { // c.cond.fmt [cc,] fs, ft
      if (fd & 3) return null;
      const cc = fd >> 2;
      return { mn: `c.${COND[f & 15]}.${fmt}`, ops: `${cc ? `$fcc${cc}, ` : ''}${F(fs)}, ${F(rt)}` };
    }
    if (f === 0x11) { // movf.fmt / movt.fmt
      if (rt & 2) return null;
      return { mn: `mov${rt & 1 ? 't' : 'f'}.${fmt}`, ops: `${F(fd)}, ${F(fs)}, $fcc${rt >> 2}` };
    }
    if (f === 0x12 || f === 0x13) return { mn: `mov${f === 0x12 ? 'z' : 'n'}.${fmt}`, ops: `${F(fd)}, ${F(fs)}, ${R[rt]}` };
    const e = FPU[f];
    if (!e) return null;
    if (e[1] === 'ds' && rt) return null;
    if ((f === 0x20 && fmt === 's') || (f === 0x21 && fmt === 'd')) return null; // cvt to its own format
    const mn = e[0].startsWith('cvt.') ? `${e[0]}.${fmt}` : `${e[0]}.${fmt}`;
    return { mn, ops: e[1] === 'dst' ? `${F(fd)}, ${F(fs)}, ${F(rt)}` : `${F(fd)}, ${F(fs)}` };
  }

  function cop1x(w) {
    const base = (w >>> 21) & 31;
    const idx = (w >>> 16) & 31;
    const fs = (w >>> 11) & 31;
    const fd = (w >>> 6) & 31;
    const f = w & 63;
    const mem = { 0x00: 'lwxc1', 0x01: 'ldxc1', 0x08: 'swxc1', 0x09: 'sdxc1' }[f];
    if (mem) {
      if (f < 8 ? fs : fd) return null;
      return { mn: mem, ops: `${F(f < 8 ? fd : fs)}, ${R[idx]}(${R[base]})` };
    }
    if (f === 0x0f) return fd ? null : { mn: 'prefx', ops: `${hx(fs, 1)}, ${R[idx]}(${R[base]})` };
    const op = { 4: 'madd', 5: 'msub', 6: 'nmadd', 7: 'nmsub' }[f >> 3];
    const fmt = { 0: 's', 1: 'd' }[f & 7];
    if (!op || !fmt) return null;
    return { mn: `${op}.${fmt}`, ops: `${F(fd)}, ${F(base)}, ${F(fs)}, ${F(idx)}` };
  }

  function cop2(w) {
    const rs = (w >>> 21) & 31;
    const rt = (w >>> 16) & 31;
    const rd = (w >>> 11) & 31;
    if (rs >= 16) {
      const cmd = w & 0x1ffffff;
      if (!psx) return { mn: 'cop2', ops: hx(cmd, 1) };
      const mn = GTE_CMD[w & 63];
      if (!mn || (w & 0x1c0) || (mn !== 'mvmva' && (w & 0x7e000))) return { mn: 'cop2', ops: hx(cmd, 1) };
      const fl = [];
      const plain = mn === 'nclip' || mn === 'avsz3' || mn === 'avsz4'; // no shift / saturation
      if (w & 0x80000 && !plain) fl.push('sf');
      if (w & 0x400 && !plain) fl.push('lm');
      if (mn === 'mvmva') fl.push(`${MVMVA_MX[(w >>> 17) & 3]} * ${MVMVA_V[(w >>> 15) & 3]} + ${MVMVA_CV[(w >>> 13) & 3]}`);
      return { mn, ops: fl.join(', ') };
    }
    if (rs === 8) return null; // bc2f / bc2t: no coprocessor condition on the boards covered
    if (w & 0x7ff) return null;
    const mn = { 0: 'mfc2', 2: 'cfc2', 4: 'mtc2', 6: 'ctc2', ...(psx ? {} : { 1: 'dmfc2', 5: 'dmtc2' }) }[rs];
    if (!mn) return null;
    const ctrl = rs === 2 || rs === 6;
    return { mn, ops: `${R[rt]}, ${psx ? (ctrl ? GTE_CTRL : GTE_DATA)[rd] : `$${rd}`}` };
  }

  function decode32(w, pc, data, off) {
    const op = w >>> 26;
    const rs = (w >>> 21) & 31;
    const rt = (w >>> 16) & 31;
    const imm = w & 0xffff;
    const br = () => (pc + 4 + (sx16(imm) << 2)) >>> 0;
    if (op === 0) return special(w, pc);
    if (op === 2 || op === 3) {
      const t = (((pc + 4) & 0xf0000000) | ((w & 0x3ffffff) << 2)) >>> 0;
      return { mn: op === 2 ? 'j' : 'jal', ops: addr(t), target: t, kind: op === 2 ? 'jump' : 'call' };
    }
    if (op === 1) {
      const e = REGIMM[rt];
      if (!e || e[2] > level) return null;
      if (e[1] === 't') return { mn: e[0], ops: `${R[rs]}, ${sh(sx16(imm))}` };
      const t = br();
      if (rt === 0x11 && rs === 0) return { mn: 'bal', ops: addr(t), target: t, kind: 'call' };
      return { mn: e[0], ops: `${R[rs]}, ${addr(t)}`, target: t, kind: e[1] === 'c' ? 'call' : 'branch' };
    }
    if ((op >= 4 && op <= 7) || (op >= 0x14 && op <= 0x17)) {
      if (op >= 0x14 && level < 2) return null;
      const likely = op >= 0x14 ? 'l' : '';
      const t = br();
      const base = op & 3;
      if (base >= 2) { // blez / bgtz: rt must be zero
        if (rt) return null;
        return { mn: `${base === 2 ? 'blez' : 'bgtz'}${likely}`, ops: `${R[rs]}, ${addr(t)}`, target: t, kind: 'branch' };
      }
      if (base === 0 && rs === 0 && rt === 0 && !likely) return { mn: 'b', ops: addr(t), target: t, kind: 'jump' };
      const name = base === 0 ? 'beq' : 'bne';
      if (rt === 0) return { mn: `${name}z${likely}`, ops: `${R[rs]}, ${addr(t)}`, target: t, kind: 'branch' };
      return { mn: `${name}${likely}`, ops: `${R[rs]}, ${R[rt]}, ${addr(t)}`, target: t, kind: 'branch' };
    }
    if (IMM[op]) {
      const [mn, signed, lv] = IMM[op];
      if (lv > level) return null;
      const v = signed ? sx16(imm) : imm;
      if (rs === 0 && (op === 0x09 || op === 0x0d)) return { mn: 'li', ops: `${R[rt]}, ${sh(v)}` };
      return { mn, ops: `${R[rt]}, ${R[rs]}, ${signed ? sh(v) : hx(v, 1)}` };
    }
    if (op === 0x0f) {
      if (rs) return null;
      const r = { mn: 'lui', ops: `${R[rt]}, ${hx(imm, 1)}` };
      const t = rt ? luiPair(data, off, rt, imm) : null;
      if (t !== null) Object.assign(r, { ops: `${r.ops} ; ${addr(t)}`, target: t >>> 0, kind: 'data' });
      return r;
    }
    if (MEM[op]) {
      const [mn, file, lv] = MEM[op];
      if (lv > level || (psx && file === 'f')) return null;
      const reg = file === 'r' ? R[rt] : file === 'f' ? F(rt) : psx ? GTE_DATA[rt] : `$${rt}`;
      return { mn, ops: `${reg}, ${sh(sx16(imm))}(${R[rs]})` };
    }
    if (op === 0x10) return cop0(w);
    if (op === 0x11) return psx ? null : cop1(w, pc);
    if (op === 0x12) return cop2(w);
    if (op === 0x13) return psx ? null : cop1x(w);
    if (op === 0x2f) return psx ? null : { mn: 'cache', ops: `${hx(rt, 1)}, ${sh(sx16(imm))}(${R[rs]})` };
    if (op === 0x33) return psx ? null : { mn: 'pref', ops: `${hx(rt, 1)}, ${sh(sx16(imm))}(${R[rs]})` };
    return null;
  }

  return function decode(data, off, pc) {
    if (off + 4 > data.length) return dataBytes(data, off, Math.max(0, data.length - off));
    const w = word(data, off);
    const r = decode32(w, pc >>> 0, data, off);
    return r ? { len: 4, ...r } : { ...dataBytes(data, off, 4, '.word'), ops: hx(w, 8) };
  };
}

const vectorsMips = () => [
  { name: 'Start of the data', rel: 0, insn: true },
  { name: 'Reset (0xBFC00000)', target: 0xbfc00000 },
];
const vectorsPsx = () => [
  { name: 'Start of the data', rel: 0, insn: true },
  { name: 'Reset (0xBFC00000)', target: 0xbfc00000 },
  { name: 'PS-X EXE entry (header +0x10)', rel: 0x10, size: 4 },
];

// every jump and branch has a delay slot (code flow analysis, D107); break / syscall / eret do not
const delayed = (r) => !!r.kind && r.kind !== 'data' && /^(j|b)/.test(r.mn) && r.mn !== 'break';
const common = { addrDigits: 8, addrMask: 0xffffffff, maxLen: 4, align: 4, avgLen: 4, word: 4, delayed };
export const MIPS = { id: 'mips', name: 'MIPS I-IV (little-endian)', ...common, endian: 'le', decode: make(), vectors: vectorsMips };
export const MIPS_BE = { id: 'mips-be', name: 'MIPS I-IV (big-endian)', ...common, endian: 'be', decode: make({ be: true }), vectors: vectorsMips };
export const MIPS_PSX = { id: 'mips-psx', name: 'MIPS R3000A (PlayStation, GTE)', ...common, endian: 'le', decode: make({ psx: true }), vectors: vectorsPsx };
export { written as mipsWritten, GTE_DATA, GTE_CTRL };
