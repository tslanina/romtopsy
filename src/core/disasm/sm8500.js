// Sharp SM8500 disassembler (D72, step 3): Tiger game.com. Operand layout and lengths as the MAME core
// (cpu/sm8500/sm85ops.h, the authority where its disassembler differs); syntax:
//   r0..r7 short registers, rr0..rr14 short word registers, R0x12 / RR0x12 register-file bytes / words,
//   #0x12 immediates, 0x1234 addresses; @r3, (r3)+, -(r3), 0x12(r3), @0x12 memory operands;
//   conditions f lt le ule ov mi z c t ge gt ugt nov pl nz nc.
// Words in the instruction stream are big-endian.

import { hx, dataBytes } from './format.js';

const COND = ['f', 'lt', 'le', 'ule', 'ov', 'mi', 'z', 'c', 't', 'ge', 'gt', 'ugt', 'nov', 'pl', 'nz', 'nc'];
const B2W = [0, 8, 2, 10, 4, 12, 6, 14];
const r = (n) => `r${n}`;
const rr = (n) => `rr${B2W[n & 7]}`;
const RF = (b) => `R${hx(b)}`;
const RRF = (b) => `RR${hx(b)}`;
const imm8 = (v) => `#${hx(v)}`;
const imm16 = (v) => `#${hx(v, 4)}`;
const s8 = (v) => (v & 0x80 ? v - 0x100 : v);

const R_OPS = ['clr', 'neg', 'com', 'rr', 'rl', 'rrc', 'rlc', 'srl', 'inc', 'dec', 'sra', 'sll', 'da', 'swap', 'push', 'pop'];
const ALU = ['cmp', 'add', 'sub', 'adc', 'sbc', 'and', 'or', 'xor'];
const ALUW = ['cmpw', 'addw', 'subw', 'adcw', 'sbcw', 'andw', 'orw', 'xorw'];

/** Byte memory operand (r1 & 0xC0 mode, r1 & 7 register); returns [text, extra bytes]. */
function memByte(m, next) {
  const x = m & 7;
  switch (m & 0xc0) {
    case 0x00: return [`@${r(x)}`, 0];
    case 0x40: return [`(${r(x)})+`, 0];
    case 0x80: return [x ? `${hx(next(0))}(${r(x)})` : `@${hx(next(0))}`, 1];
    default: return [`-(${r(x)})`, 0];
  }
}

/** Word-addressed memory operand through rr registers, 16-bit displacement. */
function memWord(m, next) {
  const x = m & 7;
  switch (m & 0xc0) {
    case 0x00: return [`@${rr(x)}`, 0];
    case 0x40: return [`(${rr(x)})+`, 0];
    case 0x80: {
      const w = (next(0) << 8) | next(1);
      return [x ? `${hx(w, 4)}(${rr(x)})` : `@${hx(w, 4)}`, 2];
    }
    default: return [`-(${rr(x)})`, 0];
  }
}

