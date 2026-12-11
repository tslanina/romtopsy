// VFP (VFPv4) and Advanced SIMD (NEON, ARMv7) in their A32 form (D72, step 6); T32 encodings are mapped to it
// by arm.js. Syntax as llvm-mc: vadd.f32 s0, s1, s2; vaddeq.f64; vld1.8 {d0, d1}, [r0:128]!; vmov.f32 s0,
// #1.000000e+00. The condition goes between the mnemonic and the data type (UAL).

import { hx } from './format.js';

const R = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12', 'sp', 'lr', 'pc'];
const bits = (w, hi, lo) => (w >>> lo) & ((2 ** (hi - lo + 1)) - 1);
const bit = (w, n) => (w >>> n) & 1;
const ins = (mn, ops = '', extra = {}) => ({ len: 4, mn, ops, ...extra });
const h = (v) => hx(v, 1);

// register fields: single = Vx:X, double = X:Vx
const sReg = (v, x) => `s${(v << 1) | x}`;
const dReg = (v, x) => `d${(x << 4) | v}`;
const vD = (w) => (bit(w, 22) << 4) | bits(w, 15, 12);
const vN = (w) => (bit(w, 7) << 4) | bits(w, 19, 16);
const vM = (w) => (bit(w, 5) << 4) | bits(w, 3, 0);

/** "%e" as C prints it: 1.000000e+00 */
export function fmtE(v) {
  const [m, e] = v.toExponential(6).split('e');
  const n = Number(e);
  return `${m}e${n < 0 ? '-' : '+'}${String(Math.abs(n)).padStart(2, '0')}`;
}

/** VFPExpandImm (8-bit) as a Number */
function vfpImm(imm8) {
  const sign = imm8 & 0x80 ? -1 : 1;
  const exp = (((imm8 >> 4) & 7) ^ 4) - 3;
  return sign * ((16 + (imm8 & 15)) / 16) * 2 ** exp;
}

const regList = (first, count, single) => {
  const limit = 32;
  const out = [];
  for (let k = 0; k < count && first + k < limit; k++) out.push(`${single ? 's' : 'd'}${first + k}`);
  return `{${out.join(', ')}}`;
};

// ---- VFP ----

/** Extension register load / store and 64-bit transfers (coprocessor 10 / 11, bits 27-25 = 110). */
function vfpLoadStore(w, c, pc) {
  const op = bits(w, 24, 20);
  const dbl = bit(w, 8);
  const rn = bits(w, 19, 16);
  const imm8 = bits(w, 7, 0);
  if ((op & 0x1e) === 0x04) { // 64-bit transfers: VMOV two core registers
    if ((bits(w, 7, 4) & 0xd) !== 1) return null;
    const rt = R[bits(w, 15, 12)];
    const rt2 = R[rn];
    const toCore = bit(w, 20);
    if (!dbl) {
      const m = (bits(w, 3, 0) << 1) | bit(w, 5);
      if (m === 31) return null;
      const regs = `s${m}, s${m + 1}`;
      return toCore ? ins(`vmov${c}`, `${rt}, ${rt2}, ${regs}`) : ins(`vmov${c}`, `${regs}, ${rt}, ${rt2}`);
    }
    const d = `d${(bit(w, 5) << 4) | bits(w, 3, 0)}`;
    return toCore ? ins(`vmov${c}`, `${rt}, ${rt2}, ${d}`) : ins(`vmov${c}`, `${d}, ${rt}, ${rt2}`);
  }
  if ((op & 0x1a) === 0) return null;
  const p = bit(w, 24);
  const u = bit(w, 23);
  const wb = bit(w, 21);
  const l = bit(w, 20);
  const first = dbl ? dReg(bits(w, 15, 12), bit(w, 22)) : sReg(bits(w, 15, 12), bit(w, 22));
  if (p && !wb) { // VLDR / VSTR
    const off = imm8 * 4;
    const addr = off || !u ? `[${R[rn]}, #${u ? '' : '-'}${h(off)}]` : `[${R[rn]}]`;
    if (rn === 15 && l) {
      const t = (((pc + 8) & ~3) + (u ? off : -off)) >>> 0;
      return ins(`vldr${c}`, `${first}, ${addr} @ ${hx(t, 8)}`, { target: t, kind: 'data' });
    }
    return ins(`${l ? 'vldr' : 'vstr'}${c}`, `${first}, ${addr}`);
  }
  if (p === u) return null; // P = U: undefined (with W = 1)
  if (!p && !u) return null;
  const n = Number(first.slice(1));
  const fx = dbl && (imm8 & 1); // FLDMX / FSTMX (d0-d15 only)
  if (fx && bit(w, 22)) return null;
  const count = Math.max(1, dbl ? imm8 >> 1 : imm8); // llvm shows one register for an empty list
  const list = regList(n, count, !dbl);
  const mode = p ? 'db' : 'ia';
  if (rn === 13 && wb && !fx) {
    if (l && !p) return ins(`vpop${c}`, list);
    if (!l && p) return ins(`vpush${c}`, list);
  }
  const name = fx ? `f${l ? 'ldm' : 'stm'}${mode}x${c}` : `${l ? 'vldm' : 'vstm'}${mode}${c}`;
  return ins(name, `${R[rn]}${wb ? '!' : ''}, ${list}`);
}

