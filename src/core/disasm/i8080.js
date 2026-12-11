// Intel 8080 / 8085 disassembler (D117). Intel mnemonics in lower case (mov a,m / mvi b,0x12 / lxi h,0x1234 /
// jnz 0x0123 / rst 7), numbers in the 0x convention (D59). Opcodes from the Intel 8080 / 8085 opcode map.
//
// 8080: the twelve unassigned opcodes act as other instructions (nop, jmp, ret, call): shown so, marked undocumented.
// 8085: rim / sim (0x20 / 0x30) and the ten opcodes Intel left out of the documentation (dsub, arhl, rdel, ldhi,
// ldsi, rstv, shlx, jnk, lhlx, jk: Dehnhardt and Sorensen, 1979), marked undocumented. Vectors: reset at 0, the rst
// n entries at n * 8; 8085 also trap (0x24) and rst 5.5 / 6.5 / 7.5 (0x2C / 0x34 / 0x3C).

import { hx } from './format.js';

const R = ['b', 'c', 'd', 'e', 'h', 'l', 'm', 'a'];
const RP = ['b', 'd', 'h', 'sp'];
const RPP = ['b', 'd', 'h', 'psw'];
const ALU = ['add', 'adc', 'sub', 'sbb', 'ana', 'xra', 'ora', 'cmp'];
const ALUI = ['adi', 'aci', 'sui', 'sbi', 'ani', 'xri', 'ori', 'cpi'];
const CC = ['nz', 'z', 'nc', 'c', 'po', 'pe', 'p', 'm'];
const ROT = ['rlc', 'rrc', 'ral', 'rar', 'daa', 'cma', 'stc', 'cmc'];

// the unassigned opcodes: on the 8080 aliases, on the 8085 the undocumented instructions ([mn, operand kind])
const ALIAS_8080 = { 0x08: 'nop', 0x10: 'nop', 0x18: 'nop', 0x20: 'nop', 0x28: 'nop', 0x30: 'nop', 0x38: 'nop', 0xcb: 'jmp', 0xd9: 'ret', 0xdd: 'call', 0xed: 'call', 0xfd: 'call' };
const UNDOC_8085 = { 0x08: ['dsub', ''], 0x10: ['arhl', ''], 0x18: ['rdel', ''], 0x28: ['ldhi', 'imm8'], 0x38: ['ldsi', 'imm8'], 0xcb: ['rstv', ''], 0xd9: ['shlx', ''], 0xdd: ['jnk', 'addr'], 0xed: ['lhlx', ''], 0xfd: ['jk', 'addr'] };

