// Hyperstone E1-32XS disassembler (D72, step 4): Hyperstone syntax in lowercase (movi l3, 0x5; ldw.d l1, l2,
// 0x8; call l5, 0, 0xFFF81234), numbers in the 0x convention (D59). 16-bit big-endian halfwords; instructions
// are 2, 4 or 6 bytes. Operand meaning follows MAME's e1dasm.cpp; lengths follow the MAME core front end
// (e1fe.cpp), which differs from the dasm for XX with the E bit and for long XM limits. Global registers
// G16-G31 of MOV / MOVI need SR.H = 1, which lasts one instruction; H is taken as set when the previous
// halfword is `ori sr, 0x20` (0x7914, always 2 bytes: the usual idiom), otherwise 0 (MAME always uses 0).

import { hx, shx, dataBytes } from './format.js';

const L = (n) => `l${n}`;
const GNAME = ['pc', 'sr', 'fer', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8', 'g9', 'g10', 'g11', 'g12', 'g13', 'g14', 'g15',
  'g16', 'g17', 'sp', 'ub', 'bcr', 'tpr', 'tcr', 'tr', 'wcr', 'isr', 'fcr', 'mcr', 'g28', 'g29', 'g30', 'g31'];
const PC = 0;
const SR = 1;
const SETXX = ['setadr', null, 'set1', 'set0', 'setle', 'setgt', 'setlt', 'setge', 'setse', 'setht', 'setst', 'sethe', 'sete', 'setne', 'setv', 'setnv',
  null, null, 'set1m', null, 'setlem', 'setgtm', 'setltm', 'setgem', 'setsem', 'setthm', 'setstm', 'sethem', 'setem', 'setnem', 'setvm', 'setnvm'];
const FXXX = ['fadd', 'faddd', 'fsub', 'fsubd', 'fmul', 'fmuld', 'fdiv', 'fdivd', 'fcmp', 'fcmpd', 'fcmpu', 'fcmpud', 'fcvt', 'fcvtd'];
const BXX = ['bv', 'bnv', 'be', 'bne', 'bc', 'bnc', 'bse', 'bht', 'bn', 'bnn', 'ble', 'bgt', 'br'];
const TRAPXX = [null, null, null, null, 'traple', 'trapgt', 'traplt', 'trapge', 'trapse', 'trapht', 'trapst', 'traphe', 'trape', 'trapne', 'trapv', 'trap'];
const EXTEND = {
  0x100: 'emul', 0x102: 'emul', 0x104: 'emulu', 0x106: 'emuls', 0x10a: 'emac', 0x10e: 'emacd', 0x11a: 'emsub', 0x11e: 'emsubd',
  0x02a: 'ehmac', 0x02e: 'ehmacd', 0x046: 'ehcmuld', 0x04e: 'ehcmacd', 0x086: 'ehcsumd', 0x096: 'ehcfftd', 0x296: 'ehcfftsd',
};
// Rimm: N = 17 (32-bit), 18 (16-bit zero-extended), 19 (16-bit one-extended) take extra halfwords
const RIMM = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, null, null, null, 32, 64, 128, 0x80000000, -8, -7, -6, -5, -4, -3, -2, -1];

const ORI_SR_H = 0x7914; // ori sr, 0x20: sets H for the next instruction

const u32 = (v) => v >>> 0;
const s32 = (v) => v | 0;
const ins = (len, mn, ops = '', extra = {}) => ({ len, mn, ops, ...extra });

