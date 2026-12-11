// AArch64 scalar FP and Advanced SIMD (D72, step 5), with a64.js. Syntax as llvm-mc: v0.4s, v1.s[2],
// { v0.16b, v1.16b }, s0 / d0 / q0, fmov s0, #1.00000000. Not decoded (shown as .inst): half precision
// (FP16), crypto, BF16, I8MM, FHM and SVE.

import { X, W, R, bits, bit, hex, cond } from './a64.js';

const ins = (mn, ops = '', extra = {}) => ({ len: 4, mn, ops, ...extra });

const ARR = ['8b', '16b', '4h', '8h', '2s', '4s', '1d', '2d'];
const arr = (size, q) => ARR[size * 2 + q];
const V = (n, t) => `v${n}.${t}`;
const EL = ['b', 'h', 's', 'd'];
const S = (size, n) => `${EL[size]}${n}`;
const FP = (type, n) => (type === 0 ? `s${n}` : type === 1 ? `d${n}` : null); // 11 = half: not decoded
const list = (n, count, t) => `{ ${Array.from({ length: count }, (_, k) => V((n + k) % 32, t)).join(', ')} }`;
const listEl = (n, count, el) => `{ ${Array.from({ length: count }, (_, k) => `v${(n + k) % 32}.${el}`).join(', ')} }`;

/** VFPExpandImm of an 8-bit FP immediate, printed like LLVM (%.8f). */
export function fpImm(imm8) {
  const sign = imm8 & 0x80 ? -1 : 1;
  const exp = (((imm8 >> 4) & 7) ^ 4) - 3;
  const v = sign * ((16 + (imm8 & 15)) / 16) * 2 ** exp;
  return `#${v.toFixed(8)}`;
}

// ---- loads / stores of structures ----

export function decodeSimdLdSt(w) {
  const q = bit(w, 30);
  const l = bit(w, 22);
  const post = bit(w, 23);
  const rm = bits(w, 20, 16);
  const rn = bits(w, 9, 5);
  const rt = bits(w, 4, 0);
  const base = `[${X(rn, true)}]`;
  const ld = l ? 'ld' : 'st';
  if (!bit(w, 24)) { // multiple structures
    if (!post && rm) return null;
    if (bit(w, 21)) return null;
    const opcode = bits(w, 15, 12);
    const size = bits(w, 11, 10);
    const t = arr(size, q);
    const forms = { 0: [4, 4], 2: [1, 4], 4: [3, 3], 6: [1, 3], 7: [1, 1], 8: [2, 2], 10: [1, 2] };
    const f = forms[opcode];
    if (!f) return null;
    const [n, regs] = f;
    if (n > 1 && size === 3 && !q) return null;
    const tail = post ? (rm === 31 ? `, #${regs * (q ? 16 : 8)}` : `, ${X(rm)}`) : '';
    return ins(`${ld}${n}`, `${list(rt, regs, t)}, ${base}${tail}`);
  }
  // single structure / replicate
  if (!post && rm) return null;
  const r = bit(w, 21);
  const opcode = bits(w, 15, 13);
  const s = bit(w, 12);
  const size = bits(w, 11, 10);
  const selem = ((opcode & 1) << 1 | r) + 1;
  let el;
  let index;
  let bytes;
  switch (opcode >> 1) {
    case 0: el = 'b'; index = (q << 3) | (s << 2) | size; bytes = 1; break;
    case 1: if (size & 1) return null; el = 'h'; index = (q << 2) | (s << 1) | (size >> 1); bytes = 2; break;
    case 2:
      if (size === 0) { el = 's'; index = (q << 1) | s; bytes = 4; } else if (size === 1 && !s) { el = 'd'; index = q; bytes = 8; } else return null;
      break;
    default: { // replicate
      if (!l || s) return null;
      const t = arr(size, q);
      const tail = post ? (rm === 31 ? `, #${selem * (1 << size)}` : `, ${X(rm)}`) : '';
      return ins(`ld${selem}r`, `${list(rt, selem, t)}, ${base}${tail}`);
    }
  }
  const tail = post ? (rm === 31 ? `, #${selem * bytes}` : `, ${X(rm)}`) : '';
  return ins(`${ld}${selem}`, `${listEl(rt, selem, el)}[${index}], ${base}${tail}`);
}

// ---- scalar floating point ----

function fpConvInt(w) {
  const sf = bit(w, 31);
  const type = bits(w, 23, 22);
  const rmode = bits(w, 20, 19);
  const opcode = bits(w, 18, 16);
  const rn = bits(w, 9, 5);
  const rd = bits(w, 4, 0);
  if (bit(w, 29)) return null;
  if (opcode === 6 || opcode === 7) { // FMOV general
    const toFp = opcode === 7;
    if (rmode === 0 && ((!sf && type === 0) || (sf && type === 1))) {
      const f = FP(type, toFp ? rd : rn);
      return toFp ? ins('fmov', `${f}, ${R(sf, rn)}`) : ins('fmov', `${R(sf, rd)}, ${f}`);
    }
    if (rmode === 1 && sf && type === 2) return toFp ? ins('fmov', `v${rd}.d[1], ${X(rn)}`) : ins('fmov', `${X(rd)}, v${rn}.d[1]`);
    return null;
  }
  if (rmode === 3 && opcode === 6) return null;
  const f = FP(type, opcode === 2 || opcode === 3 ? rd : rn);
  if (!f) return null;
  if (rmode === 3 && opcode === 6) return null;
  if (opcode === 2 || opcode === 3) {
    if (rmode) return null;
    return ins(opcode === 2 ? 'scvtf' : 'ucvtf', `${f}, ${R(sf, rn)}`);
  }
  let mn;
  if (opcode < 2) mn = `fcvt${'npmz'[rmode]}${opcode ? 'u' : 's'}`;
  else if (opcode === 4 || opcode === 5) { if (rmode) return null; mn = `fcvta${opcode === 5 ? 'u' : 's'}`; } else return null;
  return ins(mn, `${R(sf, rd)}, ${f}`);
}

