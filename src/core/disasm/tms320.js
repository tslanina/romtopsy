// Texas Instruments TMS320 disassemblers (D122): first generation (C1x: TMS32010 / C10 / C15 / C17 ...), second
// (C2x: TMS32020 / C25 / C26, Namco C67 / C71) and third (C3x: C30 / C31 / C32, floating point). Opcodes from TI's
// documents: the TMS32010 Programmer's Reference Card (C1x), the TMS320C2x User's Guide (SPRU014C) and the TMS320C3x
// User's Guide (SPRU031F). TI mnemonics in lower case, numbers in the 0x convention (D59).
//
// C1x / C2x: 16-bit big-endian words (as the program ROMs are usually dumped), word addresses (offset / 2, Base = the
// address of offset 0). A data operand is a direct address (0x12: within the data page) or indirect through the
// current auxiliary register: * / *+ / *- (C2x also *0+ / *0- / *br0+ / *br0-), with ,ar1 when it changes ARP.

import { hx } from './format.js';

// ---- C1x ----

/**
 * The data operand of a C1x word: direct dma (7 bits) or indirect *, *+, *- with the next ARP; `mid` (a shift or a
 * port) goes between them, as TI writes it (add *+,4,ar1). null: an indirect form with bits 6, 2 or 1 set or with
 * both increment and decrement (not an instruction).
 */
function dataC1x(w, mid = '') {
  const m = mid ? `,${mid}` : '';
  if (!(w & 0x80)) return `${hx(w & 0x7f)}${m}`;
  if (w & 0x46 || (w & 0x30) === 0x30) return null;
  const mod = w & 0x20 ? '*+' : w & 0x10 ? '*-' : '*';
  return w & 0x08 ? `${mod}${m}` : `${mod}${m},ar${w & 1}`;
}

const C1X_BRANCH = { 0xf4: 'banz', 0xf5: 'bv', 0xf6: 'bioz', 0xf8: 'call', 0xf9: 'b', 0xfa: 'blz', 0xfb: 'blez', 0xfc: 'bgz', 0xfd: 'bgez', 0xfe: 'bnz', 0xff: 'bz' };
const C1X_MEM = { 0x60: 'addh', 0x61: 'adds', 0x62: 'subh', 0x63: 'subs', 0x64: 'subc', 0x65: 'zalh', 0x66: 'zals', 0x67: 'tblr', 0x68: 'mar', 0x69: 'dmov',
  0x6a: 'lt', 0x6b: 'ltd', 0x6c: 'lta', 0x6d: 'mpy', 0x6f: 'ldp', 0x78: 'xor', 0x79: 'and', 0x7a: 'or', 0x7b: 'lst', 0x7c: 'sst', 0x7d: 'tblw' };
const C1X_NONE = { 0x7f80: 'nop', 0x7f81: 'dint', 0x7f82: 'eint', 0x7f88: 'abs', 0x7f89: 'zac', 0x7f8a: 'rovm', 0x7f8b: 'sovm', 0x7f8c: 'cala',
  0x7f8d: 'ret', 0x7f8e: 'pac', 0x7f8f: 'apac', 0x7f90: 'spac', 0x7f9c: 'push', 0x7f9d: 'pop' };

