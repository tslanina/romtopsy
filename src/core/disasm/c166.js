// Infineon (Siemens) C166 family disassembler (D123): C161 / C163 / C164 / C165 / C167 (C16x, with ATOMIC and the
// EXTended instructions) and the first SAB 80C166 / 83C166 (without them). Bosch ME7 / EDC15 engine controllers,
// industrial controllers. Opcodes and formats from the C166 Family Instruction Set Manual (Infineon, V2.0, 2001);
// special function register names from the C167CS User's Manual (c166-sfr.js, generated).
//
// Syntax of the Keil / Tasking assemblers in lower case, numbers in the 0x convention (D59): mov r4,[r5+#0x10] /
// movb rl2,#0x03 / add r1,#0x0100 / bset p2.4 / jb psw.11,0x0012A0 / jmpr cc_z,0x0012A0 / calls 0x80,0x1234 /
// extp #0x203,#2. Instructions are 2 or 4 bytes, little-endian words; addresses are 24-bit (segments of 64 KB).
//
// Short addresses: reg 0x00-0xEF = SFR at 0xFE00 + 2 reg (an ESFR at 0xF000 + 2 reg for the instructions that EXTR
// covers: followed in the decoding context), 0xF0-0xFF = r0-r15 (rl0 / rh0 ... for bytes); bitoff 0x00-0x7F = RAM
// 0xFD00 + 2 bitoff, 0x80-0xEF = bit-addressable SFR 0xFF00 + 2 (bitoff & 0x7F), 0xF0-0xFF = GPR. A 16-bit mem
// operand goes through a DPP register (bits 15-14), unknown here: shown as it is (a register name for the SFR
// areas, which DPP3 = 3 maps there in practice).

import { hx } from './format.js';
import { C166_SFR } from './c166-sfr.js';

const ALU = ['add', 'addc', 'sub', 'subc', 'cmp', 'xor', 'and', 'or'];
const CC = ['cc_uc', 'cc_net', 'cc_z', 'cc_nz', 'cc_v', 'cc_nv', 'cc_n', 'cc_nn', 'cc_c', 'cc_nc', 'cc_sgt', 'cc_sle', 'cc_slt', 'cc_sge', 'cc_ugt', 'cc_ule'];
const BITOP = { 0x2a: 'bcmp', 0x3a: 'bmovn', 0x4a: 'bmov', 0x5a: 'bor', 0x6a: 'band', 0x7a: 'bxor' };
const SHIFT = ['rol', 'ror', 'shl', 'shr']; // 0x0C / 0x2C / 0x4C / 0x6C (+0x10: #data4)
const MULDIV = { 0x0b: 'mul', 0x1b: 'mulu', 0x2b: 'prior', 0x4b: 'div', 0x5b: 'divu', 0x6b: 'divl', 0x7b: 'divlu' };
const FIXED4 = { 0x87: ['idle', 0x78], 0x97: ['pwrdn', 0x68], 0xa7: ['srvwdt', 0x58], 0xb7: ['srst', 0x48], 0xb5: ['einit', 0x4a], 0xa5: ['diswdt', 0x5a] };

const rw = (n) => `r${n & 15}`;
const rb = (n) => `${n & 1 ? 'rh' : 'rl'}${(n & 15) >> 1}`;
const sfrName = (a) => C166_SFR[a]?.[0];

const newContext = () => ({ extr: 0 });

