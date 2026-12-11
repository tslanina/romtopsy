// Thumb-2 (T32, ARMv7-A with VFPv4 / NEON) disassembler (D72, step 6). UAL syntax as llvm-mc (thumbv7a):
// add.w r0, r1, #0x10; ldr.w r1, [r0, #0x4]; push.w {r4, lr}; it ne; addne r0, r1. The 16-bit set is the
// Thumb-1 decoder of arm.js plus the v6 / v7 additions (cbz, it, hints, extends, rev); 32-bit coprocessor
// encodings go through the A32 VFP / NEON decoder (arm-neon.js).
//
// IT blocks: the condition of an instruction inside an IT block is found by looking back up to 16 bytes for
// an IT instruction whose block reaches this instruction (instruction lengths simulated from there). In the
// block, the 16-bit flag-setting forms lose their "s" (adds -> addeq), as llvm prints them.

import { hx, dataBytes } from './format.js';
import { decodeT16, armShared } from './arm.js';
import { decodeVfp, decodeNeonData, decodeNeonLdSt } from './arm-neon.js';

const { R, CC, SHIFT, reglist, popcount, coprocessor, psrName, BARRIER, armVectors, common, rotr } = armShared;

const bits = (w, hi, lo) => (w >>> lo) & ((2 ** (hi - lo + 1)) - 1);
const bit = (w, n) => (w >>> n) & 1;
const u32 = (v) => v >>> 0;
const h1 = (v) => hx(v, 1);
const ins = (mn, ops = '', extra = {}) => ({ len: 4, mn, ops, ...extra });
const COND = ['eq', 'ne', 'hs', 'lo', 'mi', 'pl', 'vs', 'vc', 'hi', 'ls', 'ge', 'lt', 'gt', 'le', 'al', ''];

/** condition before the first "." of a mnemonic: add.w + eq -> addeq.w */
export function withCond(mn, c) {
  if (!c) return mn;
  const i = mn.indexOf('.');
  return i < 0 ? `${mn}${c}` : `${mn.slice(0, i)}${c}${mn.slice(i)}`;
}

/** ThumbExpandImm */
function thumbImm(i12) {
  if (!(i12 & 0xc00)) {
    const b = i12 & 0xff;
    switch ((i12 >> 8) & 3) {
      case 0: return b;
      case 1: return b ? u32((b << 16) | b) : null;
      case 2: return b ? u32((b << 24) | (b << 8)) : null;
      default: return b ? u32((b << 24) | (b << 16) | (b << 8) | b) : null;
    }
  }
  return rotr(0x80 | (i12 & 0x7f), (i12 >> 7) & 31);
}

const sh = (type, amount) => {
  if (type === 0 && amount === 0) return '';
  if (type === 3 && amount === 0) return ', rrx';
  return `, ${SHIFT[type]} #${amount === 0 ? 32 : amount}`;
};

// ---- data processing ----

const DP = { 0: 'and', 1: 'bic', 2: 'orr', 3: 'orn', 4: 'eor', 8: 'add', 10: 'adc', 11: 'sbc', 13: 'sub', 14: 'rsb' };
const WIDE_IMM = new Set(['add', 'sub', 'mov', 'cmp', 'cmn', 'rsb', 'mvn', 'tst', 'teq', 'adc', 'sbc', 'and', 'bic', 'orr', 'orn', 'eor']);

function dpModImm(w, c) {
  const op = bits(w, 24, 21);
  const s = bit(w, 20);
  const rn = bits(w, 19, 16);
  const rd = bits(w, 11, 8);
  const i12 = (bit(w, 26) << 11) | (bits(w, 14, 12) << 8) | bits(w, 7, 0);
  const v = thumbImm(i12);
  if (v === null) return null;
  const val = `#${h1(v)}`;
  const S = s ? 's' : '';
  if (rd === 15 && s) {
    const name = { 0: 'tst', 4: 'teq', 8: 'cmn', 13: 'cmp' }[op];
    if (name) return ins(withCond(`${name}.w`, c), `${R[rn]}, ${val}`);
  }
  if (op === 2 && rn === 15) return ins(withCond(`mov${S}.w`, c), `${R[rd]}, ${val}`);
  if (op === 3 && rn === 15) return ins(withCond(`mvn${S}`, c), `${R[rd]}, ${val}`);
  const name = DP[op];
  if (!name) return null;
  const wide = name === 'add' || name === 'sub' || name === 'rsb' ? '.w' : '';
  return ins(withCond(`${name}${S}${wide}`, c), `${R[rd]}, ${R[rn]}, ${val}`);
}

