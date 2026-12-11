// NEC uPD77C25 disassembler (D115): the SNES DSP-1 / 1A / 1B / 2 / 3 / 4 (uPD7725 program, 2K words) and Seta
// ST010 / ST011 (uPD96050: 16K words, 14-bit jumps). Written from the encoding tables of fullsnes (nocash).
//
// Dumps of the "newer" format (bsnes, higan, ares, snes9x): 24-bit words, little-endian, 3 bytes each, the program
// first and the data ROM after it (DSP 6144 + 2048 bytes, ST01x 49152 + 4096). Addresses are word addresses
// (offset / 3), as the DSP sees them; Base = the address of offset 0 (0 for a whole dump).
//
// Syntax: one line per instruction word. An ALU word does its parts in parallel and shows them in order: the ALU
// operation (add a,ram), the move (mov @dr,trb), the pointer updates (dpinc / dpdec / dpclr, m1..mF = DP.7-4 XOR,
// rpdec) and ret. ALU names after fullsnes (not = official cmp, sar1 = shr1, rcl1 = shl1, sll2 / sll4 = shl2 / shl4);
// P inputs: ram = RAM[DP], idb = the moved value, m / n = the high / low word of K*L*2.

import { hx } from './format.js';

const ALU = ['nop', 'or', 'and', 'xor', 'sub', 'add', 'sbb', 'adc', 'dec', 'inc', 'not', 'sar1', 'rcl1', 'sll2', 'sll4', 'xchg'];
const UNARY = new Set([8, 9, 10, 11, 12, 13, 14, 15]); // no P input
const P = ['ram', 'idb', 'm', 'n'];
const SRC = ['trb', 'a', 'b', 'tr', 'dp', 'rp', 'ro', 'sgn', 'dr', 'drnf', 'sr', 'sim', 'sil', 'k', 'l', 'mem'];
const DST = ['@non', '@a', '@b', '@tr', '@dp', '@rp', '@dr', '@sr', '@sol', '@som', '@k', '@klr', '@klm', '@l', '@trb', '@mem'];
const DPL = ['', 'dpinc', 'dpdec', 'dpclr'];

// conditional jumps (BRCH 0x080-0x0BE): name by code
const COND = {
  0x080: 'jnca', 0x082: 'jca', 0x084: 'jncb', 0x086: 'jcb', 0x088: 'jnza', 0x08a: 'jza', 0x08c: 'jnzb', 0x08e: 'jzb',
  0x090: 'jnova0', 0x092: 'jova0', 0x094: 'jnovb0', 0x096: 'jovb0', 0x098: 'jnova1', 0x09a: 'jova1', 0x09c: 'jnovb1', 0x09e: 'jovb1',
  0x0a0: 'jnsa0', 0x0a2: 'jsa0', 0x0a4: 'jnsb0', 0x0a6: 'jsb0', 0x0a8: 'jnsa1', 0x0aa: 'jsa1', 0x0ac: 'jnsb1', 0x0ae: 'jsb1',
  0x0b0: 'jdpl0', 0x0b1: 'jdpln0', 0x0b2: 'jdplf', 0x0b3: 'jdplnf', 0x0b4: 'jnsiak', 0x0b6: 'jsiak', 0x0b8: 'jnsoak', 0x0ba: 'jsoak',
  0x0bc: 'jnrqm', 0x0be: 'jrqm',
};

const word = (data, off) => data[off] | (data[off + 1] << 8) | (data[off + 2] << 16);

