// Hitachi / Renesas SuperH disassembler (D99). Encodings from the Hitachi SH-1/SH-2 Programming Manual (3rd
// edition, 1995) and the SH-4 32-bit CPU Core Architecture manual (instruction tables; text in data/manuals).
// Variants:
//   sh2     SH-1 / SH-2, big-endian: Saturn, ST-V, Sega 32X, Psikyo, Taito and Sega arcade boards;
//   sh4     SH-3 / SH-4 with the FPU, little-endian: Dreamcast, Naomi, Atomiswave;
//   sh4-be  the same, big-endian (Cave CV1000 SH-3, ...).
// Hitachi syntax in lower case, operands as in the manuals (mov.l @(0x10,r4),r0 / mov.b r0,@(r0,r5) / add #-0x1,r3),
// displacements scaled to bytes, 0x numbers (D59). PC-relative loads show the address they read and the value
// there when it lies in the data: mov.l @(0x8,pc),r1 ; 0x0600123C = 0x06004000. FPU instructions in their
// single-precision form (fadd fr1,fr2 / fmov fr0,fr1): the double-precision and 64-bit fmov forms share the
// encodings and depend on FPSCR.PR / SZ at run time. The delay slot of a delayed branch is not marked.

import { hx, dataBytes } from './format.js';

