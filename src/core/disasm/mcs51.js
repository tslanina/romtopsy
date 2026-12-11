// Intel MCS-51 (8051 family) disassembler (D100): 8031 / 8051 / 8751, 8032 / 8052, 80C31 / 80C51 / 80C32, Atmel
// AT89, Dallas DS5002FP, Philips 8xC5xx ... — arcade protection and sound MCUs, pinball, embedded firmware.
// Opcodes from the MCS 51 Microcontroller Family User's Manual (Intel 272383-002, 1994: chapter 2 instruction set,
// table 11 "Instruction Opcodes in Hexadecimal Order"); the map is regular: columns 6-7 address @R0 / @R1,
// columns 8-F R0-R7. Intel ASM51 syntax in lower case with the 0x convention (D59): mov a, #0x12 / mov 0x30, a
// (internal RAM) / mov p1, #0xFF (SFRs of the 8051 / 8052 by name) / setb 0x24.3 (bit 3 of RAM byte 0x24) /
// clr tr0 (SFR bits by name, p1.4 for the others) / movx a, @dptr / jmp @a+dptr. 0xA5 is not an instruction.

import { hx, s8, dataBytes } from './format.js';

const SFR = {
  0x80: 'p0', 0x81: 'sp', 0x82: 'dpl', 0x83: 'dph', 0x87: 'pcon', 0x88: 'tcon', 0x89: 'tmod', 0x8a: 'tl0', 0x8b: 'tl1', 0x8c: 'th0', 0x8d: 'th1',
  0x90: 'p1', 0x98: 'scon', 0x99: 'sbuf', 0xa0: 'p2', 0xa8: 'ie', 0xb0: 'p3', 0xb8: 'ip', 0xc8: 't2con', 0xca: 'rcap2l', 0xcb: 'rcap2h',
  0xcc: 'tl2', 0xcd: 'th2', 0xd0: 'psw', 0xe0: 'acc', 0xf0: 'b',
};
// bits of the bit-addressable SFRs with their own names (bit 0 first)
const SFR_BITS = {
  0x88: ['it0', 'ie0', 'it1', 'ie1', 'tr0', 'tf0', 'tr1', 'tf1'],
  0x98: ['ri', 'ti', 'rb8', 'tb8', 'ren', 'sm2', 'sm1', 'sm0'],
  0xa8: ['ex0', 'et0', 'ex1', 'et1', 'es', 'et2', null, 'ea'],
  0xb8: ['px0', 'pt0', 'px1', 'pt1', 'ps', 'pt2', null, null],
  0xc8: ['cp_rl2', 'c_t2', 'tr2', 'exen2', 'tclk', 'rclk', 'exf2', 'tf2'],
  0xd0: ['p', null, 'ov', 'rs0', 'rs1', 'f0', 'ac', 'cy'],
};

const direct = (a) => SFR[a] ?? hx(a);
function bitName(b) {
  if (b < 0x80) return `${hx(0x20 + (b >> 3))}.${b & 7}`;
  const byte = b & 0xf8;
  return SFR_BITS[byte]?.[b & 7] ?? `${direct(byte)}.${b & 7}`;
}
const a16 = (v) => hx(v, 4);
// the operand of columns 4-F: 4 #imm (or a), 5 direct, 6-7 @Ri, 8-F Rn
const ALU = ['add', 'addc', 'orl', 'anl', 'xrl']; // rows 2-6; row 9 is subb