function fpConvFixed(w) {
  const sf = bit(w, 31);
  const type = bits(w, 23, 22);
  const rmode = bits(w, 20, 19);
  const opcode = bits(w, 18, 16);
  const scale = bits(w, 15, 10);
  const rn = bits(w, 9, 5);
  const rd = bits(w, 4, 0);
  if (bit(w, 29) || (!sf && scale < 32)) return null;
  const fbits = `#${hex(64 - scale)}`;
  if (rmode === 0 && (opcode === 2 || opcode === 3)) {
    const f = FP(type, rd);
    return f && ins(opcode === 2 ? 'scvtf' : 'ucvtf', `${f}, ${R(sf, rn)}, ${fbits}`);
  }
  if (rmode === 3 && (opcode === 0 || opcode === 1)) {
    const f = FP(type, rn);
    return f && ins(opcode ? 'fcvtzu' : 'fcvtzs', `${R(sf, rd)}, ${f}, ${fbits}`);
  }
  return null;
}

const FP2 = ['fmul', 'fdiv', 'fadd', 'fsub', 'fmax', 'fmin', 'fmaxnm', 'fminnm', 'fnmul'];
const FP1 = { 0: 'fmov', 1: 'fabs', 2: 'fneg', 3: 'fsqrt', 8: 'frintn', 9: 'frintp', 10: 'frintm', 11: 'frintz', 12: 'frinta', 14: 'frintx', 15: 'frinti', 16: 'frint32z', 17: 'frint32x', 18: 'frint64z', 19: 'frint64x' };

function fpScalar(w) {
  if (bit(w, 31) || bit(w, 29)) return null;
  const type = bits(w, 23, 22);
  const rm = bits(w, 20, 16);
  const rn = bits(w, 9, 5);
  const rd = bits(w, 4, 0);
  if (bit(w, 24)) { // 3-source
    const f = (n) => FP(type, n);
    if (!f(0)) return null;
    const mn = [['fmadd', 'fmsub'], ['fnmadd', 'fnmsub']][bit(w, 21)][bit(w, 15)];
    return ins(mn, `${f(rd)}, ${f(rn)}, ${f(rm)}, ${f(bits(w, 14, 10))}`);
  }
  if (!bit(w, 21)) return null;
  const f = (n) => FP(type, n);
  if (bits(w, 11, 10) === 1) { // conditional compare
    if (!f(0)) return null;
    return ins(bit(w, 4) ? 'fccmpe' : 'fccmp', `${f(rn)}, ${f(rm)}, #${hex(bits(w, 3, 0))}, ${cond(bits(w, 15, 12))}`);
  }
  if (bits(w, 11, 10) === 2) { // 2-source
    const op = bits(w, 15, 12);
    if (op > 8 || !f(0)) return null;
    return ins(FP2[op], `${f(rd)}, ${f(rn)}, ${f(rm)}`);
  }
  if (bits(w, 11, 10) === 3) { // conditional select
    if (!f(0)) return null;
    return ins('fcsel', `${f(rd)}, ${f(rn)}, ${f(rm)}, ${cond(bits(w, 15, 12))}`);
  }
  if (bits(w, 12, 10) === 4) { // immediate
    if (bits(w, 9, 5) || !f(0)) return null;
    return ins('fmov', `${f(rd)}, ${fpImm(bits(w, 20, 13))}`);
  }
  if (bits(w, 13, 10) === 8) { // compare
    if (bits(w, 15, 14) || bits(w, 2, 0) || !f(0)) return null;
    const e = bit(w, 4) ? 'fcmpe' : 'fcmp';
    return ins(e, `${f(rn)}, ${bit(w, 3) ? '#0.0' : f(rm)}`);
  }
  if (bits(w, 14, 10) === 16) { // 1-source
    const op = bits(w, 20, 15);
    if (op >= 4 && op <= 7) { // FCVT between precisions
      const to = op & 3;
      if (to === type || to === 2 || type === 2) return null;
      const name = (t, n) => (t === 3 ? `h${n}` : FP(t, n));
      return ins('fcvt', `${name(to, rd)}, ${name(type, rn)}`);
    }
    if (!f(0) || !FP1[op]) return null;
    return ins(FP1[op], `${f(rd)}, ${f(rn)}`);
  }
  return null;
}

// ---- Advanced SIMD ----