function dpPlainImm(w, c, pc) {
  const op = bits(w, 24, 20);
  const rn = bits(w, 19, 16);
  const rd = R[bits(w, 11, 8)];
  const imm12 = (bit(w, 26) << 11) | (bits(w, 14, 12) << 8) | bits(w, 7, 0);
  switch (op) {
    case 0: case 10: {
      if (rn === 15) { // ADR
        const base = (pc + 4) & ~3;
        const t = u32(op ? base - imm12 : base + imm12);
        return ins(withCond('adr.w', c), `${rd}, #${op ? '-' : ''}${h1(imm12)} @ ${hx(t, 8)}`, { target: t, kind: 'data' });
      }
      return ins(withCond(op ? 'subw' : 'addw', c), `${rd}, ${R[rn]}, #${h1(imm12)}`);
    }
    case 4: case 12: {
      const v = (rn << 12) | imm12;
      return ins(withCond(op === 4 ? 'movw' : 'movt', c), `${rd}, #${h1(v)}`);
    }
    case 16: case 18: case 24: case 26: { // SSAT / USAT (16)
      const shiftType = bit(w, 21);
      const imm5 = (bits(w, 14, 12) << 2) | bits(w, 7, 6);
      const sat = bits(w, 4, 0);
      const u = op >= 24;
      if (shiftType && !imm5) { // SSAT16 / USAT16
        if (bits(w, 5, 4)) return null;
        return ins(withCond(u ? 'usat16' : 'ssat16', c), `${rd}, #${u ? sat & 15 : (sat & 15) + 1}, ${R[rn]}`);
      }
      const shift = imm5 ? `, ${shiftType ? 'asr' : 'lsl'} #${imm5}` : '';
      return ins(withCond(u ? 'usat' : 'ssat', c), `${rd}, #${u ? sat : sat + 1}, ${R[rn]}${shift}`);
    }
    case 20: case 28: { // SBFX / UBFX
      const lsb = (bits(w, 14, 12) << 2) | bits(w, 7, 6);
      const width = bits(w, 4, 0) + 1;
      return ins(withCond(op === 20 ? 'sbfx' : 'ubfx', c), `${rd}, ${R[rn]}, #${lsb}, #${width}`);
    }
    case 22: { // BFI / BFC
      const lsb = (bits(w, 14, 12) << 2) | bits(w, 7, 6);
      const msb = bits(w, 4, 0);
      const width = msb - lsb + 1;
      if (rn === 15) return ins(withCond('bfc', c), `${rd}, #${lsb}, #${width}`);
      return ins(withCond('bfi', c), `${rd}, ${R[rn]}, #${lsb}, #${width}`);
    }
    default: return null;
  }
}

