// 16-bit x86 disassembler: NEC V30MZ (D96), Intel 8086 / 8088, 80186 / 80188 and NEC V20 / V30 (D118).
// V30MZ, the CPU of the WonderSwan / WonderSwan Color: the Intel 8086 / 80186 instruction set (opcodes from the Intel
// 8086 / 80186 documentation) without the extensions of the other NEC V-series CPUs: 0x0F (the NEC prefix), REPC /
// REPNC (0x64 / 0x65), the coprocessor escapes 0xD8-0xDF, SALC (0xD6) and the /6 forms of the shifts are not
// instructions there and are shown as data.
// 8086 / 8088: no 80186 instructions; what the 8086 does with those opcodes is shown, marked undocumented (0x60-0x6F
// = the conditional jumps 0x70-0x7F, 0xC0 / 0xC1 = ret, 0xC8 / 0xC9 = retf, 0x0F = pop cs, 0xD6 = salc, 0xF1 = lock,
// shift /6 = setmo / setmoc). 80186 / 80188: the 8086 set and the 80186 additions. Both have the coprocessor escapes
// 0xD8-0xDF, shown as esc n, operand (n = the 6 opcode bits of the escape).
// V20 / V30: the 80186 set, the escapes, the REPC / REPNC prefixes and the 0x0F instructions of NEC (test1 / clr1 /
// set1 / not1, add4s / sub4s / cmp4s, rol4 / ror4, ins / ext, brkem), with NEC's names; the rest keeps Intel's names.
// Intel syntax in lower case (the gcc-ia16 / NASM tools of WonderSwan homebrew): mov ax, word ptr [bx + si + 0x10],
// es:[di], rep movsb, jmp 0x1234:0x5678, call far [bx]; numbers in the 0x convention (D59).
//
// Addresses are 20-bit linear (segment * 16 + offset). Near jumps stay in the 64 KB of the instruction (the code
// segments of a WonderSwan ROM are 64 KB aligned); the ROM ends at 0xFFFFF, where the CPU starts (0xFFFF0).

import { hx, dataBytes } from './format.js';

const R8 = ['al', 'cl', 'dl', 'bl', 'ah', 'ch', 'dh', 'bh'];
const R16 = ['ax', 'cx', 'dx', 'bx', 'sp', 'bp', 'si', 'di'];
const SREG = ['es', 'cs', 'ss', 'ds'];
const EA = ['bx + si', 'bx + di', 'bp + si', 'bp + di', 'si', 'di', 'bp', 'bx'];
const ALU = ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp'];
const SHIFT = ['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', null, 'sar'];
const JCC = ['jo', 'jno', 'jb', 'jae', 'je', 'jne', 'jbe', 'ja', 'js', 'jns', 'jp', 'jnp', 'jl', 'jge', 'jle', 'jg'];
const STRING = { 0xa4: 'movsb', 0xa5: 'movsw', 0xa6: 'cmpsb', 0xa7: 'cmpsw', 0xaa: 'stosb', 0xab: 'stosw', 0xac: 'lodsb', 0xad: 'lodsw',
  0xae: 'scasb', 0xaf: 'scasw', 0x6c: 'insb', 0x6d: 'insw', 0x6e: 'outsb', 0x6f: 'outsw' };
const SIMPLE = { 0x27: 'daa', 0x2f: 'das', 0x37: 'aaa', 0x3f: 'aas', 0x60: 'pusha', 0x61: 'popa', 0x90: 'nop', 0x98: 'cbw', 0x99: 'cwd',
  0x9b: 'wait', 0x9c: 'pushf', 0x9d: 'popf', 0x9e: 'sahf', 0x9f: 'lahf', 0xc9: 'leave', 0xcc: 'int3', 0xce: 'into', 0xd7: 'xlatb',
  0xf4: 'hlt', 0xf5: 'cmc', 0xf8: 'clc', 0xf9: 'stc', 0xfa: 'cli', 0xfb: 'sti', 0xfc: 'cld', 0xfd: 'std' };
/** Opcodes followed by a ModRM byte (for the Code score walk, opmodel.js). */
export const HAS_MODRM = new Set([0x00, 0x01, 0x02, 0x03, 0x08, 0x09, 0x0a, 0x0b, 0x10, 0x11, 0x12, 0x13, 0x18, 0x19, 0x1a, 0x1b,
  0x20, 0x21, 0x22, 0x23, 0x28, 0x29, 0x2a, 0x2b, 0x30, 0x31, 0x32, 0x33, 0x38, 0x39, 0x3a, 0x3b, 0x62, 0x69, 0x6b,
  0x80, 0x81, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x8d, 0x8e, 0x8f,
  0xc0, 0xc1, 0xc4, 0xc5, 0xc6, 0xc7, 0xd0, 0xd1, 0xd2, 0xd3, 0xf6, 0xf7, 0xfe, 0xff]);