const THREE_SAME = [ // [U=0, U=1] for opcodes 0-23 (integer)
  ['shadd', 'uhadd'], ['sqadd', 'uqadd'], ['srhadd', 'urhadd'], null,
  ['shsub', 'uhsub'], ['sqsub', 'uqsub'], ['cmgt', 'cmhi'], ['cmge', 'cmhs'],
  ['sshl', 'ushl'], ['sqshl', 'uqshl'], ['srshl', 'urshl'], ['sqrshl', 'uqrshl'],
  ['smax', 'umax'], ['smin', 'umin'], ['sabd', 'uabd'], ['saba', 'uaba'],
  ['add', 'sub'], ['cmtst', 'cmeq'], ['mla', 'mls'], ['mul', 'pmul'],
  ['smaxp', 'umaxp'], ['sminp', 'uminp'], ['sqdmulh', 'sqrdmulh'], ['addp', null],
];
const NO_D = new Set([0, 2, 4, 12, 13, 14, 15, 18, 19, 20, 21]); // opcodes without 64-bit elements
const THREE_SAME_FP = { // key U:a:opcode(low 3)
  '0:0:0': 'fmaxnm', '0:0:1': 'fmla', '0:0:2': 'fadd', '0:0:3': 'fmulx', '0:0:4': 'fcmeq', '0:0:6': 'fmax', '0:0:7': 'frecps',
  '0:1:0': 'fminnm', '0:1:1': 'fmls', '0:1:2': 'fsub', '0:1:6': 'fmin', '0:1:7': 'frsqrts',
  '1:0:0': 'fmaxnmp', '1:0:2': 'faddp', '1:0:3': 'fmul', '1:0:4': 'fcmge', '1:0:5': 'facge', '1:0:6': 'fmaxp', '1:0:7': 'fdiv',
  '1:1:0': 'fminnmp', '1:1:2': 'fabd', '1:1:4': 'fcmgt', '1:1:5': 'facgt', '1:1:6': 'fminp',
};
const FP_ARR = (sz, q) => (sz ? (q ? '2d' : null) : (q ? '4s' : '2s'));

function threeSame(w, q, u, size, rm, rn, rd) {
  const opcode = bits(w, 15, 11);
  if (opcode >= 24) {
    const name = THREE_SAME_FP[`${u}:${size >> 1}:${opcode & 7}`];
    const t = FP_ARR(size & 1, q);
    if (!name || !t) return null;
    return ins(name, `${V(rd, t)}, ${V(rn, t)}, ${V(rm, t)}`);
  }
  if (opcode === 3) { // logical
    const t = q ? '16b' : '8b';
    const name = [['and', 'bic', 'orr', 'orn'], ['eor', 'bsl', 'bit', 'bif']][u][size];
    if (name === 'orr' && rm === rn) return ins('mov', `${V(rd, t)}, ${V(rn, t)}`);
    return ins(name, `${V(rd, t)}, ${V(rn, t)}, ${V(rm, t)}`);
  }
  const name = THREE_SAME[opcode]?.[u];
  if (!name) return null;
  if (size === 3 && (!q || NO_D.has(opcode))) return null;
  if (opcode === 19 && u && size) return null; // pmul: bytes only
  if (opcode === 22 && (size === 0 || size === 3)) return null;
  const t = arr(size, q);
  return ins(name, `${V(rd, t)}, ${V(rn, t)}, ${V(rm, t)}`);
}

const THREE_DIFF = [ // [U=0, U=1, form] form: L long, W wide, N narrow
  ['saddl', 'uaddl', 'L'], ['saddw', 'uaddw', 'W'], ['ssubl', 'usubl', 'L'], ['ssubw', 'usubw', 'W'],
  ['addhn', 'raddhn', 'N'], ['sabal', 'uabal', 'L'], ['subhn', 'rsubhn', 'N'], ['sabdl', 'uabdl', 'L'],
  ['smlal', 'umlal', 'L'], ['sqdmlal', null, 'L'], ['smlsl', 'umlsl', 'L'], ['sqdmlsl', null, 'L'],
  ['smull', 'umull', 'L'], ['sqdmull', null, 'L'], ['pmull', null, 'L'], null,
];
const WIDE = ['8h', '4s', '2d'];

function threeDiff(w, q, u, size, rm, rn, rd) {
  const opcode = bits(w, 15, 12);
  const e = THREE_DIFF[opcode];
  const name = e?.[u];
  if (!name || size === 3) return null;
  if ((opcode === 9 || opcode === 11 || opcode === 13) && (size === 0)) return null;
  if (opcode === 14 && size !== 0) return null;
  const mn = `${name}${q ? '2' : ''}`;
  const a = WIDE[size];
  const b = arr(size, q);
  if (e[2] === 'L') return ins(mn, `${V(rd, a)}, ${V(rn, b)}, ${V(rm, b)}`);
  if (e[2] === 'W') return ins(mn, `${V(rd, a)}, ${V(rn, a)}, ${V(rm, b)}`);
  return ins(mn, `${V(rd, b)}, ${V(rn, a)}, ${V(rm, a)}`);
}

// two-register misc: key U:opcode -> [name, kind]; kinds: s same (any size but 1d), n narrow, l long pairwise,
// z compare with #0, b bytes only, f FP (a = 0), g FP (a = 1)
const MISC = {
  '0:0': ['rev64', 'rev64'], '0:1': ['rev16', 'b'], '0:2': ['saddlp', 'l'], '0:3': ['suqadd', 's'], '0:4': ['cls', 'nod'],
  '0:5': ['cnt', 'b'], '0:6': ['sadalp', 'l'], '0:7': ['sqabs', 's'], '0:8': ['cmgt', 'z'], '0:9': ['cmeq', 'z'], '0:10': ['cmlt', 'z'],
  '0:11': ['abs', 's'], '0:18': ['xtn', 'n'], '0:20': ['sqxtn', 'n'],
  '1:0': ['rev32', 'rev32'], '1:2': ['uaddlp', 'l'], '1:3': ['usqadd', 's'], '1:4': ['clz', 'nod'], '1:6': ['uadalp', 'l'],
  '1:7': ['sqneg', 's'], '1:8': ['cmge', 'z'], '1:9': ['cmle', 'z'], '1:11': ['neg', 's'], '1:18': ['sqxtun', 'n'], '1:19': ['shll', 'shll'],
  '1:20': ['uqxtn', 'n'],
};
const MISC_FP = { // key U:a:opcode
  '0:0:24': 'frintn', '0:0:25': 'frintm', '0:0:26': 'fcvtns', '0:0:27': 'fcvtms', '0:0:28': 'fcvtas', '0:0:29': 'scvtf', '0:0:30': 'frint32z', '0:0:31': 'frint64z',
  '0:1:12': 'fcmgt', '0:1:13': 'fcmeq', '0:1:14': 'fcmlt', '0:1:15': 'fabs', '0:1:24': 'frintp', '0:1:25': 'frintz', '0:1:26': 'fcvtps', '0:1:27': 'fcvtzs', '0:1:29': 'frecpe',
  '1:0:24': 'frinta', '1:0:25': 'frintx', '1:0:26': 'fcvtnu', '1:0:27': 'fcvtmu', '1:0:28': 'fcvtau', '1:0:29': 'ucvtf', '1:0:30': 'frint32x', '1:0:31': 'frint64x',
  '1:1:12': 'fcmge', '1:1:13': 'fcmle', '1:1:15': 'fneg', '1:1:25': 'frinti', '1:1:26': 'fcvtpu', '1:1:27': 'fcvtzu', '1:1:29': 'frsqrte', '1:1:31': 'fsqrt',
};