const VFP_SYS = { 0: 'fpsid', 1: 'fpscr', 6: 'mvfr1', 7: 'mvfr0', 8: 'fpexc', 9: 'fpinst', 10: 'fpinst2' };

/** 8, 16 and 32-bit transfers between core and extension registers (bits 27-24 = 1110, bit 4 = 1). */
function vfpTransfer(w, c) {
  const l = bit(w, 20);
  const cc = bit(w, 8);
  const a = bits(w, 23, 21);
  const rt = R[bits(w, 15, 12)];
  if (bits(w, 3, 0) && !(cc && !l && (a & 4))) {
    // the low bits are (0) in most forms
  }
  if (!cc) {
    if (a === 0) {
      if (bits(w, 6, 5) || bits(w, 3, 0)) return null;
      const s = sReg(bits(w, 19, 16), bit(w, 7));
      return l ? ins(`vmov${c}`, `${rt}, ${s}`) : ins(`vmov${c}`, `${s}, ${rt}`);
    }
    if (a === 7) { // VMSR / VMRS (llvm ignores bits 7-5 and 3-0)
      const reg = VFP_SYS[bits(w, 19, 16)];
      if (!reg) return null;
      if (l) return ins(`vmrs${c}`, `${bits(w, 15, 12) === 15 ? (reg === 'fpscr' ? 'APSR_nzcv' : null) ?? rt : rt}, ${reg}`);
      if (reg.startsWith('mvfr')) return null;
      return ins(`vmsr${c}`, `${reg}, ${rt}`);
    }
    return null;
  }
  const d = dReg(bits(w, 19, 16), bit(w, 7));
  if (!l) {
    if (a & 4) { // VDUP (core register)
      if (bit(w, 6) || bits(w, 3, 0)) return null;
      const be = (bit(w, 22) << 1) | bit(w, 5);
      if (be === 3) return null;
      const size = [32, 16, 8][be];
      const q = bit(w, 21);
      if (q && (bits(w, 19, 16) & 1)) return null;
      const reg = q ? `q${((bit(w, 7) << 4) | bits(w, 19, 16)) >> 1}` : d;
      return ins(`vdup${c}.${size}`, `${reg}, ${rt}`);
    }
    if (bits(w, 3, 0)) return null;
    const opc = (bits(w, 22, 21) << 2) | bits(w, 6, 5);
    if (opc & 8) return ins(`vmov${c}.8`, `${d}[${opc & 7}], ${rt}`);
    if (opc & 1) return ins(`vmov${c}.16`, `${d}[${opc >> 1 & 3}], ${rt}`);
    if (!(opc & 2)) return ins(`vmov${c}.32`, `${d}[${opc >> 2}], ${rt}`);
    return null;
  }
  if (bits(w, 3, 0)) return null;
  const u = bit(w, 23);
  const opc = (bits(w, 22, 21) << 2) | bits(w, 6, 5);
  if (opc & 8) return ins(`vmov${c}.${u ? 'u' : 's'}8`, `${rt}, ${d}[${opc & 7}]`);
  if (opc & 1) return ins(`vmov${c}.${u ? 'u' : 's'}16`, `${rt}, ${d}[${opc >> 1 & 3}]`);
  if (!(opc & 2) && !u) return ins(`vmov${c}.32`, `${rt}, ${d}[${opc >> 2}]`);
  return null;
}

