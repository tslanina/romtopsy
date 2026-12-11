// The table search (tables.js, D154) for the second wave of CPUs (D173): MIPS, RISC-V, AArch64, H8 (H8/300,
// H8/300H, H8S) and TLCS-900/H. The same scheme as the first wave: at a load, the symbolic value of its address
// (symbolic.js: a constant base plus an index times a scale) from the straight run of instructions before it,
// the size and sign of the load, and a bound of the index (a mask, a compare) when the code gives one.
// Each rule reads the operands as the decoder writes them (normInsn: { mn, ops, a: operands }). No DOM.

import { numv, maskBound, K, D, U, add, shl, symBefore, boundBefore, ppcDef, boundPpc } from './symbolic.js';
import { sdaOf } from '../disasm/ppc.js';

// ---- MIPS and RISC-V: three operands, the destination first; disp(base) memory operands ----

const RISC_LOAD = /^(lb|lbu|lh|lhu|lw|lwu|ld|lwc1|ldc1|flw|fld|flh)$/;
// instructions whose first operand is not written (stores, branches, compares into nothing, system)
const RISC_NOWRITE = /^(s[bhwd]|swc1|sdc1|fs[hwd]|b|beq|bne|blt|bge|bltu|bgeu|beqz|bnez|bgtz|blez|bltz|bgez|bgezal|bltzal|j|jr|jalr|jal|ret|nop|sync|syscall|break|ecall|ebreak|fence|cache|mtc\d|mthi|mtlo|ctc\d|csrw|tlb|eret)/;
const isZero = (r) => r === '$zero' || r === '$0' || r === 'zero' || r === 'x0';

function riscDef(mips) {
  return (h, reg, valueOf) => {
    const { mn } = h.n;
    const a = h.n.a;
    if (a[0] !== reg || RISC_NOWRITE.test(mn)) return undefined;
    const vo = (r) => (isZero(r) ? K(0) : valueOf(r));
    const imm = (s) => numv(s);
    switch (mn) {
      case 'lui': { const v = imm(a[1]); return Number.isFinite(v) ? K(((v << (mips ? 16 : 12)) >>> 0)) : null; }
      case 'auipc': return h.r.target !== undefined ? K(h.r.target >>> 0) : Number.isFinite(imm(a[1])) ? K((h.pc + (imm(a[1]) << 12)) >>> 0) : null;
      case 'li': return Number.isFinite(imm(a[1])) ? K(imm(a[1]) >>> 0) : null;
      case 'la': return h.r.target !== undefined ? K(h.r.target >>> 0) : null;
      case 'move': case 'mv': return vo(a[1]);
      case 'addiu': case 'addi': case 'daddiu': case 'addiw': {
        const v = imm(a[2]);
        if (!Number.isFinite(v)) return null;
        return isZero(a[1]) ? K(v >>> 0) : add(vo(a[1]), D(v));
      }
      case 'ori': {
        const b = vo(a[1]);
        const v = imm(a[2]);
        return b.c !== null && !b.idx && Number.isFinite(v) ? K((b.c | v) >>> 0) : null;
      }
      case 'addu': case 'add': case 'daddu': case 'addw': return add(vo(a[1]), vo(a[2]));
      case 'sll': case 'slli': case 'dsll': case 'slliw': { const k = imm(a[2]); return Number.isFinite(k) ? shl(vo(a[1]), k) : null; }
      case 'sh1add': case 'sh2add': case 'sh3add': return add(shl(vo(a[1]), Number(mn[2])), vo(a[2]));
      case 'andi': case 'zext.b': case 'zext.h': case 'zext.w': case 'sext.b': case 'sext.h': case 'seb': case 'seh': return vo(a[1]);
      default: return null;
    }
  };
}

function boundRisc(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const a = n.a;
    if (/^slti?u?$/.test(n.mn) && set.has(a[1]) && Number.isFinite(numv(a[2]))) { const v = numv(a[2]); return v > 0 ? { bound: v, from: `${n.mn} ${a[2]}` } : undefined; }
    if (!set.has(a[0]) || RISC_NOWRITE.test(n.mn)) return undefined;
    if (n.mn === 'andi') { const b = maskBound(numv(a[2])); return b ? { bound: b, from: `andi ${a[2]}` } : { add: a[1] }; }
    if (/^(move|mv|sll|slli|dsll|addu|add|addiu|addi|zext\.[bhw]|sext\.[bh]|seb|seh)$/.test(n.mn)) return { add: a[1] };
    return { drop: a[0] };
  });
}

