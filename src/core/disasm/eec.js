// Ford EEC-IV / EEC-V engine controller CPUs (D211): the 8061 (EEC-IV, 64 KB) and the 8065 (EEC-V and late EEC-IV,
// banked memory). Opcodes from the Ford EEC-IV Software Manual (Ford Electronics Division, chapter 3 "8061/8065
// Microprocessor Instruction Set", chapter 11 "Opcode to Instruction Cross Reference", appendix A "8061 Unassigned
// Opcodes & 8065 Unusable Opcodes"). The family is related to the Intel 8096 but not the same.
//
// Syntax: the one EEC-IV tuners read in SAD listings (D211, the user's choice), with romtopsy's 0x numbers:
// destination first, registers as R42, [R74+0xDE] (indexed), [R14] / [R14++] (indirect, auto-increment),
// 0x1234 (immediate), jb B3,R42,0x2010 (bit tests). Ford's mnemonics where SAD keeps them; SAD's orb / orw / xorb /
// push / pop / sml2w (signed prefix merged) where it differs.
//
// Encoding: the two low bits of an ALU opcode give the address mode of the "A" operand: 0 direct (a register),
// 1 immediate (a byte or a word), 2 indirect (bit 0 of the register byte: auto-increment), 3 indexed (bit 0 of the
// register byte: a 16-bit offset, little-endian, else a signed 8-bit one). Then the "B" register, then "D" (3-operand
// forms). The machine order is A, B, D; the listing order is D, B, A. Stores (stw / stb) write to A.

import { hx, s8, s16, dataBytes } from './format.js';

const R = (n) => `R${n.toString(16)}`;

// 0x40-0xCF: groups of four opcodes (one per address mode)
const GROUPS = [
  'an3w', 'ad3w', 'sb3w', 'ml3w', 'an3b', 'ad3b', 'sb3b', 'ml3b', // 0x40-0x5F: three operands
  'an2w', 'ad2w', 'sb2w', 'ml2w', 'an2b', 'ad2b', 'sb2b', 'ml2b', // 0x60-0x7F
  'orw', 'xrw', 'cmpw', 'divw', 'orb', 'xorb', 'cmpb', 'divb', // 0x80-0x9F
  'ldw', 'adcw', 'sbbw', 'ldzbw', 'ldb', 'adcb', 'sbbb', 'ldsbw', // 0xA0-0xBF
  'stw', 'stb', 'push', 'pop', // 0xC0-0xCF
];
// the "A" operand is a word (2-byte immediate): word operations except those that read a byte
const WORD_A = new Set(['an3w', 'ad3w', 'sb3w', 'ml3w', 'an2w', 'ad2w', 'sb2w', 'ml2w', 'orw', 'xrw', 'cmpw', 'divw', 'ldw', 'adcw', 'sbbw', 'stw', 'push', 'pop']);
const MULDIV = new Set(['ml3w', 'ml3b', 'ml2w', 'ml2b', 'divw', 'divb']);
// one register operand (0x01-0x07, 0x11-0x17)
const ONE = { 0x01: 'clrw', 0x02: 'cplw', 0x03: 'negw', 0x05: 'decw', 0x06: 'sexw', 0x07: 'incw', 0x11: 'clrb', 0x12: 'cplb', 0x13: 'negb', 0x15: 'decb', 0x16: 'sexb', 0x17: 'incb' };
const SHIFT = { 0x08: 'shrw', 0x09: 'shlw', 0x0a: 'asrw', 0x0c: 'shrdw', 0x0d: 'shldw', 0x0e: 'asrdw', 0x18: 'shrb', 0x19: 'shlb', 0x1a: 'asrb' };
const COND = ['jnst', 'jleu', 'jgt', 'jnc', 'jnvt', 'jnv', 'jge', 'jne', 'jst', 'jgtu', 'jle', 'jc', 'jvt', 'jv', 'jlt', 'je'];
const SIMPLE = { 0xf0: ['ret', 'return'], 0xf2: ['pushp'], 0xf3: ['popp'], 0xf8: ['clc'], 0xf9: ['stc'], 0xfa: ['di'], 0xfb: ['ei'], 0xfc: ['clrvt'], 0xff: ['nop'] };
// 8065 only
const BANKS = { 0xf4: 'bank0', 0xf5: 'bank1', 0xf6: 'bank2', 0xfd: 'bank3' };
const STACK_OPS = new Set([0xef, 0xf0, 0xf1, 0xf2, 0xf3, 0xc8, 0xc9, 0xca, 0xcb, 0xcc, 0xce, 0xcf, 0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f]);