function twoMisc(w, q, u, size, rn, rd) {
  const opcode = bits(w, 16, 12);
  if (opcode >= 12 && (opcode <= 15 || opcode >= 24)) {
    const a = size >> 1;
    if (opcode === 28 && a) { // URECPE / URSQRTE: 32-bit integer elements
      if (size & 1) return null;
      const t = q ? '4s' : '2s';
      return ins(u ? 'ursqrte' : 'urecpe', `${V(rd, t)}, ${V(rn, t)}`);
    }
    const name = MISC_FP[`${u}:${a}:${opcode}`];
    const t = FP_ARR(size & 1, q);
    if (!name || !t) return null;
    if (opcode >= 12 && opcode <= 14) return ins(name, `${V(rd, t)}, ${V(rn, t)}, #0.0`);
    if (opcode === 15 && false) return null;
    return ins(name, `${V(rd, t)}, ${V(rn, t)}`);
  }
  if (opcode === 22 || opcode === 23) { // FCVTN / FCVTXN / FCVTL
    const sz = size & 1;
    if (size >> 1) return null;
    if (opcode === 23) {
      if (u) return null;
      return ins(`fcvtl${q ? '2' : ''}`, `${V(rd, sz ? '2d' : '4s')}, ${V(rn, sz ? (q ? '4s' : '2s') : (q ? '8h' : '4h'))}`);
    }
    if (u && !sz) return null;
    const narrow = sz ? (q ? '4s' : '2s') : (q ? '8h' : '4h');
    return ins(`${u ? 'fcvtxn' : 'fcvtn'}${q ? '2' : ''}`, `${V(rd, narrow)}, ${V(rn, sz ? '2d' : '4s')}`);
  }
  if (opcode === 5 && u) { // NOT (mvn) / RBIT
    const t = q ? '16b' : '8b';
    if (size === 0) return ins('mvn', `${V(rd, t)}, ${V(rn, t)}`);
    if (size === 1) return ins('rbit', `${V(rd, t)}, ${V(rn, t)}`);
    return null;
  }
  const e = MISC[`${u}:${opcode}`];
  if (!e) return null;
  const [name, kind] = e;
  const t = arr(size, q);
  switch (kind) {
    case 's': case 'z': case 'nod':
      if ((size === 3 && !q) || (kind === 'nod' && size === 3)) return null;
      return ins(name, `${V(rd, t)}, ${V(rn, t)}${kind === 'z' ? ', #0' : ''}`);
    case 'b': if (size) return null; return ins(name, `${V(rd, t)}, ${V(rn, t)}`);
    case 'rev64': if (size === 3) return null; return ins(name, `${V(rd, t)}, ${V(rn, t)}`);
    case 'rev32': if (size > 1) return null; return ins(name, `${V(rd, t)}, ${V(rn, t)}`);
    case 'l': if (size === 3) return null; return ins(name, `${V(rd, arr(size + 1, q))}, ${V(rn, t)}`);
    case 'n': if (size === 3) return null; return ins(`${name}${q ? '2' : ''}`, `${V(rd, t)}, ${V(rn, WIDE[size])}`);
    case 'shll': if (size === 3) return null; return ins(`shll${q ? '2' : ''}`, `${V(rd, WIDE[size])}, ${V(rn, t)}, #${8 << size}`);
    default: return null;
  }
}

function acrossLanes(w, q, u, size, rn, rd) {
  const opcode = bits(w, 16, 12);
  if (opcode === 12 || opcode === 15) { // FP: 4s only
    if (!u || (size & 1) || !q) return null;
    const name = (opcode === 12 ? ['fmaxnmv', 'fminnmv'] : ['fmaxv', 'fminv'])[size >> 1];
    return ins(name, `s${rd}, ${V(rn, '4s')}`);
  }
  const name = { 3: ['saddlv', 'uaddlv'], 10: ['smaxv', 'umaxv'], 26: ['sminv', 'uminv'], 27: ['addv', null] }[opcode]?.[u];
  if (!name || size === 3 || (size === 2 && !q)) return null;
  const dest = opcode === 3 ? S(size + 1, rd) : S(size, rd);
  return ins(name, `${dest}, ${V(rn, arr(size, q))}`);
}

function elemOf(imm5) {
  const size = imm5 & 1 ? 0 : imm5 & 2 ? 1 : imm5 & 4 ? 2 : imm5 & 8 ? 3 : -1;
  return size < 0 ? null : { size, index: imm5 >> (size + 1) };
}