function decodeE1(data, off, pc) {
  if (off + 2 > data.length) return dataBytes(data, off, data.length - off);
  const hw = (k) => (data[off + k] << 8) | data[off + k + 1];
  const has = (n) => off + n <= data.length;
  const op = hw(0);
  const opn = op >> 8;
  const sc = op & 15;
  const dc = (op >> 4) & 15;
  const sb = (op >> 8) & 1;
  const db = (op >> 9) & 1;
  const n = ((op & 0x100) >> 4) | (op & 15);
  const src = sb ? L(sc) : GNAME[sc];
  const dst = db ? L(dc) : GNAME[dc];
  const srcIsSR = !sb && sc === SR;
  const srcIsPC = !sb && sc === PC;
  const dstIsPC = !db && dc === PC;
  const ld = L(dc);
  const ls = L(sc);
  // SR.H (MOV, MOVI): global registers G16-G31
  const h = off >= 2 && ((data[off - 2] << 8) | data[off - 1]) === ORI_SR_H ? 16 : 0;
  const hsrc = sb ? L(sc) : GNAME[sc + h];
  const hdst = db ? L(dc) : GNAME[dc + h];
  const lrSrc = sb ? L(sc) : GNAME[sc];

  // const (MASK, SUM, CALL): 15-bit signed, or 31-bit signed with E
  const constant = () => {
    if (!has(4)) return null;
    const c1 = hw(2);
    if (c1 & 0x8000) {
      if (!has(6)) return null;
      const v = (((c1 & 0x3fff) << 16) | hw(4)) | (c1 & 0x4000 ? 0xc0000000 : 0);
      return { len: 6, v: s32(v) };
    }
    return { len: 4, v: s32((c1 & 0x3fff) | (c1 & 0x4000 ? 0xffffc000 : 0)) };
  };
  // Rimm (CMPI, MOVI, ADDI, ...)
  const imm = () => {
    if (n === 17) return has(6) ? { len: 6, v: u32((hw(2) << 16) | hw(4)) } : null;
    if (n === 18 || n === 19) return has(4) ? { len: 4, v: u32((n === 19 ? 0xffff0000 : 0) | hw(2)) } : null;
    return { len: 2, v: u32(RIMM[n]) };
  };
  // dis (LD / ST): 13-bit signed (bits 14, 11-0), or 29-bit with E; bits 13-12 = DD
  const dis = () => {
    if (!has(4)) return null;
    const d1 = hw(2);
    const sign = d1 & 0x4000;
    if (d1 & 0x8000) {
      if (!has(6)) return null;
      return { len: 6, v: s32((((d1 & 0xfff) << 16) | hw(4)) | (sign ? 0xf0000000 : 0)), dd: (d1 >> 12) & 3 };
    }
    return { len: 4, v: s32((d1 & 0xfff) | (sign ? 0xfffff000 : 0)), dd: (d1 >> 12) & 3 };
  };
  // PC-relative branches: 7-bit or 23-bit signed, even; relative to the next instruction
  const rel = () => {
    if (op & 0x80) {
      if (!has(4)) return null;
      const next = hw(2);
      const r = ((op & 0x7f) << 16) | (next & 0xfffe) | (next & 1 ? 0xff800000 : 0);
      return { len: 4, t: u32(pc + 4 + s32(r)) };
    }
    const r = (op & 0x7e) | (op & 1 ? 0xffffff80 : 0);
    return { len: 2, t: u32(pc + 2 + s32(r)) };
  };

  switch (opn >> 2) {
    case 0x00: // CHK, CHKZ, NOP
      if (sb && db && !sc && !dc) return ins(2, 'nop');
      return srcIsSR ? ins(2, 'chkz', `${dst}, 0`) : ins(2, 'chk', `${dst}, ${src}`);
    case 0x01: // MOVD, RET
      if (dstIsPC) {
        if (srcIsPC || srcIsSR) return null; // reserved
        return ins(2, 'ret', `pc, ${src}`, { kind: 'return' });
      }
      return ins(2, 'movd', `${dst}, ${srcIsSR ? '0' : src}`);
    case 0x02: return ins(2, 'divu', `${dst}, ${src}`);
    case 0x03: return ins(2, 'divs', `${dst}, ${src}`);
    case 0x04: { // XMx / XXx (the core reads the E bit for both)
      if (!has(4)) return null;
      const x1 = hw(2);
      const x = (x1 >> 12) & 7;
      let len = 4;
      let lim = x1 & 0xfff;
      if (x1 & 0x8000) {
        if (!has(6)) return null;
        len = 6;
        lim = u32((lim << 16) | hw(4));
      }
      return x < 4 ? ins(len, `xm${1 << x}`, `${dst}, ${src}, ${hx(lim, 1)}`) : ins(len, `xx${1 << (x & 3)}`, `${dst}, ${src}, 0`);
    }
    case 0x05: { // MASK
      const c = constant();
      if (!c) return null;
      const t = srcIsPC ? u32((pc + c.len) & c.v) : null;
      return ins(c.len, 'mask', `${dst}, ${src}, ${hx(c.v, 1)}${t !== null ? ` ; ${hx(t, 8)}` : ''}`,
        dstIsPC ? { kind: 'jump', ...(t !== null ? { target: t } : {}) } : {});
    }
    case 0x06: case 0x07: { // SUM, SUMS
      const c = constant();
      if (!c) return null;
      const t = srcIsPC ? u32(pc + c.len + c.v) : null;
      const extra = dstIsPC ? { kind: 'jump', ...(t !== null ? { target: t & ~1 } : {}) } : t !== null ? { kind: 'data', target: t } : {};
      return ins(c.len, opn & 4 ? 'sums' : 'sum', `${dst}, ${srcIsSR ? 'c' : src}, ${shx(c.v, 1)}${t !== null ? ` ; ${hx(t, 8)}` : ''}`, extra);
    }
    case 0x08: return ins(2, 'cmp', `${dst}, ${srcIsSR ? 'c' : src}`);
    case 0x09: return ins(2, 'mov', `${hdst}, ${hsrc}`, dstIsPC && !h ? { kind: 'jump' } : {});
    case 0x0a: case 0x0b: return ins(2, opn & 4 ? 'adds' : 'add', `${dst}, ${srcIsSR ? 'c' : src}`, dstIsPC ? { kind: 'jump' } : {});
    case 0x0c: return ins(2, 'cmpb', `${dst}, ${src}`);
    case 0x0d: return ins(2, 'andn', `${dst}, ${src}`);
    case 0x0e: return ins(2, 'or', `${dst}, ${src}`);
    case 0x0f: return ins(2, 'xor', `${dst}, ${src}`);
    case 0x10: return ins(2, 'subc', `${dst}, ${srcIsSR ? 'c' : src}`);
    case 0x11: return ins(2, 'not', `${dst}, ${src}`);
    case 0x12: case 0x13: return ins(2, opn & 4 ? 'subs' : 'sub', `${dst}, ${srcIsSR ? 'c' : src}`);
    case 0x14: return ins(2, 'addc', `${dst}, ${srcIsSR ? 'c' : src}`);
    case 0x15: return ins(2, 'and', `${dst}, ${src}`);
    case 0x16: case 0x17: return ins(2, opn & 4 ? 'negs' : 'neg', `${dst}, ${srcIsSR ? 'c' : src}`);
    case 0x18: { // CMPI
      const m = imm();
      return m && ins(m.len, 'cmpi', `${dst}, ${shx(s32(m.v), 1)}`);
    }
    case 0x19: { // MOVI
      const m = imm();
      if (!m) return null;
      if (!dstIsPC || h) return ins(m.len, 'movi', `${hdst}, ${shx(s32(m.v), 1)}`);
      return ins(m.len, 'movi', `${hdst}, ${shx(s32(m.v), 1)} ; ${hx(m.v, 8)}`, { kind: 'jump', target: m.v });
    }
    case 0x1a: case 0x1b: { // ADDI, ADDSI
      const mn = opn & 4 ? 'addsi' : 'addi';
      if (!n) return ins(2, mn, `${dst}, cz`);
      const m = imm();
      if (!m) return null;
      if (!dstIsPC) return ins(m.len, mn, `${dst}, ${shx(s32(m.v), 1)}`);
      const t = u32(pc + m.len + m.v);
      return ins(m.len, mn, `${dst}, ${shx(s32(m.v), 1)} ; ${hx(t, 8)}`, { kind: 'jump', target: t });
    }
    case 0x1c: { // CMPBI
      if (!n) return ins(2, 'cmpbi', `${dst}, anybz`);
      const m = imm();
      return m && ins(m.len, 'cmpbi', `${dst}, ${hx(n === 31 ? 0x7fffffff : m.v, 1)}`);
    }
    case 0x1d: case 0x1e: case 0x1f: { // ANDNI, ORI, XORI
      const m = imm();
      if (!m) return null;
      const v = opn < 0x78 && n === 31 ? 0x7fffffff : m.v;
      const mn = opn < 0x78 ? 'andni' : opn < 0x7c ? 'ori' : 'xori';
      if (!dstIsPC) return ins(m.len, mn, `${dst}, ${hx(v, 1)}`);
      const next = pc + m.len;
      const t = u32(mn === 'andni' ? next & ~v : mn === 'ori' ? next | v : next ^ v);
      return ins(m.len, mn, `${dst}, ${hx(v, 1)} ; ${hx(t, 8)}`, { kind: 'jump', target: t });
    }
    default: break;
  }
  switch (opn) {
    case 0x80: case 0x81: return ins(2, 'shrdi', `${ld}, ${hx(n, 1)}`);
    case 0x84: case 0x85: return ins(2, 'sardi', `${ld}, ${hx(n, 1)}`);
    case 0x88: case 0x89: return ins(2, 'shldi', `${ld}, ${hx(n, 1)}`);
    case 0x82: return ins(2, 'shrd', `${ld}, ${ls}`);
    case 0x83: return ins(2, 'shr', `${ld}, ${ls}`);
    case 0x86: return ins(2, 'sard', `${ld}, ${ls}`);
    case 0x87: return ins(2, 'sar', `${ld}, ${ls}`);
    case 0x8a: return ins(2, 'shld', `${ld}, ${ls}`);
    case 0x8b: return ins(2, 'shl', `${ld}, ${ls}`);
    case 0x8e: return ins(2, 'testlz', `${ld}, ${ls}`);
    case 0x8f: return ins(2, 'rol', `${ld}, ${ls}`);
    case 0xed: return ins(2, 'frame', `${ld}, ${ls}`);
    case 0xcf: return ins(2, 'do', `${ld}, ${ls}`);
    case 0xce: { // EXTEND
      if (!has(4)) return null;
      const name = EXTEND[hw(2)];
      return name ? ins(4, name, `${ld}, ${ls}`) : null;
    }
    default: break;
  }
  if (opn >= 0x90 && opn <= 0x9f) { // LDxx / STxx
    const d = dis();
    if (!d) return null;
    const st = opn & 8;
    const pre = st ? 'st' : 'ld';
    const data = st && srcIsSR ? '0' : src;
    if (!(opn & 4)) { // .D / .A / .IOD / .IOA: dst = address register, SR = absolute
      const abs = !db && dc === SR;
      const base = abs ? '0' : dst;
      const mode = abs ? 'a' : 'd';
      let mn;
      let v = d.v;
      let mask = ~0;
      if (d.dd === 0) mn = `${pre}bs.${mode}`;
      else if (d.dd === 1) mn = `${pre}bu.${mode}`;
      else if (d.dd === 2) { mn = `${pre}h${v & 1 ? 's' : 'u'}.${mode}`; v &= ~1; mask = ~1; } else {
        mn = `${pre}${v & 1 ? 'd' : 'w'}.${v & 2 ? 'io' : ''}${mode}`;
        v &= ~3;
        mask = ~3;
      }
      const rel = !db && dc === PC;
      const t = rel ? u32((pc + d.len + v) & mask) : abs ? u32(v) : null;
      const ops = `${base}, ${data}, ${abs ? hx(u32(v), 1) : shx(v, 1)}${rel ? ` ; ${hx(t, 8)}` : ''}`;
      return ins(d.len, mn, ops, t !== null ? { kind: 'data', target: t } : {});
    }
    // .N / .S: post-increment of the address register; PC / SR as address register are reserved
    if (!db && (dc === PC || dc === SR)) return null;
    let mn;
    let v = d.v;
    if (d.dd === 0) mn = `${pre}bs.n`;
    else if (d.dd === 1) mn = `${pre}bu.n`;
    else if (d.dd === 2) { mn = `${pre}h${v & 1 ? 's' : 'u'}.n`; v &= ~1; } else if ((v & 3) === 3) { mn = `${pre}w.s`; v &= ~3; } else if ((v & 3) === 2) return null;
    else { mn = `${pre}${v & 1 ? 'd' : 'w'}.n`; v &= ~3; }
    return ins(d.len, mn, `${dst}, ${data}, ${shx(v, 1)}`);
  }
  if (opn >= 0xa0 && opn <= 0xab) {
    const mn = opn < 0xa4 ? 'shri' : opn < 0xa8 ? 'sari' : 'shli';
    return ins(2, mn, `${dst}, ${hx(n, 1)}`);
  }
  if (opn >= 0xb0 && opn <= 0xb7) return ins(2, opn & 4 ? 'muls' : 'mulu', `${dst}, ${src}`);
  if (opn >= 0xb8 && opn <= 0xbb) { // SETxx, SETADR, FETCH
    if (dstIsPC) return null;
    if (!db && dc === SR) return ins(2, 'fetch', hx((n >> 1) + 1, 1));
    return SETXX[n] ? ins(2, SETXX[n], dst) : null;
  }
  if (opn >= 0xbc && opn <= 0xbf) return ins(2, 'mul', `${dst}, ${src}`);
  if (opn >= 0xc0 && opn <= 0xcd) return ins(2, FXXX[opn & 15], `${ld}, ${ls}`);
  if (opn >= 0xd0 && opn <= 0xdf) { // LDW/LDD/STW/STD .R / .P: Ld = address, Rs = data
    const st = opn & 8;
    const mn = `${st ? 'st' : 'ld'}${opn & 2 ? 'd' : 'w'}.${opn & 4 ? 'p' : 'r'}`;
    return ins(2, mn, `${ld}, ${st && srcIsSR ? '0' : lrSrc}`);
  }
  if (opn >= 0xe0 && opn <= 0xec) { // DBxx: delayed branches
    const r = rel();
    return r && ins(r.len, `d${BXX[opn & 15]}`, hx(r.t, 8), { target: r.t, kind: opn === 0xec ? 'jump' : 'branch' });
  }
  if (opn === 0xee || opn === 0xef) { // CALL Ld, Rs, const: Rs = PC relative, SR = 0 (absolute)
    const c = constant();
    if (!c) return null;
    const t = srcIsPC ? u32(pc + c.len + c.v) : srcIsSR ? u32(c.v) : null;
    const v = srcIsSR ? hx(u32(c.v), 1) : shx(c.v, 1);
    return ins(c.len, 'call', `${ld}, ${srcIsSR ? '0' : lrSrc}, ${v}${srcIsPC ? ` ; ${hx(t, 8)}` : ''}`,
      { kind: 'call', ...(t !== null ? { target: t } : {}) });
  }
  if (opn >= 0xf0 && opn <= 0xfc) {
    const r = rel();
    return r && ins(r.len, BXX[opn & 15], hx(r.t, 8), { target: r.t, kind: opn === 0xfc ? 'jump' : 'branch' });
  }
  if (opn >= 0xfd) { // TRAPxx, TRAP
    const code = ((op & 0x300) >> 6) | (op & 3);
    const name = TRAPXX[code];
    return name ? ins(2, name, String((op & 0xfc) >> 2), { kind: 'call' }) : null;
  }
  return null; // 0x8c, 0x8d, 0xac-0xaf: reserved
}

