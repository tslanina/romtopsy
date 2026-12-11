// Inmos transputer / ST20 disassembler (D91): T4 (T414, T425, T400), T8 (T800, T805) and the ST20-C2 / C4 cores
// of SGS-Thomson. One CPU: the instruction sets do not conflict (ST20 adds codes the transputers do not use).
//
// Sources: Inmos IMS T805 data sheet, chapter 12 "Transputer instruction set summary" (operation codes and the
// FPU selector sequences); SGS-Thomson "ST20C2/C4 Core Instruction Set Reference Manual" 72-TRN-273-01 (one page
// per instruction with its code); "Transputer Instruction Set — A Compiler Writer's Guide" (prefixing).
//
// Every byte is a function (high nibble) and data (low nibble). pfix / nfix build the operand of the next
// function: pfix: O = (O | d) << 4, nfix: O = ~(O | d) << 4; the final function gets O | d. A prefix chain is
// shown as one instruction ("ldc 0x754" for 27 25 44). opr selects a secondary instruction by its operand.
// Inmos syntax in lower case, numbers in the 0x convention (D59). Jumps are relative to the next instruction.
//   ldc n + fpentry     -> the FPU operation (selector sequence, T8), one line
//   ldc n + ldpi / lend -> the ldc line shows the address ldpi forms / lend jumps to: "ldc 0x10 ; 0x80001234"

import { hx, dataBytes } from './format.js';

const PRIMARY = ['j', 'ldlp', 'pfix', 'ldnl', 'ldc', 'ldnlp', 'nfix', 'ldl', 'adc', 'call', 'cj', 'ajw', 'eqc', 'stl', 'stnl', 'opr'];