function copy(w, q, op, rn, rd) {
  const imm5 = bits(w, 20, 16);
  const imm4 = bits(w, 14, 11);
  const e = elemOf(imm5);
  if (!e) return null;
  const el = EL[e.size];
  if (op) { // INS (element)
    if (!q) return null;
    return ins('mov', `v${rd}.${el}[${e.index}], v${rn}.${el}[${imm4 >> e.size}]`);
  }
  switch (imm4) {
    case 0: if (e.size === 3 && !q) return null; return ins('dup', `${V(rd, arr(e.size, q))}, v${rn}.${el}[${e.index}]`);
    case 1: if (e.size === 3 && !q) return null; return ins('dup', `${V(rd, arr(e.size, q))}, ${e.size === 3 ? X(rn) : W(rn)}`);
    case 3: if (!q) return null; return ins('mov', `v${rd}.${el}[${e.index}], ${e.size === 3 ? X(rn) : W(rn)}`);
    case 5: // SMOV
      if (e.size === 3 || (e.size === 2 && !q)) return null;
      return ins('smov', `${R(q, rd)}, v${rn}.${el}[${e.index}]`);
    case 7: // UMOV (mov alias for 32 / 64 bits)
      if ((q && e.size !== 3) || (!q && e.size === 3)) return null;
      return ins(e.size >= 2 ? 'mov' : 'umov', `${R(q, rd)}, v${rn}.${el}[${e.index}]`);
    default: return null;
  }
}

