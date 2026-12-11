// Intel MCS-48 disassembler (D119): 8048 / 8049 / 8050, 8035 / 8039 / 8040 (ROM-less), 8748 / 8749, NEC uPD80C48 ...,
// and the UPI-41 / UPI-42 peripheral controllers (8041 / 8042 / 8741 / 8742). Intel mnemonics in lower case
// (mov a,#0x12 / jmp 0x123 / jb0 0x045 / djnz r0,0x045 / movx a,@r0 / movp a,@a), numbers in the 0x convention.
// Opcodes from the Intel MCS-48 family user's manual.
//
// jmp / call take address bits 10-0 from the instruction and bit 11 from the memory bank flag, set by sel mb0 /
// sel mb1: tracked in the decoding context (without one: the bank of the instruction). Conditional jumps stay in the
// 256-byte page of their operand byte. The UPI-41 has no external bus (no movx / ins / outl bus / sel mb): it has
// the data bus buffer instead (in a,dbb / out dbb,a / mov sts,a / jobf / jnibf / en dma / en flags).
// Vectors: reset 0x000, external interrupt 0x003, timer / counter interrupt 0x007.

import { hx } from './format.js';

const R = (n) => `r${n}`;
const IR = (n) => `@r${n & 1}`;

const newContext = () => ({ mb: -1 });