// [operation code, mnemonic, where: T = transputer (T805 data sheet), S = ST20-C2/C4 manual]
const SECONDARY = [
  [-0x84, 'ldprodid', 'S'], [-0x83, 'reboot', 'S'], [-0x44, 'stclock', 'S'], [-0x43, 'ldclock', 'S'],
  [-0x42, 'clockdis', 'S'], [-0x41, 'clockenb', 'S'], [-0x40, 'nop', 'S'], [-0x2C, 'devmove', 'S'],
  [-0x22, 'restart', 'S'], [-0x21, 'causeerror', 'S'], [-0x11, 'iret', 'S'], [-0x10, 'swapqueue', 'S'],
  [-0xF, 'swaptimer', 'S'], [-0xE, 'insertqueue', 'S'], [-0xD, 'timeslice', 'S'], [-0xC, 'signal', 'S'],
  [-0xB, 'wait', 'S'], [-0xA, 'trapdis', 'S'], [-0x9, 'trapenb', 'S'], [-0x5, 'tret', 'S'], [-0x4, 'ldshadow', 'S'],
  [-0x3, 'stshadow', 'S'], [0x0, 'rev', 'TS'], [0x1, 'lb', 'TS'], [0x2, 'bsub', 'TS'], [0x3, 'endp', 'TS'],
  [0x4, 'diff', 'TS'], [0x5, 'add', 'TS'], [0x6, 'gcall', 'TS'], [0x7, 'in', 'TS'], [0x8, 'prod', 'TS'],
  [0x9, 'gt', 'TS'], [0xA, 'wsub', 'TS'], [0xB, 'out', 'TS'], [0xC, 'sub', 'TS'], [0xD, 'startp', 'TS'],
  [0xE, 'outbyte', 'TS'], [0xF, 'outword', 'TS'], [0x10, 'seterr', 'TS'], [0x12, 'resetch', 'TS'],
  [0x13, 'csub0', 'TS'], [0x15, 'stopp', 'TS'], [0x16, 'ladd', 'TS'], [0x17, 'stlb', 'TS'], [0x18, 'sthf', 'TS'],
  [0x19, 'norm', 'TS'], [0x1A, 'ldiv', 'TS'], [0x1B, 'ldpi', 'TS'], [0x1C, 'stlf', 'TS'], [0x1D, 'xdble', 'TS'],
  [0x1E, 'ldpri', 'TS'], [0x1F, 'rem', 'TS'], [0x20, 'ret', 'TS'], [0x21, 'lend', 'TS'], [0x22, 'ldtimer', 'TS'],
  [0x29, 'testerr', 'TS'], [0x2A, 'testpranal', 'TS'], [0x2B, 'tin', 'TS'], [0x2C, 'div', 'TS'],
  [0x2E, 'dist', 'TS'], [0x2F, 'disc', 'TS'], [0x30, 'diss', 'TS'], [0x31, 'lmul', 'TS'], [0x32, 'not', 'TS'],
  [0x33, 'xor', 'TS'], [0x34, 'bcnt', 'TS'], [0x35, 'lshr', 'TS'], [0x36, 'lshl', 'TS'], [0x37, 'lsum', 'TS'],
  [0x38, 'lsub', 'TS'], [0x39, 'runp', 'TS'], [0x3A, 'xword', 'TS'], [0x3B, 'sb', 'TS'], [0x3C, 'gajw', 'TS'],
  [0x3D, 'savel', 'TS'], [0x3E, 'saveh', 'TS'], [0x3F, 'wcnt', 'TS'], [0x40, 'shr', 'TS'], [0x41, 'shl', 'TS'],
  [0x42, 'mint', 'TS'], [0x43, 'alt', 'TS'], [0x44, 'altwt', 'TS'], [0x45, 'altend', 'TS'], [0x46, 'and', 'TS'],
  [0x47, 'enbt', 'TS'], [0x48, 'enbc', 'TS'], [0x49, 'enbs', 'TS'], [0x4A, 'move', 'TS'], [0x4B, 'or', 'TS'],
  [0x4C, 'csngl', 'TS'], [0x4D, 'ccnt1', 'TS'], [0x4E, 'talt', 'TS'], [0x4F, 'ldiff', 'TS'], [0x50, 'sthb', 'TS'],
  [0x51, 'taltwt', 'TS'], [0x52, 'sum', 'TS'], [0x53, 'mul', 'TS'], [0x54, 'sttimer', 'TS'], [0x55, 'stoperr', 'TS'],
  [0x56, 'cword', 'TS'], [0x57, 'clrhalterr', 'TS'], [0x58, 'sethalterr', 'TS'], [0x59, 'testhalterr', 'TS'],
  [0x5A, 'dup', 'TS'], [0x5B, 'move2dinit', 'TS'], [0x5C, 'move2dall', 'TS'], [0x5D, 'move2dnonzero', 'TS'],
  [0x5E, 'move2dzero', 'TS'], [0x5F, 'gtu', 'S'], [0x63, 'unpacksn', 'TS'], [0x64, 'slmul', 'S'],
  [0x65, 'sulmul', 'S'], [0x68, 'satadd', 'S'], [0x69, 'satsub', 'S'], [0x6A, 'satmul', 'S'],
  [0x6C, 'postnormsn', 'TS'], [0x6D, 'roundsn', 'TS'], [0x6E, 'ldtraph', 'S'], [0x6F, 'sttraph', 'S'],
  [0x71, 'ldinf', 'TS'], [0x72, 'fmul', 'TS'], [0x73, 'cflerr', 'TS'], [0x74, 'crcword', 'TS'],
  [0x75, 'crcbyte', 'TS'], [0x76, 'bitcnt', 'TS'], [0x77, 'bitrevword', 'TS'], [0x78, 'bitrevnbits', 'TS'],
  [0x79, 'pop', 'TS'], [0x7A, 'timerdisableh', 'T'], [0x7B, 'timerdisablel', 'T'], [0x7C, 'timerenableh', 'T'],
  [0x7D, 'timerenablel', 'T'], [0x7E, 'ldmemstartval', 'TS'], [0x81, 'wsubdb', 'TS'], [0x82, 'fpldnldbi', 'T'],
  [0x83, 'fpchkerror', 'T'], [0x84, 'fpstnldb', 'T'], [0x86, 'fpldnlsni', 'T'], [0x87, 'fpadd', 'T'],
  [0x88, 'fpstnlsn', 'T'], [0x89, 'fpsub', 'T'], [0x8A, 'fpldnldb', 'T'], [0x8B, 'fpmul', 'T'], [0x8C, 'fpdiv', 'T'],
  [0x8E, 'fpldnlsn', 'T'], [0x8F, 'fpremfirst', 'T'], [0x90, 'fpremstep', 'T'], [0x91, 'fpnan', 'T'],
  [0x92, 'fpordered', 'T'], [0x93, 'fpnotfinite', 'T'], [0x94, 'fpgt', 'T'], [0x95, 'fpeq', 'T'],
  [0x96, 'fpi32tor32', 'T'], [0x98, 'fpi32tor64', 'T'], [0x9A, 'fpb32tor64', 'T'], [0x9C, 'fptesterr', 'TS'],
  [0x9D, 'fprtoi32', 'T'], [0x9E, 'fpstnli32', 'T'], [0x9F, 'fpldzerosn', 'T'], [0xA0, 'fpldzerodb', 'T'],
  [0xA1, 'fpint', 'T'], [0xA3, 'fpdup', 'T'], [0xA4, 'fprev', 'T'], [0xA6, 'fpldnladddb', 'T'],
  [0xA8, 'fpldnlmuldb', 'T'], [0xAA, 'fpldnladdsn', 'T'], [0xAB, 'fpentry', 'T'], [0xAC, 'fpldnlmulsn', 'T'],
  [0xB0, 'settimeslice', 'S'], [0xB1, 'break', 'T'], [0xB2, 'clrj0break', 'T'], [0xB3, 'setj0break', 'T'],
  [0xB4, 'testj0break', 'T'], [0xB8, 'xbword', 'S'], [0xB9, 'lbx', 'S'], [0xBA, 'cb', 'S'], [0xBB, 'cbu', 'S'],
  [0xC1, 'ssub', 'S'], [0xC4, 'intdis', 'S'], [0xC5, 'intenb', 'S'], [0xC6, 'ldtrapped', 'S'], [0xC7, 'cir', 'S'],
  [0xC8, 'ss', 'S'], [0xCA, 'ls', 'S'], [0xCB, 'sttrapped', 'S'], [0xCC, 'ciru', 'S'], [0xCD, 'gintdis', 'S'],
  [0xCE, 'gintenb', 'S'], [0xF0, 'devlb', 'S'], [0xF1, 'devsb', 'S'], [0xF2, 'devls', 'S'], [0xF3, 'devss', 'S'],
  [0xF4, 'devlw', 'S'], [0xF5, 'devsw', 'S'], [0xF8, 'xsword', 'S'], [0xF9, 'lsx', 'S'], [0xFA, 'cs', 'S'],
  [0xFB, 'csu', 'S'], [0x17C, 'lddevid', 'TS'],
];
// FPU operations selected by "ldc n; fpentry" (T805 data sheet, tables 12.23 - 12.29)
const FPU = [
  [0x01, 'fpusqrtfirst'], [0x02, 'fpusqrtstep'], [0x03, 'fpusqrtlast'], [0x04, 'fpurp'], [0x05, 'fpurm'],
  [0x06, 'fpurz'], [0x07, 'fpur32tor64'], [0x08, 'fpur64tor32'], [0x09, 'fpuexpdec32'], [0x0A, 'fpuexpinc32'],
  [0x0B, 'fpuabs'], [0x0D, 'fpunoround'], [0x0E, 'fpuchki32'], [0x0F, 'fpuchki64'], [0x11, 'fpudivby2'],
  [0x12, 'fpumulby2'], [0x22, 'fpurn'], [0x23, 'fpuseterror'], [0x9C, 'fpuclearerror'],
];

