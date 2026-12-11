// AArch64 (A64) disassembler (D72, step 5). Syntax as llvm-mc / objdump (UAL-style A64): registers x0-x30,
// w0-w30, sp / wsp, xzr / wzr; the preferred aliases of the ARM ARM (mov, cmp, tst, neg, lsl, sxtw, cset,
// mul, ...); numbers in the 0x convention (D59), shift amounts and bit positions in decimal like LLVM.
// Scope: the whole integer instruction set of ARMv8.5-A (with LSE, RCPC, PAC, BTI, CRC32), scalar FP and
// the common Advanced SIMD instructions (a64simd.js); anything else is shown as ".inst 0x........".
// Branch and literal targets are absolute addresses (LLVM shows offsets).

import { MRS, MSR, SYS, HINT, DSB, DMB, ISB, PSTATE } from './a64sys.js';
import { decodeFpSimd, decodeSimdLdSt } from './a64simd.js';

// ---- formatting ----

/** Hex of a non-negative Number (any size up to 2^53) or BigInt. */
export const hex = (v) => `0x${v.toString(16).toUpperCase()}`;
/** Signed hex of a Number or BigInt. */
export const shex = (v) => (v < 0 ? `-${hex(-v)}` : hex(v));
export const imm = (v) => `#${shex(v)}`;

export const X = (n, sp = false) => (n === 31 ? (sp ? 'sp' : 'xzr') : `x${n}`);
export const W = (n, sp = false) => (n === 31 ? (sp ? 'wsp' : 'wzr') : `w${n}`);
export const R = (sf, n, sp = false) => (sf ? X(n, sp) : W(n, sp));

const COND = ['eq', 'ne', 'hs', 'lo', 'mi', 'pl', 'vs', 'vc', 'hi', 'ls', 'ge', 'lt', 'gt', 'le', 'al', 'nv'];
export const cond = (c) => COND[c];

export const bits = (w, hi, lo) => (w >>> lo) & ((2 ** (hi - lo + 1)) - 1);
export const bit = (w, n) => (w >>> n) & 1;
export const sext = (v, n) => (v & (1 << (n - 1)) ? v - (2 ** n) : v);

const ADDR = 2 ** 48;
/** pc + offset as a 48-bit address. */
export const rel = (pc, off) => (((pc + off) % ADDR) + ADDR) % ADDR;

export const ins = (mn, ops = '', extra = {}) => ({ len: 4, mn, ops, ...extra });

// ---- data processing: immediate ----

/** DecodeBitMasks of the ARM ARM: the immediate (BigInt) or null when reserved. */
function bitMask(sf, n, immr, imms) {
  const combined = (n << 6) | (~imms & 0x3f);
  if (!combined) return null;
  const len = 31 - Math.clz32(combined);
  if (len < 1) return null;
  const levels = (1 << len) - 1;
  if ((imms & levels) === levels) return null;
  const s = imms & levels;
  const r = immr & levels;
  const esize = 1 << len;
  const mask = (1n << BigInt(esize)) - 1n;
  let e = (1n << BigInt(s + 1)) - 1n;
  e = ((e >> BigInt(r)) | (e << BigInt(esize - r))) & mask;
  let v = 0n;
  for (let i = 0; i < (sf ? 64 : 32); i += esize) v |= e << BigInt(i);
  return v;
}

/** MoveWidePreferred of the ARM ARM (ORR immediate shown as mov only when MOVZ / MOVN cannot do it). */
function moveWidePreferred(sf, n, imms, immr) {
  const width = sf ? 64 : 32;
  if (sf && n !== 1) return false;
  if (!sf && !(n === 0 && !(imms & 0x20))) return false;
  if (imms < 16) return ((16 - (immr % 16)) % 16) <= 15 - imms;
  if (imms >= width - 15) return immr % 16 <= imms - (width - 15);
  return false;
}