export const PREFIXES = new Set([0x26, 0x2e, 0x36, 0x3e, 0xf0, 0xf2, 0xf3]);
const ESC = [0xd8, 0xd9, 0xda, 0xdb, 0xdc, 0xdd, 0xde, 0xdf];
// opcodes that are not instructions, per CPU (D118)
const INVALID = {
  v30mz: new Set([0x0f, 0x63, 0x64, 0x65, 0x66, 0x67, 0xd6, ...ESC, 0xf1]),
  80186: new Set([0x0f, 0x63, 0x64, 0x65, 0x66, 0x67, 0xd6, 0xf1]),
  v30: new Set([0x63, 0x66, 0x67, 0xd6, 0xf1]), // 0x0F: the NEC table; 0x64 / 0x65: repnc / repc
  8086: new Set(),
};
const HAS_ESC = { v30mz: false, 80186: true, v30: true, 8086: true };
const JCC8086 = new Set([0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x6f]);
const BITOPS = ['test1', 'clr1', 'set1', 'not1'];

const s8 = (v) => (v & 0x80 ? v - 0x100 : v);
const s16 = (v) => (v & 0x8000 ? v - 0x10000 : v);
const sh = (v) => (v < 0 ? `-${hx(-v, 1)}` : hx(v, 1));

const make = (level) => (data, off, pc) => decodeAt(level, data, off, pc);

