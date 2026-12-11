// Motorola 6809 disassembler (D97): arcade boards (Williams, Namco, Konami, Capcom, Atari), the Vectrex, the
// Dragon / CoCo. Opcodes from the MC6809-MC6809E Programming Manual (Motorola 1981: chapter 2 addressing modes,
// table 2-1 indexed postbytes, appendix F opcode map). Motorola syntax in lower case with the 0x number
// convention (D59): lda #0x12 / sta <0x12 (direct page) / jsr 0x1234 (extended) / ldd 0x10,x / lda [0x2,y] /
// leax 0x1234,pcr (the address the offset reaches) / pshs cc,a,b,x / tfr d,x. The direct page register is not
// known to a linear disassembly, so direct operands have no target.
//
// Not decoded (shown as data): opcodes the manual leaves empty (on a real 6809 most of them alias a neighbor),
// the HD6309 extensions (indexed modes with E, F, W; registers W, V, E, F, 0 in TFR / EXG) and the indirect
// forms the manual marks "not allowed" ([,R+], [,-R]).

import { hx, s8, s16, dataBytes } from './format.js';

const IDX = ['x', 'y', 'u', 's'];
const TFR = ['d', 'x', 'y', 'u', 's', 'pc', null, null, 'a', 'b', 'cc', 'dp', null, null, null, null];
const RMW = ['neg', null, null, 'com', 'lsr', null, 'ror', 'asr', 'asl', 'rol', 'dec', null, 'inc', 'tst', 'jmp', 'clr'];
// 0x80-0xBF and 0xC0-0xFF by low nibble; 16-bit immediates in WIDE; null = no such instruction
const ALU_A = ['suba', 'cmpa', 'sbca', 'subd', 'anda', 'bita', 'lda', 'sta', 'eora', 'adca', 'ora', 'adda', 'cmpx', 'jsr', 'ldx', 'stx'];
const ALU_B = ['subb', 'cmpb', 'sbcb', 'addd', 'andb', 'bitb', 'ldb', 'stb', 'eorb', 'adcb', 'orb', 'addb', 'ldd', 'std', 'ldu', 'stu'];
const WIDE = new Set(['subd', 'cmpx', 'ldx', 'addd', 'ldd', 'ldu', 'cmpd', 'cmpy', 'ldy', 'lds', 'cmpu', 'cmps']);
const STORE = new Set(['sta', 'stx', 'stb', 'std', 'stu', 'sty', 'sts', 'jsr']); // no immediate form
const BR = ['bra', 'brn', 'bhi', 'bls', 'bcc', 'bcs', 'bne', 'beq', 'bvc', 'bvs', 'bpl', 'bmi', 'bge', 'blt', 'bgt', 'ble'];
// page 2 (0x10) and page 3 (0x11) by low nibble of the 0x80-0xFF columns
const P2_A = { 3: 'cmpd', 12: 'cmpy', 14: 'ldy', 15: 'sty' };
const P2_B = { 14: 'lds', 15: 'sts' };
const P3_A = { 3: 'cmpu', 12: 'cmps' };
const STACK = ['cc', 'a', 'b', 'dp', 'x', 'y', null, 'pc'];

const a16 = (v) => hx(v, 4);
const sOff = (v) => (v < 0 ? `-${hx(-v, 1)}` : hx(v, 1));

/**
 * Indexed operand at data[p] (the postbyte): { n: bytes incl. the postbyte, text, pcr? (offset from the end) }
 * or null for a postbyte the 6809 does not define.
 */