/** VFP data processing (bits 27-24 = 1110, bit 4 = 0). */
function vfpData(w, c) {
  const dbl = bit(w, 8);
  const t = dbl ? 'f64' : 'f32';
  const reg = (v, x) => (dbl ? dReg(v, x) : sReg(v, x));
  const d = reg(bits(w, 15, 12), bit(w, 22));
  const n = reg(bits(w, 19, 16), bit(w, 7));
  const m = reg(bits(w, 3, 0), bit(w, 5));
  const opc1 = (bit(w, 23) << 2) | bits(w, 21, 20);
  const op = bit(w, 6);
  const three = (name) => ins(`${name}${c}.${t}`, `${d}, ${n}, ${m}`);
  switch (opc1) {
    case 0: return three(op ? 'vmls' : 'vmla');
    case 1: return three(op ? 'vnmla' : 'vnmls');
    case 2: return three(op ? 'vnmul' : 'vmul');
    case 3: return three(op ? 'vsub' : 'vadd');
    case 4: return op ? null : three('vdiv');
    case 5: return three(op ? 'vfnma' : 'vfnms');
    case 6: return three(op ? 'vfms' : 'vfma');
    default: break;
  }
  const opc2 = bits(w, 19, 16);
  const opc3 = bits(w, 7, 6);
  if (!(opc3 & 1)) { // VMOV immediate
    if (bits(w, 7, 4)) return null;
    return ins(`vmov${c}.${t}`, `${d}, #${fmtE(vfpImm((opc2 << 4) | bits(w, 3, 0)))}`);
  }
  const single = (v, x) => sReg(v, x);
  const mS = single(bits(w, 3, 0), bit(w, 5));
  const dS = single(bits(w, 15, 12), bit(w, 22));
  switch (opc2) {
    case 0: return ins(`${opc3 === 1 ? 'vmov' : 'vabs'}${c}.${t}`, `${d}, ${m}`);
    case 1: return ins(`${opc3 === 1 ? 'vneg' : 'vsqrt'}${c}.${t}`, `${d}, ${m}`);
    case 2: case 3: { // VCVTB / VCVTT (half precision)
      if (dbl) return null;
      const name = `${bit(w, 7) ? 'vcvtt' : 'vcvtb'}${c}.${opc2 === 2 ? 'f32.f16' : 'f16.f32'}`;
      return ins(name, `${dS}, ${mS}`);
    }
    case 4: return ins(`${bit(w, 7) ? 'vcmpe' : 'vcmp'}${c}.${t}`, `${d}, ${m}`);
    case 5: if (bits(w, 3, 0) || bit(w, 5)) return null; return ins(`${bit(w, 7) ? 'vcmpe' : 'vcmp'}${c}.${t}`, `${d}, #0`);
    case 7: { // VCVT between double and single
      if (opc3 !== 3) return null;
      return dbl ? ins(`vcvt${c}.f32.f64`, `${dS}, ${m}`) : ins(`vcvt${c}.f64.f32`, `${dReg(bits(w, 15, 12), bit(w, 22))}, ${mS}`);
    }
    case 8: return ins(`vcvt${c}.${t}.${bit(w, 7) ? 's' : 'u'}32`, `${d}, ${mS}`);
    case 10: case 11: case 14: case 15: { // VCVT fixed point
      const toFixed = bit(w, 18);
      const u = bit(w, 16);
      const sx = bit(w, 7);
      const size = sx ? 32 : 16;
      const imm = size - ((bits(w, 3, 0) << 1) | bit(w, 5)); // may be negative for 16 bits: llvm shows it unsigned
      const fx = `${u ? 'u' : 's'}${size}`;
      return ins(`vcvt${c}.${toFixed ? `${fx}.${t}` : `${t}.${fx}`}`, `${d}, ${d}, #${h(imm)}`);
    }
    case 12: case 13: {
      const name = `${bit(w, 7) ? 'vcvt' : 'vcvtr'}${c}.${opc2 === 13 ? 's' : 'u'}32.${t}`;
      return ins(name, `${dS}, ${m}`);
    }
    default: return null;
  }
}

/** VFP in the conditional coprocessor 10 / 11 space; null when not VFP. */
export function decodeVfp(w, c, pc) {
  if (bits(w, 11, 9) !== 5) return null;
  const op1 = bits(w, 27, 24);
  if ((op1 & 0xe) === 0xc) return vfpLoadStore(w, c, pc);
  if (op1 === 0xe) return bit(w, 4) ? vfpTransfer(w, c) : vfpData(w, c);
  return null;
}

// ---- Advanced SIMD data processing ----

const Dq = (n, q) => (q ? (n & 1 ? null : `q${n >> 1}`) : `d${n}`);
const SU = (u) => (u ? 'u' : 's');