/** Decoder for one CPU: is8065 enables the 8065 opcodes (ROMBANK, BANKn, RETEI, ALT). */
function makeDecode(is8065) {
  return function decode(data, off, pc, ctx) {
    const end = data.length;
    if (off >= end) return dataBytes(data, off, 0);
    const at = (k) => (off + k < end ? data[off + k] : 0);
    // branches stay in the 64 KB bank of the code, unless a ROMBANK prefix just before names another (D214: the
    // context keeps "bank n for the instruction at offset x", so the instruction decodes the same again from the
    // context the flow saves after it)
    const bank = ctx && ctx.rbAt === off ? ctx.rb << 16 : pc & ~0xffff;
    const tgt = (len, d) => bank | ((pc + len + d) & 0xffff);
    const I = (len, mn, ops = '', extra = {}) => (off + len <= end ? { len, mn, ops, ...extra } : dataBytes(data, off, end - off));
    const bad = () => dataBytes(data, off, 1);
    let op = at(0);
    let pre = 0; // bytes of a sign / ALT prefix
    let signed = false;
    let alt = false;
    if (op === 0xfe) {
      const nx = at(1);
      const g = nx >= 0x40 && nx < 0xd0 ? GROUPS[(nx - 0x40) >> 2] : null;
      if (g && MULDIV.has(g)) signed = true;
      else if (is8065 && STACK_OPS.has(nx)) alt = true;
      else return bad();
      pre = 1;
      op = nx;
    }
    const sfx = alt ? 'alt' : '';

    // address-mode operand "A" at off + p: { text, len }
    const modeA = (p, word) => {
      const m = op & 3;
      const r = at(p);
      if (m === 0) return { text: R(r), len: 1 };
      if (m === 1) return word ? { text: hx(at(p) | (at(p + 1) << 8), 4), len: 2, imm: at(p) | (at(p + 1) << 8) } : { text: hx(r), len: 1, imm: r };
      if (m === 2) return r & 1 ? { text: `[${R(r & 0xfe)}++]`, len: 1 } : { text: `[${R(r)}]`, len: 1 };
      if (r & 1) { // long indexed: a 16-bit offset (with R0, the zero register: an absolute address)
        const v = at(p + 1) | (at(p + 2) << 8);
        return { text: `[${R(r & 0xfe)}+${hx(v, 4)}]`, len: 3, abs: (r & 0xfe) === 0 ? v : undefined };
      }
      const d = s8(at(p + 1));
      return { text: `[${R(r)}${d < 0 ? `-${hx(-d)}` : `+${hx(d)}`}]`, len: 2 };
    };

    if (op >= 0x40 && op < 0xd0) {
      const g = GROUPS[(op - 0x40) >> 2];
      const m = op & 3;
      if ((g === 'stw' || g === 'stb' || g === 'pop') && m === 1) return bad(); // no immediate destination
      const a = modeA(pre + 1, WORD_A.has(g));
      const p = pre + 1 + a.len;
      const mn = (signed ? 's' : '') + g + sfx;
      const ref = a.abs !== undefined ? { ref: a.abs } : {};
      if (g === 'push' || g === 'pop') return I(p, mn, a.text, ref);
      if (op < 0x60) return I(p + 2, mn, `${R(at(p + 1))},${R(at(p))},${a.text}`, ref); // D, B, A
      return I(p + 1, mn, `${R(at(p))},${a.text}`, ref); // B, A
    }
    if (pre && !alt) return bad();

    switch (op) {
      case 0x00: return I(1, 'skip', '', { target: tgt(2, 0), kind: 'jump' }); // skips the next byte
      case 0x0f: return I(3, 'norm', `${R(at(2))},${R(at(1))}`); // the double word, the shift count
      case 0x10: // a prefix: the bank of the next instruction (its call / jump target)
        if (!is8065) return bad();
        if (ctx) { ctx.rb = at(1) & 15; ctx.rbAt = off + 2; }
        return I(2, 'rombank', `${at(1) & 15}`);
      case 0xe0: { const t = tgt(3, s8(at(2))); return I(3, 'djnz', `${R(at(1))},${hx(t, 4)}`, { target: t, kind: 'branch' }); }
      case 0xe7: { const t = tgt(3, s16(at(1) | (at(2) << 8))); return I(3, 'jump', hx(t, 4), { target: t, kind: 'jump' }); }
      case 0xef: { const t = tgt(pre + 3, s16(at(pre + 1) | (at(pre + 2) << 8))); return I(pre + 3, `call${sfx}`, hx(t, 4), { target: t, kind: 'call' }); }
      case 0xf1: return I(pre + 1, is8065 ? `retei${sfx}` : 'reti', '', { kind: 'return' });
      default: break;
    }
    if (alt && (op === 0xf0 || op === 0xf2 || op === 0xf3)) return I(2, SIMPLE[op][0] + sfx, '', op === 0xf0 ? { kind: 'return' } : {});
    if (op >= 0x20 && op < 0x30) { // sjmp / scall: 11-bit displacement, the high 3 bits in the opcode
      const v = ((op & 7) << 8) | at(pre + 1);
      const t = tgt(pre + 2, v & 0x400 ? v - 0x800 : v);
      const call = op >= 0x28;
      if (!call && pre) return bad();
      return I(pre + 2, call ? `scall${sfx}` : 'sjmp', hx(t, 4), { target: t, kind: call ? 'call' : 'jump' });
    }
    if (pre) return bad();
    if (op >= 0x30 && op < 0x40) { // jnb / jb: bit n of a register byte
      const t = tgt(3, s8(at(2)));
      return I(3, op < 0x38 ? 'jnb' : 'jb', `B${op & 7},${R(at(1))},${hx(t, 4)}`, { target: t, kind: 'branch' });
    }
    if (op >= 0xd0 && op < 0xe0) { const t = tgt(2, s8(at(1))); return I(2, COND[op & 15], hx(t, 4), { target: t, kind: 'branch' }); }
    if (ONE[op]) return I(2, ONE[op], R(at(1)));
    if (SHIFT[op]) { // a count of 0-15, or a register holding it
      const c = at(1);
      return I(3, SHIFT[op], `${R(at(2))},${c < 16 ? c : R(c)}`);
    }
    if (SIMPLE[op]) { const [mn, kind] = SIMPLE[op]; return I(1, mn, '', kind ? { kind } : {}); }
    if (is8065 && BANKS[op]) return I(1, BANKS[op]);
    return bad(); // unassigned (8061) / unusable (8065): 04, 0B, 14, 1B-1F, C1, C5, CD, E1-E6, E8-EE, F7 (INT)
  };
}

