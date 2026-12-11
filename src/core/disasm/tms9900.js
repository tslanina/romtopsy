// Texas Instruments TMS9900 / TMS9995 disassembler (D121): TI-99/4A, Geneve, arcade and pinball boards, terminals. Opcodes from TI's TMS9900 / TMS9995 data manuals; TI syntax in lower
// case with the 0x convention for numbers (D59): mov @0x8300(r1),*r2+ / li r0,0x1234 / jeq 0x6020 / sbo 0x05 /
// blwp @0x0060 / src r3,0x8. 16-bit big-endian words.
//
// Vectors are workspace / program counter pairs: reset at 0x0000 (PC at 0x0002), interrupt level n at 4n, xop n at
// 0x40 + 4n; blwp follows the PC word of its vector when the vector is in the data. b *r11 is the return of bl.
// TMS9995: adds mpys / divs (signed), lst / lwp.

import { hx } from './format.js';

const F1 = { 0x4: 'szc', 0x5: 'szcb', 0x6: 's', 0x7: 'sb', 0x8: 'c', 0x9: 'cb', 0xa: 'a', 0xb: 'ab', 0xc: 'mov', 0xd: 'movb', 0xe: 'soc', 0xf: 'socb' };
const F3 = ['coc', 'czc', 'xor', 'xop', 'ldcr', 'stcr', 'mpy', 'div']; // 0x2000 + n * 0x400
const JMP = ['jmp', 'jlt', 'jle', 'jeq', 'jhe', 'jgt', 'jne', 'jnc', 'joc', 'jno', 'jl', 'jh', 'jop', 'sbo', 'sbz', 'tb']; // 0x10xx..0x1Fxx
const SHIFT = ['sra', 'srl', 'sla', 'src']; // 0x08..0x0B
const F6 = ['blwp', 'b', 'x', 'clr', 'neg', 'inv', 'inc', 'inct', 'dec', 'dect', 'bl', 'swpb', 'seto', 'abs']; // 0x0400 + n * 0x40
const F8 = ['li', 'ai', 'andi', 'ori', 'ci', 'stwp', 'stst', 'lwpi', 'limi', null, 'idle', 'rset', 'rtwp', 'ckon', 'ckof', 'lrex']; // 0x0200 + n * 0x20