/** three registers of the same length */
function threeSame(w, u, q) {
  const a = bits(w, 11, 8);
  const b = bit(w, 4);
  const size = bits(w, 21, 20);
  const d = Dq(vD(w), q);
  const n = Dq(vN(w), q);
  const m = Dq(vM(w), q);
  if (!d || !n || !m) return null;
  const es = 8 << size;
  const ops = `${d}, ${n}, ${m}`;
  const rev = `${d}, ${m}, ${n}`; // shifts by register: Vd, Vm, Vn
  const fp = !bit(w, 20) ? 'f32' : null; // FP forms: sz = bit 20 must be 0
  const fop = bit(w, 21); // FP: op bit
  switch (a) {
    case 0: return size === 3 && !b ? null : ins(`${b ? 'vqadd' : 'vhadd'}.${SU(u)}${es}`, ops);
    case 1:
      if (!b) return size === 3 ? null : ins(`vrhadd.${SU(u)}${es}`, ops);
      if (!u) {
        if (size === 2 && vN(w) === vM(w)) return ins('vorr', ops); // llvm: no vmov alias
        return ins(['vand', 'vbic', 'vorr', 'vorn'][size], ops);
      }
      return ins(['veor', 'vbsl', 'vbit', 'vbif'][size], ops);
    case 2: return size === 3 && !b ? null : ins(`${b ? 'vqsub' : 'vhsub'}.${SU(u)}${es}`, ops);
    case 3: return size === 3 ? null : ins(`${b ? 'vcge' : 'vcgt'}.${SU(u)}${es}`, ops);
    case 4: return ins(`${b ? 'vqshl' : 'vshl'}.${SU(u)}${es}`, rev);
    case 5: return ins(`${b ? 'vqrshl' : 'vrshl'}.${SU(u)}${es}`, rev);
    case 6: return size === 3 ? null : ins(`${b ? 'vmin' : 'vmax'}.${SU(u)}${es}`, ops);
    case 7: return size === 3 ? null : ins(`${b ? 'vaba' : 'vabd'}.${SU(u)}${es}`, ops);
    case 8:
      if (!b) return ins(`${u ? 'vsub' : 'vadd'}.i${es}`, ops);
      return size === 3 ? null : ins(u ? `vceq.i${es}` : `vtst.${es}`, ops);
    case 9:
      if (size === 3) return null;
      if (!b) return ins(`${u ? 'vmls' : 'vmla'}.i${es}`, ops);
      if (u) return size ? null : ins('vmul.p8', ops);
      return ins(`vmul.i${es}`, ops);
    case 10: return size === 3 || q ? null : ins(`${b ? 'vpmin' : 'vpmax'}.${SU(u)}${es}`, ops);
    case 11:
      if (!b) return size === 0 || size === 3 ? null : ins(`${u ? 'vqrdmulh' : 'vqdmulh'}.s${es}`, ops);
      return u || size === 3 || q ? null : ins(`vpadd.i${es}`, ops);
    case 12: return b && !u && fp ? ins(`${fop ? 'vfms' : 'vfma'}.f32`, ops) : null;
    case 13:
      if (!fp) return null;
      if (!b) {
        if (!u) return ins(`${fop ? 'vsub' : 'vadd'}.f32`, ops);
        if (fop) return ins('vabd.f32', ops);
        return q ? null : ins('vpadd.f32', ops);
      }
      if (!u) return ins(`${fop ? 'vmls' : 'vmla'}.f32`, ops);
      return fop ? null : ins('vmul.f32', ops);
    case 14:
      if (!fp) return null;
      if (!b) {
        if (!u) return fop ? null : ins('vceq.f32', ops);
        return ins(`${fop ? 'vcgt' : 'vcge'}.f32`, ops);
      }
      return u ? ins(`${fop ? 'vacgt' : 'vacge'}.f32`, ops) : null;
    case 15:
      if (!fp) return null;
      if (!b) {
        if (!u) return ins(`${fop ? 'vmin' : 'vmax'}.f32`, ops);
        return q ? null : ins(`${fop ? 'vpmin' : 'vpmax'}.f32`, ops);
      }
      return u ? null : ins(`${fop ? 'vrsqrts' : 'vrecps'}.f32`, ops);
    default: return null;
  }
}

/** AdvSIMDExpandImm: [data type, value text] or null */
function neonImm(op, cmode, imm8) {
  const v32 = (x) => `#${h(x >>> 0)}`;
  switch (cmode >> 1) {
    case 0: case 1: case 2: case 3: return ['i32', v32(imm8 << (8 * (cmode >> 1)))];
    case 4: case 5: return ['i16', `#${h(imm8 << (8 * ((cmode >> 1) & 1)))}`];
    case 6: return ['i32', v32(cmode & 1 ? (imm8 << 16) | 0xffff : (imm8 << 8) | 0xff)];
    default:
      if (!(cmode & 1)) {
        if (!op) return ['i8', `#${h(imm8)}`];
        let x = 0n;
        for (let i = 0; i < 8; i++) if ((imm8 >> i) & 1) x |= 0xffn << BigInt(i * 8);
        return ['i64', `#0x${x.toString(16).toUpperCase()}`];
      }
      if (op) return null;
      return ['f32', `#${fmtE(vfpImm(imm8))}`];
  }
}