function decode(data, off, pc) {
  const end = data.length;
  if (off >= end) return dataBytes(data, off, 0);
  const op = data[off];
  const b1 = off + 1 < end ? data[off + 1] : 0;
  const b2 = off + 2 < end ? data[off + 2] : 0;
  const I = (len, mn, ops = '', extra = {}) => (off + len <= end ? { len, mn, ops, ...extra } : dataBytes(data, off, end - off));
  const rel = (len, d) => (pc + len + s8(d)) & 0xffff;
  const hi = op >> 4;
  const lo = op & 15;
  // operand of the register / memory columns
  const reg = lo >= 8 ? `r${lo - 8}` : lo >= 6 ? `@r${lo - 6}` : null;

  // ajmp / acall: column 1, 11 bits within the 2 KB page of the next instruction
  if (lo === 1) {
    const t = ((pc + 2) & 0xf800) | ((op >> 5) << 8) | b1;
    return I(2, hi & 1 ? 'acall' : 'ajmp', a16(t), { target: t, kind: hi & 1 ? 'call' : 'jump' });
  }
  if (op === 0xa5) return dataBytes(data, off, 1);

  if (lo >= 6 || lo === 5 || (lo === 4 && hi >= 2 && hi <= 9 && hi !== 7 && hi !== 8)) {
    // the regular part of the map
    const opnd = reg ?? (lo === 5 ? direct(b1) : `#${hx(b1)}`);
    const n = reg ? 1 : 2; // length so far
    const A = ALU[hi - 2];
    if (A) return I(n, A, `a, ${opnd}`);
    if (hi === 9) return I(n, 'subb', `a, ${opnd}`);
    switch (hi) {
      case 0: return lo === 4 ? I(1, 'inc', 'a') : I(n, 'inc', opnd);
      case 1: return lo === 4 ? I(1, 'dec', 'a') : I(n, 'dec', opnd);
      case 7: // mov <dst>, #imm
        if (lo === 5) return I(3, 'mov', `${direct(b1)}, #${hx(b2)}`);
        return I(2, 'mov', `${reg}, #${hx(b1)}`);
      case 8: // mov direct, <src>
        if (lo === 5) return I(3, 'mov', `${direct(b2)}, ${direct(b1)}`); // source byte first
        return I(2, 'mov', `${direct(b1)}, ${reg}`);
      case 0xa: // mov <dst>, direct
        if (lo === 5) return dataBytes(data, off, 1);
        return I(2, 'mov', `${reg}, ${direct(b1)}`);
      case 0xb: { // cjne <op>, #imm / direct, rel
        if (lo === 5) { const t = rel(3, b2); return I(3, 'cjne', `a, ${direct(b1)}, ${a16(t)}`, { target: t, kind: 'branch' }); }
        const t = rel(3, b2);
        return I(3, 'cjne', `${reg}, #${hx(b1)}, ${a16(t)}`, { target: t, kind: 'branch' });
      }
      case 0xc: return I(n, 'xch', `a, ${opnd}`);
      case 0xd: // djnz / xchd
        if (lo === 5) { const t = rel(3, b2); return I(3, 'djnz', `${direct(b1)}, ${a16(t)}`, { target: t, kind: 'branch' }); }
        if (lo < 8) return I(1, 'xchd', `a, ${reg}`);
        { const t = rel(2, b1); return I(2, 'djnz', `${reg}, ${a16(t)}`, { target: t, kind: 'branch' }); }
      case 0xe: return I(n, 'mov', `a, ${opnd}`);
      case 0xf: return I(n, 'mov', `${opnd}, a`);
      default: break;
    }
  }
  const bit = bitName(b1);
  switch (op) {
    case 0x00: return I(1, 'nop');
    case 0x02: { const t = (b1 << 8) | b2; return I(3, 'ljmp', a16(t), { target: t, kind: 'jump' }); }
    case 0x03: return I(1, 'rr', 'a');
    case 0x04: return I(1, 'inc', 'a');
    case 0x10: case 0x20: case 0x30: {
      const t = rel(3, b2);
      return I(3, ['jbc', 'jb', 'jnb'][hi - 1], `${bit}, ${a16(t)}`, { target: t, kind: 'branch' });
    }
    case 0x12: { const t = (b1 << 8) | b2; return I(3, 'lcall', a16(t), { target: t, kind: 'call' }); }
    case 0x13: return I(1, 'rrc', 'a');
    case 0x14: return I(1, 'dec', 'a');
    case 0x22: return I(1, 'ret', '', { kind: 'return' });
    case 0x23: return I(1, 'rl', 'a');
    case 0x32: return I(1, 'reti', '', { kind: 'return' });
    case 0x33: return I(1, 'rlc', 'a');
    case 0x40: case 0x50: case 0x60: case 0x70: {
      const t = rel(2, b1);
      return I(2, ['jc', 'jnc', 'jz', 'jnz'][hi - 4], a16(t), { target: t, kind: 'branch' });
    }
    case 0x42: case 0x52: case 0x62: return I(2, ['orl', 'anl', 'xrl'][hi - 4], `${direct(b1)}, a`);
    case 0x43: case 0x53: case 0x63: return I(3, ['orl', 'anl', 'xrl'][hi - 4], `${direct(b1)}, #${hx(b2)}`);
    case 0x72: return I(2, 'orl', `c, ${bit}`);
    case 0x73: return I(1, 'jmp', '@a+dptr', { kind: 'jump' });
    case 0x74: return I(2, 'mov', `a, #${hx(b1)}`);
    case 0x80: { const t = rel(2, b1); return I(2, 'sjmp', a16(t), { target: t, kind: 'jump' }); }
    case 0x82: return I(2, 'anl', `c, ${bit}`);
    case 0x83: return I(1, 'movc', 'a, @a+pc');
    case 0x84: return I(1, 'div', 'ab');
    case 0x90: return I(3, 'mov', `dptr, #${a16((b1 << 8) | b2)}`);
    case 0x92: return I(2, 'mov', `${bit}, c`);
    case 0x93: return I(1, 'movc', 'a, @a+dptr');
    case 0xa0: return I(2, 'orl', `c, /${bit}`);
    case 0xa2: return I(2, 'mov', `c, ${bit}`);
    case 0xa3: return I(1, 'inc', 'dptr');
    case 0xa4: return I(1, 'mul', 'ab');
    case 0xb0: return I(2, 'anl', `c, /${bit}`);
    case 0xb2: return I(2, 'cpl', bit);
    case 0xb3: return I(1, 'cpl', 'c');
    case 0xb4: { const t = rel(3, b2); return I(3, 'cjne', `a, #${hx(b1)}, ${a16(t)}`, { target: t, kind: 'branch' }); }
    case 0xc0: return I(2, 'push', direct(b1));
    case 0xc2: return I(2, 'clr', bit);
    case 0xc3: return I(1, 'clr', 'c');
    case 0xc4: return I(1, 'swap', 'a');
    case 0xd0: return I(2, 'pop', direct(b1));
    case 0xd2: return I(2, 'setb', bit);
    case 0xd3: return I(1, 'setb', 'c');
    case 0xd4: return I(1, 'da', 'a');
    case 0xe0: return I(1, 'movx', 'a, @dptr');
    case 0xe2: case 0xe3: return I(1, 'movx', `a, @r${op & 1}`);
    case 0xe4: return I(1, 'clr', 'a');
    case 0xf0: return I(1, 'movx', '@dptr, a');
    case 0xf2: case 0xf3: return I(1, 'movx', `@r${op & 1}, a`);
    case 0xf4: return I(1, 'cpl', 'a');
    default: return dataBytes(data, off, 1);
  }
}

/** Reset and the interrupt vectors of the 8051 / 8052 (code at fixed addresses). */
function vectors51() {
  return [['Reset', 0], ['INT0', 3], ['Timer 0', 0x0b], ['INT1', 0x13], ['Timer 1', 0x1b], ['Serial', 0x23], ['Timer 2 (8052)', 0x2b]]
    .map(([name, t]) => ({ name: `${name} (${hx(t, 4)})`, target: t }));
}

export const MCS51 = {
  id: 'mcs51', name: 'Intel 8051 (MCS-51)', addrDigits: 4, addrMask: 0xffff, maxLen: 3, align: 1, avgLen: 1.8, word: 1, endian: 'be',
  decode, vectors: vectors51,
};
export { decode as decodeMcs51 };