function dataImm(w, pc) {
  const sf = bit(w, 31);
  const rd = bits(w, 4, 0);
  const rn = bits(w, 9, 5);
  switch (bits(w, 25, 23)) {
    case 0: case 1: { // ADR / ADRP
      const v = sext((bits(w, 23, 5) << 2) | bits(w, 30, 29), 21);
      if (!sf) { const t = rel(pc, v); return ins('adr', `${X(rd)}, ${hex(t)}`, { target: t, kind: 'data' }); }
      const t = rel(pc - (pc % 4096), v * 4096);
      return ins('adrp', `${X(rd)}, ${hex(t)}`, { target: t, kind: 'data' });
    }
    case 2: { // ADD / SUB immediate
      const op = bit(w, 30);
      const s = bit(w, 29);
      const sh = bit(w, 22);
      const v = bits(w, 21, 10);
      const shift = sh ? ', lsl #12' : '';
      if (!op && !s && !sh && !v && (rd === 31 || rn === 31)) return ins('mov', `${R(sf, rd, true)}, ${R(sf, rn, true)}`);
      if (s && rd === 31) return ins(op ? 'cmp' : 'cmn', `${R(sf, rn, true)}, #${hex(v)}${shift}`);
      return ins(`${op ? 'sub' : 'add'}${s ? 's' : ''}`, `${R(sf, rd, !s)}, ${R(sf, rn, true)}, #${hex(v)}${shift}`);
    }
    case 4: { // logical immediate
      const opc = bits(w, 30, 29);
      const n = bit(w, 22);
      const immr = bits(w, 21, 16);
      const imms = bits(w, 15, 10);
      if (!sf && n) return null;
      const v = bitMask(sf, n, immr, imms);
      if (v === null) return null;
      if (opc === 3 && rd === 31) return ins('tst', `${R(sf, rn)}, #${hex(v)}`);
      if (opc === 1 && rn === 31 && !moveWidePreferred(sf, n, imms, immr)) return ins('mov', `${R(sf, rd, true)}, #${sf ? hex(v) : shex(sext(Number(v), 32))}`);
      return ins(['and', 'orr', 'eor', 'ands'][opc], `${R(sf, rd, opc !== 3)}, ${R(sf, rn)}, #${hex(v)}`);
    }
    case 5: { // move wide
      const opc = bits(w, 30, 29);
      const hw = bits(w, 22, 21);
      const v = bits(w, 20, 5);
      if (opc === 1 || (!sf && hw > 1)) return null;
      const width = sf ? 64 : 32;
      const shifted = BigInt(v) << BigInt(hw * 16);
      if (opc === 2 && !(v === 0 && hw)) return ins('mov', `${R(sf, rd)}, #${sf ? hex(shifted) : shex(sext(Number(shifted), 32))}`);
      if (opc === 0 && !(v === 0 && hw) && !(!sf && v === 0xffff)) {
        const m = (1n << BigInt(width)) - 1n;
        let r = ~shifted & m;
        if (r >> BigInt(width - 1)) r -= 1n << BigInt(width);
        return ins('mov', `${R(sf, rd)}, #${shex(r)}`);
      }
      return ins(['movn', null, 'movz', 'movk'][opc], `${R(sf, rd)}, #${hex(v)}${hw ? `, lsl #${hw * 16}` : ''}`);
    }
    case 6: { // bitfield
      const opc = bits(w, 30, 29);
      const n = bit(w, 22);
      const immr = bits(w, 21, 16);
      const imms = bits(w, 15, 10);
      if (opc === 3 || n !== sf || (!sf && (immr > 31 || imms > 31))) return null;
      const size = sf ? 64 : 32;
      const d = R(sf, rd);
      const s = R(sf, rn);
      if (opc === 0) { // SBFM
        if (immr === 0 && (imms === 7 || imms === 15 || (sf && imms === 31))) return ins(['sxtb', 'sxth', , 'sxtw'][imms >> 3], `${d}, ${W(rn)}`);
        if (imms === size - 1) return ins('asr', `${d}, ${s}, #${immr}`);
        if (imms < immr) return ins('sbfiz', `${d}, ${s}, #${size - immr}, #${imms + 1}`);
        return ins('sbfx', `${d}, ${s}, #${immr}, #${imms - immr + 1}`);
      }
      if (opc === 2) { // UBFM
        if (imms === size - 1) return ins('lsr', `${d}, ${s}, #${immr}`);
        if (imms + 1 === immr) return ins('lsl', `${d}, ${s}, #${size - 1 - imms}`);
        if (!sf && immr === 0 && (imms === 7 || imms === 15)) return ins(imms === 7 ? 'uxtb' : 'uxth', `${d}, ${W(rn)}`);
        if (imms < immr) return ins('ubfiz', `${d}, ${s}, #${size - immr}, #${imms + 1}`);
        return ins('ubfx', `${d}, ${s}, #${immr}, #${imms - immr + 1}`);
      }
      if (imms < immr) { // BFM
        if (rn === 31) return ins('bfc', `${d}, #${size - immr}, #${imms + 1}`);
        return ins('bfi', `${d}, ${s}, #${size - immr}, #${imms + 1}`);
      }
      return ins('bfxil', `${d}, ${s}, #${immr}, #${imms - immr + 1}`);
    }
    case 7: { // EXTR
      const rm = bits(w, 20, 16);
      const imms = bits(w, 15, 10);
      if (bits(w, 30, 29) || bit(w, 21) || bit(w, 22) !== sf || (!sf && imms > 31)) return null;
      if (rn === rm) return ins('ror', `${R(sf, rd)}, ${R(sf, rn)}, #${imms}`);
      return ins('extr', `${R(sf, rd)}, ${R(sf, rn)}, ${R(sf, rm)}, #${hex(imms)}`);
    }
    default: return null;
  }
}

// ---- branches, exceptions, system ----

function sysText(w) {
  const l = bit(w, 21);
  const op0 = bits(w, 20, 19);
  const op1 = bits(w, 18, 16);
  const crn = bits(w, 15, 12);
  const crm = bits(w, 11, 8);
  const op2 = bits(w, 7, 5);
  const rt = bits(w, 4, 0);
  const generic = `s${op0}_${op1}_c${crn}_c${crm}_${op2}`;
  if (op0 === 0) {
    // hints, barriers, PSTATE; LLVM shows everything else as a generic MSR / MRS
    const t = l ? null : systemOp0(op1, crn, crm, op2, rt);
    if (t) return t;
    return l ? `mrs ${X(rt)}, ${generic}` : `msr ${generic}, ${X(rt)}`;
  }
  if (op0 === 1) { // SYS / SYSL
    const key = (op1 << 11) | (crn << 7) | (crm << 3) | op2;
    if (l) return `sysl ${X(rt)}, #${hex(op1)}, c${crn}, c${crm}, #${hex(op2)}`;
    const alias = SYS[key];
    if (alias) {
      if (rt === 31 && alias[1]) return alias[1];
      if (rt !== 31 && alias[0] && !/^sys /.test(alias[0])) return alias[0].replace(/x1$/, X(rt));
    }
    return `sys #${hex(op1)}, c${crn}, c${crm}, #${hex(op2)}${rt === 31 ? '' : `, ${X(rt)}`}`;
  }
  const key = ((op0 & 1) << 14) | (op1 << 11) | (crn << 7) | (crm << 3) | op2;
  const name = (l ? MRS[key] : (key in MSR ? MSR[key] || null : MRS[key])) ?? generic;
  return l ? `mrs ${X(rt)}, ${name}` : `msr ${name}, ${X(rt)}`;
}

function systemOp0(op1, crn, crm, op2, rt) {
  if (crn === 4) return rt === 31 ? PSTATE[(op1 << 7) | (op2 << 4) | crm] ?? null : null; // MSR (immediate)
  if (crn === 2 && op1 === 3 && rt === 31) return HINT[(crm << 3) | op2] ?? null;
  if (crn === 3 && op1 === 3 && rt === 31) {
    switch (op2) {
      case 2: return crm === 15 ? 'clrex' : `clrex #${crm}`;
      case 4: return DSB[crm];
      case 5: return DMB[crm];
      case 6: return ISB[crm];
      case 7: return crm === 0 ? 'sb' : null;
      default: return null;
    }
  }
  return null;
}

function branchSys(w, pc) {
  const top = bits(w, 31, 29);
  if (top === 2 && !bit(w, 25)) { // B.cond
    if (bit(w, 24) || bit(w, 4)) return null;
    const t = rel(pc, sext(bits(w, 23, 5), 19) * 4);
    return ins(`b.${cond(bits(w, 3, 0))}`, hex(t), { target: t, kind: 'branch' });
  }
  if (top === 6) {
    if (bits(w, 25, 24) === 0) { // exception generation
      const opc = bits(w, 23, 21);
      const ll = bits(w, 1, 0);
      const v = bits(w, 20, 5);
      if (bits(w, 4, 2)) return null;
      const name = { '0:1': 'svc', '0:2': 'hvc', '0:3': 'smc', '1:0': 'brk', '2:0': 'hlt', '5:1': 'dcps1', '5:2': 'dcps2', '5:3': 'dcps3' }[`${opc}:${ll}`];
      if (!name) return null;
      if (name.startsWith('dcps') && v === 0) return ins(name);
      return ins(name, `#${hex(v)}`, name === 'svc' || name === 'hvc' || name === 'smc' ? { kind: 'call' } : {});
    }
    if (bits(w, 25, 22) === 4) { // system
      const t = sysText(w);
      if (t === null) return null;
      const sp = t.indexOf(' ');
      return sp < 0 ? ins(t) : ins(t.slice(0, sp), t.slice(sp + 1));
    }
    if (bit(w, 25)) return branchReg(w);
    return null;
  }
  if ((top & 3) === 0) { // B / BL
    const t = rel(pc, sext(bits(w, 25, 0), 26) * 4);
    return top === 4 ? ins('bl', hex(t), { target: t, kind: 'call' }) : ins('b', hex(t), { target: t, kind: 'jump' });
  }
  if ((top & 3) === 1) {
    const sf = bit(w, 31);
    const rt = bits(w, 4, 0);
    if (!bit(w, 25)) { // CBZ / CBNZ
      const t = rel(pc, sext(bits(w, 23, 5), 19) * 4);
      return ins(bit(w, 24) ? 'cbnz' : 'cbz', `${R(sf, rt)}, ${hex(t)}`, { target: t, kind: 'branch' });
    }
    // TBZ / TBNZ
    const b = (sf << 5) | bits(w, 23, 19);
    const t = rel(pc, sext(bits(w, 18, 5), 14) * 4);
    return ins(bit(w, 24) ? 'tbnz' : 'tbz', `${R(sf, rt)}, #${b}, ${hex(t)}`, { target: t, kind: 'branch' });
  }
  return null;
}

function branchReg(w) {
  const opc = bits(w, 24, 21);
  const op2 = bits(w, 20, 16);
  const op3 = bits(w, 15, 10);
  const rn = bits(w, 9, 5);
  const op4 = bits(w, 4, 0);
  if (op2 !== 31) return null;
  if (op3 === 0 && op4 === 0) {
    if (opc === 0) return ins('br', X(rn), { kind: 'jump' });
    if (opc === 1) return ins('blr', X(rn), { kind: 'call' });
    if (opc === 2) return ins('ret', rn === 30 ? '' : X(rn), { kind: 'return' });
    if (rn === 31 && opc === 4) return ins('eret', '', { kind: 'return' });
    if (rn === 31 && opc === 5) return ins('drps', '', { kind: 'return' });
    return null;
  }
  if (op3 === 2 || op3 === 3) { // pointer authentication
    const b = op3 === 3 ? 'b' : 'a';
    if (op4 === 31) {
      if (opc === 0) return ins(`bra${b}z`, X(rn), { kind: 'jump' });
      if (opc === 1) return ins(`blra${b}z`, X(rn), { kind: 'call' });
      if (rn === 31 && opc === 2) return ins(`reta${b}`, '', { kind: 'return' });
      if (rn === 31 && opc === 4) return ins(`ereta${b}`, '', { kind: 'return' });
    }
    if (opc === 8) return ins(`bra${b}`, `${X(rn)}, ${X(op4, true)}`, { kind: 'jump' });
    if (opc === 9) return ins(`blra${b}`, `${X(rn)}, ${X(op4, true)}`, { kind: 'call' });
  }
  return null;
}

// ---- loads and stores ----

/** "[xn, #imm]", "[xn]" (imm 0), pre-index "[xn, #imm]!", post-index "[xn], #imm" */
export function addr(rn, v, mode = 'offset') {
  const base = X(rn, true);
  if (mode === 'pre') return `[${base}, #${shex(v)}]!`;
  if (mode === 'post') return `[${base}], #${shex(v)}`;
  return v ? `[${base}, #${shex(v)}]` : `[${base}]`;
}

const PRF_TYPE = ['pld', 'pli', 'pst'];
const prfop = (v) => {
  const type = v >> 3;
  const target = (v >> 1) & 3;
  if (type > 2 || target > 2) return `#${hex(v)}`;
  return `${PRF_TYPE[type]}l${target + 1}${v & 1 ? 'strm' : 'keep'}`;
};

/**
 * size:V:opc of LDR / STR (all addressing modes): [mnemonic stem, register kind, scale] or null.
 * Stems: str/ldr/ldrsb/...; kinds: w x b h s d q prf.
 */
function regClass(size, v, opc) {
  if (v) {
    if (size === 0) return [['str', 'ldr', 'str', 'ldr'][opc], opc >= 2 ? 'q' : 'b', opc >= 2 ? 4 : 0];
    if (opc >= 2) return null;
    return [opc ? 'ldr' : 'str', ['b', 'h', 's', 'd'][size], size];
  }
  const sz = ['b', 'h', '', ''][size];
  if (opc === 0) return [`str${sz}`, size === 3 ? 'x' : 'w', size];
  if (opc === 1) return [`ldr${sz}`, size === 3 ? 'x' : 'w', size];
  if (size === 3) return opc === 2 ? ['prfm', 'prf', 3] : null;
  if (size === 2) return opc === 2 ? ['ldrsw', 'x', 2] : null;
  return [`ldrs${sz}`, opc === 2 ? 'x' : 'w', size];
}

export const reg = (kind, n) => {
  if (kind === 'x') return X(n);
  if (kind === 'w') return W(n);
  if (kind === 'prf') return prfop(n);
  return `${kind}${n}`;
};

function unscaledName(stem, form) {
  // unscaled (stur, ldur, ldursb, prfum), unprivileged (sttr, ldtr, ldtrsb)
  if (stem === 'prfm') return form === 'u' ? 'prfum' : null;
  const ldst = stem.slice(0, 2);
  const rest = stem.slice(3); // after "ldr" / "str": b, h, sb, sh, sw, ''
  return `${ldst}${form === 'u' ? 'ur' : 'tr'}${rest}`;
}

function loadStore(w, pc) {
  const op0 = bits(w, 31, 28);
  const v = bit(w, 26);
  const op2 = bits(w, 24, 23);
  const op3 = bits(w, 21, 16);
  const op4 = bits(w, 11, 10);
  const rt = bits(w, 4, 0);
  const rn = bits(w, 9, 5);
  if ((op0 & 0xb) === 0 && v) return decodeSimdLdSt(w);
  if ((op0 & 3) === 0) return v || bit(w, 24) ? null : exclusive(w);
  if ((op0 & 3) === 1) {
    if (op2 & 2) { // RCPC2 unscaled (ldapur / stlur)
      if (v || op4 || (op3 & 0x20)) return null;
      const size = bits(w, 31, 30);
      const opc = bits(w, 23, 22);
      const off = sext(bits(w, 20, 12), 9);
      const table = [
        ['stlurb', 'w'], ['ldapurb', 'w'], ['ldapursb', 'x'], ['ldapursb', 'w'],
        ['stlurh', 'w'], ['ldapurh', 'w'], ['ldapursh', 'x'], ['ldapursh', 'w'],
        ['stlur', 'w'], ['ldapur', 'w'], ['ldapursw', 'x'], null,
        ['stlur', 'x'], ['ldapur', 'x'], null, null,
      ][(size << 2) | opc];
      return table ? ins(table[0], `${reg(table[1], rt)}, ${addr(rn, off)}`) : null;
    }
    // load literal
    const opc = bits(w, 31, 30);
    const t = rel(pc, sext(bits(w, 23, 5), 19) * 4);
    let r;
    if (v) r = opc === 3 ? null : ['ldr', ['s', 'd', 'q'][opc]];
    else r = [['ldr', 'w'], ['ldr', 'x'], ['ldrsw', 'x'], ['prfm', 'prf']][opc];
    if (!r) return null;
    return ins(r[0], `${reg(r[1], rt)}, ${hex(t)}`, { target: t, kind: 'data' });
  }
  if ((op0 & 3) === 2) return pair(w);
  // (op0 & 3) === 3: register loads / stores
  const size = bits(w, 31, 30);
  const opc = bits(w, 23, 22);
  if (op2 & 2) { // unsigned immediate
    const c = regClass(size, v, opc);
    if (!c) return null;
    const off = bits(w, 21, 10) * (2 ** c[2]);
    return ins(c[0], `${reg(c[1], rt)}, ${addr(rn, off)}`);
  }
  if (!(op3 & 0x20)) {
    const c = regClass(size, v, opc);
    if (!c) return null;
    const off = sext(bits(w, 20, 12), 9);
    if (op4 === 0) { const mn = unscaledName(c[0], 'u'); return mn && ins(mn, `${reg(c[1], rt)}, ${addr(rn, off)}`); }
    if (op4 === 2) {
      if (v) return null;
      const mn = unscaledName(c[0], 't');
      return mn && ins(mn, `${reg(c[1], rt)}, ${addr(rn, off)}`);
    }
    if (c[0] === 'prfm') return null;
    return ins(c[0], `${reg(c[1], rt)}, ${addr(rn, off, op4 === 1 ? 'post' : 'pre')}`);
  }
  if (op4 === 0) return v ? null : atomic(w);
  if (op4 === 2) { // register offset
    const c = regClass(size, v, opc);
    if (!c) return null;
    const option = bits(w, 15, 13);
    if (!(option & 2)) return null;
    const s = bit(w, 12);
    const rm = bits(w, 20, 16);
    // RPRFM (range prefetch): PRFM register with Rt<4:3> = 11; operation = option<2>:option<0>:S:Rt<2:0>
    if (c[0] === 'prfm' && (rt >> 3) === 3) return ins('rprfm', `#${((option >> 2) << 5) | ((option & 1) << 4) | (s << 3) | (rt & 7)}, ${X(rm)}, [${X(rn, true)}]`);
    const amount = s ? c[2] : 0;
    const ext = ['', '', 'uxtw', 'lsl', '', '', 'sxtw', 'sxtx'][option];
    const m = option & 1 ? X(rm) : W(rm);
    let tail = '';
    if (ext === 'lsl') tail = s ? `, lsl #${amount}` : '';
    else tail = `, ${ext}${s ? ` #${amount}` : ''}`;
    return ins(c[0], `${reg(c[1], rt)}, [${X(rn, true)}, ${m}${tail}]`);
  }
  // PAC loads: LDRAA / LDRAB
  if (v || size !== 3) return null;
  const off = sext((bit(w, 22) << 9) | bits(w, 20, 12), 10) * 8;
  return ins(bit(w, 23) ? 'ldrab' : 'ldraa', `${X(rt)}, ${addr(rn, off, bit(w, 11) ? 'pre' : 'offset')}`);
}

function pair(w) {
  const opc = bits(w, 31, 30);
  const v = bit(w, 26);
  const mode = bits(w, 24, 23);
  const l = bit(w, 22);
  const rt2 = bits(w, 14, 10);
  const rn = bits(w, 9, 5);
  const rt = bits(w, 4, 0);
  let kind;
  let scale;
  let mn = l ? 'ldp' : 'stp';
  if (v) {
    if (opc === 3) return null;
    kind = ['s', 'd', 'q'][opc];
    scale = 2 + opc;
  } else {
    if (opc === 3) return null;
    if (opc === 1) {
      if (!l || mode === 0) return null; // STGP (MTE) / no LDNPSW
      mn = 'ldpsw';
      kind = 'x';
      scale = 2;
    } else {
      kind = opc ? 'x' : 'w';
      scale = opc ? 3 : 2;
    }
  }
  if (mode === 0) mn = l ? 'ldnp' : 'stnp';
  const off = sext(bits(w, 21, 15), 7) * (2 ** scale);
  const am = mode === 1 ? 'post' : mode === 3 ? 'pre' : 'offset';
  return ins(mn, `${reg(kind, rt)}, ${reg(kind, rt2)}, ${addr(rn, off, am)}`);
}

function exclusive(w) {
  const size = bits(w, 31, 30);
  const o2 = bit(w, 23);
  const l = bit(w, 22);
  const o1 = bit(w, 21);
  const rs = bits(w, 20, 16);
  const o0 = bit(w, 15);
  const rt2 = bits(w, 14, 10);
  const rn = bits(w, 9, 5);
  const rt = bits(w, 4, 0);
  const sz = ['b', 'h', '', ''][size];
  const r = size === 3 ? X : W;
  const base = `[${X(rn, true)}]`;
  if (o1 && !(size & 2) && !o2) { // CASP
    if (rt2 !== 31 || (rs & 1) || (rt & 1)) return null;
    const p = size ? X : W;
    return ins(`casp${l ? 'a' : ''}${o0 ? 'l' : ''}`, `${p(rs)}, ${p(rs + 1)}, ${p(rt)}, ${p(rt + 1)}, ${base}`);
  }
  if (o1 && o2) { // CAS
    if (rt2 !== 31) return null;
    return ins(`cas${l ? 'a' : ''}${o0 ? 'l' : ''}${sz}`, `${r(rs)}, ${r(rt)}, ${base}`);
  }
  if (o1) { // exclusive pairs (size 1x)
    const p = size === 3 ? X : W;
    if (l) return ins(o0 ? 'ldaxp' : 'ldxp', `${p(rt)}, ${p(rt2)}, ${base}`);
    return ins(o0 ? 'stlxp' : 'stxp', `${W(rs)}, ${p(rt)}, ${p(rt2)}, ${base}`);
  }
  if (!o2) {
    if (l) return ins(`${o0 ? 'ldaxr' : 'ldxr'}${sz}`, `${r(rt)}, ${base}`);
    return ins(`${o0 ? 'stlxr' : 'stxr'}${sz}`, `${W(rs)}, ${r(rt)}, ${base}`);
  }
  // ordered (LDAR / STLR / LDLAR / STLLR)
  const mn = l ? (o0 ? 'ldar' : 'ldlar') : (o0 ? 'stlr' : 'stllr');
  return ins(`${mn}${sz}`, `${r(rt)}, ${base}`);
}

const ATOMIC = ['add', 'clr', 'eor', 'set', 'smax', 'smin', 'umax', 'umin'];

function atomic(w) {
  const size = bits(w, 31, 30);
  const a = bit(w, 23);
  const r = bit(w, 22);
  const rs = bits(w, 20, 16);
  const o3 = bit(w, 15);
  const opc = bits(w, 14, 12);
  const rn = bits(w, 9, 5);
  const rt = bits(w, 4, 0);
  const sz = ['b', 'h', '', ''][size];
  const reg2 = size === 3 ? X : W;
  const base = `[${X(rn, true)}]`;
  const ar = `${a ? 'a' : ''}${r ? 'l' : ''}`;
  if (!o3) {
    if (!a && rt === 31) return ins(`st${ATOMIC[opc]}${r ? 'l' : ''}${sz}`, `${reg2(rs)}, ${base}`);
    return ins(`ld${ATOMIC[opc]}${ar}${sz}`, `${reg2(rs)}, ${reg2(rt)}, ${base}`);
  }
  if (opc === 0) return ins(`swp${ar}${sz}`, `${reg2(rs)}, ${reg2(rt)}, ${base}`);
  if (opc === 4 && a && !r && rs === 31) return ins(`ldapr${sz}`, `${reg2(rt)}, ${base}`);
  return null;
}

// ---- data processing: register ----

const SHIFT = ['lsl', 'lsr', 'asr', 'ror'];
const shifted = (sf, rm, type, amount) => `${R(sf, rm)}${amount || type ? `, ${SHIFT[type]} #${amount}` : ''}`;

function dataReg(w) {
  const sf = bit(w, 31);
  const op = bit(w, 30);
  const s = bit(w, 29);
  const rm = bits(w, 20, 16);
  const rn = bits(w, 9, 5);
  const rd = bits(w, 4, 0);
  const op1 = bit(w, 28);
  const op2 = bits(w, 24, 21);
  if (!op1) {
    if (!(op2 & 8)) { // logical shifted register
      const opc = bits(w, 30, 29);
      const type = bits(w, 23, 22);
      const n = bit(w, 21);
      const amount = bits(w, 15, 10);
      if (!sf && amount > 31) return null;
      const src = shifted(sf, rm, type, amount);
      if (opc === 1 && rn === 31) {
        if (!n && !type && !amount) return ins('mov', `${R(sf, rd)}, ${R(sf, rm)}`);
        if (n) return ins('mvn', `${R(sf, rd)}, ${src}`);
      }
      if (opc === 3 && !n && rd === 31) return ins('tst', `${R(sf, rn)}, ${src}`);
      const mn = [['and', 'bic'], ['orr', 'orn'], ['eor', 'eon'], ['ands', 'bics']][opc][n];
      return ins(mn, `${R(sf, rd)}, ${R(sf, rn)}, ${src}`);
    }
    if (!(op2 & 1)) { // add / sub shifted register
      const type = bits(w, 23, 22);
      const amount = bits(w, 15, 10);
      if (type === 3 || (!sf && amount > 31)) return null;
      const src = shifted(sf, rm, type, amount);
      if (s && rd === 31) return ins(op ? 'cmp' : 'cmn', `${R(sf, rn)}, ${src}`);
      if (op && rn === 31) return ins(s ? 'negs' : 'neg', `${R(sf, rd)}, ${src}`);
      return ins(`${op ? 'sub' : 'add'}${s ? 's' : ''}`, `${R(sf, rd)}, ${R(sf, rn)}, ${src}`);
    }
    // add / sub extended register
    const opt = bits(w, 23, 22);
    const option = bits(w, 15, 13);
    const amount = bits(w, 12, 10);
    if (opt || amount > 4) return null;
    const m = (option & 3) === 3 ? X(rm) : W(rm);
    const useLsl = (rd === 31 && !s) || rn === 31 ? option === (sf ? 3 : 2) : false;
    const ext = useLsl ? (amount ? `, lsl #${amount}` : '') : `, ${['uxtb', 'uxth', 'uxtw', 'uxtx', 'sxtb', 'sxth', 'sxtw', 'sxtx'][option]}${amount ? ` #${amount}` : ''}`;
    const src = `${sf ? m : W(rm)}${ext}`;
    if (s && rd === 31) return ins(op ? 'cmp' : 'cmn', `${R(sf, rn, true)}, ${src}`);
    return ins(`${op ? 'sub' : 'add'}${s ? 's' : ''}`, `${R(sf, rd, !s)}, ${R(sf, rn, true)}, ${src}`);
  }
  if (op2 === 0) { // add / sub with carry, RMIF, SETF
    const op3 = bits(w, 15, 10);
    if (op3 === 0) {
      if (op && rn === 31) return ins(s ? 'ngcs' : 'ngc', `${R(sf, rd)}, ${R(sf, rm)}`);
      return ins(`${op ? 'sbc' : 'adc'}${s ? 's' : ''}`, `${R(sf, rd)}, ${R(sf, rn)}, ${R(sf, rm)}`);
    }
    if ((op3 & 0x1f) === 1 && sf && !op && s && !bit(w, 4)) return ins('rmif', `${X(rn)}, #${bits(w, 20, 15)}, #${hex(bits(w, 3, 0))}`);
    if ((op3 & 0xf) === 2 && !sf && !op && s && !rm && bits(w, 4, 0) === 13) return ins(bit(w, 14) ? 'setf16' : 'setf8', W(rn));
    return null;
  }
  if (op2 === 2) { // conditional compare
    if (!s || bit(w, 10) || bit(w, 4)) return null;
    const b = bit(w, 11) ? `#${hex(rm)}` : R(sf, rm);
    return ins(op ? 'ccmp' : 'ccmn', `${R(sf, rn)}, ${b}, #${hex(bits(w, 3, 0))}, ${cond(bits(w, 15, 12))}`);
  }
  if (op2 === 4) { // conditional select
    if (s || bit(w, 11)) return null;
    const o2 = bit(w, 10);
    const c = bits(w, 15, 12);
    const inv = cond(c ^ 1);
    const d = R(sf, rd);
    if (c < 14 && rm === rn && o2) {
      if (!op) return rn === 31 ? ins('cset', `${d}, ${inv}`) : ins('cinc', `${d}, ${R(sf, rn)}, ${inv}`);
      return ins('cneg', `${d}, ${R(sf, rn)}, ${inv}`);
    }
    if (c < 14 && rm === rn && op && !o2) return rn === 31 ? ins('csetm', `${d}, ${inv}`) : ins('cinv', `${d}, ${R(sf, rn)}, ${inv}`);
    return ins([['csel', 'csinc'], ['csinv', 'csneg']][op][o2], `${d}, ${R(sf, rn)}, ${R(sf, rm)}, ${cond(c)}`);
  }
  if (op2 === 6) return op ? dataReg1(w) : dataReg2(w);
  if (op2 & 8) { // 3-source
    const op31 = bits(w, 23, 21);
    const o0 = bit(w, 15);
    const ra = bits(w, 14, 10);
    if (bits(w, 30, 29)) return null;
    if (op31 === 0) {
      if (ra === 31) return ins(o0 ? 'mneg' : 'mul', `${R(sf, rd)}, ${R(sf, rn)}, ${R(sf, rm)}`);
      return ins(o0 ? 'msub' : 'madd', `${R(sf, rd)}, ${R(sf, rn)}, ${R(sf, rm)}, ${R(sf, ra)}`);
    }
    if (!sf) return null;
    if (op31 === 1 || op31 === 5) {
      const u = op31 === 5 ? 'u' : 's';
      if (ra === 31) return ins(`${u}${o0 ? 'mnegl' : 'mull'}`, `${X(rd)}, ${W(rn)}, ${W(rm)}`);
      return ins(`${u}${o0 ? 'msubl' : 'maddl'}`, `${X(rd)}, ${W(rn)}, ${W(rm)}, ${X(ra)}`);
    }
    if ((op31 === 2 || op31 === 6) && !o0) return ins(op31 === 6 ? 'umulh' : 'smulh', `${X(rd)}, ${X(rn)}, ${X(rm)}`);
    return null;
  }
  return null;
}

function dataReg2(w) {
  const sf = bit(w, 31);
  const s = bit(w, 29);
  const opcode = bits(w, 15, 10);
  const rm = bits(w, 20, 16);
  const rn = bits(w, 9, 5);
  const rd = bits(w, 4, 0);
  if (s) return null;
  const three = (mn) => ins(mn, `${R(sf, rd)}, ${R(sf, rn)}, ${R(sf, rm)}`);
  switch (opcode) {
    case 2: return three('udiv');
    case 3: return three('sdiv');
    case 8: return three('lsl');
    case 9: return three('lsr');
    case 10: return three('asr');
    case 11: return three('ror');
    case 12: return sf ? ins('pacga', `${X(rd)}, ${X(rn)}, ${X(rm, true)}`) : null;
    default: break;
  }
  if (opcode >= 16 && opcode <= 23) {
    const sz = opcode & 3;
    if ((sz === 3) !== !!sf) return null;
    return ins(`crc32${opcode & 4 ? 'c' : ''}${'bhwx'[sz]}`, `${W(rd)}, ${W(rn)}, ${sz === 3 ? X(rm) : W(rm)}`);
  }
  return null;
}

const PAC = ['pacia', 'pacib', 'pacda', 'pacdb', 'autia', 'autib', 'autda', 'autdb'];

function dataReg1(w) {
  const sf = bit(w, 31);
  const op2 = bits(w, 20, 16);
  const opcode = bits(w, 15, 10);
  const rn = bits(w, 9, 5);
  const rd = bits(w, 4, 0);
  if (bit(w, 29)) return null;
  if (op2 === 0) {
    switch (opcode) {
      case 0: return ins('rbit', `${R(sf, rd)}, ${R(sf, rn)}`);
      case 1: return ins('rev16', `${R(sf, rd)}, ${R(sf, rn)}`);
      case 2: return ins(sf ? 'rev32' : 'rev', `${R(sf, rd)}, ${R(sf, rn)}`);
      case 3: return sf ? ins('rev', `${X(rd)}, ${X(rn)}`) : null;
      case 4: return ins('clz', `${R(sf, rd)}, ${R(sf, rn)}`);
      case 5: return ins('cls', `${R(sf, rd)}, ${R(sf, rn)}`);
      default: return null;
    }
  }
  if (op2 === 1 && sf) {
    if (opcode < 8) return ins(PAC[opcode], `${X(rd)}, ${X(rn, true)}`);
    if (opcode < 16 && rn === 31) return ins(PAC[opcode - 8].replace(/(..)$/, 'z$1'), X(rd));
    if (opcode === 16 && rn === 31) return ins('xpaci', X(rd));
    if (opcode === 17 && rn === 31) return ins('xpacd', X(rd));
  }
  return null;
}

// ---- top level ----

export function decodeA64(w, pc) {
  const op0 = bits(w, 28, 25);
  if ((op0 & 0xe) === 8) return dataImm(w, pc);
  if ((op0 & 0xe) === 0xa) return branchSys(w, pc);
  if ((op0 & 5) === 4) return loadStore(w, pc);
  if ((op0 & 7) === 5) return dataReg(w);
  if ((op0 & 7) === 7) return decodeFpSimd(w);
  return null;
}

function decode(data, off, pc) {
  if (off + 4 > data.length) {
    const parts = [];
    for (let i = off; i < data.length; i++) parts.push(hex(data[i]));
    return { len: data.length - off, mn: '.byte', ops: parts.join(','), invalid: true };
  }
  const w = (data[off] | (data[off + 1] << 8) | (data[off + 2] << 16) | (data[off + 3] << 24)) >>> 0;
  const r = decodeA64(w, pc);
  if (r) return r;
  return { len: 4, mn: '.inst', ops: `0x${w.toString(16).toUpperCase().padStart(8, '0')}`, invalid: true };
}

function vectors64() {
  return [{ name: 'Start of the data', rel: 0, insn: true }];
}

export const A64 = {
  id: 'a64', name: 'ARM AArch64 (A64)', addrDigits: 12, addrMask: 2 ** 48 - 1, maxLen: 4, align: 4, avgLen: 4, word: 4, endian: 'le',
  decode, vectors: vectors64,
};