function modImm(w, q) {
  const cmode = bits(w, 11, 8);
  const op = bit(w, 5);
  const imm8 = (bit(w, 24) << 7) | (bits(w, 18, 16) << 4) | bits(w, 3, 0);
  const d = Dq(vD(w), q);
  if (!d) return null;
  const e = neonImm(op, cmode, imm8);
  if (!e) return null;
  let name;
  if (cmode < 12 && (cmode & 1)) name = op ? 'vbic' : 'vorr';
  else if (cmode < 14) name = op ? 'vmvn' : 'vmov';
  else name = 'vmov';
  return ins(`${name}.${e[0]}`, `${d}, ${e[1]}`);
}

function shiftImm(w, u, q) {
  const l = bit(w, 7);
  const imm6 = bits(w, 21, 16);
  const a = bits(w, 11, 8);
  const b = bit(w, 6);
  const li = (l << 6) | imm6;
  let esize;
  if (l) esize = 64; else if (imm6 & 0x20) esize = 32; else if (imm6 & 0x10) esize = 16; else esize = 8;
  const right = (l ? 64 : 2 * esize) - (l ? imm6 : imm6);
  const rightAmt = l ? 64 - imm6 : 2 * esize - imm6;
  const left = l ? imm6 : imm6 - esize;
  void right; void li;
  const d = Dq(vD(w), q);
  const m = Dq(vM(w), q);
  if (a <= 7 || (a >= 14)) {
    if (a >= 14) { // VCVT fixed point
      if (l || !(imm6 & 0x20)) return null;
      if (!d || !m) return null;
      const fb = 64 - imm6;
      const fx = `${SU(u)}32`;
      return ins(`vcvt.${a === 14 ? `f32.${fx}` : `${fx}.f32`}`, `${d}, ${m}, #${h(fb)}`);
    }
    if (!d || !m) return null;
    switch (a) {
      case 0: return ins(`vshr.${SU(u)}${esize}`, `${d}, ${m}, #${h(rightAmt)}`);
      case 1: return ins(`vsra.${SU(u)}${esize}`, `${d}, ${m}, #${h(rightAmt)}`);
      case 2: return ins(`vrshr.${SU(u)}${esize}`, `${d}, ${m}, #${h(rightAmt)}`);
      case 3: return ins(`vrsra.${SU(u)}${esize}`, `${d}, ${m}, #${h(rightAmt)}`);
      case 4: return u ? ins(`vsri.${esize}`, `${d}, ${m}, #${h(rightAmt)}`) : null;
      case 5: return ins(u ? `vsli.${esize}` : `vshl.i${esize}`, `${d}, ${m}, #${h(left)}`);
      case 6: return u ? ins(`vqshlu.s${esize}`, `${d}, ${m}, #${h(left)}`) : null;
      case 7: return ins(`vqshl.${SU(u)}${esize}`, `${d}, ${m}, #${h(left)}`);
      default: return null;
    }
  }
  // narrowing (8, 9) and long (10): no 64-bit form (L = 1)
  if (l) return null;
  const dd = `d${vD(w)}`;
  if (a === 8 || a === 9) {
    const mq = Dq(vM(w), 1);
    if (!mq) return null;
    const amt = 2 * esize - imm6;
    const src = esize * 2;
    let name;
    if (a === 8) name = u ? (b ? `vqrshrun.s${src}` : `vqshrun.s${src}`) : (b ? `vrshrn.i${src}` : `vshrn.i${src}`);
    else name = `${b ? 'vqrshrn' : 'vqshrn'}.${SU(u)}${src}`;
    return ins(name, `${dd}, ${mq}, #${h(amt)}`);
  }
  if (a === 10) {
    if (b) return null;
    const dq = Dq(vD(w), 1);
    if (!dq) return null;
    const amt = imm6 - esize;
    if (amt === 0) return ins(`vmovl.${SU(u)}${esize}`, `${dq}, d${vM(w)}`);
    return ins(`vshll.${SU(u)}${esize}`, `${dq}, d${vM(w)}, #${h(amt)}`);
  }
  return null;
}

const DIFF = [ // [U=0, U=1, form] L long, W wide, N narrow
  ['vaddl', 'vaddl', 'L'], ['vaddw', 'vaddw', 'W'], ['vsubl', 'vsubl', 'L'], ['vsubw', 'vsubw', 'W'],
  ['vaddhn', 'vraddhn', 'N'], ['vabal', 'vabal', 'L'], ['vsubhn', 'vrsubhn', 'N'], ['vabdl', 'vabdl', 'L'],
  ['vmlal', 'vmlal', 'L'], ['vqdmlal', null, 'L'], ['vmlsl', 'vmlsl', 'L'], ['vqdmlsl', null, 'L'],
  ['vmull', 'vmull', 'L'], ['vqdmull', null, 'L'], ['vmull', null, 'P'], null,
];