function decodeAt(level, data, off, pc) {
  let p = off;
  const byte = () => (p < data.length ? data[p++] : null);
  let seg = null;
  let segUsed = false;
  let rep = null;
  let lock = false;
  let undocPrefix = false;
  let op;
  // prefixes
  for (;;) {
    op = byte();
    if (op === null) return dataBytes(data, off, data.length - off);
    if (op === 0x26 || op === 0x2e || op === 0x36 || op === 0x3e) seg = SREG[(op >> 3) & 3];
    else if (op === 0xf2) rep = 'repne';
    else if (op === 0xf3) rep = 'rep';
    else if (op === 0xf0) lock = true;
    else if (op === 0xf1 && level === 8086) { lock = true; undocPrefix = true; } // lock, on the 8086
    else if ((op === 0x64 || op === 0x65) && level === 'v30') rep = op === 0x64 ? 'repnc' : 'repc';
    else break;
    if (p - off > 6) return dataBytes(data, off, 1);
  }
  const bad = () => dataBytes(data, off, 1);
  if (INVALID[level].has(op)) return dataBytes(data, off, p - off);
  let truncated = false;
  const b = () => { const v = byte(); if (v === null) { truncated = true; return 0; } return v; };
  const w = () => b() | (b() << 8);

  // ModRM
  let mod = 0, reg = 0, rm = 0;
  const modrm = () => { const m = b(); mod = m >> 6; reg = (m >> 3) & 7; rm = m & 7; };
  const mem = (size) => { // the r/m operand
    if (mod === 3) return size === 'byte' ? R8[rm] : R16[rm];
    let a;
    if (mod === 0 && rm === 6) a = hx(w(), 1);
    else {
      a = EA[rm];
      if (mod === 1) { const d = s8(b()); if (d) a += d < 0 ? ` - ${hx(-d, 1)}` : ` + ${hx(d, 1)}`; }
      if (mod === 2) { const d = s16(w()); if (d) a += d < 0 ? ` - ${hx(-d, 1)}` : ` + ${hx(d, 1)}`; }
    }
    segUsed = true;
    return `${size ? `${size} ptr ` : ''}${seg ? `${seg}:` : ''}[${a}]`;
  };
  const moffs = () => { segUsed = true; return `${seg ? `${seg}:` : ''}[${hx(w(), 1)}]`; };
  const near = (rel) => ((pc & 0xf0000) + ((pc + (p - off) + rel) & 0xffff)) & 0xfffff;

  const out = (mn, ops = '', extra = {}) => {
    if (truncated) return dataBytes(data, off, data.length - off);
    const pre = (lock ? 'lock ' : '') + (rep && !STRING[op] ? `${rep} ` : '') + (seg && !segUsed ? `${seg} ` : '');
    return { len: p - off, mn: pre + mn, ops, ...extra, ...(undocPrefix ? { undoc: true } : {}) };
  };

  // 8086 / 8088: what it does with the 80186 opcodes and the gaps of its map (undocumented)
  if (level === 8086) {
    if (JCC8086.has(op)) { const t = near(s8(b())); return out(JCC[op - 0x60], hx(t, 5), { target: t, kind: 'branch', undoc: true }); }
    if (op === 0xc0 || op === 0xc8) return out(op === 0xc0 ? 'ret' : 'retf', hx(w(), 1), { kind: 'return', undoc: true });
    if (op === 0xc1 || op === 0xc9) return out(op === 0xc1 ? 'ret' : 'retf', '', { kind: 'return', undoc: true });
    if (op === 0x0f) return out('pop', 'cs', { undoc: true });
    if (op === 0xd6) return out('salc', '', { undoc: true });
  }
  // coprocessor escape: esc n, operand (n = opcode bits 2-0 and ModRM bits 5-3)
  if (HAS_ESC[level] && op >= 0xd8 && op <= 0xdf) {
    modrm();
    const n = ((op & 7) << 3) | reg;
    return out('esc', `${hx(n)}, ${mem('')}`);
  }
  // V20 / V30: the 0x0F instructions of NEC
  if (level === 'v30' && op === 0x0f) {
    const x = b();
    if (x >= 0x10 && x <= 0x1f) { // test1 / clr1 / set1 / not1 r/m, cl / #bit (3 bits of a byte, 4 of a word)
      modrm();
      const word = x & 1;
      const m = mem(word ? 'word' : 'byte');
      const bit = x < 0x18 ? 'cl' : hx(b() & (word ? 15 : 7));
      return out(BITOPS[(x >> 1) & 3], `${m}, ${bit}`);
    }
    if (x === 0x20 || x === 0x22 || x === 0x26) return out({ 0x20: 'add4s', 0x22: 'sub4s', 0x26: 'cmp4s' }[x]); // packed BCD strings
    if (x === 0x28 || x === 0x2a) { modrm(); return out(x === 0x28 ? 'rol4' : 'ror4', mem('byte')); }
    // bit fields: register operands; a memory ModRM still takes its displacement (MAME), marked undocumented
    if (x === 0x31 || x === 0x33 || x === 0x39 || x === 0x3b) {
      modrm();
      const memForm = mod !== 3;
      if (memForm) { mem('byte'); segUsed = false; } // (not shown: a segment prefix stays visible)
      const src = x & 8 ? hx(b() & 15) : R8[reg];
      return out(x === 0x31 || x === 0x39 ? 'ins' : 'ext', `${R8[rm]}, ${src}`, memForm ? { undoc: true } : {});
    }
    if (x === 0xff) return out('brkem', hx(b()), { kind: 'call' }); // to 8080 emulation mode through a vector
    return truncated ? dataBytes(data, off, data.length - off) : dataBytes(data, off, p - off);
  }

  if (op < 0x40 && (op & 7) < 6) { // ALU
    const mn = ALU[op >> 3];
    switch (op & 7) {
      case 0: modrm(); return out(mn, `${mem('byte')}, ${R8[reg]}`);
      case 1: modrm(); return out(mn, `${mem('word')}, ${R16[reg]}`);
      case 2: modrm(); return out(mn, `${R8[reg]}, ${mem('byte')}`);
      case 3: modrm(); return out(mn, `${R16[reg]}, ${mem('word')}`);
      case 4: return out(mn, `al, ${hx(b())}`);
      default: return out(mn, `ax, ${hx(w(), 4)}`);
    }
  }
  if (op < 0x20 && (op & 7) >= 6) return out((op & 1) ? 'pop' : 'push', SREG[op >> 3]);
  if (SIMPLE[op]) return out(SIMPLE[op], '', op === 0xf4 ? { kind: 'stop' } : {});
  if (STRING[op]) {
    // an override changes the source segment of movs / cmps / lods / outs (es:[di] is fixed): shown on [si]
    const name = STRING[op];
    segUsed = true;
    return out((rep ? `${rep} ` : '') + name, seg ? `${seg}:[${/^(stos|scas|ins)/.test(name) ? 'di' : 'si'}]` : '');
  }
  if (op >= 0x40 && op < 0x60) return out(['inc', 'dec', 'push', 'pop'][(op - 0x40) >> 3], R16[op & 7]);
  if (op >= 0x70 && op < 0x80) { const t = near(s8(b())); return out(JCC[op - 0x70], hx(t, 5), { target: t, kind: 'branch' }); }
  if (op >= 0x91 && op < 0x98) return out('xchg', `ax, ${R16[op & 7]}`);
  if (op >= 0xb0 && op < 0xb8) return out('mov', `${R8[op & 7]}, ${hx(b())}`);
  if (op >= 0xb8 && op < 0xc0) return out('mov', `${R16[op & 7]}, ${hx(w(), 4)}`);

  switch (op) {
    case 0x62: modrm(); return mod === 3 ? bad() : out('bound', `${R16[reg]}, ${mem('word')}`);
    case 0x68: return out('push', hx(w(), 4));
    case 0x69: modrm(); { const m = mem('word'); return out('imul', `${R16[reg]}, ${m}, ${hx(w(), 4)}`); }
    case 0x6a: return out('push', sh(s8(b())));
    case 0x6b: modrm(); { const m = mem('word'); return out('imul', `${R16[reg]}, ${m}, ${sh(s8(b()))}`); }
    case 0x80: case 0x82: modrm(); { const m = mem('byte'); return out(ALU[reg], `${m}, ${hx(b())}`); }
    case 0x81: modrm(); { const m = mem('word'); return out(ALU[reg], `${m}, ${hx(w(), 4)}`); }
    case 0x83: modrm(); { const m = mem('word'); return out(ALU[reg], `${m}, ${sh(s8(b()))}`); }
    case 0x84: modrm(); return out('test', `${mem('byte')}, ${R8[reg]}`);
    case 0x85: modrm(); return out('test', `${mem('word')}, ${R16[reg]}`);
    // xchg: register first when both are registers
    case 0x86: modrm(); return out('xchg', mod === 3 ? `${R8[reg]}, ${R8[rm]}` : `${mem('byte')}, ${R8[reg]}`);
    case 0x87: modrm(); return out('xchg', mod === 3 ? `${R16[reg]}, ${R16[rm]}` : `${mem('word')}, ${R16[reg]}`);
    case 0x88: modrm(); return out('mov', `${mem('byte')}, ${R8[reg]}`);
    case 0x89: modrm(); return out('mov', `${mem('word')}, ${R16[reg]}`);
    case 0x8a: modrm(); return out('mov', `${R8[reg]}, ${mem('byte')}`);
    case 0x8b: modrm(); return out('mov', `${R16[reg]}, ${mem('word')}`);
    case 0x8c: modrm(); return reg > 3 ? bad() : out('mov', `${mem('word')}, ${SREG[reg]}`);
    case 0x8d: modrm(); return mod === 3 ? bad() : out('lea', `${R16[reg]}, ${mem('')}`);
    case 0x8e: modrm(); return reg > 3 ? bad() : out('mov', `${SREG[reg]}, ${mem('word')}`);
    case 0x8f: modrm(); return reg ? bad() : out('pop', mem('word'));
    case 0x9a: case 0xea: {
      const o = w();
      const s = w();
      const t = (s * 16 + o) & 0xfffff;
      return out(op === 0x9a ? 'call' : 'jmp', `${hx(s, 4)}:${hx(o, 4)}`, { target: t, kind: op === 0x9a ? 'call' : 'jump' });
    }
    case 0xa0: return out('mov', `al, byte ptr ${moffs()}`);
    case 0xa1: return out('mov', `ax, word ptr ${moffs()}`);
    case 0xa2: return out('mov', `byte ptr ${moffs()}, al`);
    case 0xa3: return out('mov', `word ptr ${moffs()}, ax`);
    case 0xa8: return out('test', `al, ${hx(b())}`);
    case 0xa9: return out('test', `ax, ${hx(w(), 4)}`);
    case 0xc0: case 0xc1: case 0xd0: case 0xd1: case 0xd2: case 0xd3: {
      modrm();
      if (!SHIFT[reg] && level === 8086 && op >= 0xd0) { // /6 on the 8086: setmo (all ones) / setmoc (when cl is not 0)
        const m = mem(op & 1 ? 'word' : 'byte');
        return out(op < 0xd2 ? 'setmo' : 'setmoc', op < 0xd2 ? `${m}, 1` : `${m}, cl`, { undoc: true });
      }
      if (!SHIFT[reg]) return bad(); // /6: not defined on the 80186, V20 / V30 and V30MZ
      const m = mem(op & 1 ? 'word' : 'byte');
      const cnt = op < 0xd0 ? hx(b()) : op < 0xd2 ? '1' : 'cl';
      return out(SHIFT[reg], `${m}, ${cnt}`);
    }
    case 0xc2: return out('ret', hx(w(), 1), { kind: 'return' });
    case 0xc3: return out('ret', '', { kind: 'return' });
    case 0xc4: case 0xc5: modrm(); return mod === 3 ? bad() : out(op === 0xc4 ? 'les' : 'lds', `${R16[reg]}, ${mem('')}`);
    case 0xc6: modrm(); if (reg) return bad(); { const m = mem('byte'); return out('mov', `${m}, ${hx(b())}`); }
    case 0xc7: modrm(); if (reg) return bad(); { const m = mem('word'); return out('mov', `${m}, ${hx(w(), 4)}`); }
    case 0xc8: { const a = w(); return out('enter', `${hx(a, 1)}, ${hx(b(), 1)}`); }
    case 0xca: return out('retf', hx(w(), 1), { kind: 'return' });
    case 0xcb: return out('retf', '', { kind: 'return' });
    case 0xcd: return out('int', hx(b()), { kind: 'call' });
    case 0xcf: return out('iret', '', { kind: 'return' });
    case 0xd4: case 0xd5: { const n = b(); return out(op === 0xd4 ? 'aam' : 'aad', n === 10 ? '' : hx(n, 1)); }
    case 0xe0: case 0xe1: case 0xe2: case 0xe3: {
      const t = near(s8(b()));
      return out(['loopne', 'loope', 'loop', 'jcxz'][op - 0xe0], hx(t, 5), { target: t, kind: 'branch' });
    }
    case 0xe4: return out('in', `al, ${hx(b())}`);
    case 0xe5: return out('in', `ax, ${hx(b())}`);
    case 0xe6: return out('out', `${hx(b())}, al`);
    case 0xe7: return out('out', `${hx(b())}, ax`);
    case 0xe8: { const t = near(s16(w())); return out('call', hx(t, 5), { target: t, kind: 'call' }); }
    case 0xe9: { const t = near(s16(w())); return out('jmp', hx(t, 5), { target: t, kind: 'jump' }); }
    case 0xeb: { const t = near(s8(b())); return out('jmp', hx(t, 5), { target: t, kind: 'jump' }); }
    case 0xec: return out('in', 'al, dx');
    case 0xed: return out('in', 'ax, dx');
    case 0xee: return out('out', 'dx, al');
    case 0xef: return out('out', 'dx, ax');
    case 0xf6: case 0xf7: {
      modrm();
      if (reg === 1) return bad();
      const size = op & 1 ? 'word' : 'byte';
      const m = mem(size);
      if (reg === 0) return out('test', `${m}, ${op & 1 ? hx(w(), 4) : hx(b())}`);
      return out(['', '', 'not', 'neg', 'mul', 'imul', 'div', 'idiv'][reg], m);
    }
    case 0xfe: modrm(); return reg > 1 ? bad() : out(reg ? 'dec' : 'inc', mem('byte'));
    case 0xff: {
      modrm();
      switch (reg) {
        case 0: case 1: return out(reg ? 'dec' : 'inc', mem('word'));
        case 2: return out('call', mem('word'), { kind: 'call' });
        case 3: return mod === 3 ? bad() : out('call', `far ${mem('')}`, { kind: 'call' });
        case 4: return out('jmp', mem('word'), { kind: 'jump' });
        case 5: return mod === 3 ? bad() : out('jmp', `far ${mem('')}`, { kind: 'jump' });
        case 6: return out('push', mem('word'));
        default: return bad();
      }
    }
    default: return bad();
  }
}