export const OPR = new Map(SECONDARY.map(([c, n]) => [c, n]));
export const FPU_OPS = new Map(FPU);
export { SECONDARY, PRIMARY };

const OPR_KIND = { ret: 'return', iret: 'return', tret: 'return', gcall: 'call', endp: 'stop', reboot: 'stop', restart: 'stop' };
const MAX_PREFIX = 7; // a 32-bit operand needs at most 7 prefixes before its function
const FPENTRY = 0xab;
const LDPI = 0x1b;
const LEND = 0x21;
const u32 = (v) => v >>> 0;

/**
 * One prefix chain at `off`: { fn, operand, len } (operand as a signed 32-bit value), or null when the data ends
 * inside it or more than MAX_PREFIX prefixes come in a row.
 */
export function chainAt(data, off) {
  let o = 0;
  for (let k = 0; k <= MAX_PREFIX; k++) {
    if (off + k >= data.length) return null;
    const b = data[off + k];
    const fn = b >> 4;
    const d = b & 15;
    if (fn === 2) o = (o | d) << 4;
    else if (fn === 6) o = ~(o | d) << 4;
    else return { fn, operand: (o | d) | 0, len: k + 1 };
  }
  return null;
}

/** Operands: small negative values signed, everything else as an unsigned 32-bit number. */
const num = (v) => (v < 0 && v >= -0x100000 ? `-${hx(-v, 1)}` : hx(u32(v), 1));

