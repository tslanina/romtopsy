// Super FX (GSU-1 / GSU-2, Mario Chip) disassembler (D115), SNES. Written from the opcode tables of fullsnes
// (nocash); official mnemonics (iwt r1,#0x1234 / ibt r2,#-0x05 / lm r3,(0x0120) / stw (r4) / bne 0x018123).
//
// Prefixes are lines of their own: alt1 / alt2 / alt3 change the meaning of the next opcode (add / adc / add #n,
// ibt / lms / sms ...), to / from / with pick the destination / source register. They are tracked in the decoding
// context (D95), so the line after them shows the real instruction, and a "; Rd=r1 Rs=r3" note when the
// registers are not the default r0. Branches keep the prefixes, other opcodes clear them (fullsnes); an
// alt prefix the opcode does not have is ignored (alt3 falls back to alt1).
//
// Jumps: bra / bxx (relative), jmp / ljmp Rn, iwt r15,#addr and any write to r15 (to r15 / with r15). The byte after
// a jump runs before it (pipeline): code flow treats it as a delay slot. link #n followed by iwt r15,#addr is a call,
// jmp r11 a return. Addresses as the GSU sees the ROM: banks 0x00-0x3F at 0x8000 (LoROM), Base 0x008000.
//
// 0x06 is bge and 0x07 blt, by what they do (0x06 branches when S xor V = 0, fullsnes and the ares core agree):
// Nintendo's manual has the two names swapped, and the MAME and ares disassemblers follow it (0x06 = "blt").

import { hx, shx, s8 } from './format.js';
import { LOROM } from './g65816.js';

const BRANCH = ['bra', 'bge', 'blt', 'bne', 'beq', 'bpl', 'bmi', 'bcc', 'bcs', 'bvc', 'bvs'];
const r = (n) => `r${n}`;