/** The CPU starts at 0xFFFF0, the last 16 bytes of the ROM (usually a far jump). */
function vectorsV30mz() {
  return [
    { name: 'Start of the data', rel: 0, insn: true },
    { name: 'Reset (0xFFFF0): jump', at: 0xffff0, insn: true },
  ];
}

/** 8086 family: reset at 0xFFFF0 (the top of the 1 MB space; usually a far jump), the interrupt table at 0. */
function vectorsX86() {
  return [
    { name: 'Reset (0xFFFF0): jump', at: 0xffff0, insn: true },
    { name: 'Start of the data', rel: 0, insn: true },
  ];
}

const decode = make('v30mz');
const common = { addrDigits: 5, addrMask: 0xfffff, maxLen: 8, align: 1, avgLen: 2.6, word: 1, endian: 'le' };
export const V30MZ = { id: 'v30mz', name: 'NEC V30MZ (WonderSwan)', ...common, decode, vectors: vectorsV30mz };
export const I8086 = { id: '8086', name: 'Intel 8086 / 8088', ...common, decode: make(8086), vectors: vectorsX86 };
export const I80186 = { id: '80186', name: 'Intel 80186 / 80188', ...common, decode: make(80186), vectors: vectorsX86 };
export const V30 = { id: 'v30', name: 'NEC V20 / V30', ...common, decode: make('v30'), vectors: vectorsX86 };
export { decode as decodeV30mz };