function decode(data, off, pc) {
  if (off >= data.length) return dataBytes(data, off, 0);
  const c = chainAt(data, off);
  if (!c) {
    // a run of more than 7 prefixes (or a chain cut by the end of the data): the first byte on its own
    const b = data[off];
    if (off + 1 >= data.length || (b >> 4 !== 2 && b >> 4 !== 6)) return dataBytes(data, off, 1);
    return { len: 1, mn: PRIMARY[b >> 4], ops: hx(b & 15, 1) };
  }
  const { fn, operand: o, len } = c;
  const next = u32(pc + len);
  switch (fn) {
    case 0: { // j: "j 0" only continues with the next instruction (a scheduling point)
      const t = u32(next + o);
      return { len, mn: 'j', ops: hx(t, 8), target: t, kind: t === next ? 'branch' : 'jump' };
    }
    case 9: { const t = u32(next + o); return { len, mn: 'call', ops: hx(t, 8), target: t, kind: 'call' }; }
    case 10: { const t = u32(next + o); return { len, mn: 'cj', ops: hx(t, 8), target: t, kind: 'branch' }; }
    case 15: {
      const name = OPR.get(o);
      if (!name) return dataBytes(data, off, len);
      const r = { len, mn: name, ops: '' };
      if (OPR_KIND[name]) r.kind = OPR_KIND[name];
      return r;
    }
    case 4: { // ldc: a selector sequence with fpentry, or the operand of ldpi / lend
      const n = chainAt(data, off + len);
      if (n && n.fn === 15) {
        if (n.operand === FPENTRY && FPU_OPS.has(o)) return { len: len + n.len, mn: FPU_OPS.get(o), ops: '' };
        if (n.operand === LDPI) {
          const t = u32(next + n.len + o); // Iptr after ldpi + Areg
          return { len, mn: 'ldc', ops: `${num(o)} ; ${hx(t, 8)}`, target: t, kind: 'data' };
        }
        if (n.operand === LEND) {
          const t = u32(next + n.len - o); // lend jumps back by Areg from the instruction after it
          return { len, mn: 'ldc', ops: `${num(o)} ; ${hx(t, 8)}`, target: t, kind: 'branch' };
        }
      }
      return { len, mn: 'ldc', ops: num(o) };
    }
    default:
      return { len, mn: PRIMARY[fn], ops: num(o) };
  }
}