function indexed(data, p) {
  const pb = data[p];
  const r = IDX[(pb >> 5) & 3];
  if (!(pb & 0x80)) return { n: 1, text: `${sOff(((pb & 0x1f) ^ 0x10) - 0x10)},${r}` };
  const ind = (pb & 0x10) !== 0;
  const wrap = (t) => (ind ? `[${t}]` : t);
  const b1 = data[p + 1] ?? 0;
  const w = ((data[p + 1] ?? 0) << 8) | (data[p + 2] ?? 0);
  switch (pb & 15) {
    case 0: return ind ? null : { n: 1, text: `,${r}+` };
    case 1: return { n: 1, text: wrap(`,${r}++`) };
    case 2: return ind ? null : { n: 1, text: `,-${r}` };
    case 3: return { n: 1, text: wrap(`,--${r}`) };
    case 4: return { n: 1, text: wrap(`,${r}`) };
    case 5: return { n: 1, text: wrap(`b,${r}`) };
    case 6: return { n: 1, text: wrap(`a,${r}`) };
    case 8: return { n: 2, text: wrap(`${sOff(s8(b1))},${r}`) };
    case 9: return { n: 3, text: wrap(`${sOff(s16(w))},${r}`) };
    case 11: return { n: 1, text: wrap(`d,${r}`) };
    case 12: return { n: 2, pcr: s8(b1), wrap };
    case 13: return { n: 3, pcr: s16(w), wrap };
    case 15: return ind ? { n: 3, text: `[${a16(w)}]`, at: w } : null; // 0x9F (the CPU ignores the register bits)
    default: return null;
  }
}