// [pattern, mnemonic, operands, ISA level (1 SH-1, 2 SH-2, 3 SH-3, 4 SH-4), kind?]
// operand tokens: Rn Rm (r0-r15), FRn FRm, DRn DRm (nnn / mmm: dr0-dr14), FVn FVm (nn / mm: fv0-fv12),
// Rm_BANK Rn_BANK (mmm / nnn), @(d1,Rn) @(d2,Rn) @(d4,Rn) (4-bit displacement x 1 / 2 / 4), @(d1,gbr) @(d2,gbr)
// @(d4,gbr) (8-bit), @(pc2) @(pc4) (PC-relative word / longword), #s (signed 8-bit), #u (unsigned 8-bit),
// L8 L12 (branch targets)
const TABLE = [
  ['0000000000001000', 'clrt', '', 1], ['0000000000001001', 'nop', '', 1], ['0000000000001011', 'rts', '', 1, 'return'],
  ['0000000000011000', 'sett', '', 1], ['0000000000011001', 'div0u', '', 1], ['0000000000011011', 'sleep', '', 1],
  ['0000000000101000', 'clrmac', '', 1], ['0000000000101011', 'rte', '', 1, 'return'], ['0000000000111000', 'ldtlb', '', 3],
  ['0000000001001000', 'clrs', '', 3], ['0000000001011000', 'sets', '', 3],
  ['0000nnnn00000010', 'stc', 'sr,Rn', 1], ['0000nnnn00000011', 'bsrf', 'Rn', 2, 'call'], ['0000nnnn00001010', 'sts', 'mach,Rn', 1],
  ['0000nnnn00010010', 'stc', 'gbr,Rn', 1], ['0000nnnn00011010', 'sts', 'macl,Rn', 1], ['0000nnnn00100010', 'stc', 'vbr,Rn', 1],
  ['0000nnnn00100011', 'braf', 'Rn', 2, 'jump'], ['0000nnnn00101001', 'movt', 'Rn', 1], ['0000nnnn00101010', 'sts', 'pr,Rn', 1],
  ['0000nnnn00110010', 'stc', 'ssr,Rn', 3], ['0000nnnn00111010', 'stc', 'sgr,Rn', 4], ['0000nnnn01000010', 'stc', 'spc,Rn', 3],
  ['0000nnnn01011010', 'sts', 'fpul,Rn', 4], ['0000nnnn01101010', 'sts', 'fpscr,Rn', 4], ['0000nnnn10000011', 'pref', '@Rn', 3],
  ['0000nnnn10010011', 'ocbi', '@Rn', 4], ['0000nnnn10100011', 'ocbp', '@Rn', 4], ['0000nnnn10110011', 'ocbwb', '@Rn', 4],
  ['0000nnnn11000011', 'movca.l', 'r0,@Rn', 4], ['0000nnnn11111010', 'stc', 'dbr,Rn', 4], ['0000nnnn1mmm0010', 'stc', 'Rm_BANK,Rn', 3],
  ['0000nnnnmmmm0100', 'mov.b', 'Rm,@(r0,Rn)', 1], ['0000nnnnmmmm0101', 'mov.w', 'Rm,@(r0,Rn)', 1], ['0000nnnnmmmm0110', 'mov.l', 'Rm,@(r0,Rn)', 1],
  ['0000nnnnmmmm0111', 'mul.l', 'Rm,Rn', 2], ['0000nnnnmmmm1100', 'mov.b', '@(r0,Rm),Rn', 1], ['0000nnnnmmmm1101', 'mov.w', '@(r0,Rm),Rn', 1],
  ['0000nnnnmmmm1110', 'mov.l', '@(r0,Rm),Rn', 1], ['0000nnnnmmmm1111', 'mac.l', '@Rm+,@Rn+', 2],
  ['0001nnnnmmmmdddd', 'mov.l', 'Rm,@(d4,Rn)', 1],
  ['0010nnnnmmmm0000', 'mov.b', 'Rm,@Rn', 1], ['0010nnnnmmmm0001', 'mov.w', 'Rm,@Rn', 1], ['0010nnnnmmmm0010', 'mov.l', 'Rm,@Rn', 1],
  ['0010nnnnmmmm0100', 'mov.b', 'Rm,@-Rn', 1], ['0010nnnnmmmm0101', 'mov.w', 'Rm,@-Rn', 1], ['0010nnnnmmmm0110', 'mov.l', 'Rm,@-Rn', 1],
  ['0010nnnnmmmm0111', 'div0s', 'Rm,Rn', 1], ['0010nnnnmmmm1000', 'tst', 'Rm,Rn', 1], ['0010nnnnmmmm1001', 'and', 'Rm,Rn', 1],
  ['0010nnnnmmmm1010', 'xor', 'Rm,Rn', 1], ['0010nnnnmmmm1011', 'or', 'Rm,Rn', 1], ['0010nnnnmmmm1100', 'cmp/str', 'Rm,Rn', 1],
  ['0010nnnnmmmm1101', 'xtrct', 'Rm,Rn', 1], ['0010nnnnmmmm1110', 'mulu.w', 'Rm,Rn', 1], ['0010nnnnmmmm1111', 'muls.w', 'Rm,Rn', 1],
  ['0011nnnnmmmm0000', 'cmp/eq', 'Rm,Rn', 1], ['0011nnnnmmmm0010', 'cmp/hs', 'Rm,Rn', 1], ['0011nnnnmmmm0011', 'cmp/ge', 'Rm,Rn', 1],
  ['0011nnnnmmmm0100', 'div1', 'Rm,Rn', 1], ['0011nnnnmmmm0101', 'dmulu.l', 'Rm,Rn', 2], ['0011nnnnmmmm0110', 'cmp/hi', 'Rm,Rn', 1],
  ['0011nnnnmmmm0111', 'cmp/gt', 'Rm,Rn', 1], ['0011nnnnmmmm1000', 'sub', 'Rm,Rn', 1], ['0011nnnnmmmm1010', 'subc', 'Rm,Rn', 1],
  ['0011nnnnmmmm1011', 'subv', 'Rm,Rn', 1], ['0011nnnnmmmm1100', 'add', 'Rm,Rn', 1], ['0011nnnnmmmm1101', 'dmuls.l', 'Rm,Rn', 2],
  ['0011nnnnmmmm1110', 'addc', 'Rm,Rn', 1], ['0011nnnnmmmm1111', 'addv', 'Rm,Rn', 1],
  ['0100nnnn00000000', 'shll', 'Rn', 1], ['0100nnnn00000001', 'shlr', 'Rn', 1], ['0100nnnn00000010', 'sts.l', 'mach,@-Rn', 1],
  ['0100nnnn00000011', 'stc.l', 'sr,@-Rn', 1], ['0100nnnn00000100', 'rotl', 'Rn', 1], ['0100nnnn00000101', 'rotr', 'Rn', 1],
  ['0100mmmm00000110', 'lds.l', '@Rm+,mach', 1], ['0100mmmm00000111', 'ldc.l', '@Rm+,sr', 1], ['0100nnnn00001000', 'shll2', 'Rn', 1],
  ['0100nnnn00001001', 'shlr2', 'Rn', 1], ['0100mmmm00001010', 'lds', 'Rm,mach', 1], ['0100nnnn00001011', 'jsr', '@Rn', 1, 'call'],
  ['0100mmmm00001110', 'ldc', 'Rm,sr', 1],
  ['0100nnnn00010000', 'dt', 'Rn', 2], ['0100nnnn00010001', 'cmp/pz', 'Rn', 1], ['0100nnnn00010010', 'sts.l', 'macl,@-Rn', 1],
  ['0100nnnn00010011', 'stc.l', 'gbr,@-Rn', 1], ['0100nnnn00010101', 'cmp/pl', 'Rn', 1], ['0100mmmm00010110', 'lds.l', '@Rm+,macl', 1],
  ['0100mmmm00010111', 'ldc.l', '@Rm+,gbr', 1], ['0100nnnn00011000', 'shll8', 'Rn', 1], ['0100nnnn00011001', 'shlr8', 'Rn', 1],
  ['0100mmmm00011010', 'lds', 'Rm,macl', 1], ['0100nnnn00011011', 'tas.b', '@Rn', 1], ['0100mmmm00011110', 'ldc', 'Rm,gbr', 1],
  ['0100nnnn00100000', 'shal', 'Rn', 1], ['0100nnnn00100001', 'shar', 'Rn', 1], ['0100nnnn00100010', 'sts.l', 'pr,@-Rn', 1],
  ['0100nnnn00100011', 'stc.l', 'vbr,@-Rn', 1], ['0100nnnn00100100', 'rotcl', 'Rn', 1], ['0100nnnn00100101', 'rotcr', 'Rn', 1],
  ['0100mmmm00100110', 'lds.l', '@Rm+,pr', 1], ['0100mmmm00100111', 'ldc.l', '@Rm+,vbr', 1], ['0100nnnn00101000', 'shll16', 'Rn', 1],
  ['0100nnnn00101001', 'shlr16', 'Rn', 1], ['0100mmmm00101010', 'lds', 'Rm,pr', 1], ['0100nnnn00101011', 'jmp', '@Rn', 1, 'jump'],
  ['0100mmmm00101110', 'ldc', 'Rm,vbr', 1],
  ['0100nnnn00110010', 'stc.l', 'sgr,@-Rn', 4], ['0100nnnn00110011', 'stc.l', 'ssr,@-Rn', 3], ['0100mmmm00110111', 'ldc.l', '@Rm+,ssr', 3],
  ['0100mmmm00111110', 'ldc', 'Rm,ssr', 3], ['0100nnnn01000011', 'stc.l', 'spc,@-Rn', 3], ['0100mmmm01000111', 'ldc.l', '@Rm+,spc', 3],
  ['0100mmmm01001110', 'ldc', 'Rm,spc', 3], ['0100nnnn01010010', 'sts.l', 'fpul,@-Rn', 4], ['0100mmmm01010110', 'lds.l', '@Rm+,fpul', 4],
  ['0100mmmm01011010', 'lds', 'Rm,fpul', 4], ['0100nnnn01100010', 'sts.l', 'fpscr,@-Rn', 4], ['0100mmmm01100110', 'lds.l', '@Rm+,fpscr', 4],
  ['0100mmmm01101010', 'lds', 'Rm,fpscr', 4], ['0100nnnn11110010', 'stc.l', 'dbr,@-Rn', 4], ['0100mmmm11110110', 'ldc.l', '@Rm+,dbr', 4],
  ['0100mmmm11111010', 'ldc', 'Rm,dbr', 4], ['0100nnnn1mmm0011', 'stc.l', 'Rm_BANK,@-Rn', 3], ['0100mmmm1nnn0111', 'ldc.l', '@Rm+,Rn_BANK', 3],
  ['0100mmmm1nnn1110', 'ldc', 'Rm,Rn_BANK', 3], ['0100nnnnmmmm1100', 'shad', 'Rm,Rn', 3], ['0100nnnnmmmm1101', 'shld', 'Rm,Rn', 3],
  ['0100nnnnmmmm1111', 'mac.w', '@Rm+,@Rn+', 1],
  ['0101nnnnmmmmdddd', 'mov.l', '@(d4,Rm),Rn', 1],
  ['0110nnnnmmmm0000', 'mov.b', '@Rm,Rn', 1], ['0110nnnnmmmm0001', 'mov.w', '@Rm,Rn', 1], ['0110nnnnmmmm0010', 'mov.l', '@Rm,Rn', 1],
  ['0110nnnnmmmm0011', 'mov', 'Rm,Rn', 1], ['0110nnnnmmmm0100', 'mov.b', '@Rm+,Rn', 1], ['0110nnnnmmmm0101', 'mov.w', '@Rm+,Rn', 1],
  ['0110nnnnmmmm0110', 'mov.l', '@Rm+,Rn', 1], ['0110nnnnmmmm0111', 'not', 'Rm,Rn', 1], ['0110nnnnmmmm1000', 'swap.b', 'Rm,Rn', 1],
  ['0110nnnnmmmm1001', 'swap.w', 'Rm,Rn', 1], ['0110nnnnmmmm1010', 'negc', 'Rm,Rn', 1], ['0110nnnnmmmm1011', 'neg', 'Rm,Rn', 1],
  ['0110nnnnmmmm1100', 'extu.b', 'Rm,Rn', 1], ['0110nnnnmmmm1101', 'extu.w', 'Rm,Rn', 1], ['0110nnnnmmmm1110', 'exts.b', 'Rm,Rn', 1],
  ['0110nnnnmmmm1111', 'exts.w', 'Rm,Rn', 1],
  ['0111nnnniiiiiiii', 'add', '#s,Rn', 1],
  ['10000000nnnndddd', 'mov.b', 'r0,@(d1,Rn)', 1], ['10000001nnnndddd', 'mov.w', 'r0,@(d2,Rn)', 1],
  ['10000100mmmmdddd', 'mov.b', '@(d1,Rm),r0', 1], ['10000101mmmmdddd', 'mov.w', '@(d2,Rm),r0', 1],
  ['10001000iiiiiiii', 'cmp/eq', '#s,r0', 1], ['10001001dddddddd', 'bt', 'L8', 1, 'branch'], ['10001011dddddddd', 'bf', 'L8', 1, 'branch'],
  ['10001101dddddddd', 'bt/s', 'L8', 2, 'branch'], ['10001111dddddddd', 'bf/s', 'L8', 2, 'branch'],
  ['1001nnnndddddddd', 'mov.w', '@(pc2),Rn', 1],
  ['1010dddddddddddd', 'bra', 'L12', 1, 'jump'], ['1011dddddddddddd', 'bsr', 'L12', 1, 'call'],
  ['11000000dddddddd', 'mov.b', 'r0,@(d1,gbr)', 1], ['11000001dddddddd', 'mov.w', 'r0,@(d2,gbr)', 1], ['11000010dddddddd', 'mov.l', 'r0,@(d4,gbr)', 1],
  ['11000011iiiiiiii', 'trapa', '#u', 1], ['11000100dddddddd', 'mov.b', '@(d1,gbr),r0', 1], ['11000101dddddddd', 'mov.w', '@(d2,gbr),r0', 1],
  ['11000110dddddddd', 'mov.l', '@(d4,gbr),r0', 1], ['11000111dddddddd', 'mova', '@(pc4),r0', 1], ['11001000iiiiiiii', 'tst', '#u,r0', 1],
  ['11001001iiiiiiii', 'and', '#u,r0', 1], ['11001010iiiiiiii', 'xor', '#u,r0', 1], ['11001011iiiiiiii', 'or', '#u,r0', 1],
  ['11001100iiiiiiii', 'tst.b', '#u,@(r0,gbr)', 1], ['11001101iiiiiiii', 'and.b', '#u,@(r0,gbr)', 1],
  ['11001110iiiiiiii', 'xor.b', '#u,@(r0,gbr)', 1], ['11001111iiiiiiii', 'or.b', '#u,@(r0,gbr)', 1],
  ['1101nnnndddddddd', 'mov.l', '@(pc4),Rn', 1],
  ['1110nnnniiiiiiii', 'mov', '#s,Rn', 1],
  // SH-4 floating point unit (single-precision forms)
  ['1111nnnnmmmm0000', 'fadd', 'FRm,FRn', 4], ['1111nnnnmmmm0001', 'fsub', 'FRm,FRn', 4], ['1111nnnnmmmm0010', 'fmul', 'FRm,FRn', 4],
  ['1111nnnnmmmm0011', 'fdiv', 'FRm,FRn', 4], ['1111nnnnmmmm0100', 'fcmp/eq', 'FRm,FRn', 4], ['1111nnnnmmmm0101', 'fcmp/gt', 'FRm,FRn', 4],
  ['1111nnnnmmmm0110', 'fmov.s', '@(r0,Rm),FRn', 4], ['1111nnnnmmmm0111', 'fmov.s', 'FRm,@(r0,Rn)', 4], ['1111nnnnmmmm1000', 'fmov.s', '@Rm,FRn', 4],
  ['1111nnnnmmmm1001', 'fmov.s', '@Rm+,FRn', 4], ['1111nnnnmmmm1010', 'fmov.s', 'FRm,@Rn', 4], ['1111nnnnmmmm1011', 'fmov.s', 'FRm,@-Rn', 4],
  ['1111nnnnmmmm1100', 'fmov', 'FRm,FRn', 4], ['1111nnnnmmmm1110', 'fmac', 'fr0,FRm,FRn', 4],
  ['1111nnnn00001101', 'fsts', 'fpul,FRn', 4], ['1111mmmm00011101', 'flds', 'FRm,fpul', 4], ['1111nnnn00101101', 'float', 'fpul,FRn', 4],
  ['1111mmmm00111101', 'ftrc', 'FRm,fpul', 4], ['1111nnnn01001101', 'fneg', 'FRn', 4], ['1111nnnn01011101', 'fabs', 'FRn', 4],
  ['1111nnnn01101101', 'fsqrt', 'FRn', 4], ['1111nnnn10001101', 'fldi0', 'FRn', 4], ['1111nnnn10011101', 'fldi1', 'FRn', 4],
  ['1111mmm010111101', 'fcnvds', 'DRm,fpul', 4], ['1111nnn010101101', 'fcnvsd', 'fpul,DRn', 4], ['1111nnmm11101101', 'fipr', 'FVm,FVn', 4],
  ['1111nn0111111101', 'ftrv', 'xmtrx,FVn', 4], ['1111001111111101', 'fschg', '', 4], ['1111101111111101', 'frchg', '', 4],
];