function modImm(w, q, op, rd) {
  const cmode = bits(w, 15, 12);
  const o2 = bit(w, 11);
  const abc = (bits(w, 18, 16) << 5) | bits(w, 9, 5);
  if (o2) return null; // FMOV half precision
  const v = `#${hex(abc)}`;
  if (cmode < 8) { // 32-bit shifted
    const t = q ? '4s' : '2s';
    const sh = (cmode >> 1) * 8;
    const name = cmode & 1 ? (op ? 'bic' : 'orr') : (op ? 'mvni' : 'movi');
    return ins(name, `${V(rd, t)}, ${v}${sh ? `, lsl #${sh}` : ''}`);
  }
  if (cmode < 12) { // 16-bit shifted
    const t = q ? '8h' : '4h';
    const sh = ((cmode >> 1) & 1) * 8;
    const name = cmode & 1 ? (op ? 'bic' : 'orr') : (op ? 'mvni' : 'movi');
    return ins(name, `${V(rd, t)}, ${v}${sh ? `, lsl #${sh}` : ''}`);
  }
  if (cmode < 14) return ins(op ? 'mvni' : 'movi', `${V(rd, q ? '4s' : '2s')}, ${v}, msl #${cmode & 1 ? 16 : 8}`);
  if (cmode === 14) {
    if (!op) return ins('movi', `${V(rd, q ? '16b' : '8b')}, ${v}`);
    let x = 0n;
    for (let i = 0; i < 8; i++) if ((abc >> i) & 1) x |= 0xffn << BigInt(i * 8);
    const s = `#0x${x.toString(16).padStart(16, '0')}`;
    return q ? ins('movi', `${V(rd, '2d')}, ${s}`) : ins('movi', `d${rd}, ${s}`);
  }
  if (!op) return ins('fmov', `${V(rd, q ? '4s' : '2s')}, ${fpImm(abc)}`);
  if (!q) return null;
  return ins('fmov', `${V(rd, '2d')}, ${fpImm(abc)}`);
}

const SHIFT_IMM = { // key U:opcode -> [name, kind]: r right, l left, n narrow right, w long left, f fixed-point FP
  '0:0': ['sshr', 'r'], '0:2': ['ssra', 'r'], '0:4': ['srshr', 'r'], '0:6': ['srsra', 'r'], '0:10': ['shl', 'l'], '0:14': ['sqshl', 'l'],
  '0:16': ['shrn', 'n'], '0:17': ['rshrn', 'n'], '0:18': ['sqshrn', 'n'], '0:19': ['sqrshrn', 'n'], '0:20': ['sshll', 'w'], '0:28': ['scvtf', 'f'], '0:31': ['fcvtzs', 'f'],
  '1:0': ['ushr', 'r'], '1:2': ['usra', 'r'], '1:4': ['urshr', 'r'], '1:6': ['ursra', 'r'], '1:8': ['sri', 'r'], '1:10': ['sli', 'l'], '1:12': ['sqshlu', 'l'], '1:14': ['uqshl', 'l'],
  '1:16': ['sqshrun', 'n'], '1:17': ['sqrshrun', 'n'], '1:18': ['uqshrn', 'n'], '1:19': ['uqrshrn', 'n'], '1:20': ['ushll', 'w'], '1:28': ['ucvtf', 'f'], '1:31': ['fcvtzu', 'f'],
};

function shiftImm(w, q, u, rn, rd, scalar) {
  const immh = bits(w, 22, 19);
  const immhb = bits(w, 22, 16);
  const opcode = bits(w, 15, 11);
  const e = SHIFT_IMM[`${u}:${opcode}`];
  if (!e || !immh) return null;
  const [name, kind] = e;
  const size = 31 - Math.clz32(immh); // 0 b, 1 h, 2 s, 3 d
  const esize = 8 << size;
  const right = 2 * esize - immhb;
  const left = immhb - esize;
  if (scalar) {
    if (kind === 'n') {
      if (size === 3 || !['sqshrn', 'sqrshrn', 'sqshrun', 'sqrshrun', 'uqshrn', 'uqrshrn'].includes(name)) return null;
      return ins(name, `${S(size, rd)}, ${S(size + 1, rn)}, #${hex(right)}`);
    }
    if (kind === 'w') return null;
    if (kind === 'f') {
      if (size < 2) return null;
      return ins(name, `${S(size, rd)}, ${S(size, rn)}, #${hex(right)}`);
    }
    if (size !== 3 && !['sqshl', 'uqshl', 'sqshlu'].includes(name)) return null;
    return ins(name, `${S(size, rd)}, ${S(size, rn)}, #${hex(kind === 'r' ? right : left)}`);
  }
  if (kind === 'n' || kind === 'w') {
    if (size === 3) return null;
    const narrow = arr(size, q);
    const wide = WIDE[size];
    if (kind === 'n') return ins(`${name}${q ? '2' : ''}`, `${V(rd, narrow)}, ${V(rn, wide)}, #${hex(right)}`);
    return ins(`${name}${q ? '2' : ''}`, `${V(rd, wide)}, ${V(rn, narrow)}, #${hex(left)}`); // LLVM: no sxtl / uxtl alias
  }
  if (size === 3 && !q) return null;
  if (kind === 'f' && size < 2) return null;
  const t = arr(size, q);
  return ins(name, `${V(rd, t)}, ${V(rn, t)}, #${hex(kind === 'l' ? left : right)}`);
}

const INDEXED = { // key U:opcode -> [name, kind]: i same integer (h, s), l long, f FP, d dot product
  '0:2': ['smlal', 'l'], '0:3': ['sqdmlal', 'l'], '0:6': ['smlsl', 'l'], '0:7': ['sqdmlsl', 'l'], '0:8': ['mul', 'i'], '0:10': ['smull', 'l'],
  '0:11': ['sqdmull', 'l'], '0:12': ['sqdmulh', 'i'], '0:13': ['sqrdmulh', 'i'], '0:14': ['sdot', 'd'], '0:1': ['fmla', 'f'], '0:5': ['fmls', 'f'], '0:9': ['fmul', 'f'],
  '1:0': ['mla', 'i'], '1:2': ['umlal', 'l'], '1:4': ['mls', 'i'], '1:6': ['umlsl', 'l'], '1:10': ['umull', 'l'], '1:9': ['fmulx', 'f'],
  '1:13': ['sqrdmlah', 'i'], '1:15': ['sqrdmlsh', 'i'], '1:14': ['udot', 'd'],
};

function indexed(w, q, u, size, rd, rn, scalar) {
  const opcode = bits(w, 15, 12);
  if (u && (opcode & 9) === 1) { // FCMLA (by element), single precision: index H, Rm = M:Rm
    if (scalar || size !== 2 || !q || bit(w, 21)) return null;
    const rm = (bit(w, 20) << 4) | bits(w, 19, 16);
    return ins('fcmla', `${V(rd, '4s')}, ${V(rn, '4s')}, v${rm}.s[${bit(w, 11)}], #${((opcode >> 1) & 3) * 90}`);
  }
  const e = INDEXED[`${u}:${opcode}`];
  if (!e) return null;
  const [name, kind] = e;
  const l = bit(w, 21);
  const m = bit(w, 20);
  const h = bit(w, 11);
  let rm = bits(w, 19, 16);
  let index;
  let el;
  if (kind === 'f') {
    if (size < 2) return null;
    const sz = size & 1;
    if (sz) { if (l) return null; index = h; el = 'd'; } else { index = (h << 1) | l; el = 's'; }
    rm |= m << 4;
    const reg = `v${rm}.${el}[${index}]`;
    if (scalar) return ins(name, `${S(2 + sz, rd)}, ${S(2 + sz, rn)}, ${reg}`);
    const t = FP_ARR(sz, q);
    if (!t) return null;
    return ins(name, `${V(rd, t)}, ${V(rn, t)}, ${reg}`);
  }
  if (size === 1) { index = (h << 2) | (l << 1) | m; el = 'h'; } else if (size === 2) { index = (h << 1) | l; el = 's'; rm |= m << 4; } else return null;
  const reg = `v${rm}.${el}[${index}]`;
  if (kind === 'd') {
    if (size !== 2 || scalar) return null;
    return ins(name, `${V(rd, q ? '4s' : '2s')}, ${V(rn, q ? '16b' : '8b')}, v${rm}.4b[${index}]`);
  }
  if (scalar) {
    if (!['sqdmlal', 'sqdmlsl', 'sqdmull', 'sqdmulh', 'sqrdmulh', 'sqrdmlah', 'sqrdmlsh'].includes(name)) return null;
    if (kind === 'l') return ins(name, `${S(size + 1, rd)}, ${S(size, rn)}, ${reg}`);
    return ins(name, `${S(size, rd)}, ${S(size, rn)}, ${reg}`);
  }
  if (kind === 'l') return ins(`${name}${q ? '2' : ''}`, `${V(rd, WIDE[size])}, ${V(rn, arr(size, q))}, ${reg}`);
  const t = arr(size, q);
  return ins(name, `${V(rd, t)}, ${V(rn, t)}, ${reg}`);
}

function threeSameExtra(w, q, u, size, rm, rn, rd, scalar) {
  const opcode = bits(w, 14, 11);
  if (opcode < 2) { // SQRDMLAH / SQRDMLSH
    if (!u || size === 0 || size === 3) return null;
    const name = opcode ? 'sqrdmlsh' : 'sqrdmlah';
    if (scalar) return ins(name, `${S(size, rd)}, ${S(size, rn)}, ${S(size, rm)}`);
    const t = arr(size, q);
    return ins(name, `${V(rd, t)}, ${V(rn, t)}, ${V(rm, t)}`);
  }
  if (scalar) return null;
  if (opcode === 2) { // SDOT / UDOT
    if (size !== 2) return null;
    return ins(u ? 'udot' : 'sdot', `${V(rd, q ? '4s' : '2s')}, ${V(rn, q ? '16b' : '8b')}, ${V(rm, q ? '16b' : '8b')}`);
  }
  if (!u || size < 2 || (size === 3 && !q)) return null; // FCMLA / FCADD: single and double only here
  const t = arr(size, q);
  if ((opcode & 0xc) === 8) return ins('fcmla', `${V(rd, t)}, ${V(rn, t)}, ${V(rm, t)}, #${(opcode & 3) * 90}`);
  if ((opcode & 0xd) === 0xc) return ins('fcadd', `${V(rd, t)}, ${V(rn, t)}, ${V(rm, t)}, #${opcode & 2 ? 270 : 90}`);
  return null;
}

// scalar three same: key U:opcode -> sizes allowed ('d' = 64-bit only, 'any', 'hs' = 16 / 32)
const SCALAR_SAME = {
  '0:1': ['sqadd', 'any'], '1:1': ['uqadd', 'any'], '0:5': ['sqsub', 'any'], '1:5': ['uqsub', 'any'], '0:6': ['cmgt', 'd'], '1:6': ['cmhi', 'd'],
  '0:7': ['cmge', 'd'], '1:7': ['cmhs', 'd'], '0:8': ['sshl', 'd'], '1:8': ['ushl', 'd'], '0:9': ['sqshl', 'any'], '1:9': ['uqshl', 'any'],
  '0:10': ['srshl', 'd'], '1:10': ['urshl', 'd'], '0:11': ['sqrshl', 'any'], '1:11': ['uqrshl', 'any'], '0:16': ['add', 'd'], '1:16': ['sub', 'd'],
  '0:17': ['cmtst', 'd'], '1:17': ['cmeq', 'd'], '0:22': ['sqdmulh', 'hs'], '1:22': ['sqrdmulh', 'hs'],
};
const SCALAR_SAME_FP = { '0:0:3': 'fmulx', '0:0:4': 'fcmeq', '0:0:7': 'frecps', '0:1:7': 'frsqrts', '1:0:4': 'fcmge', '1:0:5': 'facge', '1:1:2': 'fabd', '1:1:4': 'fcmgt', '1:1:5': 'facgt' };

function scalarSame(w, u, size, rm, rn, rd) {
  const opcode = bits(w, 15, 11);
  if (opcode >= 24) {
    const name = SCALAR_SAME_FP[`${u}:${size >> 1}:${opcode & 7}`];
    if (!name) return null;
    const sz = 2 + (size & 1);
    return ins(name, `${S(sz, rd)}, ${S(sz, rn)}, ${S(sz, rm)}`);
  }
  const e = SCALAR_SAME[`${u}:${opcode}`];
  if (!e) return null;
  if ((e[1] === 'd' && size !== 3) || (e[1] === 'hs' && (size === 0 || size === 3))) return null;
  return ins(e[0], `${S(size, rd)}, ${S(size, rn)}, ${S(size, rm)}`);
}

const SCALAR_MISC = { // key U:opcode -> [name, kind]: any, d (64-bit), z (64-bit compare #0), n narrow
  '0:3': ['suqadd', 'any'], '0:7': ['sqabs', 'any'], '0:8': ['cmgt', 'z'], '0:9': ['cmeq', 'z'], '0:10': ['cmlt', 'z'], '0:11': ['abs', 'd'], '0:20': ['sqxtn', 'n'],
  '1:3': ['usqadd', 'any'], '1:7': ['sqneg', 'any'], '1:8': ['cmge', 'z'], '1:9': ['cmle', 'z'], '1:11': ['neg', 'd'], '1:18': ['sqxtun', 'n'], '1:20': ['uqxtn', 'n'],
};
const SCALAR_MISC_FP = {
  '0:0:26': 'fcvtns', '0:0:27': 'fcvtms', '0:0:28': 'fcvtas', '0:0:29': 'scvtf', '0:1:12': 'fcmgt', '0:1:13': 'fcmeq', '0:1:14': 'fcmlt', '0:1:26': 'fcvtps',
  '0:1:27': 'fcvtzs', '0:1:29': 'frecpe', '0:1:31': 'frecpx', '1:0:26': 'fcvtnu', '1:0:27': 'fcvtmu', '1:0:28': 'fcvtau', '1:0:29': 'ucvtf',
  '1:1:12': 'fcmge', '1:1:13': 'fcmle', '1:1:26': 'fcvtpu', '1:1:27': 'fcvtzu', '1:1:29': 'frsqrte',
};

function scalarMisc(w, u, size, rn, rd) {
  const opcode = bits(w, 16, 12);
  if (opcode === 22) { // FCVTXN
    if (!u || size !== 1) return null;
    return ins('fcvtxn', `s${rd}, d${rn}`);
  }
  if (opcode >= 12 && (opcode <= 15 || opcode >= 24)) {
    const name = SCALAR_MISC_FP[`${u}:${size >> 1}:${opcode}`];
    if (!name) return null;
    const sz = 2 + (size & 1);
    return ins(name, `${S(sz, rd)}, ${S(sz, rn)}${opcode <= 14 ? ', #0.0' : ''}`);
  }
  const e = SCALAR_MISC[`${u}:${opcode}`];
  if (!e) return null;
  const [name, kind] = e;
  if (kind === 'n') { if (size === 3) return null; return ins(name, `${S(size, rd)}, ${S(size + 1, rn)}`); }
  if ((kind === 'd' || kind === 'z') && size !== 3) return null;
  return ins(name, `${S(size, rd)}, ${S(size, rn)}${kind === 'z' ? ', #0' : ''}`);
}

function scalarPairwise(w, u, size, rn, rd) {
  const opcode = bits(w, 16, 12);
  if (!u) {
    if (opcode === 27 && size === 3) return ins('addp', `d${rd}, ${V(rn, '2d')}`);
    return null; // FP16 pairwise
  }
  const name = { 12: ['fmaxnmp', 'fminnmp'], 13: ['faddp', null], 15: ['fmaxp', 'fminp'] }[opcode]?.[size >> 1];
  if (!name) return null;
  const sz = size & 1;
  return ins(name, `${sz ? 'd' : 's'}${rd}, ${V(rn, sz ? '2d' : '2s')}`);
}

function scalarDiff(w, u, size, rm, rn, rd) {
  const opcode = bits(w, 15, 12);
  const name = { 9: 'sqdmlal', 11: 'sqdmlsl', 13: 'sqdmull' }[opcode];
  if (u || !name || size === 0 || size === 3) return null;
  return ins(name, `${S(size + 1, rd)}, ${S(size, rn)}, ${S(size, rm)}`);
}

function permute(w, q, size, rm, rn, rd) {
  const name = [null, 'uzp1', 'trn1', 'zip1', null, 'uzp2', 'trn2', 'zip2'][bits(w, 14, 12)];
  if (!name || (size === 3 && !q)) return null;
  const t = arr(size, q);
  return ins(name, `${V(rd, t)}, ${V(rn, t)}, ${V(rm, t)}`);
}

export function decodeFpSimd(w) {
  const op0 = bits(w, 31, 28);
  const op1 = bits(w, 24, 23);
  const op2 = bits(w, 22, 19);
  const op3 = bits(w, 18, 10);
  const q = bit(w, 30);
  const u = bit(w, 29);
  const size = bits(w, 23, 22);
  const rm = bits(w, 20, 16);
  const rn = bits(w, 9, 5);
  const rd = bits(w, 4, 0);
  if ((op0 & 5) === 1) { // scalar FP (x0x1)
    if (op1 & 2) return fpScalar(w);
    if (!(op2 & 4)) return fpConvFixed(w);
    if (!bits(w, 15, 10)) return fpConvInt(w);
    return fpScalar(w);
  }
  if ((op0 & 0xd) === 5) { // Advanced SIMD scalar (01x1)
    if (op1 === 0 && !(op2 & 0xc) && (op3 & 0x21) === 1) { // scalar copy: DUP (element) -> mov
      if (u || bits(w, 14, 11)) return null;
      const e = elemOf(bits(w, 20, 16));
      return e && ins('mov', `${S(e.size, rd)}, v${rn}.${EL[e.size]}[${e.index}]`);
    }
    if (op1 === 2 && (op3 & 1)) return shiftImm(w, 0, u, rn, rd, true);
    if (op1 & 2) return (op3 & 1) ? null : indexed(w, 0, u, size, rd, rn, true);
    if (!(op2 & 4) && (op3 & 0x21) === 0x21) return threeSameExtra(w, 0, u, size, rm, rn, rd, true);
    if ((op2 & 7) === 4 && (op3 & 0x183) === 2) return scalarMisc(w, u, size, rn, rd);
    if ((op2 & 7) === 6 && (op3 & 0x183) === 2) return scalarPairwise(w, u, size, rn, rd);
    if ((op2 & 4) && (op3 & 3) === 0) return scalarDiff(w, u, size, rm, rn, rd);
    if ((op2 & 4) && (op3 & 1)) return scalarSame(w, u, size, rm, rn, rd);
    return null;
  }
  if ((op0 & 9) !== 0) return null; // crypto, SVE-like spaces
  // Advanced SIMD vector (0xx0)
  if (!(op1 & 2) && !(op2 & 4) && (op0 & 0xb) === 0 && (op3 & 0x23) === 0) { // TBL / TBX
    if (bits(w, 23, 22)) return null;
    const len = bits(w, 14, 13) + 1;
    const t = q ? '16b' : '8b';
    return ins(bit(w, 12) ? 'tbx' : 'tbl', `${V(rd, t)}, ${list(rn, len, '16b')}, ${V(rm, t)}`);
  }
  if (!(op1 & 2) && !(op2 & 4) && (op0 & 0xb) === 0 && (op3 & 0x23) === 2) return permute(w, q, size, rm, rn, rd);
  if (!(op1 & 2) && !(op2 & 4) && (op0 & 0xb) === 2 && (op3 & 0x21) === 0) { // EXT
    const index = bits(w, 14, 11);
    if (bits(w, 23, 22) || (!q && index > 7)) return null;
    const t = q ? '16b' : '8b';
    return ins('ext', `${V(rd, t)}, ${V(rn, t)}, ${V(rm, t)}, #${hex(index)}`);
  }
  if ((op0 & 9) === 0 && op1 === 0 && !(op2 & 0xc) && (op3 & 0x21) === 1) return copy(w, q, u, rn, rd);
  if (op1 === 2 && op2 === 0 && (op3 & 1)) return modImm(w, q, u, rd);
  if (op1 === 2 && (op3 & 1)) return shiftImm(w, q, u, rn, rd, false);
  if (op1 & 2) return (op3 & 1) ? null : indexed(w, q, u, size, rd, rn, false);
  if (!(op2 & 4) && (op3 & 0x21) === 0x21) return threeSameExtra(w, q, u, size, rm, rn, rd, false);
  if ((op2 & 7) === 4 && (op3 & 0x183) === 2) return twoMisc(w, q, u, size, rn, rd);
  if ((op2 & 7) === 6 && (op3 & 0x183) === 2) return acrossLanes(w, q, u, size, rn, rd);
  if ((op2 & 4) && (op3 & 3) === 0) return threeDiff(w, q, u, size, rm, rn, rd);
  if ((op2 & 4) && (op3 & 1)) return threeSame(w, q, u, size, rm, rn, rd);
  return null;
}