function decode(data, off, pc) {
  const r = decodeE1(data, off, pc);
  if (r) return r;
  if (off + 2 > data.length) return dataBytes(data, off, data.length - off);
  return { ...dataBytes(data, off, 2, '.hword'), ops: hx((data[off] << 8) | data[off + 1], 4) };
}

/** Trap entries with the default MEM3 table (MCR entry 7): trap n at 0xFFFFFF00 + 4n, one instruction each. */
function vectorsE1() {
  const trap = (name, no) => ({ name: `${name} (0x${(0xffffff00 + no * 4).toString(16).toUpperCase()})`, target: 0xffffff00 + no * 4 });
  return [
    { name: 'Start of the data', rel: 0, insn: true },
    trap('Reset', 62), trap('Timer', 55), trap('INT1', 53), trap('INT2', 52), trap('INT3', 51), trap('INT4', 50),
    trap('IO1', 49), trap('IO2', 48), trap('IO3', 54), trap('Error entry', 63),
  ];
}

export const HYPERSTONE = {
  id: 'e132xs', name: 'Hyperstone E1-32XS', addrDigits: 8, addrMask: 0xffffffff, maxLen: 6, align: 2, avgLen: 3, word: 2, endian: 'be',
  decode, vectors: vectorsE1,
  delayed: (r) => r.mn.startsWith('db'), // DBxx: the next instruction runs before the branch (D107)
};
export { decodeE1 };