function make(t9995) {
  return function decode(data, off, pc) {
    const n = data.length;
    if (off + 2 > n) return { len: n - off, mn: 'db', ops: hx(data[off]), invalid: true };
    const w = (data[off] << 8) | data[off + 1];
    let len = 2;
    let truncated = false;
    const ext = () => { // the next word of the instruction
      if (off + len + 2 > n) { truncated = true; len += 2; return 0; }
      const v = (data[off + len] << 8) | data[off + len + 1];
      len += 2;
      return v;
    };
    const bad = () => ({ len: 2, mn: 'dw', ops: hx(w, 4), invalid: true });
    let symAddr; // a symbolic address (@addr) of the last operand
    const operand = (t, r) => {
      switch (t) {
        case 0: return `r${r}`;
        case 1: return `*r${r}`;
        case 2: { const a = ext(); symAddr = r ? undefined : a; return r ? `@${hx(a, 4)}(r${r})` : `@${hx(a, 4)}`; }
        default: return `*r${r}+`;
      }
    };
    const out = (mn, ops = '', extra = {}) => (truncated ? { len: n - off, mn: 'db', ops: [...data.subarray(off)].map((b) => hx(b)).join(','), invalid: true } : { len, mn, ops, ...extra });

    const top = w >> 12;
    if (top >= 4) { // format I: two general addresses (source first)
      const src = operand((w >> 4) & 3, w & 15);
      const dst = operand((w >> 10) & 3, (w >> 6) & 15);
      return out(F1[top], `${src},${dst}`);
    }
    if (top >= 2) { // formats III / IV / IX: coc, czc, xor, xop, ldcr, stcr, mpy, div
      const op = (w >> 10) & 7;
      const d = (w >> 6) & 15;
      const src = operand((w >> 4) & 3, w & 15);
      if (op === 4 || op === 5) return out(F3[op], `${src},${d || 16}`); // ldcr / stcr: bit count (0 = 16)
      if (op === 3) return out('xop', `${src},${d}`, { kind: 'call' });
      return out(F3[op], `${src},r${d}`);
    }
    if (top === 1) { // format II: jumps (PC + 2 + 2 * displacement) and CRU bit instructions
      const k = (w >> 8) & 15;
      const disp = (w & 0x80 ? (w & 0xff) - 256 : w & 0xff);
      if (k >= 13) return out(JMP[k], disp < 0 ? `-${hx(-disp)}` : hx(disp)); // CRU bit, relative to R12
      const t = (pc + 2 + 2 * disp) & 0xffff;
      return out(JMP[k], hx(t, 4), { target: t, kind: k === 0 ? 'jump' : 'branch' });
    }
    // top 0: shifts, single operand, immediate, control
    if (w >= 0x0c00) return bad();
    if (w >= 0x0800) { // format V: shift by count (0: by R0)
      const c = (w >> 4) & 15;
      return out(SHIFT[(w >> 8) & 3], `r${w & 15},${c || 'r0'}`); // count 0: the count is in R0
    }
    if (w >= 0x0400) { // format VI: one general address
      const k = (w >> 6) & 15;
      if (k >= F6.length) return bad();
      const ts = (w >> 4) & 3;
      const r = w & 15;
      const opnd = operand(ts, r);
      const mn = F6[k];
      if (mn === 'b') {
        if (ts === 1 && r === 11) return out(mn, opnd, { kind: 'return' }); // b *r11: return of bl
        return out(mn, opnd, symAddr !== undefined ? { kind: 'jump', target: symAddr } : { kind: 'jump' });
      }
      if (mn === 'bl') return out(mn, opnd, symAddr !== undefined ? { kind: 'call', target: symAddr } : { kind: 'call' });
      if (mn === 'blwp') { // through a vector: the new PC is its second word
        const res = out(mn, opnd, { kind: 'call' });
        if (symAddr !== undefined) {
          const vo = symAddr + 2 - (pc - off);
          if (vo >= 0 && vo + 1 < n) res.target = (data[vo] << 8) | data[vo + 1];
        }
        return res;
      }
      return out(mn, opnd);
    }
    if (w >= 0x0200) { // format VII / VIII: immediates and control
      const k = (w >> 5) & 15;
      const mn = F8[k];
      const r = w & 15;
      if (!mn) return bad();
      // unused bits: the TMS9900 ignores them (the same instruction, undocumented), the TMS9995 decodes them fully
      const loose = (mask) => (w & mask ? (t9995 ? null : { undoc: true }) : {});
      if (k <= 4) { // li / ai / andi / ori / ci: register and a word
        const u = loose(0x10);
        return u ? out(mn, `r${r},${hx(ext(), 4)}`, u) : bad();
      }
      if (k <= 6) { const u = loose(0x10); return u ? out(mn, `r${r}`, u) : bad(); } // stwp / stst
      if (k <= 8) { const u = loose(0x1f); return u ? out(mn, hx(ext(), 4), u) : bad(); } // lwpi / limi
      const u = loose(0x1f);
      if (!u) return bad();
      return out(mn, '', mn === 'rtwp' ? { kind: 'return', ...u } : u);
    }
    if (t9995) {
      if (w >= 0x01c0) return out('mpys', operand((w >> 4) & 3, w & 15));
      if (w >= 0x0180) return out('divs', operand((w >> 4) & 3, w & 15));
      if (w >= 0x0080 && w < 0x00a0) return out(w < 0x0090 ? 'lst' : 'lwp', `r${w & 15}`);
    }
    return bad();
  };
}

// workspace / PC pairs: the PC word of reset and of the first interrupt levels
const vectors = () => [
  { name: 'Reset (PC)', at: 0x0002, size: 2 }, { name: 'Level 1 (PC)', at: 0x0006, size: 2 }, { name: 'Level 2 (PC)', at: 0x000a, size: 2 },
  { name: 'Level 3 (PC)', at: 0x000e, size: 2 }, { name: 'Level 4 (PC)', at: 0x0012, size: 2 },
];

const common = { addrDigits: 4, addrMask: 0xffff, maxLen: 6, align: 2, avgLen: 3, word: 2, endian: 'be', vectors };
export const TMS9900 = { id: 'tms9900', name: 'TI TMS9900', ...common, decode: make(false) };
export const TMS9995 = { id: 'tms9995', name: 'TI TMS9995', ...common, decode: make(true) };
export const decodeTms9900 = TMS9900.decode;
export const decodeTms9995 = TMS9995.decode;