function decodeSM(data, off, pc) {
  const n = data.length;
  const at = (k) => (off + k < n ? data[off + k] : -1);
  const need = (len) => off + len <= n;
  const op = data[off];
  const res = (len, mn, ops = '', extra = {}) => (need(len) ? { len, mn, ops, ...extra } : dataBytes(data, off, n - off));
  const bad = (len) => (need(len) ? { ...dataBytes(data, off, len, '.byte'), invalid: true } : dataBytes(data, off, n - off));
  const b1 = at(1);
  const b2 = at(2);
  const hi = op >>> 4;
  const lo = op & 15;

  if (hi === 0) return res(2, R_OPS[lo], RF(b1));
  if (hi === 1) {
    if (lo < 8) return (b1 & 0xc0) ? bad(2) : res(2, ALU[lo], `${r((b1 >> 3) & 7)}, ${r(b1 & 7)}`);
    switch (lo) {
      case 8: return res(2, 'incw', RRF(b1));
      case 9: return res(2, 'decw', RRF(b1));
      case 10: return res(2, ['clr', 'neg', 'com', 'rr', 'rl', 'rrc', 'rlc', 'srl'][b1 & 7], `@${r((b1 >> 3) & 7)}`);
      case 11: return res(2, ['inc', 'dec', 'sra', 'sll', 'da', 'swap', 'push', 'pop'][b1 & 7], `@${r((b1 >> 3) & 7)}`);
      case 12: case 13: {
        // BCLR / BSET 0xFFdd or dd(r),#b
        const x = (b1 >> 3) & 7;
        const where = x ? `${hx(b2)}(${r(x)})` : hx(0xff00 + b2, 4);
        return (b1 & 0xc0) ? bad(3) : res(3, lo === 12 ? 'bclr' : 'bset', `${where}, #${b1 & 7}`);
      }
      case 14: return res(2, 'pushw', RRF(b1));
      default: return res(2, 'popw', RRF(b1));
    }
  }
  if (hi === 2) {
    if (lo < 10) {
      const [m, extra] = memByte(b1, (k) => at(2 + k));
      const reg = r((b1 >> 3) & 7);
      if (lo < 8) return res(2 + extra, ALU[lo], `${reg}, ${m}`);
      return res(2 + extra, 'mov', lo === 8 ? `${reg}, ${m}` : `${m}, ${reg}`);
    }
    switch (lo) {
      case 10: case 11: {
        // BBC / BBS 0xFFdd or dd(r),#b,rel8
        const x = (b1 >> 3) & 7;
        const where = x ? `${hx(b2)}(${r(x)})` : hx(0xff00 + b2, 4);
        const t = (pc + 4 + s8(at(3))) & 0xffff;
        return res(4, lo === 10 ? 'bbc' : 'bbs', `${where}, #${b1 & 7}, ${hx(t, 4)}`, { target: t, kind: 'branch' });
      }
      case 12: return res(2, 'exts', RRF(b1));
      case 13: return res(2, 'dm', imm8(b1), { undoc: true });                 // unknown 2D
      case 14: return res(2, 'mov', `ps0, ${imm8(b1)}`);
      default: return res(3, 'btst', `${RF(b1)}, ${imm8(b2)}`);
    }
  }
  if (hi === 3) {
    if (lo < 10) {
      const [m, extra] = memWord(b1, (k) => at(2 + k));
      if (lo < 8) return res(2 + extra, ALU[lo], `${r((b1 >> 3) & 7)}, ${m}`);
      const reg = r((b1 >> 3) & 7);
      return res(2 + extra, 'mov', lo === 8 ? `${reg}, ${m}` : `${m}, ${reg}`);
    }
    switch (lo) {
      case 10: case 11: {
        const [m, extra] = memWord(b1, (k) => at(2 + k));
        const reg = rr((b1 >> 3) & 7);
        return res(2 + extra, 'movw', lo === 10 ? `${reg}, ${m}` : `${m}, ${reg}`);
      }
      case 12: return (b1 & 0xc0) ? bad(2) : res(2, 'movw', `${rr((b1 >> 3) & 7)}, ${rr(b1 & 7)}`);
      case 13: return res(2, 'dm', RF(b1), { undoc: true });                   // unknown 3D
      default: {
        // JMP / CALL rr | @ww | @ww(r)
        const name = lo === 14 ? 'jmp' : 'call';
        const kind = lo === 14 ? 'jump' : 'call';
        if ((b1 & 0xc0) === 0) return res(2, name, rr(b1 & 7), { kind });
        if ((b1 & 0xc0) === 0x40) {
          const w = (b2 << 8) | at(3);
          const x = (b1 >> 3) & 7;
          return res(4, name, x ? `@${hx(w, 4)}(${r(x)})` : `@${hx(w, 4)}`, { kind, target: w, ...(x ? {} : {}) });
        }
        return bad(2);
      }
    }
  }
  if (hi === 4) {
    if (lo < 9) return res(3, lo === 8 ? 'mov' : ALU[lo], `${RF(b2)}, ${RF(b1)}`);
    switch (lo) {
      case 9: {
        const w = (b1 << 8) | b2;
        return res(3, 'call', hx(w, 4), { target: w, kind: 'call' });
      }
      case 10: return res(3, 'movw', `${RRF(b2)}, ${RRF(b1)}`);
      case 11: return res(4, 'movw', `${RRF(b1)}, ${imm16((b2 << 8) | at(3))}`);
      case 12: return res(3, 'mult', `${RF(b2)}, ${RF(b1)}`);
      case 13: return res(3, 'mult', `${RF(b2)}, ${imm8(b1)}`);
      case 14:
        if ((b1 & 0xc0) === 0) return res(3, 'bmov', `bf, ${RF(b2)}, #${b1 & 7}`);
        if ((b1 & 0xc0) === 0x40) return res(3, 'bmov', `${RF(b2)}, #${b1 & 7}, bf`);
        return bad(3);
      default: {
        const name = ['bcmp', 'band', 'bor', 'bxor'][b1 >> 6];
        return res(3, name, b1 & 0x80 ? `${RF(b2)}, #${b1 & 7}, bf` : `bf, ${RF(b2)}, #${b1 & 7}`);
      }
    }
  }
  if (hi === 5) {
    if (lo < 9) return lo === 8 ? res(3, 'mov', `${RF(b2)}, ${imm8(b1)}`) : res(3, ALU[lo], `${RF(b2)}, ${imm8(b1)}`);
    switch (lo) {
      case 9: return bad(1);
      case 10: case 11: {
        // indirect CMP / MOV through a short register (MAME issue #7451): imm is the last byte
        const name = lo === 10 ? 'cmp' : 'mov';
        const x = b1 & 7;
        switch (b1 & 0xc0) {
          case 0x00: return res(3, name, `@${r(x)}, ${imm8(b2)}`, { undoc: true });
          case 0x40: return res(3, name, `(${r(x)})+, ${imm8(b2)}`, { undoc: true });
          case 0x80: return res(4, name, `${hx(b2)}(${r(x)}), ${imm8(at(3))}`, { undoc: true });
          default: return res(3, name, `-(${r(x)}), ${imm8(b2)}`, { undoc: true });
        }
      }
      case 12: return res(3, 'div', `${RRF(b2)}, ${RRF(b1)}`);
      case 13: return res(3, 'div', `${RRF(b2)}, ${imm8(b1)}`);
      case 14: return res(4, 'movm', `${RF(b1)}, ${imm8(b2)}, ${RF(at(3))}`);
      default: return res(4, 'movm', `${RF(b1)}, ${imm8(b2)}, ${imm8(at(3))}`);
    }
  }
  if (hi === 6) {
    if (lo < 8) return res(3, ALUW[lo], `${RRF(b2)}, ${RRF(b1)}`);
    return res(4, ALUW[lo - 8], `${RRF(b1)}, ${imm16((b2 << 8) | at(3))}`);
  }
  if (hi === 7) {
    if (lo < 8) {
      const t = (pc + 2 + s8(b1)) & 0xffff;
      return res(2, 'dbnz', `${r(lo)}, ${hx(t, 4)}`, { target: t, kind: 'branch' });
    }
    return res(3, 'movw', `${rr(lo)}, ${imm16((b1 << 8) | b2)}`);
  }
  if (hi === 8) {
    const t = (pc + 3 + s8(b2)) & 0xffff;
    return res(3, lo < 8 ? 'bbc' : 'bbs', `${RF(b1)}, #${lo & 7}, ${hx(t, 4)}`, { target: t, kind: 'branch' });
  }
  if (hi === 9) {
    const w = (b1 << 8) | b2;
    return res(3, 'jmp', `${COND[lo]}, ${hx(w, 4)}`, { target: w, kind: lo === 8 ? 'jump' : 'branch' });
  }
  if (hi === 10) return res(2, lo < 8 ? 'bclr' : 'bset', `${RF(b1)}, #${lo & 7}`);
  if (hi === 11) return res(2, 'mov', lo < 8 ? `${r(lo)}, ${RF(b1)}` : `${RF(b1)}, ${r(lo & 7)}`);
  if (hi === 12) return res(2, 'mov', lo < 8 ? `${r(lo)}, ${imm8(b1)}` : `${RF(0x10 + (lo & 7))}, ${imm8(b1)}`);
  if (hi === 13) {
    const t = (pc + 2 + s8(b1)) & 0xffff;
    return res(2, 'br', `${COND[lo]}, ${hx(t, 4)}`, { target: t, kind: lo === 8 ? 'jump' : 'branch' });
  }
  if (hi === 14) {
    const t = 0x1000 | (lo << 8) | b1;
    return res(2, 'cals', hx(t, 4), { target: t, kind: 'call' });
  }
  // F0 - FF
  const SINGLE = { 0: ['stop', 'stop'], 1: ['halt', null], 8: ['ret', 'return'], 9: ['iret', 'return'], 10: ['clrc'], 11: ['comc'], 12: ['setc'], 13: ['ei'], 14: ['di'], 15: ['nop'] };
  const s = SINGLE[lo];
  if (!s) return bad(1);
  return { len: 1, mn: s[0], ops: '', ...(s[1] ? { kind: s[1] } : {}) };
}

/**
 * Reset starts at 0x1020; interrupts jump through 16-bit big-endian pointers at 0x1000-0x101E (MAME
 * sm8500.cpp). game.com: the kernel ROM holds them (base 0x1000 for a kernel dump).
 */
function vectorsSM() {
  const ptr = (name, at) => ({ name: `${name} (@${hx(at, 4)})`, at, size: 2 });
  return [
    { name: 'Start of the data', rel: 0, insn: true },
    { name: 'Reset (0x1020)', target: 0x1020 },
    ptr('DMA', 0x1000), ptr('Timer 0', 0x1002), ptr('External', 0x1006), ptr('UART', 0x1008),
    ptr('LCDC', 0x100e), ptr('Timer 1', 0x1012), ptr('CK', 0x1016), ptr('PIO', 0x101a),
    ptr('Watchdog', 0x101c), ptr('NMI / illegal', 0x101e),
  ];
}

export const SM8500 = {
  id: 'sm8500', name: 'Sharp SM8500', addrDigits: 4, addrMask: 0xffff, maxLen: 4, align: 1, avgLen: 2, word: 1, endian: 'be',
  decode: decodeSM, vectors: vectorsSM,
};
export { decodeSM };