function make(i8085) {
  return function decode(data, off, pc) {
    const op = data[off];
    const need = (n) => off + n <= data.length;
    const imm8 = () => data[off + 1];
    const imm16 = () => data[off + 1] | (data[off + 2] << 8);
    const cut = () => ({ len: data.length - off, mn: 'db', ops: [...data.subarray(off)].map((b) => hx(b)).join(','), invalid: true });
    const res = { len: 1, mn: '', ops: '' };
    const addr = (mn, kind) => {
      if (!need(3)) return cut();
      const t = imm16();
      return { len: 3, mn, ops: hx(t, 4), target: t, kind };
    };
    // unassigned opcodes
    if (i8085 && UNDOC_8085[op]) {
      const [mn, kind] = UNDOC_8085[op];
      if (kind === 'addr') return { ...addr(mn, 'branch'), undoc: true };
      if (kind === 'imm8') return need(2) ? { len: 2, mn, ops: hx(imm8()), undoc: true } : cut();
      const r = { len: 1, mn, ops: '', undoc: true };
      if (mn === 'rstv') Object.assign(r, { target: 0x40, kind: 'call' }); // rst 8 when V is set
      return r;
    }
    if (i8085 && (op === 0x20 || op === 0x30)) return { len: 1, mn: op === 0x20 ? 'rim' : 'sim', ops: '' };
    if (!i8085 && ALIAS_8080[op]) {
      const mn = ALIAS_8080[op];
      if (mn === 'nop') return { len: 1, mn, ops: '', undoc: true };
      if (mn === 'ret') return { len: 1, mn, ops: '', kind: 'return', undoc: true };
      return { ...addr(mn, mn === 'jmp' ? 'jump' : 'call'), undoc: true };
    }
    const hi = op >> 6;
    const mid = (op >> 3) & 7;
    const lo = op & 7;
    if (hi === 1) {
      if (op === 0x76) return { len: 1, mn: 'hlt', ops: '', kind: 'stop' };
      return { len: 1, mn: 'mov', ops: `${R[mid]},${R[lo]}` };
    }
    if (hi === 2) return { len: 1, mn: ALU[mid], ops: R[lo] };
    if (hi === 0) {
      switch (lo) {
        case 0: return { len: 1, mn: 'nop', ops: '' }; // 0x00 (the others are handled above)
        case 1:
          if (mid & 1) return { len: 1, mn: 'dad', ops: RP[mid >> 1] };
          if (!need(3)) return cut();
          return { len: 3, mn: 'lxi', ops: `${RP[mid >> 1]},${hx(imm16(), 4)}` };
        case 2: {
          if (mid < 4) return { len: 1, mn: mid & 1 ? 'ldax' : 'stax', ops: RP[mid >> 1] };
          if (!need(3)) return cut();
          const a = imm16();
          return { len: 3, mn: ['shld', 'lhld', 'sta', 'lda'][mid - 4], ops: hx(a, 4), target: a, kind: 'data' };
        }
        case 3: return { len: 1, mn: mid & 1 ? 'dcx' : 'inx', ops: RP[mid >> 1] };
        case 4: return { len: 1, mn: 'inr', ops: R[mid] };
        case 5: return { len: 1, mn: 'dcr', ops: R[mid] };
        case 6: return need(2) ? { len: 2, mn: 'mvi', ops: `${R[mid]},${hx(imm8())}` } : cut();
        default: return { len: 1, mn: ROT[mid], ops: '' };
      }
    }
    // hi === 3
    switch (lo) {
      case 0: return { len: 1, mn: `r${CC[mid]}`, ops: '', kind: 'branch' }; // a conditional return goes on (as the Z80's)
      case 1:
        if (!(mid & 1)) return { len: 1, mn: 'pop', ops: RPP[mid >> 1] };
        return [{ len: 1, mn: 'ret', ops: '', kind: 'return' }, null, { len: 1, mn: 'pchl', ops: '', kind: 'jump' }, { len: 1, mn: 'sphl', ops: '' }][mid >> 1];
      case 2: return addr(`j${CC[mid]}`, 'branch');
      case 3:
        switch (mid) {
          case 0: return addr('jmp', 'jump');
          case 2: return need(2) ? { len: 2, mn: 'out', ops: hx(imm8()) } : cut();
          case 3: return need(2) ? { len: 2, mn: 'in', ops: hx(imm8()) } : cut();
          case 4: return { len: 1, mn: 'xthl', ops: '' };
          case 5: return { len: 1, mn: 'xchg', ops: '' };
          case 6: return { len: 1, mn: 'di', ops: '' };
          case 7: return { len: 1, mn: 'ei', ops: '' };
          default: return res; // 0xCB: handled above
        }
      case 4: return addr(`c${CC[mid]}`, 'call');
      case 5: return mid & 1 ? addr('call', 'call') : { len: 1, mn: 'push', ops: RPP[mid >> 1] };
      case 6: return need(2) ? { len: 2, mn: ALUI[mid], ops: hx(imm8()) } : cut();
      default: return { len: 1, mn: 'rst', ops: String(mid), target: mid * 8, kind: 'call' };
    }
  };
}

const vectors8080 = () => [{ name: 'Reset', target: 0 }, ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ name: `rst ${n}`, target: n * 8 }))];
const vectors8085 = () => [{ name: 'Reset', target: 0 }, { name: 'trap', target: 0x24 }, { name: 'rst 5.5', target: 0x2c }, { name: 'rst 6.5', target: 0x34 }, { name: 'rst 7.5', target: 0x3c }];

const common = { addrDigits: 4, addrMask: 0xffff, maxLen: 3, align: 1, avgLen: 1.6, word: 1, endian: 'le' };
export const I8080 = { id: '8080', name: 'Intel 8080', ...common, decode: make(false), vectors: vectors8080 };
export const I8085 = { id: '8085', name: 'Intel 8085', ...common, decode: make(true), vectors: vectors8085 };
export const decode8080 = I8080.decode;
export const decode8085 = I8085.decode;