/** The opcode under the alt mode (0-3): { mn, ops, use: 'd' | 's' | 'ds' | '', len } or null if it does not exist. */
function opcode(op, alt, b1, w) {
  const n = op & 15;
  const hi = op >> 4;
  const imm = (mn, use = 'ds') => ({ mn, ops: `#${n}`, use });
  const reg = (mn, use = 'ds') => ({ mn, ops: r(n), use });
  switch (hi) {
    case 0x3:
      if (n >= 12) return null; // loop / alt prefixes: handled by the caller
      return alt === 1 || alt === 3 ? { mn: 'stb', ops: `(${r(n)})`, use: 's' } : { mn: 'stw', ops: `(${r(n)})`, use: 's' };
    case 0x4:
      if (n < 12) return alt === 1 || alt === 3 ? { mn: 'ldb', ops: `(${r(n)})`, use: 'd' } : { mn: 'ldw', ops: `(${r(n)})`, use: 'd' };
      if (n === 12) return alt === 1 || alt === 3 ? { mn: 'rpix', ops: '', use: 'd' } : { mn: 'plot', ops: '', use: '' };
      if (n === 13) return { mn: 'swap', ops: '', use: 'ds' };
      if (n === 14) return alt === 1 || alt === 3 ? { mn: 'cmode', ops: '', use: 's' } : { mn: 'color', ops: '', use: 's' };
      return { mn: 'not', ops: '', use: 'ds' };
    case 0x5: return [reg('add'), reg('adc'), imm('add'), imm('adc')][alt];
    case 0x6: return [reg('sub'), reg('sbc'), imm('sub'), reg('cmp', 's')][alt];
    case 0x7:
      if (n === 0) return { mn: 'merge', ops: '', use: 'd' };
      return [reg('and'), reg('bic'), imm('and'), imm('bic')][alt];
    case 0x8: return [reg('mult'), reg('umult'), imm('mult'), imm('umult')][alt];
    case 0x9:
      if (n === 0) return { mn: 'sbk', ops: '', use: 's' };
      if (n <= 4) return { mn: 'link', ops: `#${n}`, use: '' };
      if (n === 5) return { mn: 'sex', ops: '', use: 'ds' };
      if (n === 6) return alt === 1 || alt === 3 ? { mn: 'div2', ops: '', use: 'ds' } : { mn: 'asr', ops: '', use: 'ds' };
      if (n === 7) return { mn: 'ror', ops: '', use: 'ds' };
      if (n <= 13) return alt === 1 || alt === 3 ? { mn: 'ljmp', ops: r(n), use: 's' } : { mn: 'jmp', ops: r(n), use: '' };
      if (n === 14) return { mn: 'lob', ops: '', use: 'ds' };
      return alt === 1 || alt === 3 ? { mn: 'lmult', ops: '', use: 'ds' } : { mn: 'fmult', ops: '', use: 'ds' };
    case 0xa:
      if (alt === 2) return { mn: 'sms', ops: `(${hx(b1 * 2, 4)}),${r(n)}`, use: '' };
      if (alt) return { mn: 'lms', ops: `${r(n)},(${hx(b1 * 2, 4)})`, use: '' };
      return { mn: 'ibt', ops: `${r(n)},#${shx(s8(b1))}`, use: '' };
    case 0xc:
      if (n === 0) return { mn: 'hib', ops: '', use: 'ds' };
      return [reg('or'), reg('xor'), imm('or'), imm('xor')][alt];
    case 0xd:
      if (n < 15) return { mn: 'inc', ops: r(n), use: '' };
      return [{ mn: 'getc', ops: '', use: '' }, null, { mn: 'ramb', ops: '', use: 's' }, { mn: 'romb', ops: '', use: 's' }][alt];
    case 0xe:
      if (n < 15) return { mn: 'dec', ops: r(n), use: '' };
      return [{ mn: 'getb', ops: '', use: 'd' }, { mn: 'getbh', ops: '', use: 'ds' }, { mn: 'getbl', ops: '', use: 'ds' }, { mn: 'getbs', ops: '', use: 'd' }][alt];
    case 0xf:
      if (alt === 2) return { mn: 'sm', ops: `(${hx(w, 4)}),${r(n)}`, use: '' };
      if (alt) return { mn: 'lm', ops: `${r(n)},(${hx(w, 4)})`, use: '' };
      return { mn: 'iwt', ops: `${r(n)},#${hx(w, 4)}`, use: '' };
    default: return null;
  }
}

/** The opcode with the ignored-prefix rules: alt3 -> alt1 -> none, alt2 -> none, alt1 -> none. */
function pick(op, alt, b1, w) {
  for (const a of alt === 3 ? [3, 1, 0] : alt ? [alt, 0] : [0]) {
    const e = opcode(op, a, b1, w);
    if (e) return e;
  }
  return null;
}

const newContext = () => ({ alt: 0, b: 0, s: 0, d: 0, link: 0 });
const reset = (ctx) => { if (ctx) Object.assign(ctx, newContext()); };