function decodeC1x(data, off, pc) {
  const n = data.length;
  if (off + 2 > n) return { len: n - off, mn: 'db', ops: hx(data[off]), invalid: true };
  const w = (data[off] << 8) | data[off + 1];
  const hi = w >> 8;
  const bad = () => ({ len: 2, mn: 'dw', ops: hx(w, 4), invalid: true });
  const one = (mn, ops = '', extra = {}) => (ops === null || ops.includes('null') ? bad() : { len: 2, mn, ops, ...extra });
  const shift = (s) => (s ? String(s) : '');
  if (C1X_BRANCH[hi] !== undefined) { // two words: the target follows
    if (w & 0xff) return bad();
    if (off + 4 > n) return { len: n - off, mn: 'db', ops: [...data.subarray(off)].map((b) => hx(b)).join(','), invalid: true };
    const t = ((data[off + 2] << 8) | data[off + 3]) & 0xfff;
    const mn = C1X_BRANCH[hi];
    return { len: 4, mn, ops: hx(t, 3), target: t, kind: mn === 'call' ? 'call' : mn === 'b' ? 'jump' : 'branch' };
  }
  if (w >= 0x8000 && w < 0xa000) { const k = w & 0x1fff; return one('mpyk', k & 0x1000 ? `-${hx(0x2000 - k)}` : hx(k)); } // 13-bit signed
  if (w < 0x1000) return one('add', dataC1x(w, shift((w >> 8) & 15)));
  if (w < 0x2000) return one('sub', dataC1x(w, shift((w >> 8) & 15)));
  if (w < 0x3000) return one('lac', dataC1x(w, shift((w >> 8) & 15)));
  if (hi === 0x30 || hi === 0x31) return one('sar', `ar${hi & 1},${dataC1x(w)}`);
  if (hi === 0x38 || hi === 0x39) return one('lar', `ar${hi & 1},${dataC1x(w)}`);
  if (hi >= 0x40 && hi < 0x48) return one('in', dataC1x(w, `pa${hi & 7}`));
  if (hi >= 0x48 && hi < 0x50) return one('out', dataC1x(w, `pa${hi & 7}`));
  if (hi === 0x50) return one('sacl', dataC1x(w));
  if (hi > 0x50 && hi < 0x58) return one('sacl', dataC1x(w), { undoc: true }); // a shift field the C1x ignores
  if (hi >= 0x58 && hi < 0x60) return one('sach', dataC1x(w, shift(hi & 7)));
  if (hi === 0x70 || hi === 0x71) return one('lark', `ar${hi & 1},${hx(w & 0xff)}`);
  if (hi === 0x7e) return one('lack', hx(w & 0xff));
  if (w === 0x6880 || w === 0x6881) return one('larp', String(w & 1)); // mar with only the ARP change
  if (w === 0x6e00 || w === 0x6e01) return one('ldpk', String(w & 1));
  if (C1X_MEM[hi]) return one(C1X_MEM[hi], dataC1x(w));
  if (C1X_NONE[w]) {
    const mn = C1X_NONE[w];
    return one(mn, '', mn === 'ret' ? { kind: 'return' } : mn === 'cala' ? { kind: 'call' } : {});
  }
  return bad();
}

// ---- C2x ----

const C2X_IND = ['*', '*-', '*+', null, '*br0-', '*0-', '*0+', '*br0+']; // bits 6-4 (011 reserved)

/** C2x data operand: direct dma or indirect with the AR update (bits 6-4) and, when bit 3 is set, the next ARP */
function dataC2x(w, mid = '') {
  const m = mid ? `,${mid}` : '';
  if (!(w & 0x80)) return `${hx(w & 0x7f)}${m}`;
  const mod = C2X_IND[(w >> 4) & 7];
  if (!mod) return null;
  return w & 0x08 ? `${mod}${m},ar${w & 7}` : `${mod}${m}`;
}

const C2X_MEM = { 0x38: 'mpy', 0x39: 'sqra', 0x3a: 'mpya', 0x3b: 'mpys', 0x3c: 'lt', 0x3d: 'lta', 0x3e: 'ltp', 0x3f: 'ltd',
  0x40: 'zalh', 0x41: 'zals', 0x42: 'lact', 0x43: 'addc', 0x44: 'subh', 0x45: 'subs', 0x46: 'subt', 0x47: 'subc', 0x48: 'addh', 0x49: 'adds',
  0x4a: 'addt', 0x4b: 'rpt', 0x4c: 'xor', 0x4d: 'or', 0x4e: 'and', 0x4f: 'subb', 0x50: 'lst', 0x51: 'lst1', 0x52: 'ldp', 0x53: 'lph', 0x54: 'pshd',
  0x55: 'mar', 0x56: 'dmov', 0x57: 'bitt', 0x58: 'tblr', 0x59: 'tblw', 0x5a: 'sqrs', 0x5b: 'lts', 0x78: 'sst', 0x79: 'sst1', 0x7a: 'popd',
  0x7b: 'zalr', 0x7c: 'spl', 0x7d: 'sph', 0xcf: 'mpyu' };