function compile(level) {
  // a 64 K lookup: more specific patterns (more fixed bits) override general ones
  const look = new Int16Array(65536).fill(-1);
  const rows = TABLE.map((e, k) => {
    const p = e[0];
    let mask = 0;
    let value = 0;
    for (let b = 0; b < 16; b++) {
      const c = p[15 - b];
      if (c === '0' || c === '1') { mask |= 1 << b; if (c === '1') value |= 1 << b; }
    }
    return { k, mask, value, fixed: p.replace(/[^01]/g, '').length, e };
  }).filter((r) => r.e[3] <= level).sort((a, b) => a.fixed - b.fixed);
  for (const r of rows) {
    for (let h = 0; h < 65536; h++) if ((h & r.mask) === r.value) look[h] = r.k;
  }
  return look;
}

/** Field values of halfword h under a pattern: { n, m, d, i } with their bit counts. */
function fields(p, h) {
  const f = {};
  for (let b = 0; b < 16; b++) {
    const c = p[15 - b];
    if (c === '0' || c === '1') continue;
    f[c] = (f[c] ?? 0) | (((h >> b) & 1) << (f[`${c}#`] ?? 0));
    f[`${c}#`] = (f[`${c}#`] ?? 0) + 1;
  }
  return f;
}

const sh = (v) => (v < 0 ? `-${hx(-v, 1)}` : hx(v, 1));