/**
 * A transputer / ST20 booting from ROM starts at 0x7FFFFFFE, the last two bytes below the top of the signed
 * address space: usually "nfix n; j m", a jump back into the ROM. A ROM image therefore ends at 0x7FFFFFFF
 * (base = 0x80000000 - size).
 */
function vectorsTransputer() {
  return [
    { name: 'Start of the data', rel: 0, insn: true },
    { name: 'Boot from ROM (0x7FFFFFFE): jump', at: 0x7ffffffe, insn: true },
  ];
}

const GCALL = 6;

/** "ldc K; gcall" at `off` (a jump to K): K as an unsigned address, or undefined. */
export function gcallTarget(data, off) {
  const a = chainAt(data, off);
  if (!a || a.fn !== 4) return undefined;
  const b = chainAt(data, off + a.len);
  return b && b.fn === 15 && b.operand === GCALL ? a.operand >>> 0 : undefined;
}

/** Target offset of "nfix n; j m" at p (a jump backwards), or -1. */
function backJump(d, p) {
  if (d[p] >> 4 !== 6 || d[p + 1] >> 4 !== 0) return -1;
  const t = p + 2 + ((~(d[p] & 15) << 4) | (d[p + 1] & 15));
  return t >= 0 && t < p ? t : -1;
}

/**
 * An ST20 firmware update file (not a flash dump): the boot code that ends up at the top of the flash is the
 * end of the data, before 0xFF fill and a checksum of up to 12 bytes: "ldc K; gcall" with "nfix; j" back to it
 * (the jump the CPU runs at 0x7FFFFFFE). K is the program start in flash (0x7Fxxxxxx); the image starts at the
 * 64 KB boundary below K (a header before the code), e.g. K = 0x7FC00024 with the code at offset 0x24 of the
 * file. Returns { base, entry, stub } (entry: K, stub: file offset of the ldc) or null; null for a ROM image
 * that ends with the jump at 0x7FFFFFFE (base top31, rule transputer-boot).
 */
export function transputerStub(d) {
  const n = d.length;
  let e = n;
  while (e > 0 && d[e - 1] === 0xff) e--;
  for (let p = e - 2; p >= Math.max(0, e - 14); p--) {
    const t = backJump(d, p);
    if (t < 0 || p - t > 48) continue;
    const k = gcallTarget(d, t);
    if (k === undefined || k >>> 24 !== 0x7f) continue;
    const base = (k & ~0xffff) >>> 0;
    const entry = k - base;
    if (entry >= t || base + n > 2 ** 31) continue;
    const w = d.subarray(entry, entry + 8);
    if (!w.some((b) => b !== 0xff) || !w.some((b) => b !== 0)) continue;
    return { base, entry: k, stub: t };
  }
  return null;
}

export const TRANSPUTER = {
  id: 'transputer', name: 'Inmos transputer / ST20', addrDigits: 8, addrMask: 0xffffffff, maxLen: 10, align: 1, avgLen: 1.6, word: 1, endian: 'le',
  decode, vectors: vectorsTransputer,
  // code flow analysis (D107): the program start of the boot code ("ldc K; gcall") at the jump from 0x7FFFFFFE,
  // or of the boot stub of an update file
  entries(data, base) {
    const n = data.length;
    const stub = transputerStub(data);
    if (stub && stub.base === base) return [{ off: stub.entry - base, name: 'start' }];
    if (n < 4 || base + n !== 2 ** 31) return [];
    const r = decode(data, n - 2, 0x7ffffffe);
    if (r.target === undefined) return [];
    const k = gcallTarget(data, r.target - base);
    return k !== undefined && k - base >= 0 && k - base < n ? [{ off: k - base, name: 'start' }] : [];
  },
};
export { decode as decodeTransputer };