function dpShiftedReg(w, c) {
  const op = bits(w, 24, 21);
  const s = bit(w, 20);
  const rn = bits(w, 19, 16);
  const rd = bits(w, 11, 8);
  const rm = R[bits(w, 3, 0)];
  const type = bits(w, 5, 4);
  const amount = (bits(w, 14, 12) << 2) | bits(w, 7, 6);
  const S = s ? 's' : '';
  const shift = sh(type, amount);
  if (bit(w, 15) && op === 2) return null; // llvm checks bit 15 only in the ORR / MOV space
  if (rd === 15 && s) {
    const name = { 0: 'tst', 4: 'teq', 8: 'cmn', 13: 'cmp' }[op];
    if (name) return ins(withCond(`${name}.w`, c), `${R[rn]}, ${rm}${shift}`);
  }
  if (op === 2 && rn === 15) { // MOV (shifted register) -> shifts
    if (!type && !amount) return ins(withCond(`mov${S}.w`, c), `${R[rd]}, ${rm}`);
    if (type === 3 && !amount) return ins(withCond(`rrx${S}`, c), `${R[rd]}, ${rm}`);
    return ins(withCond(`${SHIFT[type]}${S}.w`, c), `${R[rd]}, ${rm}, #${amount || 32}`);
  }
  if (op === 3 && rn === 15) return ins(withCond(`mvn${S}.w`, c), `${R[rd]}, ${rm}${shift}`);
  if (op === 6) { // PKHBT / PKHTB
    if (s || (type & 1)) return null;
    const tb = type === 2;
    return ins(withCond(tb ? 'pkhtb' : 'pkhbt', c), `${R[rd]}, ${R[rn]}, ${rm}${amount || tb ? `, ${tb ? 'asr' : 'lsl'} #${amount || 32}` : ''}`);
  }
  const name = DP[op];
  if (!name) return null;
  const wide = name === 'orn' || name === 'rsb' ? '' : '.w'; // no 16-bit register forms
  return ins(withCond(`${name}${S}${wide}`, c), `${R[rd]}, ${R[rn]}, ${rm}${shift}`);
}

const EXTEND = ['sxtah', 'uxtah', 'sxtab16', 'uxtab16', 'sxtab', 'uxtab'];
const PARALLEL = { 0: 'add8', 1: 'add16', 2: 'asx', 4: 'sub8', 5: 'sub16', 6: 'sax' };
const PREFIX = [['s', 'q', 'sh'], ['u', 'uq', 'uh']];

function dpReg(w, c) {
  const op1 = bits(w, 23, 20);
  const rn = bits(w, 19, 16);
  const op2 = bits(w, 7, 4);
  const rd = R[bits(w, 11, 8)];
  const rm = R[bits(w, 3, 0)];
  if (bits(w, 15, 12) !== 15) return null;
  if (op1 < 8 && op2 === 0) { // shifts by register
    const s = op1 & 1 ? 's' : '';
    return ins(withCond(`${SHIFT[op1 >> 1]}${s}.w`, c), `${rd}, ${R[rn]}, ${rm}`);
  }
  if (op1 < 6 && (op2 & 8)) { // extends
    const rot = bits(w, 5, 4) * 8;
    const ror = rot ? `, ror #${rot}` : '';
    if (rn === 15) {
      const name = EXTEND[op1].replace('a', '');
      const wide = name === 'sxth' || name === 'uxth' || name === 'sxtb' || name === 'uxtb' ? '.w' : '';
      return ins(withCond(`${name}${wide}`, c), `${rd}, ${rm}${ror}`);
    }
    return ins(withCond(EXTEND[op1], c), `${rd}, ${R[rn]}, ${rm}${ror}`);
  }
  if (op1 & 8) {
    if (!(op2 & 8)) { // parallel add / subtract
      const p = PREFIX[(op2 >> 2) & 1][op2 & 3];
      const o = PARALLEL[op1 & 7];
      if (!p || !o) return null;
      return ins(withCond(`${p}${o}`, c), `${rd}, ${R[rn]}, ${rm}`);
    }
    if ((op2 & 0xc) !== 8 || (op1 & 0xc) !== 8) return null; // miscellaneous: op1 = 10xx
    const o = op2 & 3;
    switch (op1 & 3) {
      case 0: return ins(withCond(['qadd', 'qdadd', 'qsub', 'qdsub'][o], c), `${rd}, ${rm}, ${R[rn]}`);
      case 1: if (rn !== bits(w, 3, 0)) return null; return ins(withCond(['rev.w', 'rev16.w', 'rbit', 'revsh.w'][o], c), `${rd}, ${rm}`);
      case 2: return o ? null : ins(withCond('sel', c), `${rd}, ${R[rn]}, ${rm}`);
      case 3: if (o || rn !== bits(w, 3, 0)) return null; return ins(withCond('clz', c), `${rd}, ${rm}`);
      default: return null;
    }
  }
  return null;
}

const XY = ['bb', 'bt', 'tb', 'tt']; // N (bit 5), M (bit 4)

function multiply(w, c) {
  const op1 = bits(w, 22, 20);
  const op2 = bits(w, 5, 4);
  const rn = R[bits(w, 19, 16)];
  const ra = bits(w, 15, 12);
  const rd = R[bits(w, 11, 8)];
  const rm = R[bits(w, 3, 0)];
  if (bits(w, 7, 6)) return null;
  const acc = ra !== 15;
  const four = (a, b) => (acc ? ins(withCond(a, c), `${rd}, ${rn}, ${rm}, ${R[ra]}`) : ins(withCond(b, c), `${rd}, ${rn}, ${rm}`));
  switch (op1) {
    case 0:
      if (op2 === 0) return four('mla', 'mul');
      if (op2 === 1) return ins(withCond('mls', c), `${rd}, ${rn}, ${rm}, ${R[ra]}`);
      return null;
    case 1: return four(`smla${XY[op2]}`, `smul${XY[op2]}`);
    case 2: return op2 & 2 ? null : four(`smlad${op2 ? 'x' : ''}`, `smuad${op2 ? 'x' : ''}`);
    case 3: return op2 & 2 ? null : four(`smlaw${op2 ? 't' : 'b'}`, `smulw${op2 ? 't' : 'b'}`);
    case 4: return op2 & 2 ? null : four(`smlsd${op2 ? 'x' : ''}`, `smusd${op2 ? 'x' : ''}`);
    case 5: return op2 & 2 ? null : four(`smmla${op2 ? 'r' : ''}`, `smmul${op2 ? 'r' : ''}`);
    case 6: return op2 & 2 ? null : ins(withCond(`smmls${op2 ? 'r' : ''}`, c), `${rd}, ${rn}, ${rm}, ${R[ra]}`);
    case 7: return op2 ? null : four('usada8', 'usad8');
    default: return null;
  }
}

function longMultiply(w, c) {
  const op1 = bits(w, 22, 20);
  const op2 = bits(w, 7, 4);
  const rn = R[bits(w, 19, 16)];
  const lo = R[bits(w, 15, 12)];
  const hi = R[bits(w, 11, 8)];
  const rm = R[bits(w, 3, 0)];
  const four = (name) => ins(withCond(name, c), `${lo}, ${hi}, ${rn}, ${rm}`);
  switch (op1) {
    case 0: return op2 ? null : four('smull');
    case 1: return op2 === 15 && bits(w, 15, 12) === 15 ? ins(withCond('sdiv', c), `${hi}, ${rn}, ${rm}`) : null;
    case 2: return op2 ? null : four('umull');
    case 3: return op2 === 15 && bits(w, 15, 12) === 15 ? ins(withCond('udiv', c), `${hi}, ${rn}, ${rm}`) : null;
    case 4:
      if (op2 === 0) return four('smlal');
      if ((op2 & 0xc) === 8) return four(`smlal${XY[op2 & 3]}`);
      if ((op2 & 0xe) === 0xc) return four(`smlald${op2 & 1 ? 'x' : ''}`);
      return null;
    case 5: return (op2 & 0xe) === 0xc ? four(`smlsld${op2 & 1 ? 'x' : ''}`) : null;
    case 6:
      if (op2 === 0) return four('umlal');
      if (op2 === 6) return four('umaal');
      return null;
    default: return null;
  }
}

// ---- loads and stores ----

function memImm8(rn, puw, imm8) {
  const p = puw & 4;
  const u = puw & 2;
  const wb = puw & 1;
  const v = `#${u ? '' : '-'}${h1(imm8)}`;
  if (!p) return `[${R[rn]}], ${v}`;
  return `[${R[rn]}, ${v}]${wb ? '!' : ''}`;
}

/** single loads and stores (store single data item, load byte / halfword / word, memory hints) */
function loadStoreSingle(w, c, pc) {
  const size = bits(w, 22, 21);
  const l = bit(w, 20);
  const sign = bit(w, 24);
  const rn = bits(w, 19, 16);
  const rt = bits(w, 15, 12);
  const op2 = bits(w, 11, 6);
  if (size === 3) return null;
  const sz = ['b', 'h', ''][size];
  if (!l && sign) return null;
  // memory hints: byte loads with Rt = 15 in the literal / imm12 / negative imm8 / register forms (PLD / PLI);
  // halfword ones are PLDW (MP extension) or unallocated; pre / post-indexed and unprivileged forms load pc
  const hintForm = rn === 15 || bit(w, 23) || op2 === 0 || (op2 & 0x3c) === 0x30;
  if (l && rt === 15 && size === 1 && hintForm) return null;
  const hint = l && rt === 15 && size === 0 && hintForm;
  let name;
  if (!l) name = `str${sz}`;
  else name = `ldr${sign ? 's' : ''}${sz}`;
  if (l && sign && size === 2) return null;
  if (rn === 15) { // literal
    if (!l) return null;
    const u = bit(w, 23);
    const imm12 = bits(w, 11, 0);
    const t = u32(((pc + 4) & ~3) + (u ? imm12 : -imm12));
    if (hint) return ins(withCond(sign ? 'pli' : 'pld', c), `[pc, #${u ? '' : '-'}${h1(imm12)}] @ ${hx(t, 8)}`, { target: t, kind: 'data' });
    return ins(withCond(`${name}.w`, c), `${R[rt]}, [pc, #${u ? '' : '-'}${h1(imm12)}] @ ${hx(t, 8)}`, { target: t, kind: 'data' });
  }
  if (bit(w, 23)) { // imm12
    const imm12 = bits(w, 11, 0);
    const addr = imm12 ? `[${R[rn]}, #${h1(imm12)}]` : `[${R[rn]}]`;
    if (hint) return ins(withCond(sign ? 'pli' : 'pld', c), addr);
    return ins(withCond(`${name}.w`, c), `${R[rt]}, ${addr}`);
  }
  if (op2 === 0) { // register
    const rm = R[bits(w, 3, 0)];
    const amount = bits(w, 5, 4);
    const addr = `[${R[rn]}, ${rm}${amount ? `, lsl #${amount}` : ''}]`;
    if (hint) return ins(withCond(sign ? 'pli' : 'pld', c), addr);
    return ins(withCond(`${name}.w`, c), `${R[rt]}, ${addr}`);
  }
  if (!(op2 & 0x20)) return null;
  const puw = bits(w, 10, 8);
  const imm8 = bits(w, 7, 0);
  if (puw === 6) { // unprivileged
    return hint ? null : ins(withCond(`${name}t`, c), `${R[rt]}, [${R[rn]}${imm8 ? `, #${h1(imm8)}` : ''}]`);
  }
  if (puw === 4) { // negative offset
    const addr = `[${R[rn]}, #-${h1(imm8)}]`;
    if (hint) return ins(withCond(sign ? 'pli' : 'pld', c), addr);
    return ins(withCond(name, c), `${R[rt]}, ${addr}`);
  }
  if (!(puw & 1)) return null;
  if (hint) return null;
  // push / pop of one register
  if (rn === 13 && rt !== 13 && l && !sign && size === 2 && puw === 3 && imm8 === 4) return ins(withCond('pop.w', c), `{${R[rt]}}`, rt === 15 ? { kind: 'return' } : {});
  if (rn === 13 && !l && size === 2 && puw === 5 && imm8 === 4) return ins(withCond('push.w', c), `{${R[rt]}}`);
  return ins(withCond(name, c), `${R[rt]}, ${memImm8(rn, puw, imm8)}`, l && rt === 15 ? { kind: 'jump' } : {});
}

function loadStoreMultiple(w, c) {
  const op = bits(w, 24, 23);
  const wb = bit(w, 21);
  const l = bit(w, 20);
  const rn = bits(w, 19, 16);
  const list = bits(w, 15, 0);
  if (op === 0 || op === 3) { // SRS / RFE
    if (!l) {
      if (bits(w, 19, 16) !== 13 || bits(w, 15, 5) !== 0x6e0) return null;
      return ins(withCond(op === 0 ? 'srsdb' : 'srsia', c), `sp${wb ? '!' : ''}, #${h1(bits(w, 4, 0))}`);
    }
    if (bits(w, 15, 0) !== 0xc000) return null;
    return ins(withCond(op === 0 ? 'rfedb' : 'rfeia', c), `${R[rn]}${wb ? '!' : ''}`, { kind: 'return' });
  }
  if (!l && (list & 0xa000)) return null; // stores: no sp / pc (llvm accepts both in loads)
  const flow = l && (list & 0x8000) ? { kind: 'return' } : {};
  if (rn === 13 && wb) {
    if (op === 1 && l) return ins(withCond('pop.w', c), reglist(list), flow);
    if (op === 2 && !l) return ins(withCond('push.w', c), reglist(list));
  }
  const name = op === 1 ? (l ? 'ldm.w' : 'stm.w') : (l ? 'ldmdb' : 'stmdb');
  return ins(withCond(name, c), `${R[rn]}${wb ? '!' : ''}, ${reglist(list)}`, flow);
}

function dualExclusive(w, c, pc) {
  const op1 = bits(w, 24, 23);
  const op2 = bits(w, 21, 20);
  const op3 = bits(w, 7, 4);
  const rn = bits(w, 19, 16);
  const rt = R[bits(w, 15, 12)];
  const rt2 = bits(w, 11, 8);
  const imm8 = bits(w, 7, 0);
  if (op1 === 0 && op2 === 0) return ins(withCond('strex', c), `${R[rt2]}, ${rt}, [${R[rn]}${imm8 ? `, #${h1(imm8 * 4)}` : ''}]`);
  if (op1 === 0 && op2 === 1) return rt2 === 15 ? ins(withCond('ldrex', c), `${rt}, [${R[rn]}${imm8 ? `, #${h1(imm8 * 4)}` : ''}]`) : null;
  if ((op1 & 2) || (op2 & 2)) { // LDRD / STRD (immediate)
    const p = bit(w, 24);
    const u = bit(w, 23);
    const wb = bit(w, 21);
    const l = bit(w, 20);
    if (!p && !wb) return null;
    const v = imm8 * 4;
    const name = l ? 'ldrd' : 'strd';
    if (rn === 15 && l && p && !wb) {
      const t = u32(((pc + 4) & ~3) + (u ? v : -v));
      return ins(withCond(name, c), `${rt}, ${R[rt2]}, [pc, #${u ? '' : '-'}${h1(v)}] @ ${hx(t, 8)}`, { target: t, kind: 'data' });
    }
    const off = `#${u ? '' : '-'}${h1(v)}`;
    const addr = p ? `[${R[rn]}${v || !u || wb ? `, ${off}` : ''}]${wb ? '!' : ''}` : `[${R[rn]}], ${off}`;
    return ins(withCond(name, c), `${rt}, ${R[rt2]}, ${addr}`);
  }
  if (op1 === 1 && op2 === 0) { // STREXB / H / D
    const rd = R[bits(w, 3, 0)];
    if (op3 === 4) return rt2 === 15 ? ins(withCond('strexb', c), `${rd}, ${rt}, [${R[rn]}]`) : null;
    if (op3 === 5) return rt2 === 15 ? ins(withCond('strexh', c), `${rd}, ${rt}, [${R[rn]}]`) : null;
    if (op3 === 7) return ins(withCond('strexd', c), `${rd}, ${rt}, ${R[rt2]}, [${R[rn]}]`);
    return null;
  }
  if (op1 === 1 && op2 === 1) {
    if (op3 === 0 || op3 === 1) { // TBB / TBH
      if (bits(w, 15, 8) !== 0xf0) return null;
      const rm = R[bits(w, 3, 0)];
      return ins(withCond(op3 ? 'tbh' : 'tbb', c), op3 ? `[${R[rn]}, ${rm}, lsl #1]` : `[${R[rn]}, ${rm}]`, { kind: 'jump' });
    }
    if (bits(w, 3, 0) !== 15) return null;
    if (op3 === 4) return rt2 === 15 ? ins(withCond('ldrexb', c), `${rt}, [${R[rn]}]`) : null;
    if (op3 === 5) return rt2 === 15 ? ins(withCond('ldrexh', c), `${rt}, [${R[rn]}]`) : null;
    if (op3 === 7) return ins(withCond('ldrexd', c), `${rt}, ${R[rt2]}, [${R[rn]}]`);
  }
  return null;
}

// ---- branches and miscellaneous control ----

function branchMisc(w, c, pc, inIT) {
  const op = bits(w, 26, 20);
  const op1 = bits(w, 14, 12);
  const s = bit(w, 26);
  const j1 = bit(w, 13);
  const j2 = bit(w, 11);
  if (op1 & 5) { // B.W (T4), BL, BLX
    const i1 = 1 - (j1 ^ s);
    const i2 = 1 - (j2 ^ s);
    const off = ((((s << 23) | (i1 << 22) | (i2 << 21) | (bits(w, 25, 16) << 11) | bits(w, 10, 0)) << 8) >> 7);
    if (op1 & 4) {
      if (!(op1 & 1)) { // BLX: to ARM
        if (w & 1) return null;
        const t = u32(((pc + 4) & ~3) + off);
        return ins(withCond('blx', c), hx(t, 8), { target: t, kind: 'call', switchTo: 'arm' });
      }
      const t = u32(pc + 4 + off);
      return ins(withCond('bl', c), hx(t, 8), { target: t, kind: 'call' });
    }
    const t = u32(pc + 4 + off);
    return ins(withCond('b.w', c), hx(t, 8), { target: t, kind: c ? 'branch' : 'jump' });
  }
  if ((op & 0x38) !== 0x38) { // B<cond>.W (T3)
    if (inIT) return null;
    const cond = bits(w, 25, 22);
    const off = ((((s << 19) | (j2 << 18) | (j1 << 17) | (bits(w, 21, 16) << 11) | bits(w, 10, 0)) << 12) >> 11);
    const t = u32(pc + 4 + off);
    return ins(`b${COND[cond]}.w`, hx(t, 8), { target: t, kind: 'branch' });
  }
  if (op1 === 2 && op === 0x7f) return ins(withCond('udf.w', c), `#${h1((bits(w, 19, 16) << 12) | bits(w, 11, 0))}`, { kind: 'stop' });
  if (op1 & 2) return null;
  switch (op) {
    case 0x38: case 0x39: { // MSR (register)
      const r = bit(w, 20);
      const mask = bits(w, 11, 8);
      if (bits(w, 7, 0) || !mask || (bit(w, 13))) return null;
      return ins(withCond('msr', c), `${psrName(r, mask)}, ${R[bits(w, 19, 16)]}`);
    }
    case 0x3a: { // hints, CPS
      const o1 = bits(w, 10, 8);
      const o2 = bits(w, 7, 0);
      if (o1 === 0) {
        const name = ['nop.w', 'yield.w', 'wfe.w', 'wfi.w', 'sev.w'][o2];
        if (name) return ins(withCond(name, c));
        if ((o2 & 0xf0) === 0xf0) return ins(withCond('dbg', c), `#${h1(o2 & 15)}`);
        return ins(withCond('hint.w', c), `#${h1(o2)}`);
      }
      // CPS
      const imod = bits(w, 10, 9);
      const m = bit(w, 8);
      const flags = `${bit(w, 7) ? 'a' : ''}${bit(w, 6) ? 'i' : ''}${bit(w, 5) ? 'f' : ''}`;
      const mode = bits(w, 4, 0);
      if (imod === 2 || imod === 3) {
        if (!flags) return null;
        return ins(`cps${imod === 2 ? 'ie' : 'id'}.w`, m ? `${flags}, #${h1(mode)}` : flags);
      }
      if (imod === 0 && m && !flags) return ins('cps', `#${h1(mode)}`);
      return null;
    }
    case 0x3b: { // misc control
      const o = bits(w, 7, 4);
      const opt = bits(w, 3, 0);
      if (o === 2) return ins(withCond('clrex', c));
      if (o === 4 || o === 5) return ins(withCond(o === 4 ? 'dsb' : 'dmb', c), BARRIER[opt] ?? `#${h1(opt)}`);
      if (o === 6) return ins(withCond('isb', c), opt === 15 ? 'sy' : `#${h1(opt)}`);
      return null;
    }
    case 0x3c: return ins(withCond('bxj', c), R[bits(w, 19, 16)], { kind: 'jump' });
    case 0x3d: { // SUBS PC, LR, #imm8 / ERET
      const v = bits(w, 7, 0);
      if (bits(w, 19, 16) !== 14) return null;
      return v ? ins(withCond('subs', c), `pc, lr, #${h1(v)}`, { kind: 'return' }) : ins(withCond('eret', c), '', { kind: 'return' });
    }
    case 0x3e: case 0x3f: { // MRS
      return ins(withCond('mrs', c), `${R[bits(w, 11, 8)]}, ${bit(w, 20) ? 'spsr' : 'apsr'}`);
    }
    case 0x7f: return null;
    default:
      if (op === 0x7f) return null;
      if ((op & 0x7f) === 0x7f) return null;
      return null;
  }
}

// ---- coprocessor, VFP, NEON ----

function coproc(w, c, pc) {
  const hi = w >>> 28;
  if (u32(w & 0xef000000) === 0xef000000) return decodeNeonData(u32(0xf2000000 | (bit(w, 28) << 24) | (w & 0x00ffffff)));
  if (bits(w, 11, 9) === 5 && hi === 14) return decodeVfp(u32((w & 0x0fffffff) | 0xe0000000), c, pc - 4);
  // coprocessors 10 / 11 in the 1111 space: only the LDC2L / STC2L option form (as llvm)
  if (bits(w, 11, 9) === 5 && !(bits(w, 27, 25) === 6 && !bit(w, 24) && bit(w, 23) && bit(w, 22) && !bit(w, 21))) return null;
  const r = coprocessor(u32((w & 0x0fffffff) | (hi === 15 ? 0xf0000000 : 0xe0000000)), hi === 15 ? '' : c, hi === 15);
  return r && r.mn.startsWith('svc') ? null : r;
}

// ---- top level ----

/** 32-bit Thumb instruction (hw1 << 16 | hw2); c = condition suffix from an IT block */
export function decodeT32(w, pc, c = '', inIT = false) {
  const op1 = bits(w, 28, 27);
  const op2 = bits(w, 26, 20);
  const op = bit(w, 15);
  if (op1 === 1) {
    if ((op2 & 0x64) === 0) return loadStoreMultiple(w, c);
    if ((op2 & 0x64) === 4) return dualExclusive(w, c, pc);
    if ((op2 & 0x60) === 0x20) return dpShiftedReg(w, c);
    return coproc(w, c, pc);
  }
  if (op1 === 2) {
    if (op) return branchMisc(w, c, pc, inIT);
    return op2 & 0x20 ? dpPlainImm(w, c, pc) : dpModImm(w, c);
  }
  // op1 = 3
  if ((op2 & 0x60) === 0) {
    if (!(op2 & 1)) { // 000xxx0 store single, 001xxx0 NEON element / structure
      if (op2 & 0x10) return decodeNeonLdSt(u32(0xf4000000 | (w & 0x00ffffff)));
      return loadStoreSingle(w, c, pc);
    }
    return (op2 & 7) === 7 ? null : loadStoreSingle(w, c, pc); // loads byte / halfword / word
  }
  if ((op2 & 0x70) === 0x20) return dpReg(w, c);
  if ((op2 & 0x78) === 0x30) return multiply(w, c);
  if ((op2 & 0x78) === 0x38) return longMultiply(w, c);
  if (op2 & 0x40) return coproc(w, c, pc);
  return null;
}

const insT = (mn, ops = '', extra = {}) => ({ len: 2, mn, ops, ...extra });
const FLAG_FORMS = new Set(['adds', 'subs', 'movs', 'ands', 'eors', 'lsls', 'lsrs', 'asrs', 'adcs', 'sbcs', 'rors', 'rsbs', 'orrs', 'muls', 'bics', 'mvns']);

/** IT instruction text: it, itt, ite, ... */
function itText(h) {
  const first = bits(h, 7, 4);
  const mask = bits(h, 3, 0);
  if (first === 15 || (first === 14 && popcount(mask) !== 1)) return null;
  let s = '';
  for (let k = 3; k > 0 && (mask & ((1 << k) - 1)); k--) s += ((mask >> k) & 1) === (first & 1) ? 't' : 'e';
  return insT(`it${s}`, COND[first]);
}

/** 16-bit Thumb (ARMv7): the v5T decoder plus CBZ / CBNZ, IT, hints, extends, REV */
export function decodeT16v7(h, pc, c = '') {
  const top = h >>> 8;
  if ((top & 0xf5) === 0xb1) { // CBZ / CBNZ (not in an IT block)
    if (c) return null;
    const t = u32(pc + 4 + ((bit(h, 9) << 6) | (bits(h, 7, 3) << 1)));
    return insT(bit(h, 11) ? 'cbnz' : 'cbz', `${R[bits(h, 2, 0)]}, ${hx(t, 8)}`, { target: t, kind: 'branch' });
  }
  if (top === 0xbf) {
    if (h & 15) return c ? null : itText(h);
    const hint = bits(h, 7, 4);
    const name = ['nop', 'yield', 'wfe', 'wfi', 'sev'][hint];
    return insT(withCond(name ?? 'hint', c), name ? '' : `#${h1(hint)}`);
  }
  if (top === 0xb2) return insT(withCond(['sxth', 'sxtb', 'uxth', 'uxtb'][bits(h, 7, 6)], c), `${R[bits(h, 2, 0)]}, ${R[bits(h, 5, 3)]}`);
  if (top === 0xba) {
    const name = ['rev', 'rev16', null, 'revsh'][bits(h, 7, 6)];
    return name ? insT(withCond(name, c), `${R[bits(h, 2, 0)]}, ${R[bits(h, 5, 3)]}`) : null;
  }
  if (h === 0xdefe) return insT('trap', '', { kind: 'stop' });
  if (h === 0xdef9) return insT('__brkdiv0', '', { kind: 'stop' }); // Windows on ARM: division by zero
  if (h >>> 11 >= 0x1d) return null;
  const r = decodeT16(h, pc, undefined);
  if (!r || !c) return r;
  // in an IT block: conditional, flag-setting forms without "s"
  if (/^b[a-z]*$/.test(r.mn) && r.mn !== 'bx' && r.mn !== 'blx' && r.mn !== 'bkpt' && r.mn !== 'bic' && r.mn !== 'bics') {
    if (r.mn !== 'b') return null; // conditional B inside IT
  }
  if (r.mn === 'cpsie' || r.mn === 'cpsid' || r.mn === 'setend') return null;
  const mn = FLAG_FORMS.has(r.mn) ? r.mn.slice(0, -1) : r.mn;
  return { ...r, mn: withCond(mn, c) };
}

/** condition of the instruction at `off` from an IT block before it ('' if none) */
function itCond(half, off, start) {
  for (let p = off - 2; p >= Math.max(start, off - 16); p -= 2) {
    const h = half(p);
    if ((h & 0xff00) !== 0xbf00 || !(h & 15)) continue;
    const first = bits(h, 7, 4);
    if (first === 15) continue;
    const mask = h & 15;
    const count = 4 - (31 - Math.clz32(mask & -mask));
    let pos = p + 2;
    for (let k = 0; k < count; k++) {
      if (pos === off) {
        const cond = k === 0 ? first : (first & 0xe) | ((mask >> (4 - k)) & 1);
        return COND[cond] || 'al';
      }
      if (pos > off) break;
      pos += half(pos) >>> 11 >= 0x1d ? 4 : 2;
    }
  }
  return '';
}

function makeT32(be) {
  return function decodeThumb2(data, off, pc) {
    if (off + 2 > data.length) return dataBytes(data, off, data.length - off);
    const half = (o) => (be ? (data[o] << 8) | data[o + 1] : data[o] | (data[o + 1] << 8));
    const h = half(off);
    const c = itCond(half, off, 0);
    const cond = c === 'al' ? '' : c;
    if (h >>> 11 >= 0x1d) {
      if (off + 4 > data.length) return dataBytes(data, off, data.length - off);
      const w = u32((h << 16) | half(off + 2));
      const r = decodeT32(w, pc, cond, !!c);
      if (r) return r;
      return { ...dataBytes(data, off, 4, '.inst.w'), ops: hx(w, 8) };
    }
    const r = decodeT16v7(h, pc, cond);
    if (r) return r;
    return { ...dataBytes(data, off, 2, '.inst.n'), ops: hx(h, 4) };
  };
}

export const THUMB2 = { id: 'thumb2', name: 'ARM Thumb-2 (T32)', ...common, maxLen: 4, align: 2, avgLen: 3, word: 2, endian: 'le', decode: makeT32(false), modes: { arm: 'arm' } };
export const THUMB2_BE = { id: 'thumb2-be', name: 'ARM Thumb-2 (T32), big-endian', ...common, maxLen: 4, align: 2, avgLen: 3, word: 2, endian: 'be', decode: makeT32(true), modes: { arm: 'arm-be' } };
void armVectors;