function make({ be, level }) {
  let look = null;
  const read32 = (data, o) => (be ? ((data[o] << 24) | (data[o + 1] << 16) | (data[o + 2] << 8) | data[o + 3])
    : (data[o] | (data[o + 1] << 8) | (data[o + 2] << 16) | (data[o + 3] << 24))) >>> 0;
  const read16 = (data, o) => (be ? (data[o] << 8) | data[o + 1] : data[o] | (data[o + 1] << 8));
  return function decode(data, off, pc) {
    if (off + 2 > data.length) return dataBytes(data, off, Math.max(0, data.length - off));
    look ??= compile(level);
    const h = read16(data, off);
    const k = look[h];
    if (k < 0) return { ...dataBytes(data, off, 2, '.word'), ops: hx(h, 4) };
    const [p, mn, tpl, , kind] = TABLE[k];
    const f = fields(p, h);
    const r = { len: 2, mn, ops: '' };
    if (kind) r.kind = kind;
    let note = '';
    // a PC-relative operand: the address it reads, and the value there when it is in the data
    const pcRel = (scale) => {
      const t = ((scale === 4 ? pc & ~3 : pc) + 4 + f.d * scale) >>> 0;
      const o = off + (t - pc);
      note = ` ; ${hx(t, 8)}`;
      if (mn !== 'mova' && o >= 0 && o + scale <= data.length) note += ` = ${hx(scale === 4 ? read32(data, o) : read16(data, o), scale * 2)}`;
      r.target = t;
      r.kind = 'data';
      return `@(${hx(f.d * scale, 1)},pc)`;
    };
    const bit = (x) => f[`${x}#`];
    r.ops = tpl.replace(/@\(pc([24])\)|@\(d([124]),(Rn|Rm|gbr)\)|Rm_BANK|Rn_BANK|FR[nm]|DR[nm]|FV[nm]|R[nm]|#[su]|L8|L12/g, (t, pcs, ds, dreg) => {
      if (pcs) return pcRel(Number(pcs));
      if (ds) return `@(${hx(f.d * Number(ds), 1)},${dreg === 'gbr' ? 'gbr' : `r${f[dreg[1]]}`})`;
      if (t === 'Rm_BANK') return `r${f.m}_bank`;
      if (t === 'Rn_BANK') return `r${f.n}_bank`;
      if (t.startsWith('FR')) return `fr${f[t[2]]}`;
      if (t.startsWith('DR')) return `dr${f[t[2]] * 2}`;
      if (t.startsWith('FV')) return `fv${f[t[2]] * 4}`;
      if (t[0] === 'R') return `r${f[t[1]]}`;
      if (t === '#s') return `#${sh(f.i & 0x80 ? f.i - 256 : f.i)}`;
      if (t === '#u') return `#${hx(f.i, 1)}`;
      const n = bit('d');
      const disp = f.d & (1 << (n - 1)) ? f.d - (1 << n) : f.d;
      const target = (pc + 4 + disp * 2) >>> 0;
      r.target = target;
      return hx(target, 8);
    });
    r.ops += note;
    return r;
  };
}