function threeDiff(w, u) {
  const a = bits(w, 11, 8);
  const size = bits(w, 21, 20);
  const e = DIFF[a];
  const name = e?.[u];
  if (!name) return null;
  const es = 8 << size;
  const qd = Dq(vD(w), 1);
  const qn = Dq(vN(w), 1);
  const dn = `d${vN(w)}`;
  const dm = `d${vM(w)}`;
  switch (e[2]) {
    case 'L': {
      if (!qd) return null;
      if ((a === 9 || a === 11 || a === 13) && size === 0) return null;
      const dt = a === 9 || a === 11 || a === 13 ? `s${es}` : `${SU(u)}${es}`;
      return ins(`${name}.${dt}`, `${qd}, ${dn}, ${dm}`);
    }
    case 'W': return qd && qn ? ins(`${name}.${SU(u)}${es}`, `${qd}, ${qn}, ${dm}`) : null;
    case 'N': { const qm = Dq(vM(w), 1); return qn && qm ? ins(`${name}.i${es * 2}`, `d${vD(w)}, ${qn}, ${qm}`) : null; }
    case 'P': return size === 0 && qd ? ins('vmull.p8', `${qd}, ${dn}, ${dm}`) : null;
    default: return null;
  }
}

function scalar(w, u) {
  const a = bits(w, 11, 8);
  const size = bits(w, 21, 20);
  if (size === 0 || size === 3) return null;
  const es = 8 << size;
  const m = bits(w, 3, 0);
  const sc = size === 1 ? `d${m & 7}[${(bit(w, 5) << 1) | (m >> 3)}]` : `d${m}[${bit(w, 5)}]`;
  const q = u; // the "same" forms use U as Q
  const same = (name, dt) => {
    const d = Dq(vD(w), q);
    const n = Dq(vN(w), q);
    return d && n ? ins(`${name}.${dt}`, `${d}, ${n}, ${sc}`) : null;
  };
  const long = (name, dt) => {
    const d = Dq(vD(w), 1);
    return d ? ins(`${name}.${dt}`, `${d}, d${vN(w)}, ${sc}`) : null;
  };
  switch (a) {
    case 0: return same('vmla', `i${es}`);
    case 1: return size === 2 ? same('vmla', 'f32') : null;
    case 4: return same('vmls', `i${es}`);
    case 5: return size === 2 ? same('vmls', 'f32') : null;
    case 2: return long('vmlal', `${SU(u)}${es}`);
    case 6: return long('vmlsl', `${SU(u)}${es}`);
    case 3: return u ? null : long('vqdmlal', `s${es}`);
    case 7: return u ? null : long('vqdmlsl', `s${es}`);
    case 8: return same('vmul', `i${es}`);
    case 9: return size === 2 ? same('vmul', 'f32') : null;
    case 10: return long('vmull', `${SU(u)}${es}`);
    case 11: return u ? null : long('vqdmull', `s${es}`);
    case 12: return same('vqdmulh', `s${es}`);
    case 13: return same('vqrdmulh', `s${es}`);
    default: return null;
  }
}

