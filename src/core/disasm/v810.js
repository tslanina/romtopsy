// NEC V810 disassembler (D72, step 2): Virtual Boy, PC-FX. NEC syntax in lowercase (mov r1, r2;
// ld.w 0x10[r5], r6; movea -0x4, r1, r2), numbers in the 0x convention (D59). 16-bit little-endian halfwords;
// instructions are 2 or 4 bytes. The Virtual Boy additions (EI / DI and the XB / XH / REV / MPYHW
// sub-opcodes of the floating-point group) are decoded and flagged as undocumented.

import { hx, dataBytes } from './format.js';

const R = (n) => `r${n}`;
const SYSREG = { 0: 'eipc', 1: 'eipsw', 2: 'fepc', 3: 'fepsw', 4: 'ecr', 5: 'psw', 6: 'pir', 7: 'tkcw', 24: 'chcw', 25: 'adtre' };
const sysreg = (n) => SYSREG[n] ?? `sr${n}`;
const COND = ['v', 'c', 'z', 'nh', 's', 't', 'lt', 'le', 'nv', 'nc', 'nz', 'h', 'ns', 'f', 'ge', 'gt'];
const BCOND = ['bv', 'bl', 'be', 'bnh', 'bn', 'br', 'blt', 'ble', 'bnv', 'bnl', 'bne', 'bh', 'bp', 'nop', 'bge', 'bgt'];
const BITSTR = ['sch0bsu', 'sch0bsd', 'sch1bsu', 'sch1bsd', null, null, null, null, 'orbsu', 'andbsu', 'xorbsu', 'movbsu', 'ornbsu', 'andnbsu', 'xornbsu', 'notbsu'];
const FPU = ['cmpf.s', null, 'cvt.ws', 'cvt.sw', 'addf.s', 'subf.s', 'mulf.s', 'divf.s', 'xb', 'xh', 'rev', 'trnc.sw', 'mpyhw'];
const FPU_VB = new Set([8, 9, 10, 12]);
const FORMAT1 = ['mov', 'add', 'sub', 'cmp', 'shl', 'shr', 'jmp', 'sar', 'mul', 'div', 'mulu', 'divu', 'or', 'and', 'xor', 'not'];
const FORMAT5 = { 0x28: 'movea', 0x29: 'addi', 0x2c: 'ori', 0x2d: 'andi', 0x2e: 'xori', 0x2f: 'movhi' };
const LOADS = { 0x30: 'ld.b', 0x31: 'ld.h', 0x33: 'ld.w', 0x38: 'in.b', 0x39: 'in.h', 0x3a: 'caxi', 0x3b: 'in.w' };
const STORES = { 0x34: 'st.b', 0x35: 'st.h', 0x37: 'st.w', 0x3c: 'out.b', 0x3d: 'out.h', 0x3f: 'out.w' };

const s5 = (v) => ((v & 0x1f) ^ 0x10) - 0x10;
const s16 = (v) => ((v & 0xffff) ^ 0x8000) - 0x8000;
const shx = (v) => (v < 0 ? `-${hx(-v, 1)}` : hx(v, 1));
const u32 = (v) => v >>> 0;

const ins = (len, mn, ops = '', extra = {}) => ({ len, mn, ops, ...extra });