// two words: data operand, then a program address
const C2X_MEM2 = { 0x5c: 'macd', 0x5d: 'mac', 0xfc: 'blkp', 0xfd: 'blkd' };
const C2X_BRANCH = { 0x5e: 'bc', 0x5f: 'bnc', 0xf0: 'bv', 0xf1: 'bgz', 0xf2: 'blez', 0xf3: 'blz', 0xf4: 'bgez', 0xf5: 'bnz', 0xf6: 'bz', 0xf7: 'bnv',
  0xf8: 'bbz', 0xf9: 'bbnz', 0xfa: 'bioz', 0xfb: 'banz', 0xfe: 'call', 0xff: 'b' };
const C2X_LONG = { 0x01: 'lalk', 0x02: 'adlk', 0x03: 'sblk', 0x04: 'andk', 0x05: 'ork', 0x06: 'xork' }; // 1101 ssss 0000 0xxx + word
const C2X_CE = { 0x00: 'eint', 0x01: 'dint', 0x02: 'rovm', 0x03: 'sovm', 0x04: 'cnfd', 0x05: 'cnfp', 0x06: 'rsxm', 0x07: 'ssxm', 0x0c: 'rxf',
  0x0d: 'sxf', 0x14: 'pac', 0x15: 'apac', 0x16: 'spac', 0x18: 'sfl', 0x19: 'sfr', 0x1b: 'abs', 0x1c: 'push', 0x1d: 'pop', 0x1e: 'trap', 0x1f: 'idle',
  0x20: 'rtxm', 0x21: 'stxm', 0x23: 'neg', 0x24: 'cala', 0x25: 'bacc', 0x26: 'ret', 0x27: 'cmpl', 0x30: 'rc', 0x31: 'sc', 0x32: 'rtc', 0x33: 'stc',
  0x34: 'rol', 0x35: 'ror', 0x36: 'rfsm', 0x37: 'sfsm', 0x38: 'rhm', 0x39: 'shm' };