function twoMisc(w) {
  const size = bits(w, 19, 18);
  const opc1 = bits(w, 17, 16);
  const opc2 = bits(w, 10, 6);
  const q = bit(w, 6);
  const es = 8 << size;
  const d = Dq(vD(w), q);
  const m = Dq(vM(w), q);
  const two = (name) => (d && m ? ins(name, `${d}, ${m}`) : null);
  if (opc1 === 0) {
    const o = opc2 >> 1;
    switch (o) {
      case 0: return size === 3 ? null : two(`vrev64.${es}`);
      case 1: return size > 1 ? null : two(`vrev32.${es}`);
      case 2: return size > 0 ? null : two(`vrev16.${es}`);
      case 4: case 5: return size === 3 ? null : two(`vpaddl.${SU(bit(w, 7))}${es}`);
      case 8: return size === 3 ? null : two(`vcls.s${es}`);
      case 9: return size === 3 ? null : two(`vclz.i${es}`);
      case 10: return size ? null : two('vcnt.8');
      case 11: return size ? null : two('vmvn');
      case 12: case 13: return size === 3 ? null : two(`vpadal.${SU(bit(w, 7))}${es}`);
      case 14: return size === 3 ? null : two(`vqabs.s${es}`);
      case 15: return size === 3 ? null : two(`vqneg.s${es}`);
      default: return null;
    }
  }
  if (opc1 === 1) {
    const f = bit(w, 10);
    if (size === 3 || (f && size !== 2)) return null;
    const dt = f ? 'f32' : `s${es}`;
    const o = (opc2 >> 1) & 7;
    const name = ['vcgt', 'vcge', 'vceq', 'vcle', 'vclt', null, 'vabs', 'vneg'][o];
    if (!name) return null;
    if (o <= 4) return d && m ? ins(`${name}.${o === 2 && !f ? `i${es}` : dt}`, `${d}, ${m}, #0`) : null;
    return two(`${name}.${dt}`);
  }
  if (opc1 === 2) {
    const o = opc2 >> 1;
    if (o === 0) return size ? null : two('vswp');
    if (o >= 1 && o <= 3) return size === 3 || (size === 2 && !q && o !== 1) ? null : two(`${['', 'vtrn', 'vuzp', 'vzip'][o]}.${es}`);
    const mq = Dq(vM(w), 1);
    const dd = `d${vD(w)}`;
    if (opc2 === 8) return size === 3 || !mq ? null : ins(`vmovn.i${es * 2}`, `${dd}, ${mq}`);
    if (opc2 === 9) return size === 3 || !mq ? null : ins(`vqmovun.s${es * 2}`, `${dd}, ${mq}`);
    if (o === 5) return size === 3 || !mq ? null : ins(`vqmovn.${SU(bit(w, 6))}${es * 2}`, `${dd}, ${mq}`);
    if (opc2 === 12) {
      const dq = Dq(vD(w), 1);
      return size === 3 || !dq ? null : ins(`vshll.i${es}`, `${dq}, d${vM(w)}, #${es}`);
    }
    if (opc2 === 24 && size === 1) return mq ? ins('vcvt.f16.f32', `${dd}, ${mq}`) : null;
    if (opc2 === 28 && size === 1) { const dq = Dq(vD(w), 1); return dq ? ins('vcvt.f32.f16', `${dq}, d${vM(w)}`) : null; }
    return null;
  }
  // opc1 = 3
  if (size !== 2) return null;
  if ((opc2 & 0x1a) === 0x10) return two(`${bit(w, 7) ? 'vrsqrte' : 'vrecpe'}.${bit(w, 8) ? 'f32' : 'u32'}`);
  if ((opc2 & 0x18) === 0x18) {
    const op = bits(w, 8, 7);
    return two(`vcvt.${['f32.s32', 'f32.u32', 's32.f32', 'u32.f32'][op]}`);
  }
  return null;
}

export function decodeNeonData(w) {
  const u = bit(w, 24);
  const a = bits(w, 23, 19);
  const b = bits(w, 11, 8);
  const c = bits(w, 7, 4);
  const q = bit(w, 6);
  if (!(a & 0x10)) return threeSame(w, u, q);
  if ((a & 0x17) === 0x10 && (c & 9) === 1) return modImm(w, q);
  if (c & 1) return (c & 8) || (a & 0x17) !== 0x10 ? shiftImm(w, u, q) : null;
  if ((a & 0x16) !== 0x16) { // 1x0xx / 1x10x
    if (!(c & 4)) return threeDiff(w, u);
    return scalar(w, u);
  }
  // 1x11x
  if (!u) { // VEXT
    const d = Dq(vD(w), q);
    const n = Dq(vN(w), q);
    const m = Dq(vM(w), q);
    const imm4 = bits(w, 11, 8);
    if (!d || !n || !m || (!q && imm4 > 7)) return null;
    if (q && !(imm4 & 7)) return ins('vext.64', `${d}, ${n}, ${m}, #${h(imm4 >> 3)}`);
    if (!(imm4 & 3)) return ins('vext.32', `${d}, ${n}, ${m}, #${h(imm4 >> 2)}`);
    if (!(imm4 & 1)) return ins('vext.16', `${d}, ${n}, ${m}, #${h(imm4 >> 1)}`);
    return ins('vext.8', `${d}, ${n}, ${m}, #${h(imm4)}`);
  }
  if (!(b & 8)) return twoMisc(w);
  if ((b & 0xc) === 8) { // VTBL / VTBX
    const len = bits(w, 9, 8) + 1;
    const n = vN(w);
    if (n + len > 32) return null;
    const list = Array.from({ length: len }, (_, k) => `d${n + k}`).join(', ');
    return ins(`${bit(w, 6) ? 'vtbx' : 'vtbl'}.8`, `d${vD(w)}, {${list}}, d${vM(w)}`);
  }
  if (b === 12 && !(c & 8)) { // VDUP (scalar)
    const imm4 = bits(w, 19, 16);
    const d = Dq(vD(w), q);
    if (!d) return null;
    if (imm4 & 1) return ins('vdup.8', `${d}, d${vM(w)}[${imm4 >> 1}]`);
    if (imm4 & 2) return ins('vdup.16', `${d}, d${vM(w)}[${imm4 >> 2}]`);
    if (imm4 & 4) return ins('vdup.32', `${d}, d${vM(w)}[${imm4 >> 3}]`);
    return null;
  }
  return null;
}

// ---- Advanced SIMD element / structure loads and stores ----

const ALIGN = (a, units) => (a ? `:${units}` : '');