const decode8061 = makeDecode(false);
const decode8065 = makeDecode(true);

/** Reset at 0x2000 and the eight interrupt vectors at 0x2010-0x201F (8061). */
function vectors8061() {
  const names = ['HSO 2', 'Timer overflow', 'A/D done', 'HSI data', 'External', 'HSO 1', 'HSI 1', 'HSI 0'];
  return [{ name: 'Reset (0x2000)', target: 0x2000 }, ...names.map((n, i) => ({ name: `${n} (${hx(0x2010 + 2 * i, 4)})`, at: 0x2010 + 2 * i, size: 2 }))];
}

export const EEC8061 = {
  id: 'eec8061', name: 'Ford 8061 (EEC-IV)', addrDigits: 4, addrMask: 0xffff, maxLen: 6, align: 1, avgLen: 2.6, word: 1, endian: 'le',
  decode: decode8061, vectors: vectors8061,
};
/** 8065: reset at 0x82000 (bank 8), forty vectors at 0x2010-0x205F of bank 8. */
function vectors8065() {
  return [{ name: 'Reset (0x82000)', target: 0x82000 },
    ...Array.from({ length: 40 }, (_, i) => ({ name: `Interrupt ${i} (${hx(0x82010 + 2 * i, 5)})`, at: 0x82010 + 2 * i, size: 2 }))];
}

/**
 * Files of several 8065 memory banks (D211): each bank a block of the file, at CPU address bank * 0x10000 + start.
 * 256 KB dumps: four 64 KB banks 0, 1, 8, 9 from address 0; 112 KB dumps: two 56 KB banks (0x2000-0xFFFF), 1 then
 * 8 or 8 then 1 (the order of the eec-iv corpus, rom-format.md; the reset bank 8 starts with nop / di).
 */
function bankMap(order, size, start) {
  return {
    pc: (base, off) => {
      const i = Math.floor(off / size);
      return i < order.length ? order[i] * 0x10000 + start + (off % size) : 0xfffff;
    },
    off: (base, addr) => {
      const i = order.indexOf(addr >>> 16);
      const a = addr & 0xffff;
      return i < 0 || a < start || a - start >= size ? -1 : i * size + a - start;
    },
  };
}
// the decoding context (D95): the bank a ROMBANK prefix sets for the instruction at offset rbAt
const newContext = () => ({ rb: 0, rbAt: -1 });
const common65 = { addrDigits: 5, addrMask: 0xfffff, maxLen: 7, align: 1, avgLen: 2.6, word: 1, endian: 'le', decode: decode8065, newContext };
/** One bank (a 56 KB dump from 0x2000, or set the base, e.g. 0x82000). */
export const EEC8065 = { id: 'eec8065', name: 'Ford 8065 (EEC-V)', ...common65, vectors: vectors8065 };
export const EEC8065_256 = { id: 'eec8065-4x64', name: 'Ford 8065 (EEC-V, 256 KB: banks 0, 1, 8, 9)', short: 'Ford 8065, 256 KB', ...common65, map: bankMap([0, 1, 8, 9], 0x10000, 0), vectors: vectors8065 };
export const EEC8065_112 = { id: 'eec8065-2x56', name: 'Ford 8065 (EEC-V, 112 KB: banks 1, 8)', short: 'Ford 8065, 112 KB (1, 8)', ...common65, map: bankMap([1, 8], 0xe000, 0x2000), vectors: vectors8065 };
export const EEC8065_112R = { id: 'eec8065-2x56r', name: 'Ford 8065 (EEC-V, 112 KB: banks 8, 1)', short: 'Ford 8065, 112 KB (8, 1)', ...common65, map: bankMap([8, 1], 0xe000, 0x2000), vectors: vectors8065 };
export { decode8061, decode8065 };