function decode(data, off, pc, ctx) {
  const op = data[off];
  const c = ctx ?? newContext();
  const n = op & 15;
  const bank = pc & 0xff0000;
  const near = (a) => bank | (a & 0xffff);
  // branches (keep the prefixes)
  if (op >= 0x05 && op <= 0x0f) {
    if (off + 2 > data.length) return { len: data.length - off, mn: 'db', ops: hx(op), invalid: true };
    const t = near(pc + 2 + s8(data[off + 1]));
    return { len: 2, mn: BRANCH[op - 5], ops: hx(t, 6), target: t, kind: op === 5 ? 'jump' : 'branch' };
  }
  // prefixes
  if (op >= 0x3d && op <= 0x3f) {
    if (ctx) ctx.alt = op - 0x3c;
    return { len: 1, mn: `alt${op - 0x3c}`, ops: '' };
  }
  if ((op >> 4) === 0x2) {
    if (ctx) Object.assign(ctx, { s: n, d: n, b: 1 });
    return { len: 1, mn: 'with', ops: r(n) };
  }
  if ((op >> 4) === 0x1 || (op >> 4) === 0xb) {
    if (!c.b) {
      if (ctx) {
        if (op >> 4 === 1) ctx.d = n;
        else ctx.s = n;
      }
      return { len: 1, mn: op >> 4 === 1 ? 'to' : 'from', ops: r(n) };
    }
    // after with: move / moves (with sets both registers: move Rn,Rs / moves Rd,Rn)
    const res = op >> 4 === 1 ? { len: 1, mn: 'move', ops: `${r(n)},${r(c.s)}` } : { len: 1, mn: 'moves', ops: `${r(c.d)},${r(n)}` };
    const dst = op >> 4 === 1 ? n : c.d;
    reset(ctx);
    if (dst === 15) res.kind = 'jump';
    return res;
  }
  const len = (op >> 4) === 0xf ? 3 : (op >> 4) === 0xa ? 2 : 1;
  if (off + len > data.length) return { len: data.length - off, mn: 'db', ops: [...data.subarray(off)].map((b) => hx(b)).join(','), invalid: true };
  const b1 = data[off + 1];
  const w = b1 | (data[off + 2] << 8);
  let res;
  if (op === 0x00) res = { len, mn: 'stop', ops: '', kind: 'stop' };
  else if (op === 0x01) res = { len, mn: 'nop', ops: '' };
  else if (op === 0x02) res = { len, mn: 'cache', ops: '' };
  else if (op === 0x03) res = { len, mn: 'lsr', ops: '', use: 'ds' };
  else if (op === 0x04) res = { len, mn: 'rol', ops: '', use: 'ds' };
  else if (op === 0x3c) res = { len, mn: 'loop', ops: '', kind: 'branch' }; // r12 -= 1, jump to r13 when not zero
  else {
    const e = pick(op, c.alt, b1, w);
    res = { len, mn: e.mn, ops: e.ops, use: e.use };
  }
  // the registers the prefixes chose, when not r0
  const use = res.use ?? '';
  delete res.use;
  const note = [];
  if (use === 'ds' && c.d && c.d === c.s) note.push(`Rd=Rs=${r(c.d)}`); // with Rn
  else {
    if (use.includes('d') && c.d) note.push(`Rd=${r(c.d)}`);
    if (use.includes('s') && c.s) note.push(`Rs=${r(c.s)}`);
  }
  if (note.length) res.ops = `${res.ops}${res.ops ? ' ' : ''}; ${note.join(' ')}`;
  // jumps: jmp / ljmp, a write to r15 (iwt / ibt / lm / lms to r15, an ALU result with Rd = r15)
  const hi = op >> 4;
  if (res.mn === 'jmp') res.kind = n === 11 ? 'return' : 'jump';
  else if (res.mn === 'ljmp') res.kind = 'jump';
  else if ((res.mn === 'iwt' || res.mn === 'ibt') && n === 15) {
    res.target = near(res.mn === 'iwt' ? w : s8(b1));
    res.kind = c.link ? 'call' : 'jump';
  } else if ((hi === 0xa || hi === 0xf) && n === 15 && (res.mn === 'lm' || res.mn === 'lms')) res.kind = 'jump';
  else if (use.includes('d') && c.d === 15) res.kind = 'jump'; // to r15 / with r15 + an ALU or load opcode
  const linked = res.mn === 'link';
  reset(ctx);
  if (ctx && linked) ctx.link = 1;
  return res;
}

// a jump / branch / loop: the next byte runs before it (code flow analysis, D107); stop prefetches without running
const delayed = (x) => x.kind === 'jump' || x.kind === 'branch' || x.kind === 'call' || x.kind === 'return';

export const GSU = {
  id: 'gsu', name: 'Super FX GSU (SNES)', addrDigits: 6, addrMask: 0xffffff, maxLen: 3, align: 1, avgLen: 1.3, word: 1, endian: 'le',
  map: LOROM, decode, newContext, delayed, vectors: () => [], defaultBase: 0x008000,
};