function make(upi) {
  return function decode(data, off, pc, ctx) {
    const op = data[off];
    const need2 = off + 1 < data.length;
    const imm = data[off + 1];
    const cut = () => ({ len: data.length - off, mn: 'db', ops: hx(op), invalid: true });
    const bad = () => ({ len: 1, mn: 'db', ops: hx(op), invalid: true });
    const one = (mn, ops = '', extra = {}) => ({ len: 1, mn, ops, ...extra });
    const two = (mn, ops, extra = {}) => (need2 ? { len: 2, mn, ops, ...extra } : cut());
    // a conditional jump: the page of its operand byte (pc + 1)
    const cond = (mn, pre = '') => {
      if (!need2) return cut();
      const t = ((pc + 1) & 0xf00) | imm;
      return { len: 2, mn, ops: `${pre}${hx(t, 3)}`, target: t, kind: 'branch' };
    };
    const hi = op >> 4;
    // the register forms: rows x8-xF
    if ((op & 8) && hi !== 0x0 && hi !== 0x3 && hi !== 0x8 && hi !== 0x9) {
      const n = op & 7;
      switch (hi) {
        case 0x1: return one('inc', R(n));
        case 0x2: return one('xch', `a,${R(n)}`);
        case 0x4: return one('orl', `a,${R(n)}`);
        case 0x5: return one('anl', `a,${R(n)}`);
        case 0x6: return one('add', `a,${R(n)}`);
        case 0x7: return one('addc', `a,${R(n)}`);
        case 0xa: return one('mov', `${R(n)},a`);
        case 0xb: return two('mov', `${R(n)},#${hx(imm)}`);
        case 0xc: return one('dec', R(n));
        case 0xd: return one('xrl', `a,${R(n)}`);
        case 0xe: return cond('djnz', `${R(n)},`);
        default: return one('mov', `a,${R(n)}`); // 0xF
      }
    }
    // jmp / call: opcodes x4 with the page in bits 7-5, bit 4 = call
    if ((op & 15) === 4) {
      if (!need2) return cut();
      const bank = ctx && ctx.mb >= 0 ? ctx.mb : (pc >> 11) & 1;
      const t = (bank << 11) | ((op >> 5) << 8) | imm;
      const call = op & 0x10;
      return { len: 2, mn: call ? 'call' : 'jmp', ops: hx(t, 3), target: t, kind: call ? 'call' : 'jump' };
    }
    switch (op) {
      case 0x00: return one('nop');
      case 0x01: return one('idl'); // CMOS parts (80C48): idle; called HALT by NEC and Toshiba
      case 0x02: return one(upi ? 'out' : 'outl', upi ? 'dbb,a' : 'bus,a');
      case 0x03: return two('add', `a,#${hx(imm)}`);
      case 0x05: return one('en', 'i');
      case 0x07: return one('dec', 'a');
      case 0x08: return upi ? bad() : one('ins', 'a,bus');
      case 0x09: return one('in', 'a,p1');
      case 0x0a: return one('in', 'a,p2');
      case 0x0c: case 0x0d: case 0x0e: case 0x0f: return one('movd', `a,p${op - 8}`);
      case 0x10: case 0x11: return one('inc', IR(op));
      case 0x12: case 0x32: case 0x52: case 0x72: case 0x92: case 0xb2: case 0xd2: case 0xf2: return cond(`jb${op >> 5}`);
      case 0x13: return two('addc', `a,#${hx(imm)}`);
      case 0x15: return one('dis', 'i');
      case 0x16: return cond('jtf');
      case 0x17: return one('inc', 'a');
      case 0x20: case 0x21: return one('xch', `a,${IR(op)}`);
      case 0x22: return upi ? one('in', 'a,dbb') : bad();
      case 0x23: return two('mov', `a,#${hx(imm)}`);
      case 0x25: return one('en', 'tcnti');
      case 0x26: return cond('jnt0');
      case 0x27: return one('clr', 'a');
      case 0x30: case 0x31: return one('xchd', `a,${IR(op)}`);
      case 0x35: return one('dis', 'tcnti');
      case 0x36: return cond('jt0');
      case 0x37: return one('cpl', 'a');
      case 0x39: return one('outl', 'p1,a');
      case 0x3a: return one('outl', 'p2,a');
      case 0x3c: case 0x3d: case 0x3e: case 0x3f: return one('movd', `p${op - 0x38},a`);
      case 0x40: case 0x41: return one('orl', `a,${IR(op)}`);
      case 0x42: return one('mov', 'a,t');
      case 0x43: return two('orl', `a,#${hx(imm)}`);
      case 0x45: return one('strt', 'cnt');
      case 0x46: return cond('jnt1');
      case 0x47: return one('swap', 'a');
      case 0x50: case 0x51: return one('anl', `a,${IR(op)}`);
      case 0x53: return two('anl', `a,#${hx(imm)}`);
      case 0x55: return one('strt', 't');
      case 0x56: return cond('jt1');
      case 0x57: return one('da', 'a');
      case 0x60: case 0x61: return one('add', `a,${IR(op)}`);
      case 0x62: return one('mov', 't,a');
      case 0x65: return one('stop', 'tcnt');
      case 0x67: return one('rrc', 'a');
      case 0x70: case 0x71: return one('addc', `a,${IR(op)}`);
      case 0x75: return upi ? bad() : one('ent0', 'clk');
      case 0x76: return cond('jf1');
      case 0x77: return one('rr', 'a');
      case 0x80: case 0x81: return upi ? bad() : one('movx', `a,${IR(op)}`);
      case 0x83: return one('ret', '', { kind: 'return' });
      case 0x85: return one('clr', 'f0');
      case 0x86: return cond(upi ? 'jobf' : 'jni');
      case 0x88: return upi ? bad() : two('orl', `bus,#${hx(imm)}`);
      case 0x89: return two('orl', `p1,#${hx(imm)}`);
      case 0x8a: return two('orl', `p2,#${hx(imm)}`);
      case 0x8c: case 0x8d: case 0x8e: case 0x8f: return one('orld', `p${op - 0x88},a`);
      case 0x90: return upi ? one('mov', 'sts,a') : one('movx', '@r0,a');
      case 0x91: return upi ? bad() : one('movx', '@r1,a');
      case 0x93: return one('retr', '', { kind: 'return' });
      case 0x95: return one('cpl', 'f0');
      case 0x96: return cond('jnz');
      case 0x97: return one('clr', 'c');
      case 0x98: return upi ? bad() : two('anl', `bus,#${hx(imm)}`);
      case 0x99: return two('anl', `p1,#${hx(imm)}`);
      case 0x9a: return two('anl', `p2,#${hx(imm)}`);
      case 0x9c: case 0x9d: case 0x9e: case 0x9f: return one('anld', `p${op - 0x98},a`);
      case 0xa0: case 0xa1: return one('mov', `${IR(op)},a`);
      case 0xa3: return one('movp', 'a,@a');
      case 0xa5: return one('clr', 'f1');
      case 0xa7: return one('cpl', 'c');
      case 0xb0: case 0xb1: return two('mov', `${IR(op)},#${hx(imm)}`);
      case 0xb3: return one('jmpp', '@a', { kind: 'jump' });
      case 0xb5: return one('cpl', 'f1');
      case 0xb6: return cond('jf0');
      case 0xc5: return one('sel', 'rb0');
      case 0xc6: return cond('jz');
      case 0xc7: return one('mov', 'a,psw');
      case 0xd0: case 0xd1: return one('xrl', `a,${IR(op)}`);
      case 0xd3: return two('xrl', `a,#${hx(imm)}`);
      case 0xd5: return one('sel', 'rb1');
      case 0xd6: return upi ? cond('jnibf') : bad();
      case 0xd7: return one('mov', 'psw,a');
      case 0xe3: return one('movp3', 'a,@a');
      case 0xe5: case 0xf5:
        if (upi) return one('en', op === 0xe5 ? 'dma' : 'flags');
        if (ctx) ctx.mb = op === 0xf5 ? 1 : 0;
        return one('sel', op === 0xf5 ? 'mb1' : 'mb0');
      case 0xe6: return cond('jnc');
      case 0xe7: return one('rl', 'a');
      case 0xf0: case 0xf1: return one('mov', `a,${IR(op)}`);
      case 0xf6: return cond('jc');
      case 0xf7: return one('rlc', 'a');
      default: return bad();
    }
  };
}

const vectors = () => [{ name: 'Reset', target: 0 }, { name: 'External interrupt', target: 3 }, { name: 'Timer interrupt', target: 7 }];

const common = { addrDigits: 3, addrMask: 0xfff, maxLen: 2, align: 1, avgLen: 1.4, word: 1, endian: 'le', vectors };
export const MCS48 = { id: 'mcs48', name: 'Intel 8048 (MCS-48)', ...common, decode: make(false), newContext };
export const UPI41 = { id: 'upi41', name: 'Intel 8041 / 8042 (UPI-41)', ...common, decode: make(true) };
export const decodeMcs48 = MCS48.decode;
export const decodeUpi41 = UPI41.decode;