function make(st) {
  const pcMask = st ? 0x3fff : 0x7ff;
  return function decode(data, off, pc) {
    if (off + 3 > data.length) {
      const n = data.length - off;
      return { len: n, mn: 'db', ops: [...data.subarray(off)].map((b) => hx(b)).join(','), invalid: true };
    }
    const w = word(data, off);
    const bad = () => ({ len: 3, mn: 'dw', ops: hx(w, 6), invalid: true });
    pc &= pcMask;
    if (w & 0x800000) {
      if (w & 0x400000) { // LD: 16-bit immediate to DST
        if (w & 0x30) return bad(); // reserved bits
        return { len: 3, mn: 'ld', ops: `${DST[w & 15]},#${hx((w >> 6) & 0xffff, 4)}` };
      }
      // JP: BRCH 21-13, NA 12-2 (ST01x: bits 1-0 = NA bits 12-11, PC bit 13 from an unconditional opcode)
      const brch = (w >> 13) & 0x1ff;
      const low = (w >> 2) & 0x7ff;
      if (!st && w & 3) return bad();
      const na = st ? low | ((w & 3) << 11) : low;
      if (brch === 0x100 || brch === 0x140 || (st && (brch === 0x101 || brch === 0x141))) {
        const t = na | (st ? (brch & 1) << 13 : 0);
        const call = brch & 0x40;
        return { len: 3, mn: call ? 'call' : 'jmp', ops: hx(t, st ? 4 : 3), target: t, kind: call ? 'call' : 'jump' };
      }
      if (st && brch === 0) return { len: 3, mn: 'jmpso', ops: '', kind: 'jump' }; // to the SO register
      const name = COND[brch];
      if (!name) return bad();
      const t = st ? (pc & 0x2000) | na : na;
      return { len: 3, mn: name, ops: hx(t, st ? 4 : 3), target: t, kind: 'branch' };
    }
    // ALU (bit 22 = RT: return after it)
    const rt = (w >> 22) & 1;
    const p = (w >> 20) & 3;
    const alu = (w >> 16) & 15;
    const acc = (w >> 15) & 1 ? 'b' : 'a';
    const dpl = (w >> 13) & 3;
    const dph = (w >> 9) & 15;
    const rp = (w >> 8) & 1;
    const src = (w >> 4) & 15;
    const dst = w & 15;
    const parts = [];
    let mn;
    if (alu) {
      mn = ALU[alu];
      parts.push(UNARY.has(alu) ? acc : `${acc},${P[p]}`);
    }
    if (dst || src) {
      const mov = `${DST[dst]},${SRC[src]}`;
      if (mn) parts.push(`mov ${mov}`);
      else {
        mn = 'mov';
        parts.push(mov);
      }
    }
    const ptr = [DPL[dpl], dph ? `m${dph.toString(16).toUpperCase()}` : '', rp ? 'rpdec' : ''].filter(Boolean).join(' ');
    if (ptr) parts.push(ptr);
    if (!mn && !ptr && rt) mn = 'ret'; // a plain return
    else if (rt) parts.push('ret');
    if (!mn) mn = 'nop'; // pointer updates only: nop dpinc m1
    const res = { len: 3, mn, ops: parts.join(' | ') };
    if (rt) res.kind = 'return';
    // (the combinations the data sheet prohibits, e.g. RAM input with @mem, occur in the DSP-1B and ST011 code: not marked)
    return res;
  };
}

/** Word-addressed: 3 bytes a word, Base = the word address of offset 0. */
const WORDS = {
  pc: (base, off) => base + Math.floor(off / 3),
  off: (base, addr) => (addr - base) * 3,
};

// reset only: the interrupt vector (0x100) is not used in SNES cartridges, and 0x100 is ordinary code in their ROMs
const vectors = () => [{ name: 'Reset', target: 0 }];

const common = { maxLen: 3, align: 3, avgLen: 3, word: 3, endian: 'le', map: WORDS, vectors };
export const UPD7725 = { id: 'upd7725', name: 'NEC uPD7725 (SNES DSP-1..4)', addrDigits: 3, addrMask: 0x7ff, ...common, decode: make(false) };
export const UPD96050 = { id: 'upd96050', name: 'NEC uPD96050 (SNES ST010 / ST011)', addrDigits: 4, addrMask: 0x3fff, ...common, decode: make(true) };