function make(ext) {
  return function decode(data, off, pc, ctx) {
    const n = data.length;
    if (off + 2 > n) return { len: n - off, mn: 'db', ops: hx(data[off]), invalid: true };
    const op = data[off];
    const b1 = data[off + 1];
    const long = (op & 0x0f) === 0x02 || (op & 0x0f) === 0x04 || (op & 0x0f) === 0x06 || (op & 0x0f) === 0x07 || (op & 0x0f) === 0x0a
      || [0x03, 0x05].includes(op & 0x0f) || op === 0xd7 || op === 0xa5 || op === 0xb5;
    const esfr = !!(ctx && ctx.extr > 0); // this instruction is in the range of an EXTR
    const res = (len, mn, ops = '', extra = {}) => ({ len, mn, ops, ...extra });
    const bad = (len = 2) => ({ len: Math.min(len, n - off), mn: 'dw', ops: hx(data[off] | (data[off + 1] << 8), 4), invalid: true });
    let out;
    const b2 = data[off + 2];
    const b3 = data[off + 3];
    const word = b2 | (b3 << 8);
    const lenOf = (k) => (k > n - off ? null : k);
    if (long && !lenOf(4)) return { len: n - off, mn: 'db', ops: [...data.subarray(off)].map((b) => hx(b)).join(','), invalid: true };
    // a short register address (word / byte), through the EXTR range when in it
    const reg = (r, byte) => {
      if (r >= 0xf0) return byte ? rb(r) : rw(r);
      const a = (esfr ? 0xf000 : 0xfe00) + 2 * r;
      return sfrName(a) ?? hx(a, 4);
    };
    const mem = (a) => ((a >= 0xfe00 || (a >= 0xf000 && a < 0xf200)) && sfrName(a & ~1) && !(a & 1) ? sfrName(a) : hx(a, 4));
    const bitoff = (q) => {
      if (q >= 0xf0) return rw(q);
      if (q >= 0x80) { const a = (esfr ? 0xf100 : 0xff00) + 2 * (q & 0x7f); return sfrName(a) ?? hx(a, 4); }
      return hx(0xfd00 + 2 * q, 4);
    };
    const seg = pc & 0xff0000;
    const near = (a) => seg | a;
    // rel: a signed word offset from the next instruction (pc + len), within the segment
    const rel = (len, r) => (seg | ((pc + len + 2 * ((r ^ 0x80) - 0x80)) & 0xffff));
    const lo = op & 0x0f;
    const hi = op >> 4;

    if (op < 0x80 && lo <= 0x09) { // ALU group: add / addc / sub / subc / cmp / xor / and / or
      const mn = ALU[hi] + (lo & 1 ? 'b' : '');
      const byte = lo & 1;
      const R = byte ? rb : rw;
      switch (lo & ~1) {
        case 0x0: out = res(2, mn, `${R(b1 >> 4)},${R(b1)}`); break;
        case 0x2: out = res(4, mn, `${reg(b1, byte)},${mem(word)}`); break;
        case 0x4: out = hi === 4 ? bad() : res(4, mn, `${mem(word)},${reg(b1, byte)}`); break;
        case 0x6: out = res(4, mn, `${reg(b1, byte)},#${byte ? hx(b2) : hx(word, 4)}`); break;
        default: { // 0x8: [Rwi] / [Rwi+] (R0-R3) or #data3
          const x = b1 & 15;
          out = res(2, mn, `${R(b1 >> 4)},${x & 8 ? `[${rw(x & 3)}${x & 4 ? '+' : ''}]` : `#${hx(x & 7)}`}`);
        }
      }
    } else if (lo === 0x0d) { // jmpr cc,rel
      const t = rel(2, b1);
      out = res(2, 'jmpr', `${CC[hi]},${hx(t, 6)}`, { target: t, kind: hi === 0 ? 'jump' : 'branch' });
    } else if (lo === 0x0e || lo === 0x0f) { // bclr / bset bitoff.q (q: the high nibble)
      out = res(2, lo === 0x0e ? 'bclr' : 'bset', `${bitoff(b1)}.${hi}`);
    } else if (op < 0x80 && lo === 0x0a) { // bfldl / bfldh / bit operations
      if (op === 0x0a) out = res(4, 'bfldl', `${bitoff(b1)},#${hx(b2)},#${hx(b3)}`);
      else if (op === 0x1a) out = res(4, 'bfldh', `${bitoff(b1)},#${hx(b3)},#${hx(b2)}`);
      else out = res(4, BITOP[op], `${bitoff(b2)}.${b3 & 15},${bitoff(b1)}.${b3 >> 4}`);
    } else if (op < 0x80 && lo === 0x0b) {
      const mn = MULDIV[op];
      if (!mn) out = bad();
      else if (op >= 0x4b) out = (b1 >> 4) === (b1 & 15) ? res(2, mn, rw(b1)) : bad();
      else out = res(2, mn, `${rw(b1 >> 4)},${rw(b1)}`);
    } else if (op < 0x80 && lo === 0x0c) { // shifts: Rwn,Rwm / Rwn,#data4
      const mn = SHIFT[hi >> 1];
      out = hi & 1 ? res(2, mn, `${rw(b1)},#${hx(b1 >> 4)}`) : res(2, mn, `${rw(b1 >> 4)},${rw(b1)}`);
    } else {
      switch (op) {
        case 0x80: case 0x90: case 0xa0: case 0xb0: out = res(2, ['cmpi1', 'cmpi2', 'cmpd1', 'cmpd2'][hi - 8], `${rw(b1)},#${hx(b1 >> 4)}`); break;
        case 0x86: case 0x96: case 0xa6: case 0xb6:
        case 0x82: case 0x92: case 0xa2: case 0xb2: {
          if ((b1 >> 4) !== 0xf) { out = bad(4); break; }
          const mn = ['cmpi1', 'cmpi2', 'cmpd1', 'cmpd2'][hi - 8];
          out = res(4, mn, `${rw(b1)},${lo === 6 ? `#${hx(word, 4)}` : mem(word)}`);
          break;
        }
        case 0xc0: case 0xd0: out = res(2, op === 0xc0 ? 'movbz' : 'movbs', `${rw(b1)},${rb(b1 >> 4)}`); break;
        case 0xe0: out = res(2, 'mov', `${rw(b1)},#${hx(b1 >> 4)}`); break;
        case 0xf0: out = res(2, 'mov', `${rw(b1 >> 4)},${rw(b1)}`); break;
        case 0x81: case 0x91: case 0xa1: case 0xb1: {
          if (b1 & 15) { out = bad(); break; }
          const byte = op & 0x20;
          out = res(2, ['neg', 'cpl', 'negb', 'cplb'][hi - 8], byte ? rb(b1 >> 4) : rw(b1 >> 4));
          break;
        }
        case 0xd1: { // atomic / extr #irang2
          const sub = b1 >> 6;
          if (!ext || b1 & 15 || sub & 1) { out = bad(); break; }
          const cnt = ((b1 >> 4) & 3) + 1;
          out = res(2, sub ? 'extr' : 'atomic', `#${cnt}`);
          if (ctx && sub) { ctx.extr = cnt + 1; } // this one, then cnt instructions
          break;
        }
        case 0xe1: out = res(2, 'movb', `${rb(b1)},#${hx(b1 >> 4)}`); break;
        case 0xf1: out = res(2, 'movb', `${rb(b1 >> 4)},${rb(b1)}`); break;
        case 0xc2: case 0xd2: out = res(4, op === 0xc2 ? 'movbz' : 'movbs', `${reg(b1, false)},${mem(word)}`); break;
        case 0xc5: case 0xd5: out = res(4, op === 0xc5 ? 'movbz' : 'movbs', `${mem(word)},${reg(b1, true)}`); break;
        case 0xe2: out = res(4, 'pcall', `${reg(b1, false)},${hx(near(word), 6)}`, { target: near(word), kind: 'call' }); break;
        case 0xf2: case 0xf3: out = res(4, op === 0xf2 ? 'mov' : 'movb', `${reg(b1, op & 1)},${mem(word)}`); break;
        case 0xf6: case 0xf7: out = res(4, op === 0xf6 ? 'mov' : 'movb', `${mem(word)},${reg(b1, op & 1)}`); break;
        case 0x84: case 0x94: case 0xa4: case 0xb4: {
          if (b1 >> 4) { out = bad(4); break; }
          const mn = op & 0x20 ? 'movb' : 'mov';
          out = res(4, mn, op & 0x10 ? `${mem(word)},[${rw(b1)}]` : `[${rw(b1)}],${mem(word)}`);
          break;
        }
        case 0xc4: case 0xe4: out = res(4, op === 0xc4 ? 'mov' : 'movb', `[${rw(b1)}+#${hx(word, 4)}],${op === 0xc4 ? rw(b1 >> 4) : rb(b1 >> 4)}`); break;
        case 0xd4: case 0xf4: out = res(4, op === 0xd4 ? 'mov' : 'movb', `${op === 0xd4 ? rw(b1 >> 4) : rb(b1 >> 4)},[${rw(b1)}+#${hx(word, 4)}]`); break;
        case 0xc6: out = res(4, 'scxt', `${reg(b1, false)},#${hx(word, 4)}`); break;
        case 0xd6: out = res(4, 'scxt', `${reg(b1, false)},${mem(word)}`); break;
        case 0xe6: out = res(4, 'mov', `${reg(b1, false)},#${hx(word, 4)}`); break;
        case 0xe7: out = res(4, 'movb', `${reg(b1, true)},#${hx(b2)}`); break;
        case 0xd7: { // extp / exts #pag / #seg, #irang2
          const sub = b1 >> 6;
          if (!ext || b1 & 15) { out = bad(4); break; }
          const cnt = ((b1 >> 4) & 3) + 1;
          const page = sub & 1;
          if (page ? b3 & 0xfc : b3) { out = bad(4); break; }
          const v = page ? b2 | ((b3 & 3) << 8) : b2;
          out = res(4, ['exts', 'extp', 'extsr', 'extpr'][sub], `#${hx(v, page ? 3 : 2)},#${cnt}`);
          break;
        }
        case 0xdc: { // extp / exts Rwm, #irang2
          if (!ext) { out = bad(); break; }
          const cnt = ((b1 >> 4) & 3) + 1;
          out = res(2, ['exts', 'extp', 'extsr', 'extpr'][b1 >> 6], `${rw(b1)},#${cnt}`);
          break;
        }
        case 0x88: case 0x98: case 0xa8: case 0xb8: case 0xc8: case 0xd8: case 0xe8:
        case 0x89: case 0x99: case 0xa9: case 0xb9: case 0xc9: case 0xd9: case 0xe9: {
          const byte = op & 1;
          const R = byte ? rb : rw;
          const n1 = b1 >> 4;
          const m = b1 & 15;
          const forms = {
            0x8: `[-${rw(m)}],${R(n1)}`, 0x9: `${R(n1)},[${rw(m)}+]`, 0xa: `${R(n1)},[${rw(m)}]`, 0xb: `[${rw(m)}],${R(n1)}`,
            0xc: `[${rw(n1)}],[${rw(m)}]`, 0xd: `[${rw(n1)}+],[${rw(m)}]`, 0xe: `[${rw(n1)}],[${rw(m)}+]`,
          };
          out = res(2, byte ? 'movb' : 'mov', forms[hi]);
          break;
        }
        case 0x8a: case 0x9a: case 0xaa: case 0xba: { // jb / jnb / jbc / jnbs bitoff.q,rel
          if (b3 & 15) { out = bad(4); break; }
          const t = rel(4, b2);
          out = res(4, ['jb', 'jnb', 'jbc', 'jnbs'][hi - 8], `${bitoff(b1)}.${b3 >> 4},${hx(t, 6)}`, { target: t, kind: 'branch' });
          break;
        }
        case 0xca: case 0xea: { // calla / jmpa cc,caddr
          if (b1 & 15) { out = bad(4); break; }
          const c = b1 >> 4;
          const t = near(word);
          const call = op === 0xca;
          out = res(4, call ? 'calla' : 'jmpa', `${CC[c]},${hx(t, 6)}`, { target: t, kind: call ? 'call' : c === 0 ? 'jump' : 'branch' });
          break;
        }
        case 0xda: case 0xfa: { // calls / jmps seg,caddr
          const t = (b1 << 16) | word;
          out = res(4, op === 0xda ? 'calls' : 'jmps', `${hx(b1)},${hx(word, 4)}`, { target: t, kind: op === 0xda ? 'call' : 'jump' });
          break;
        }
        case 0x9b: out = b1 & 1 ? bad() : res(2, 'trap', `#${hx(b1 >> 1)}`, { kind: 'call', target: (b1 >> 1) * 4 }); break;
        case 0xab: case 0x9c: { // calli / jmpi cc,[Rwn]
          const c = b1 >> 4;
          out = res(2, op === 0xab ? 'calli' : 'jmpi', `${CC[c]},[${rw(b1)}]`, { kind: op === 0xab ? 'call' : c === 0 ? 'jump' : 'branch' });
          break;
        }
        case 0xbb: { const t = rel(2, b1); out = res(2, 'callr', hx(t, 6), { target: t, kind: 'call' }); break; }
        case 0xcb: out = b1 ? bad() : res(2, 'ret', '', { kind: 'return' }); break;
        case 0xdb: out = b1 ? bad() : res(2, 'rets', '', { kind: 'return' }); break;
        case 0xeb: out = res(2, 'retp', reg(b1, false), { kind: 'return' }); break;
        case 0xfb: out = b1 === 0x88 ? res(2, 'reti', '', { kind: 'return' }) : bad(); break;
        case 0xac: out = res(2, 'ashr', `${rw(b1 >> 4)},${rw(b1)}`); break;
        case 0xbc: out = res(2, 'ashr', `${rw(b1)},#${hx(b1 >> 4)}`); break;
        case 0xcc: out = b1 ? bad() : res(2, 'nop'); break;
        case 0xec: case 0xfc: out = res(2, op === 0xec ? 'push' : 'pop', reg(b1, false)); break;
        default: {
          const f = FIXED4[op];
          if (f && b1 === f[1] && b2 === op && b3 === op) out = res(4, f[0], '', f[0] === 'srst' ? { kind: 'stop' } : {});
          else out = bad(long ? 4 : 2);
        }
      }
    }
    if (ctx && ctx.extr > 0) ctx.extr--;
    return out;
  };
}

/** Reset and the hardware traps: an instruction each (usually jmps) at 0, 8, 0x10, 0x18, 0x28 */
const vectors = () => [
  { name: 'Reset', rel: 0, insn: true }, { name: 'NMI', rel: 0x08, insn: true }, { name: 'Stack overflow', rel: 0x10, insn: true },
  { name: 'Stack underflow', rel: 0x18, insn: true }, { name: 'Class B traps', rel: 0x28, insn: true },
];

/**
 * Linear addresses, plus the boot mirror: a C16x starts with its external flash (chip select 0) also visible at
 * segment 0, where the start-up code runs before it jumps up (Bosch ME7: flash at 0x800000, calls 0x00,0x0206 at
 * reset). With a Base of 1 MB or more, addresses below 1 MB fall on the start of the data.
 */
const C16X_MAP = {
  pc: (base, off) => (base + off) & 0xffffff,
  off: (base, addr) => (addr < base && base >= 0x100000 && addr < 0x100000 ? addr : addr - base),
};

const common = { addrDigits: 6, addrMask: 0xffffff, maxLen: 4, align: 2, avgLen: 3, word: 1, endian: 'le', vectors, newContext, map: C16X_MAP };
export const C167 = { id: 'c167', name: 'Infineon C16x (C167)', ...common, decode: make(true) };
export const C166 = { id: 'c166', name: 'Siemens SAB 80C166', ...common, decode: make(false) };
export const decodeC167 = C167.decode;
export const decodeC166 = C166.decode;