function decode(data, off, pc) {
  const end = data.length;
  if (off >= end) return dataBytes(data, off, 0);
  let p = off;
  let page = 0;
  if (data[p] === 0x10 || data[p] === 0x11) {
    page = data[p] - 0x0f;
    p++;
    if (p >= end) return dataBytes(data, off, 1);
  }
  const op = data[p];
  const lo = op & 15;
  const bad = () => dataBytes(data, off, 1);
  const need = (n) => p + 1 + n <= end;
  // instruction with n operand bytes after the opcode
  const I = (n, mn, ops = '', extra = {}) => (need(n) ? { len: p + 1 + n - off, mn, ops, ...extra } : dataBytes(data, off, end - off));
  const rel = (n, mn) => {
    if (!need(n)) return dataBytes(data, off, end - off);
    const d = n === 1 ? s8(data[p + 1]) : s16((data[p + 1] << 8) | data[p + 2]);
    const len = p + 1 + n - off;
    const t = (pc + len + d) & 0xffff;
    const always = mn === 'bra' || mn === 'lbra';
    const never = mn === 'brn' || mn === 'lbrn';
    const kind = mn === 'bsr' || mn === 'lbsr' ? 'call' : always ? 'jump' : 'branch';
    return never ? { len, mn, ops: a16(t) } : { len, mn, ops: a16(t), target: t, kind };
  };
  // operand of the 0x00 / 0x60 / 0x70 / 0x80-0xFF columns: mode 0 immediate, 1 direct, 2 indexed, 3 extended
  const operand = (mode, mn) => {
    if (mode === 0) {
      if (STORE.has(mn)) return bad();
      return WIDE.has(mn) ? I(2, mn, `#${a16((data[p + 1] << 8) | data[p + 2])}`) : I(1, mn, `#${hx(data[p + 1] ?? 0)}`);
    }
    const flow = mn === 'jmp' ? 'jump' : mn === 'jsr' ? 'call' : null;
    if (mode === 1) return I(1, mn, `<${hx(data[p + 1] ?? 0)}`, flow ? { kind: flow } : {});
    if (mode === 3) {
      const t = ((data[p + 1] << 8) | data[p + 2]) & 0xffff;
      return I(2, mn, a16(t), { target: t, kind: flow ?? 'data' });
    }
    if (!need(1)) return dataBytes(data, off, end - off);
    const x = indexed(data, p + 1);
    if (!x) return bad();
    const len = p + 1 + x.n - off;
    if (off + len > end) return dataBytes(data, off, end - off);
    // jmp / jsr through a pointer: the flow goes on to an unknown address, the pointer itself is not code
    if (x.pcr !== undefined) {
      const t = (pc + len + x.pcr) & 0xffff;
      const ops = x.wrap(`${a16(t)},pcr`);
      if (!flow) return { len, mn, ops, target: t, kind: 'data' };
      return ops.startsWith('[') ? { len, mn, ops, kind: flow } : { len, mn, ops, target: t, kind: flow };
    }
    if (flow) return { len, mn, ops: x.text, kind: flow };
    return x.at !== undefined ? { len, mn, ops: x.text, target: x.at, kind: 'data' } : { len, mn, ops: x.text };
  };

  if (page) {
    if (op === 0x3f) return I(0, page === 1 ? 'swi2' : 'swi3');
    if (page === 1 && op >= 0x21 && op <= 0x2f) return rel(2, `l${BR[op - 0x20]}`);
    if (op < 0x80) return bad();
    const mn = (page === 1 ? (op < 0xc0 ? P2_A : P2_B) : op < 0xc0 ? P3_A : {})[lo];
    return mn ? operand((op >> 4) & 3, mn) : bad();
  }

  if (op < 0x10 || (op >= 0x60 && op < 0x80)) {
    const mn = RMW[lo];
    if (!mn) return bad();
    return operand(op < 0x10 ? 1 : op < 0x70 ? 2 : 3, mn);
  }
  if (op >= 0x40 && op < 0x60) {
    const mn = RMW[lo];
    if (!mn || mn === 'jmp') return bad();
    return I(0, mn + (op < 0x50 ? 'a' : 'b'));
  }
  if (op >= 0x20 && op < 0x30) return rel(1, BR[lo]);
  if (op >= 0x80) {
    if (op === 0x8d) return rel(1, 'bsr');
    return operand((op >> 4) & 3, (op < 0xc0 ? ALU_A : ALU_B)[lo]);
  }
  switch (op) {
    case 0x12: return I(0, 'nop');
    case 0x13: return I(0, 'sync');
    case 0x16: return rel(2, 'lbra');
    case 0x17: return rel(2, 'lbsr');
    case 0x19: return I(0, 'daa');
    case 0x1a: return I(1, 'orcc', `#${hx(data[p + 1] ?? 0)}`);
    case 0x1c: return I(1, 'andcc', `#${hx(data[p + 1] ?? 0)}`);
    case 0x1d: return I(0, 'sex');
    case 0x1e: case 0x1f: {
      if (!need(1)) return dataBytes(data, off, end - off);
      const pb = data[p + 1];
      const a = TFR[pb >> 4];
      const b = TFR[pb & 15];
      if (!a || !b) return bad();
      const mn = op === 0x1e ? 'exg' : 'tfr';
      const toPc = b === 'pc' || (mn === 'exg' && a === 'pc');
      return I(1, mn, `${a},${b}`, toPc ? { kind: 'jump' } : {});
    }
    case 0x30: case 0x31: case 0x32: case 0x33: return operand(2, ['leax', 'leay', 'leas', 'leau'][op & 3]);
    case 0x34: case 0x35: case 0x36: case 0x37: {
      if (!need(1)) return dataBytes(data, off, end - off);
      const pb = data[p + 1];
      const other = op < 0x36 ? 'u' : 's';
      const regs = STACK.map((n, i) => (pb & (1 << i) ? n ?? other : null)).filter(Boolean);
      const mn = ['pshs', 'puls', 'pshu', 'pulu'][op & 3];
      return I(1, mn, regs.join(','), (op & 1) && (pb & 0x80) ? { kind: 'return' } : {});
    }
    case 0x39: return I(0, 'rts', '', { kind: 'return' });
    case 0x3a: return I(0, 'abx');
    case 0x3b: return I(0, 'rti', '', { kind: 'return' });
    case 0x3c: return I(1, 'cwai', `#${hx(data[p + 1] ?? 0)}`);
    case 0x3d: return I(0, 'mul');
    case 0x3f: return I(0, 'swi');
    default: return bad();
  }
}

/** The vectors at the top of the address space (big-endian words). */
function vectors6809() {
  const v = (name, at) => ({ name: `${name} (@${hx(at, 4)})`, at, size: 2 });
  return [v('Reset', 0xfffe), v('NMI', 0xfffc), v('SWI', 0xfffa), v('IRQ', 0xfff8), v('FIRQ', 0xfff6), v('SWI2', 0xfff4), v('SWI3', 0xfff2),
    { name: 'Start of the data', rel: 0, insn: true }];
}

/** Whether an opcode (of any page) takes an indexed postbyte. */
export const isIndexed6809 = (op) => (op >= 0x30 && op <= 0x33) || (op & 0xf0) === 0x60 || (op & 0xf0) === 0xa0 || (op & 0xf0) === 0xe0;

export const M6809 = {
  id: '6809', name: 'Motorola 6809', addrDigits: 4, addrMask: 0xffff, maxLen: 5, align: 1, avgLen: 2.4, word: 1, endian: 'be',
  decode, vectors: vectors6809,
};
export { decode as decode6809 };