function accessRisc(mips) {
  const def = riscDef(mips);
  return (c, h, hist, at, aheadFn) => {
    const { mn } = h.n;
    const a = h.n.a;
    if (!RISC_LOAD.test(mn) || a.length !== 2) return null;
    const m = /^(-?(?:0x)?[0-9a-f]+)?\((\$?\w+)\)$/i.exec(a[1]);
    if (!m || /^(\$?sp|\$gp|gp|\$fp|s0|fp)$/.test(m[2]) && !(m[2] === 's0' && !mips)) return null; // the stack and the small data area: no tables
    const base = isZero(m[2]) ? K(0) : symBefore(hist, at, m[2], def);
    const v = add(base, D(m[1] ? numv(m[1]) : 0));
    if (v.c === null || !v.idx) return null;
    const float = /^(lwc1|ldc1|flw|fld|flh)$/.test(mn);
    const width = /^(lb|lbu)$/.test(mn) ? 1 : /^(lh|lhu|flh)$/.test(mn) ? 2 : /^(ld|ldc1|fld)$/.test(mn) ? 8 : 4;
    const signed = /^(lb|lh)$/.test(mn);
    const b = boundRisc(hist, at, [v.reg]);
    return { addr: v.c >>> 0, width, signed, float, stride: Math.max(width, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
  };
}

export const accessMips = accessRisc(true);
export const accessRiscv = accessRisc(false);

// ---- AArch64: wN and xN are one register; [xN, xM, lsl #k] / [xN, wM, uxtw #k] / [xN, #imm] ----

const A64R = (r) => { const m = /^[wx](\d+)$/.exec(r ?? ''); return m ? `x${m[1]}` : r; };
const A64_NOWRITE = /^(st|cmp|cmn|tst|b|bl|br|blr|cb|tb|ret|nop|prfm|dmb|dsb|isb|msr|hint|svc|eret|ccmp)/;
function a64Def(h, reg, valueOf) {
  const { mn } = h.n;
  const a = h.n.a;
  if (A64R(a[0]) !== reg || A64_NOWRITE.test(mn)) return undefined;
  const vo = (r) => (/^[wx]zr$/.test(r) ? K(0) : valueOf(A64R(r)));
  const imm = (s) => numv(String(s).replace(/^#/, ''));
  const shift = (s) => { const m = /^(lsl|uxtw|sxtw|uxtx|sxtx)(?: #(\d+))?$/.exec(s ?? ''); return m ? Number(m[2] ?? 0) : 0; };
  switch (mn) {
    case 'adrp': case 'adr': return h.r.target !== undefined ? K(h.r.target >>> 0) : null;
    case 'mov': return a[1]?.startsWith('#') ? K(imm(a[1]) >>> 0) : vo(a[1]);
    case 'add': case 'sub': {
      if (a[2]?.startsWith('#')) {
        let v = imm(a[2]) * 2 ** (/^lsl #12$/.test(a[3] ?? '') ? 12 : 0);
        if (mn === 'sub') v = -v;
        return add(vo(a[1]), D(v));
      }
      if (mn === 'sub') return null;
      return add(vo(a[1]), shl(vo(a[2]), shift(a[3])));
    }
    case 'lsl': return a[2]?.startsWith('#') ? shl(vo(a[1]), imm(a[2])) : null;
    case 'ubfiz': case 'sbfiz': return a[2]?.startsWith('#') ? shl(vo(a[1]), imm(a[2])) : null;
    case 'uxtw': case 'sxtw': case 'uxtb': case 'uxth': case 'sxtb': case 'sxth': case 'and': case 'ubfx': return vo(a[1]);
    default: return null;
  }
}
function boundA64(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const a = n.a;
    const d = A64R(a[0]);
    if (n.mn === 'cmp' && set.has(d) && a[1]?.startsWith('#')) { const v = numv(a[1].slice(1)); return v > 0 ? { bound: v, from: `cmp ${a[1]}` } : undefined; }
    if (!set.has(d) || A64_NOWRITE.test(n.mn)) return undefined;
    if (n.mn === 'and' && a[2]?.startsWith('#')) { const b = maskBound(numv(a[2].slice(1))); return b ? { bound: b, from: `and ${a[2]}` } : { add: A64R(a[1]) }; }
    if (/^(mov|uxtw|sxtw|uxtb|uxth|sxtb|sxth|lsl|ubfiz|ubfx|add)$/.test(n.mn) && /^[wx]\d+$/.test(a[1] ?? '')) return { add: A64R(a[1]) };
    return { drop: d };
  });
}
export function accessA64(c, h, hist, at) {
  const { mn } = h.n;
  const a = h.n.a;
  const lm = /^ldu?r(s?)([bhw]?)$/.exec(mn);
  if (!lm || a.length < 2) return null;
  const mem = a.slice(1).join(', ');
  const m = /^\[(\w+)(?:, (#?-?(?:0x)?[0-9a-f]+|[wx]\d+)(?:, (lsl|uxtw|sxtw|sxtx|uxtx)(?: #(\d+))?)?)?\]$/i.exec(mem);
  if (!m || m[1] === 'sp') return null;
  let v = symBefore(hist, at, A64R(m[1]), a64Def);
  if (m[2]) {
    if (m[2].startsWith('#') || /^-?(0x)?[0-9a-f]+$/i.test(m[2])) v = add(v, D(numv(m[2].replace(/^#/, ''))));
    else v = add(v, shl(symBefore(hist, at, A64R(m[2]), a64Def), m[4] ? Number(m[4]) : 0));
  }
  if (v.c === null || !v.idx) return null;
  const r0 = a[0];
  let width;
  let float = false;
  if (lm[2] === 'b') width = 1;
  else if (lm[2] === 'h') width = 2;
  else if (lm[2] === 'w') width = 4;
  else if (/^w/.test(r0)) width = 4;
  else if (/^x/.test(r0)) width = 8;
  else if (/^s\d/.test(r0)) { width = 4; float = true; }
  else if (/^d\d/.test(r0)) { width = 8; float = true; }
  else if (/^h\d/.test(r0)) width = 2;
  else return null;
  const b = boundA64(hist, at, [v.reg]);
  return { addr: v.c >>> 0, width, signed: lm[1] === 's', float, stride: Math.max(width, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
}

// ---- H8: rN / eN / rNh / rNl / erN are one register erN; mov.[bwl] src, dst with @(d:16,erN) / @erN memory ----

const H8R = (r) => { const m = /^(?:er|e|r)(\d)(?:[hl])?$/.exec(r ?? ''); return m ? `er${m[1]}` : r; };
function h8Def(h, reg, valueOf) {
  const { mn } = h.n;
  const a = h.n.a;
  const dst = a[a.length - 1];
  if (H8R(dst) !== reg || /^@/.test(dst)) return undefined;
  if (/^(cmp|btst|bt|bf|b[a-z]{1,2}$|jsr|jmp|rts|push|bra|bsr)/.test(mn)) return undefined;
  const vo = (r) => valueOf(H8R(r));
  const s = a[0];
  if (/^mov\.[bwl]$/.test(mn) && a.length === 2) {
    if (s.startsWith('#')) return K(numv(s) >>> 0);
    if (/^(er|e|r)\d[hl]?$/.test(s)) return vo(s);
    return null; // a load
  }
  if (/^add\.[bwl]$/.test(mn) && a.length === 2) {
    if (s.startsWith('#')) return add(vo(dst), D(numv(s)));
    if (/^(er|e|r)\d[hl]?$/.test(s)) return H8R(s) === reg ? shl(vo(dst), 1) : add(vo(dst), vo(s));
    return null;
  }
  const sh = /^shll\.[bwl]$/.exec(mn);
  if (sh) return shl(vo(dst), a.length === 2 && a[0] === '#2' ? 2 : 1);
  if (/^(extu|exts)\.[wl]$/.test(mn) || /^and\.[bwl]$/.test(mn)) return vo(dst);
  return null;
}
function boundH8(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const a = n.a;
    const dst = H8R(a[a.length - 1]);
    if (/^cmp\.[bwl]$/.test(n.mn) && set.has(dst) && a[0].startsWith('#')) { const v = numv(a[0]); return v > 0 ? { bound: v, from: `${n.mn} ${a[0]}` } : undefined; }
    if (!set.has(dst)) return undefined;
    if (/^and\.[bwl]$/.test(n.mn) && a[0].startsWith('#')) { const b = maskBound(numv(a[0])); return b ? { bound: b, from: `${n.mn} ${a[0]}` } : undefined; }
    if (/^(extu|exts)\.[wl]$|^shll\.|^add\./.test(n.mn)) return undefined;
    if (/^mov\.[bwl]$/.test(n.mn) && /^(er|e|r)\d[hl]?$/.test(a[0])) return { add: H8R(a[0]) };
    return { drop: dst };
  });
}
export function accessH8(c, h, hist, at) {
  const { mn } = h.n;
  const a = h.n.a;
  const mm = /^mov\.([bwl])$/.exec(mn);
  if (!mm || a.length !== 2 || !a[0].startsWith('@')) return null;
  let v;
  let m = /^@\((-?(?:0x)?[0-9a-f]+)(?::\d+)?,(er\d)\)$/i.exec(a[0]);
  if (m) v = add(symBefore(hist, at, m[2], h8Def), D(numv(m[1])));
  else if ((m = /^@(er\d)\+?$/.exec(a[0]))) v = symBefore(hist, at, m[1], h8Def);
  if (!v || v.c === null || !v.idx) return null;
  const width = mm[1] === 'b' ? 1 : mm[1] === 'w' ? 2 : 4;
  const b = boundH8(hist, at, [v.reg]);
  return { addr: (v.c & 0xffffff) >>> 0, width, signed: false, float: false, stride: Math.max(width, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
}

// ---- TLCS-900/H: w, a, wa, xwa … are one register; ld dst, (xRR+r) / (xRR+disp) / (xRR) ----

const T9 = { w: 'wa', a: 'wa', wa: 'wa', xwa: 'wa', b: 'bc', c: 'bc', bc: 'bc', xbc: 'bc', d: 'de', e: 'de', de: 'de', xde: 'de',
  h: 'hl', l: 'hl', hl: 'hl', xhl: 'hl', ix: 'ix', xix: 'ix', ixl: 'ix', ixh: 'ix', iy: 'iy', xiy: 'iy', iyl: 'iy', iyh: 'iy',
  iz: 'iz', xiz: 'iz', izl: 'iz', izh: 'iz', sp: 'sp', xsp: 'sp' };
const T9W = (r) => (/^x/.test(r) ? 4 : /^(wa|bc|de|hl|ix|iy|iz|sp)$/.test(r) ? 2 : 1);
const isT9Reg = (r) => Object.hasOwn(T9, r ?? '');
function t9Def(h, reg, valueOf) {
  const { mn } = h.n;
  const a = h.n.a;
  // shifts and inc / dec write the last operand; most others the first
  const shift = /^(sla|sll|srl|sra|rl|rr|rlc|rrc|inc|dec)$/.test(mn) && a.length === 2;
  const dst = shift ? a[1] : a[0];
  if (T9[dst] !== reg) return undefined;
  if (/^(cp|bit|push|jp|jr|call|ret|djnz|ldir|lddr|nop|ei|di|swi|halt)/.test(mn)) return undefined;
  const vo = (r) => valueOf(T9[r]);
  if (mn === 'ld' && a.length === 2) {
    if (isT9Reg(a[1])) return vo(a[1]);
    if (Number.isFinite(numv(a[1]))) return K(numv(a[1]) >>> 0);
    return null; // a load
  }
  if (mn === 'lda' && a.length === 2) {
    const m = /^\((x\w+)(?:\s*\+\s*(\w+))?\)$/.exec(a[1]);
    if (!m) return null;
    const b = vo(m[1]);
    if (!m[2]) return b;
    return isT9Reg(m[2]) ? add(b, vo(m[2])) : add(b, D(numv(m[2])));
  }
  if (mn === 'add' && a.length === 2) {
    if (isT9Reg(a[1])) return T9[a[1]] === reg ? shl(vo(dst), 1) : add(vo(dst), vo(a[1]));
    if (Number.isFinite(numv(a[1]))) return add(vo(dst), D(numv(a[1])));
    return null;
  }
  if (mn === 'sla' || mn === 'sll') { const k = numv(a[0]); return Number.isFinite(k) ? shl(vo(dst), k) : null; }
  if (/^(extz|exts)$/.test(mn) || mn === 'and') return vo(dst);
  return null;
}
function boundT9(hist, at, regs) {
  return boundBefore(hist, at, regs, (n, set) => {
    const a = n.a;
    const d = T9[a[0]];
    if (n.mn === 'cp' && set.has(d) && Number.isFinite(numv(a[1]))) { const v = numv(a[1]); return v > 0 ? { bound: v, from: `cp ${a[1]}` } : undefined; }
    if (!set.has(d)) return undefined;
    if (n.mn === 'and' && Number.isFinite(numv(a[1]))) { const b = maskBound(numv(a[1])); return b ? { bound: b, from: `and ${a[1]}` } : undefined; }
    if (/^(extz|exts|sla|sll|add)$/.test(n.mn)) return undefined;
    if (n.mn === 'ld' && isT9Reg(a[1])) return { add: T9[a[1]] };
    return { drop: d };
  });
}
export function accessT9(c, h, hist, at) {
  const { mn } = h.n;
  const a = h.n.a;
  if (!/^ld[wb]?$/.test(mn) || a.length !== 2 || !isT9Reg(a[0])) return null;
  const m = /^\((x\w+)(?:\s*\+\s*(\w+))?\)$/.exec(a[1]);
  if (!m || T9[m[1]] === 'sp' || !isT9Reg(m[1])) return null;
  let v = symBefore(hist, at, T9[m[1]], t9Def);
  if (m[2]) v = isT9Reg(m[2]) ? add(v, symBefore(hist, at, T9[m[2]], t9Def)) : add(v, D(numv(m[2])));
  if (v.c === null || !v.idx) return null;
  const width = mn === 'ldw' ? 2 : mn === 'ldb' ? 1 : T9W(a[0]);
  const b = boundT9(hist, at, [v.reg]);
  return { addr: (v.c & 0xffffff) >>> 0, width, signed: false, float: false, stride: Math.max(width, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
}

// ---- PowerPC (D218): lbz / lhz / lha / lwz / lfs / lfd rD, d(rA) and the indexed forms rD, rA|0, rB ----

const PPC_LOAD = { lbz: 1, lhz: 2, lha: 2, lwz: 4, lfs: 4, lfd: 8, lbzx: 1, lhzx: 2, lhax: 2, lwzx: 4, lfsx: 4, lfdx: 8 };
function accessPpc(c, h, hist, at) {
  const { mn } = h.n;
  const a = h.n.a;
  const width = PPC_LOAD[mn];
  if (!width) return null;
  const def = ppcDef(sdaOf(h.data));
  const val = (r) => (r === '0' ? K(0) : symBefore(hist, at, r, def));
  let v;
  if (mn.endsWith('x')) {
    if (a.length !== 3 || a[1] === 'r1') return null;
    v = add(val(a[1]), val(a[2]));
  } else {
    const m = /^(-?0x[0-9A-F]+)\((r\d+|0)\)$/i.exec(a[1] ?? '');
    if (!m || m[2] === 'r1') return null; // the stack: no tables
    v = add(val(m[2]), D(numv(m[1])));
  }
  if (v.c === null || !v.idx) return null;
  const b = boundPpc(hist, at, [v.reg]);
  return { addr: v.c >>> 0, width, signed: /^lha/.test(mn), float: mn[1] === 'f', stride: Math.max(width, v.scale), bound: b ? b.bound : 0, boundFrom: b?.from, reg: v.reg };
}

/** The family of a second-wave CPU, or null. */
export function familyWave2(id) {
  if (/^ppc/.test(id)) return 'ppc';
  if (/^mips/.test(id)) return 'mips';
  if (/^riscv/.test(id)) return 'riscv';
  if (id === 'a64') return 'a64';
  if (/^h8/.test(id)) return 'h8';
  if (id === 'tlcs900h') return 't9';
  return null;
}

export const ACCESS_WAVE2 = { mips: accessMips, riscv: accessRiscv, a64: accessA64, h8: accessH8, t9: accessT9, ppc: accessPpc };