function memOperand(rn, rm, align) {
  const base = `[${R[rn]}${align}]`;
  if (rm === 15) return base;
  if (rm === 13) return `${base}!`;
  return `${base}, ${R[rm]}`;
}

export function decodeNeonLdSt(w) {
  const a = bit(w, 23);
  const l = bit(w, 21);
  const rn = bits(w, 19, 16);
  const rm = bits(w, 3, 0);
  const d = vD(w);
  const name = l ? 'vld' : 'vst';
  if (bit(w, 20)) return null;
  if (!a) {
    const type = bits(w, 11, 8);
    const size = bits(w, 7, 6);
    const align = bits(w, 5, 4);
    const forms = { 7: [1, 1, 1], 10: [1, 2, 1], 6: [1, 3, 1], 2: [1, 4, 1], 8: [2, 2, 1], 9: [2, 2, 2], 3: [2, 4, 1], 4: [3, 3, 1], 5: [3, 3, 2], 0: [4, 4, 1], 1: [4, 4, 2] };
    const f = forms[type];
    if (!f) return null;
    const [n, regs, inc] = f;
    if (n > 1 && size === 3) return null;
    if ((type === 7 || type === 6) && (align & 2)) return null;
    if (regs === 2 && align === 3) return null;
    if (n === 3 && (align & 2)) return null;
    const count = n === 1 ? regs : (n === 2 && regs === 4 ? 4 : n);
    const step = inc;
    // past d31: llvm wraps the 3 / 4-element structures, rejects VLD2 / VST2 of two registers
    if (regs === 2 && d + step > 31) return null;
    const list = Array.from({ length: count }, (_, k) => `d${(d + k * step) % 32}`).join(', '); // llvm wraps past d31
    const al = align ? `:${64 << (align - 1)}` : '';
    return ins(`${name}${n}.${8 << size}`, `{${list}}, ${memOperand(rn, rm, al)}`);
  }
  const size = bits(w, 11, 10);
  const n = bits(w, 9, 8) + 1;
  const ia = bits(w, 7, 4);
  if (size === 3) { // all lanes
    if (!l) return null;
    const sz = bits(w, 7, 6);
    const t = bit(w, 5);
    const aBit = bit(w, 4);
    let es = 8 << sz;
    let al = '';
    if (n === 1) { if (sz === 3 || (sz === 0 && aBit)) return null; if (aBit) al = `:${es}`; }
    if (n === 2) { if (sz === 3) return null; if (aBit) al = `:${es * 2}`; }
    if (n === 3) { if (sz === 3 || aBit) return null; }
    if (n === 4) {
      if (sz === 3) { if (!aBit) return null; es = 32; al = ':128'; } else if (aBit) al = `:${sz === 2 ? 64 : es * 4}`;
    }
    const step = n === 1 ? 1 : t + 1;
    const count = n === 1 ? t + 1 : n;
    if (n < 3 && d + (count - 1) * step > 31) return null;
    const list = Array.from({ length: count }, (_, k) => `d${(d + k * step) % 32}[]`).join(', ');
    return ins(`vld${n}.${es}`, `{${list}}, ${memOperand(rn, rm, al)}`);
  }
  const es = 8 << size;
  let index;
  let step = 1;
  let al = '';
  if (size === 0) {
    index = ia >> 1;
    if (n === 1 && (ia & 1)) return null;
    if (n === 2 && (ia & 1)) al = ':16';
    if (n === 3 && (ia & 1)) return null;
    if (n === 4 && (ia & 1)) al = ':32';
  } else if (size === 1) {
    index = ia >> 2;
    if (n > 1) step = bit(ia, 1) + 1;
    if (n === 1) { if (ia & 2) return null; if (ia & 1) al = ':16'; }
    if (n === 2 && (ia & 1)) al = ':32';
    if (n === 3 && (ia & 1)) return null;
    if (n === 4 && (ia & 1)) al = ':64';
  } else {
    index = ia >> 3;
    if (n > 1) step = bit(ia, 2) + 1;
    if (n === 1) { if (ia & 4) return null; const x = ia & 3; if (x === 1 || x === 2) return null; if (x === 3) al = ':32'; }
    if (n === 2) { if (ia & 2) return null; if (ia & 1) al = ':64'; }
    if (n === 3) { if (ia & 3) return null; }
    if (n === 4) { const x = ia & 3; if (x === 3) return null; if (x) al = `:${64 << (x - 1)}`; }
  }
  if (d + (n - 1) * step > 31) return null;
  const list = Array.from({ length: n }, (_, k) => `d${d + k * step}[${index}]`).join(', ');
  return ins(`${name}${n}.${es}`, `{${list}}, ${memOperand(rn, rm, al)}`);
}

export const NEON_ALIGN = ALIGN; // (kept for symmetry with arm.js imports)