function decodeC2x(data, off, pc) {
  const n = data.length;
  if (off + 2 > n) return { len: n - off, mn: 'db', ops: hx(data[off]), invalid: true };
  const w = (data[off] << 8) | data[off + 1];
  const hi = w >> 8;
  const lo = w & 0xff;
  const bad = () => ({ len: 2, mn: 'dw', ops: hx(w, 4), invalid: true });
  const one = (mn, ops = '', extra = {}) => (ops === null ? bad() : { len: 2, mn, ops, ...extra });
  const two = (mn, ops, extra = {}) => {
    if (ops === null) return bad();
    if (off + 4 > n) return { len: n - off, mn: 'db', ops: [...data.subarray(off)].map((b) => hx(b)).join(','), invalid: true };
    const w2 = (data[off + 2] << 8) | data[off + 3];
    const text = typeof ops === 'function' ? ops(w2) : ops;
    if (text === null) return bad();
    return { len: 4, mn, ops: text, ...extra, ...(extra.target === true ? { target: w2 } : {}) };
  };
  const shift = (s) => (s ? String(s) : '');
  if (hi < 0x10) return one('add', dataC2x(w, shift(hi & 15)));
  if (hi < 0x20) return one('sub', dataC2x(w, shift(hi & 15)));
  if (hi < 0x30) return one('lac', dataC2x(w, shift(hi & 15)));
  if (hi < 0x38) return one('lar', ((d) => (d === null ? null : `ar${hi & 7},${d}`))(dataC2x(w)));
  if (hi >= 0x60 && hi < 0x68) return one('sacl', dataC2x(w, shift(hi & 7)));
  if (hi >= 0x68 && hi < 0x70) return one('sach', dataC2x(w, shift(hi & 7)));
  if (hi >= 0x70 && hi < 0x78) return one('sar', ((d) => (d === null ? null : `ar${hi & 7},${d}`))(dataC2x(w)));
  if (hi >= 0x80 && hi < 0x90) return one('in', dataC2x(w, `pa${hi & 15}`));
  if (hi >= 0xe0 && hi < 0xf0) return one('out', dataC2x(w, `pa${hi & 15}`));
  if (hi >= 0x90 && hi < 0xa0) return one('bit', dataC2x(w, String(hi & 15)));
  if (hi >= 0xa0 && hi < 0xc0) { const k = w & 0x1fff; return one('mpyk', k & 0x1000 ? `-${hx(0x2000 - k)}` : hx(k)); }
  if (hi >= 0xc0 && hi < 0xc8) return one('lark', `ar${hi & 7},${hx(lo)}`);
  if (hi === 0xc8 || hi === 0xc9) return one('ldpk', hx(w & 0x1ff, 3));
  if (w === 0xca00) return one('zac');
  if (hi === 0xca) return one('lack', hx(lo));
  if (hi === 0xcb) return one('rptk', hx(lo));
  if (hi === 0xcc) return one('addk', hx(lo));
  if (hi === 0xcd) return one('subk', hx(lo));
  if (hi === 0x7e) return one('adrk', hx(lo));
  if (hi === 0x7f) return one('sbrk', hx(lo));
  if (w === 0x5500) return one('nop');
  if (w >= 0x5588 && w <= 0x558f) return one('larp', String(w & 7)); // mar with only an ARP load
  if (hi >= 0xd0 && hi < 0xe0) { // two words: lrlk (1101 0RRR 0000 0000) or the long immediates (1101 ssss 0000 0xxx)
    if (lo === 0 && hi < 0xd8) return two('lrlk', (k) => `ar${hi & 7},${hx(k, 4)}`);
    if (C2X_LONG[lo]) return two(C2X_LONG[lo], (k) => `${hx(k, 4)}${(hi & 15) ? `,${hi & 15}` : ''}`);
    return bad();
  }
  if (C2X_BRANCH[hi]) { // two words; the low byte updates the AR (an indirect field: bit 7 set)
    if (!(lo & 0x80)) return bad();
    const ar = dataC2x(w);
    if (ar === null) return bad();
    const mn = C2X_BRANCH[hi];
    const kind = mn === 'call' ? 'call' : mn === 'b' ? 'jump' : 'branch';
    return two(mn, (t) => (ar === '*' ? hx(t, 4) : `${hx(t, 4)},${ar}`), { kind, target: true });
  }
  if (C2X_MEM2[hi]) return two(C2X_MEM2[hi], (a) => ((d) => (d === null ? null : `${hx(a, 4)},${d}`))(dataC2x(w)), {});
  if (C2X_MEM[hi]) return one(C2X_MEM[hi], dataC2x(w));
  if (hi === 0xce) {
    if (C2X_CE[lo]) {
      const mn = C2X_CE[lo];
      return one(mn, '', mn === 'ret' ? { kind: 'return' } : mn === 'cala' ? { kind: 'call' } : mn === 'bacc' ? { kind: 'jump' } : mn === 'trap' ? { kind: 'call', target: 0x1e } : {});
    }
    if ((lo & 0x8f) === 0x82) { const m = C2X_IND[(lo >> 4) & 7]; return m ? one('norm', m) : bad(); } // 1 IDV INC DEC 0010
    if ((lo & 0xfc) === 0x08) return one('spm', String(lo & 3));
    if ((lo & 0xfe) === 0x0e) return one('fort', String(lo & 1));
    if ((lo & 0xfc) === 0x50) return one('cmpr', String(lo & 3));
    if ((lo & 0xfc) === 0x3c) return one('conf', String(lo & 3));
  }
  return bad();
}

/** Word-addressed, big-endian 16-bit words: Base = the word address of offset 0. */
const WORDS16 = {
  pc: (base, off) => base + Math.floor(off / 2),
  off: (base, addr) => (addr - base) * 2,
};

const c1xVectors = () => [{ name: 'Reset', target: 0 }, { name: 'Interrupt', target: 2 }];

export const TMS32010 = {
  id: 'tms32010', name: 'TI TMS320C1x (TMS32010)', addrDigits: 3, addrMask: 0xfff, maxLen: 4, align: 2, avgLen: 2.2, word: 2, endian: 'be',
  map: WORDS16, decode: decodeC1x, vectors: c1xVectors,
};
const c2xVectors = () => [{ name: 'Reset', target: 0 }, { name: 'INT0', target: 2 }, { name: 'INT1', target: 4 }, { name: 'INT2', target: 6 },
  { name: 'TINT', target: 0x18 }, { name: 'RINT', target: 0x1a }, { name: 'XINT', target: 0x1c }, { name: 'TRAP', target: 0x1e }];

export const TMS32025 = {
  id: 'tms32025', name: 'TI TMS320C2x (TMS32020 / C25)', addrDigits: 4, addrMask: 0xffff, maxLen: 4, align: 2, avgLen: 2.2, word: 2, endian: 'be',
  map: WORDS16, decode: decodeC2x, vectors: c2xVectors,
};
export { decodeC1x, decodeC2x };