const vectorsSh2 = () => [
  { name: 'Power-on reset PC (@0x0)', at: 0, size: 4 },
  { name: 'Manual reset PC (@0x8)', at: 8, size: 4 },
  { name: 'Start of the data', rel: 0, insn: true },
];
const vectorsSh4 = () => [
  { name: 'Reset (0xA0000000)', target: 0xa0000000 },
  { name: 'Naomi cartridge entry (header +0x420)', rel: 0x420, size: 4 },
  { name: 'Start of the data', rel: 0, insn: true },
];

// delayed branches: the next instruction (the delay slot) runs before the jump (code flow analysis, D107)
const DELAYED = new Set(['bra', 'bsr', 'braf', 'bsrf', 'jmp', 'jsr', 'rts', 'rte', 'bt/s', 'bf/s']);
const common = { addrDigits: 8, addrMask: 0xffffffff, maxLen: 2, align: 2, avgLen: 2, word: 2, delayed: (r) => DELAYED.has(r.mn) };
export const SH2 = { id: 'sh2', name: 'Hitachi SH-1 / SH-2', ...common, endian: 'be', decode: make({ be: true, level: 2 }), vectors: vectorsSh2 };
export const SH4 = { id: 'sh4', name: 'Hitachi SH-3 / SH-4 (little-endian)', ...common, endian: 'le', decode: make({ be: false, level: 4 }), vectors: vectorsSh4 };
export const SH4_BE = { id: 'sh4-be', name: 'Hitachi SH-3 / SH-4 (big-endian)', ...common, endian: 'be', decode: make({ be: true, level: 4 }), vectors: vectorsSh4 };
export { TABLE as SH_TABLE };