function decodeV810(data, off, pc) {
  if (off + 2 > data.length) return dataBytes(data, off, data.length - off);
  const h = data[off] | (data[off + 1] << 8);
  const op = h >>> 10;
  const r1 = h & 0x1f;
  const r2 = (h >>> 5) & 0x1f;
  if (op < 0x10) {
    if (op === 6) return ins(2, 'jmp', `[${R(r1)}]`, { kind: r1 === 31 ? 'return' : 'jump' });
    return ins(2, FORMAT1[op], `${R(r1)}, ${R(r2)}`);
  }
  if (op < 0x20) {
    switch (op) {
      case 0x10: return ins(2, 'mov', `${shx(s5(r1))}, ${R(r2)}`);
      case 0x11: return ins(2, 'add', `${shx(s5(r1))}, ${R(r2)}`);
      // SETF: the low four bits of imm5 are the condition; with bit 4 set the number is shown
      case 0x12: return ins(2, 'setf', `${r1 & 0x10 ? hx(r1, 1) : COND[r1]}, ${R(r2)}`);
      case 0x13: return ins(2, 'cmp', `${shx(s5(r1))}, ${R(r2)}`);
      case 0x14: return ins(2, 'shl', `${hx(r1, 1)}, ${R(r2)}`);
      case 0x15: return ins(2, 'shr', `${hx(r1, 1)}, ${R(r2)}`);
      case 0x16: return ins(2, 'ei', '', { undoc: true });
      case 0x17: return ins(2, 'sar', `${hx(r1, 1)}, ${R(r2)}`);
      case 0x18: return ins(2, 'trap', hx(r1, 1), { kind: 'call' });
      case 0x19: return ins(2, 'reti', '', { kind: 'return' });
      case 0x1a: return ins(2, 'halt', '', { kind: 'stop' });
      case 0x1c: return ins(2, 'ldsr', `${R(r2)}, ${sysreg(r1)}`);
      case 0x1d: return ins(2, 'stsr', `${sysreg(r1)}, ${R(r2)}`);
      case 0x1e: return ins(2, 'di', '', { undoc: true });
      case 0x1f: {
        const name = BITSTR[r1];
        return name ? ins(2, name) : null;
      }
      default: return null;
    }
  }
  if (op < 0x28) {
    const cond = (h >>> 9) & 15;
    if (cond === 13) return ins(2, 'nop');
    const disp = ((h & 0x1fe) ^ 0x100) - 0x100; // even: bit 0 is not part of the displacement
    const t = u32(pc + disp);
    return ins(2, BCOND[cond], hx(t, 8), { target: t, kind: cond === 5 ? 'jump' : 'branch' });
  }
  // 4-byte formats
  if (op === 0x32 || op === 0x36) return null;
  if (off + 4 > data.length) return dataBytes(data, off, data.length - off);
  const h2 = data[off + 2] | (data[off + 3] << 8);
  if (op === 0x2a || op === 0x2b) {
    const disp = ((((h & 0x3ff) << 16) | h2) << 6) >> 6;
    const t = u32(pc + disp);
    return ins(4, op === 0x2a ? 'jr' : 'jal', hx(t, 8), { target: t, kind: op === 0x2a ? 'jump' : 'call' });
  }
  if (FORMAT5[op]) {
    const signed = op === 0x28 || op === 0x29;
    const imm = signed ? shx(s16(h2)) : hx(h2, 1);
    return ins(4, FORMAT5[op], `${imm}, ${R(r1)}, ${R(r2)}`);
  }
  if (LOADS[op]) return ins(4, LOADS[op], `${shx(s16(h2))}[${R(r1)}], ${R(r2)}`);
  if (STORES[op]) return ins(4, STORES[op], `${R(r2)}, ${shx(s16(h2))}[${R(r1)}]`);
  if (op === 0x3e) {
    const sub = h2 >>> 10;
    const name = FPU[sub];
    if (!name) return null;
    return ins(4, name, `${R(r1)}, ${R(r2)}`, FPU_VB.has(sub) ? { undoc: true } : {});
  }
  return null;
}

function decode(data, off, pc) {
  const r = decodeV810(data, off, pc);
  if (r) return r;
  const h = data[off] | (data[off + 1] << 8);
  return { ...dataBytes(data, off, 2, '.hword'), ops: hx(h, 4) };
}

/** Reset and the exception handlers sit at fixed addresses at the top of the address space. */
function vectors810() {
  return [
    { name: 'Start of the data', rel: 0, insn: true },
    { name: 'Reset (0xFFFFFFF0)', target: 0xfffffff0 },
    { name: 'NMI (0xFFFFFFD0)', target: 0xffffffd0 },
    { name: 'Interrupt 0 (0xFFFFFE00)', target: 0xfffffe00 },
    { name: 'Trap 0x00 (0xFFFFFFA0)', target: 0xffffffa0 },
    { name: 'Trap 0x10 (0xFFFFFFB0)', target: 0xffffffb0 },
  ];
}

export const V810 = {
  id: 'v810', name: 'NEC V810', addrDigits: 8, addrMask: 0xffffffff, maxLen: 4, align: 2, avgLen: 3, word: 2, endian: 'le',
  decode, vectors: vectors810,
};
export { decodeV810 };
